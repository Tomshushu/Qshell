export type SerialBinaryChecksum = "none" | "sum8" | "xor8" | "crc16_modbus";
export type SerialBinaryFieldType =
  | "u8"
  | "i8"
  | "u16"
  | "i16"
  | "u32"
  | "i32"
  | "f32"
  | "f64";

export type SerialBinaryFrameProtocol = "header" | "justfloat";

export interface SerialBinaryFieldSpec {
  name: string;
  type: SerialBinaryFieldType;
  scale: number;
  offset: number;
}

export interface SerialBinaryDecoderConfig {
  protocol: SerialBinaryFrameProtocol;
  headerHex: string;
  littleEndian: boolean;
  checksum: SerialBinaryChecksum;
  schemaExpr: string;
}

export interface SerialBinarySample {
  name: string;
  value: number;
}

export interface SerialBinaryDecodeResult {
  frames: SerialBinarySample[][];
  checksumErrors: number;
  syncedBytes: number;
}

const VALID_FIELD_TYPES = new Set<SerialBinaryFieldType>([
  "u8",
  "i8",
  "u16",
  "i16",
  "u32",
  "i32",
  "f32",
  "f64",
]);

export function getBinaryFieldByteLength(type: SerialBinaryFieldType): number {
  switch (type) {
    case "u8":
    case "i8":
      return 1;
    case "u16":
    case "i16":
      return 2;
    case "u32":
    case "i32":
    case "f32":
      return 4;
    case "f64":
      return 8;
  }
}

export function getChecksumByteLength(checksum: SerialBinaryChecksum): number {
  switch (checksum) {
    case "none":
      return 0;
    case "sum8":
    case "xor8":
      return 1;
    case "crc16_modbus":
      return 2;
  }
}

/**
 * 解析二进制通道结构体简写表达式：
 * 示例："temp:i16*0.1, volt:u16*0.001, cur:f32" 或省略名称 "f32, i16*0.01"
 */
export function parseBinaryFieldSchema(expr: string): SerialBinaryFieldSpec[] {
  const tokens = expr
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const fields: SerialBinaryFieldSpec[] = [];

  for (let i = 0; i < tokens.length && fields.length < 16; i += 1) {
    const token = tokens[i];
    let name = `ch${fields.length + 1}`;
    let specPart = token;
    const colonIdx = token.indexOf(":");
    if (colonIdx > 0) {
      const candidateName = token.slice(0, colonIdx).trim();
      if (candidateName) name = candidateName;
      specPart = token.slice(colonIdx + 1).trim();
    }

    const match = specPart
      .toLowerCase()
      .match(/^([a-z0-9]+)(?:\s*\*\s*([+-]?\d+(?:\.\d+)?))?(?:\s*([+-]\s*\d+(?:\.\d+)?))?$/);
    if (!match) continue;
    const rawType = match[1] as SerialBinaryFieldType;
    if (!VALID_FIELD_TYPES.has(rawType)) continue;
    const scale = match[2] ? Number.parseFloat(match[2]) : 1;
    const offset = match[3] ? Number.parseFloat(match[3].replace(/\s+/g, "")) : 0;
    fields.push({
      name,
      type: rawType,
      scale: Number.isFinite(scale) ? scale : 1,
      offset: Number.isFinite(offset) ? offset : 0,
    });
  }
  return fields;
}

export function parseBinaryHeaderHex(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-fA-F]/g, "");
  if (clean.length < 2 || clean.length % 2 !== 0) return new Uint8Array(0);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function computeModbusCrc16(bytes: Uint8Array): number {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit += 1) {
      if ((crc & 0x0001) !== 0) {
        crc = ((crc >> 1) ^ 0xa001) & 0xffff;
      } else {
        crc = (crc >> 1) & 0xffff;
      }
    }
  }
  return crc;
}

function verifyFrameChecksum(
  payload: Uint8Array,
  tail: Uint8Array,
  checksum: SerialBinaryChecksum,
  littleEndian: boolean,
): boolean {
  if (checksum === "none") return true;
  if (checksum === "sum8") {
    let sum = 0;
    for (let i = 0; i < payload.length; i += 1) {
      sum = (sum + payload[i]) & 0xff;
    }
    return tail.length >= 1 && tail[0] === sum;
  }
  if (checksum === "xor8") {
    let xor = 0;
    for (let i = 0; i < payload.length; i += 1) {
      xor ^= payload[i];
    }
    return tail.length >= 1 && tail[0] === xor;
  }
  if (checksum === "crc16_modbus") {
    if (tail.length < 2) return false;
    const expected = computeModbusCrc16(payload);
    const actual = littleEndian
      ? tail[0] | (tail[1] << 8)
      : (tail[0] << 8) | tail[1];
    return actual === expected;
  }
  return false;
}

function readTypedValue(
  view: DataView,
  offset: number,
  type: SerialBinaryFieldType,
  littleEndian: boolean,
): number {
  switch (type) {
    case "u8":
      return view.getUint8(offset);
    case "i8":
      return view.getInt8(offset);
    case "u16":
      return view.getUint16(offset, littleEndian);
    case "i16":
      return view.getInt16(offset, littleEndian);
    case "u32":
      return view.getUint32(offset, littleEndian);
    case "i32":
      return view.getInt32(offset, littleEndian);
    case "f32":
      return view.getFloat32(offset, littleEndian);
    case "f64":
      return view.getFloat64(offset, littleEndian);
  }
}

const MAX_BINARY_BUFFER_BYTES = 32 * 1024;
const JUSTFLOAT_TAIL = [0x00, 0x00, 0x80, 0x7f] as const;

export class SerialBinaryFrameDecoder {
  private buffer: number[] = [];

  public reset() {
    this.buffer = [];
  }

  public push(
    chunk: Uint8Array,
    config: SerialBinaryDecoderConfig,
  ): SerialBinaryDecodeResult {
    if (chunk.length === 0) {
      return { frames: [], checksumErrors: 0, syncedBytes: 0 };
    }
    for (let i = 0; i < chunk.length; i += 1) {
      this.buffer.push(chunk[i]);
    }
    if (this.buffer.length > MAX_BINARY_BUFFER_BYTES) {
      this.buffer.splice(0, this.buffer.length - MAX_BINARY_BUFFER_BYTES);
    }

    if (config.protocol === "justfloat") {
      return this.decodeJustFloat();
    }
    return this.decodeHeaderFramed(config);
  }

  private decodeJustFloat(): SerialBinaryDecodeResult {
    const frames: SerialBinarySample[][] = [];
    let syncedBytes = 0;

    while (this.buffer.length >= 8) {
      let tailIdx = -1;
      for (let i = 4; i <= this.buffer.length - 4; i += 1) {
        if (
          this.buffer[i] === JUSTFLOAT_TAIL[0] &&
          this.buffer[i + 1] === JUSTFLOAT_TAIL[1] &&
          this.buffer[i + 2] === JUSTFLOAT_TAIL[2] &&
          this.buffer[i + 3] === JUSTFLOAT_TAIL[3]
        ) {
          tailIdx = i;
          break;
        }
      }
      if (tailIdx === -1) break;

      const usableFloatCount = Math.min(16, Math.floor(tailIdx / 4));
      const discardPrefix = tailIdx - usableFloatCount * 4;
      syncedBytes += discardPrefix;

      if (usableFloatCount > 0) {
        const payload = new Uint8Array(
          this.buffer.slice(discardPrefix, tailIdx),
        );
        const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        const row: SerialBinarySample[] = [];
        for (let ch = 0; ch < usableFloatCount; ch += 1) {
          const val = view.getFloat32(ch * 4, true);
          if (Number.isFinite(val)) {
            row.push({ name: `ch${ch + 1}`, value: val });
          }
        }
        if (row.length > 0) frames.push(row);
      }
      this.buffer.splice(0, tailIdx + 4);
    }

    return { frames, checksumErrors: 0, syncedBytes };
  }

  private decodeHeaderFramed(
    config: SerialBinaryDecoderConfig,
  ): SerialBinaryDecodeResult {
    const fields = parseBinaryFieldSchema(config.schemaExpr);
    if (fields.length === 0) {
      this.buffer = [];
      return { frames: [], checksumErrors: 0, syncedBytes: 0 };
    }

    const header = parseBinaryHeaderHex(config.headerHex);
    const payloadSize = fields.reduce(
      (sum, f) => sum + getBinaryFieldByteLength(f.type),
      0,
    );
    const checksumSize = getChecksumByteLength(config.checksum);
    const totalFrameLen = header.length + payloadSize + checksumSize;

    if (totalFrameLen <= 0) {
      return { frames: [], checksumErrors: 0, syncedBytes: 0 };
    }

    const frames: SerialBinarySample[][] = [];
    let checksumErrors = 0;
    let syncedBytes = 0;
    let cursor = 0;

    while (cursor + totalFrameLen <= this.buffer.length) {
      if (header.length > 0) {
        let matchedHeader = true;
        for (let h = 0; h < header.length; h += 1) {
          if (this.buffer[cursor + h] !== header[h]) {
            matchedHeader = false;
            break;
          }
        }
        if (!matchedHeader) {
          cursor += 1;
          syncedBytes += 1;
          continue;
        }
      }

      const payloadStart = cursor + header.length;
      const tailStart = payloadStart + payloadSize;
      const payload = new Uint8Array(
        this.buffer.slice(payloadStart, tailStart),
      );
      const tail = new Uint8Array(
        this.buffer.slice(tailStart, tailStart + checksumSize),
      );

      if (!verifyFrameChecksum(payload, tail, config.checksum, config.littleEndian)) {
        checksumErrors += 1;
        cursor += 1;
        syncedBytes += 1;
        continue;
      }

      const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
      let fieldOffset = 0;
      const row: SerialBinarySample[] = [];
      for (const f of fields) {
        const raw = readTypedValue(view, fieldOffset, f.type, config.littleEndian);
        fieldOffset += getBinaryFieldByteLength(f.type);
        const scaled = raw * f.scale + f.offset;
        if (Number.isFinite(scaled)) {
          row.push({ name: f.name, value: scaled });
        }
      }
      if (row.length > 0) {
        frames.push(row);
      }
      cursor += totalFrameLen;
    }

    if (cursor > 0) {
      this.buffer.splice(0, cursor);
    }

    return { frames, checksumErrors, syncedBytes };
  }
}

export interface SerialFftBin {
  freq: number;
  magnitude: number;
}

/**
 * 原生 Radix-2 FFT 幅度谱计算（去直流偏置 + Hann 窗），供串口仪表盘频谱分析使用。
 */
export function computeFftSpectrum(
  values: number[],
  sampleRateHz = 100,
): SerialFftBin[] {
  const valid = values.filter((v) => Number.isFinite(v));
  if (valid.length < 16) return [];

  // 选取不超过样本数的最大 2 的幂次（至少 16，最高 1024）
  let n = 16;
  while (n * 2 <= valid.length && n * 2 <= 1024) {
    n *= 2;
  }
  const slice = valid.slice(valid.length - n);
  let mean = 0;
  for (let i = 0; i < n; i += 1) mean += slice[i];
  mean /= n;

  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    re[i] = (slice[i] - mean) * hann;
  }

  // 位反转置换
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; (j & bit) !== 0; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
    }
  }

  // Cooley-Tukey 蝶形迭代
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angleStep = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < half; k += 1) {
        const theta = angleStep * k;
        const wr = Math.cos(theta);
        const wi = Math.sin(theta);
        const evenIdx = i + k;
        const oddIdx = evenIdx + half;
        const tRe = wr * re[oddIdx] - wi * im[oddIdx];
        const tIm = wr * im[oddIdx] + wi * re[oddIdx];
        re[oddIdx] = re[evenIdx] - tRe;
        im[oddIdx] = im[evenIdx] - tIm;
        re[evenIdx] += tRe;
        im[evenIdx] += tIm;
      }
    }
  }

  const bins: SerialFftBin[] = [];
  const nyquistBins = n >> 1;
  const safeRate = Number.isFinite(sampleRateHz) && sampleRateHz > 0 ? sampleRateHz : 100;
  // Hann 窗相干增益补偿系数 2
  const norm = 4 / n;
  for (let i = 0; i < nyquistBins; i += 1) {
    const mag = Math.hypot(re[i], im[i]) * (i === 0 ? 2 / n : norm);
    bins.push({
      freq: (i * safeRate) / n,
      magnitude: mag,
    });
  }
  return bins;
}

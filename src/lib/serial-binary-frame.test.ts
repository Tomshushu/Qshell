import { describe, expect, it } from "vitest";
import {
  SerialBinaryFrameDecoder,
  computeFftSpectrum,
  computeModbusCrc16,
  parseBinaryFieldSchema,
  type SerialBinaryDecoderConfig,
} from "./serial-binary-frame";

describe("serial binary frame parser & FFT", () => {
  it("parses compact schema expressions with scales and offsets", () => {
    const fields = parseBinaryFieldSchema("temp:i16*0.1-40, volt:u16*0.001, f32");
    expect(fields).toEqual([
      { name: "temp", type: "i16", scale: 0.1, offset: -40 },
      { name: "volt", type: "u16", scale: 0.001, offset: 0 },
      { name: "ch3", type: "f32", scale: 1, offset: 0 },
    ]);
  });

  it("decodes AA 55 CRC16-Modbus framed packets across split chunks and noisy prefixes", () => {
    const decoder = new SerialBinaryFrameDecoder();
    const cfg: SerialBinaryDecoderConfig = {
      protocol: "header",
      headerHex: "AA 55",
      littleEndian: true,
      checksum: "crc16_modbus",
      schemaExpr: "temp:i16*0.1, cur:f32",
    };

    const payload = new Uint8Array(6);
    const view = new DataView(payload.buffer);
    view.setInt16(0, 254, true); // 25.4
    view.setFloat32(2, 1.25, true);
    const crc = computeModbusCrc16(payload);

    const frame = new Uint8Array(2 + 6 + 2);
    frame[0] = 0xaa;
    frame[1] = 0x55;
    frame.set(payload, 2);
    frame[8] = crc & 0xff;
    frame[9] = (crc >> 8) & 0xff;

    // 前置噪声 + 分两片投喂
    const noisyPart1 = Uint8Array.from([0x00, 0xff, ...frame.slice(0, 5)]);
    const part2 = frame.slice(5);

    const r1 = decoder.push(noisyPart1, cfg);
    expect(r1.frames).toHaveLength(0);

    const r2 = decoder.push(part2, cfg);
    expect(r2.checksumErrors).toBe(0);
    expect(r2.frames).toHaveLength(1);
    expect(r2.frames[0][0].name).toBe("temp");
    expect(r2.frames[0][0].value).toBeCloseTo(25.4, 3);
    expect(r2.frames[0][1].name).toBe("cur");
    expect(r2.frames[0][1].value).toBeCloseTo(1.25, 4);

    // 破坏 CRC 时应计入校验错误并丢弃重同步
    const badFrame = new Uint8Array(frame);
    badFrame[9] ^= 0xff;
    const r3 = decoder.push(badFrame, cfg);
    expect(r3.frames).toHaveLength(0);
    expect(r3.checksumErrors).toBe(1);
  });

  it("decodes JustFloat little-endian frames with 00 00 80 7F tail", () => {
    const decoder = new SerialBinaryFrameDecoder();
    const cfg: SerialBinaryDecoderConfig = {
      protocol: "justfloat",
      headerHex: "",
      littleEndian: true,
      checksum: "none",
      schemaExpr: "",
    };

    const pkt = new Uint8Array(12);
    const dv = new DataView(pkt.buffer);
    dv.setFloat32(0, 3.14, true);
    dv.setFloat32(4, -9.5, true);
    pkt.set([0x00, 0x00, 0x80, 0x7f], 8);

    const res = decoder.push(pkt, cfg);
    expect(res.frames).toHaveLength(1);
    expect(res.frames[0].map((s) => s.name)).toEqual(["ch1", "ch2"]);
    expect(res.frames[0][0].value).toBeCloseTo(3.14, 2);
    expect(res.frames[0][1].value).toBeCloseTo(-9.5, 2);
  });

  it("identifies dominant frequency peak via Radix-2 FFT", () => {
    const sampleRate = 128;
    const freqHz = 24;
    const signal = Array.from({ length: 128 }, (_, i) =>
      10 + 2.5 * Math.sin((2 * Math.PI * freqHz * i) / sampleRate),
    );
    const bins = computeFftSpectrum(signal, sampleRate);
    expect(bins.length).toBe(64);
    const peak = bins.reduce((best, cur) => (cur.magnitude > best.magnitude ? cur : best));
    expect(peak.freq).toBeCloseTo(freqHz, 0);
    expect(peak.magnitude).toBeGreaterThan(2.0);
  });
});

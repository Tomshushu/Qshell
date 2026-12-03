export type SerialNewlineMode = "auto" | "crlf" | "lf" | "cr" | "raw";

export function normalizeSerialEncoding(value?: string | null): string {
  const label = value?.trim();
  if (!label || ["default", "system", "auto"].includes(label.toLowerCase())) {
    return "utf-8";
  }
  return label;
}

export function decodeBase64Bytes(value?: string): Uint8Array {
  if (!value) return new Uint8Array();
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function formatSerialHex(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let output = "";
  for (let index = 0; index < bytes.length; index += 1) {
    output += bytes[index].toString(16).toUpperCase().padStart(2, "0");
    output += (index + 1) % 16 === 0 ? "\r\n" : " ";
  }
  return output;
}

export function formatSerialHexDual(bytes: Uint8Array, baseOffset = 0): string {
  if (bytes.length === 0) return "";
  const lines: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 16) {
    const slice = bytes.subarray(offset, offset + 16);
    const addr = (baseOffset + offset).toString(16).toUpperCase().padStart(4, "0");
    const hexParts: string[] = [];
    let ascii = "";
    for (let i = 0; i < 16; i += 1) {
      if (i < slice.length) {
        const b = slice[i];
        hexParts.push(b.toString(16).toUpperCase().padStart(2, "0"));
        ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".";
      } else {
        hexParts.push("  ");
      }
      if (i === 7) hexParts.push("");
    }
    lines.push(`${addr}: ${hexParts.join(" ")}  | ${ascii}`);
  }
  return `${lines.join("\r\n")}\r\n`;
}

export function normalizeSerialNewlines(value: string, mode: SerialNewlineMode): string {
  if (mode === "raw") return value;
  const normalized = value.replace(/\r\n|\r|\n/g, "\n");
  if (mode === "lf") return normalized;
  if (mode === "cr") return normalized.replace(/\n/g, "\r");
  return normalized.replace(/\n/g, "\r\n");
}

export function parseSerialHex(value: string): Uint8Array {
  const trimmed = value.trim();
  if (!/^(?:[0-9a-fA-F]{2})(?:[\s,;:-]+[0-9a-fA-F]{2})*$/.test(trimmed)) {
    throw new Error("Invalid HEX byte sequence");
  }
  return Uint8Array.from(
    trimmed.split(/[\s,;:-]+/).map((part) => Number.parseInt(part, 16)),
  );
}

export function isWindowsPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Windows|Win32|Win64/i.test(`${navigator.userAgent} ${navigator.platform}`);
}

export function getSerialParityCode(parity?: string): "N" | "O" | "E" | "M" | "S" {
  switch (String(parity || "none").toLowerCase()) {
    case "odd":
      return "O";
    case "even":
      return "E";
    case "mark":
      return "M";
    case "space":
      return "S";
    default:
      return "N";
  }
}

export function getSerialStopBitOptions(): Array<{ value: string; label: string; disabled?: boolean }> {
  const win = isWindowsPlatform();
  return [
    { value: "1", label: "1" },
    { value: "1.5", label: win ? "1.5" : "1.5 (Win)", disabled: !win },
    { value: "2", label: "2" },
  ];
}

export function getSerialParityOptions(
  labels?: { none: string; odd: string; even: string },
): Array<{ value: string; label: string; disabled?: boolean }> {
  const win = isWindowsPlatform();
  if (!labels) {
    return [
      { value: "none", label: "None" },
      { value: "odd", label: "Odd" },
      { value: "even", label: "Even" },
      { value: "mark", label: win ? "Mark" : "Mark (Win)", disabled: !win },
      { value: "space", label: win ? "Space" : "Space (Win)", disabled: !win },
    ];
  }
  return [
    { value: "none", label: labels.none },
    { value: "odd", label: labels.odd },
    { value: "even", label: labels.even },
    { value: "mark", label: win ? "Mark" : "Mark (Win)", disabled: !win },
    { value: "space", label: win ? "Space" : "Space (Win)", disabled: !win },
  ];
}

/** 类 Modbus 半双工 Send-Ack 应答匹配：HEX 模式按连续字节序列匹配，文本模式默认字面量匹配，开启 useRegex 时按正则匹配 */
export function matchesSerialAck(
  bufferText: string,
  bufferBytes: Uint8Array,
  pattern: string,
  isHex: boolean,
  useRegex = false,
): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) return false;
  if (isHex) {
    let target: Uint8Array;
    try {
      target = parseSerialHex(trimmed);
    } catch {
      return false;
    }
    if (target.length === 0 || bufferBytes.length < target.length) return false;
    for (let i = 0; i <= bufferBytes.length - target.length; i += 1) {
      let matched = true;
      for (let j = 0; j < target.length; j += 1) {
        if (bufferBytes[i + j] !== target[j]) {
          matched = false;
          break;
        }
      }
      if (matched) return true;
    }
    return false;
  }
  if (useRegex) {
    try {
      return new RegExp(trimmed, "m").test(bufferText);
    } catch {
      return bufferText.includes(trimmed);
    }
  }
  return bufferText.includes(trimmed);
}

export interface SerialUsbTargetSpec {
  portName: string;
  deviceVid?: number;
  devicePid?: number;
  deviceSerialNumber?: string;
}

export interface SerialPortCandidate {
  portName: string;
  vid?: number | null;
  pid?: number | null;
  serialNumber?: string | null;
}

export function normalizeSerialPortKey(portName?: string | null): string {
  const trimmed = (portName ?? "").trim();
  const stripped = trimmed.replace(/^\\\\\.\\/i, "");
  return isWindowsPlatform() || /^com\d+$/i.test(stripped)
    ? stripped.toLowerCase()
    : stripped;
}

/**
 * USB 热拔插重连端口匹配（与 Rust `resolve_port_name` 安全语义严格对齐）：
 * 1) 先按规范化端口名匹配（同口原位恢复）；
 * 2) 若端口名漂移且具备唯一 USB 序列号（搭配 VID/PID），精准跟踪重映射的新 COM 口（无 SN 不跨型号盲连）。
 */
export function matchReconnectedSerialPort<T extends SerialPortCandidate>(
  ports: T[],
  target: SerialUsbTargetSpec,
): T | null {
  if (!ports || ports.length === 0) return null;
  const targetKey = normalizeSerialPortKey(target.portName);

  if (targetKey) {
    const exactPort = ports.find(
      (p) => normalizeSerialPortKey(p.portName) === targetKey,
    );
    if (exactPort) return exactPort;
  }

  if (target.deviceSerialNumber?.trim()) {
    const targetSn = target.deviceSerialNumber.trim();
    const snMatches = ports.filter((p) => {
      if ((p.serialNumber ?? "").trim() !== targetSn) return false;
      if (typeof target.deviceVid === "number" && p.vid !== target.deviceVid) return false;
      if (typeof target.devicePid === "number" && p.pid !== target.devicePid) return false;
      return true;
    });
    if (snMatches.length === 1) return snMatches[0];
  }

  return null;
}

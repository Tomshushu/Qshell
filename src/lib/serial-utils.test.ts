import { describe, expect, it } from "vitest";
import {
  decodeBase64Bytes,
  formatSerialHex,
  formatSerialHexDual,
  getSerialParityCode,
  matchReconnectedSerialPort,
  matchesSerialAck,
  normalizeSerialNewlines,
  normalizeSerialEncoding,
  parseSerialHex,
} from "./serial-utils";

describe("serial utilities", () => {
  it("normalizes every supported newline mode", () => {
    const input = "a\rb\nc\r\nd";
    expect(normalizeSerialNewlines(input, "crlf")).toBe("a\r\nb\r\nc\r\nd");
    expect(normalizeSerialNewlines(input, "auto")).toBe("a\r\nb\r\nc\r\nd");
    expect(normalizeSerialNewlines(input, "lf")).toBe("a\nb\nc\nd");
    expect(normalizeSerialNewlines(input, "cr")).toBe("a\rb\rc\rd");
    expect(normalizeSerialNewlines(input, "raw")).toBe(input);
  });

  it("maps generic terminal defaults to a real serial encoding", () => {
    expect(normalizeSerialEncoding("default")).toBe("utf-8");
    expect(normalizeSerialEncoding("SYSTEM")).toBe("utf-8");
    expect(normalizeSerialEncoding("")).toBe("utf-8");
    expect(normalizeSerialEncoding("gbk")).toBe("gbk");
  });

  it("formats actual raw bytes rather than re-encoded text", () => {
    expect(formatSerialHex(Uint8Array.from([0, 15, 16, 255]))).toBe("00 0F 10 FF ");
    expect(Array.from(decodeBase64Bytes("AP8Q"))).toEqual([0, 255, 16]);
  });

  it("formats HEX+ASCII dual column lines", () => {
    const out = formatSerialHexDual(Uint8Array.from([0xaa, 0x55, 0x41, 0x0a]));
    expect(out).toContain("0000: AA 55 41 0A");
    expect(out).toContain("| .UA.");
  });

  it("accepts complete HEX bytes and rejects ambiguous input", () => {
    expect(Array.from(parseSerialHex("AA 55:01-02"))).toEqual([170, 85, 1, 2]);
    expect(() => parseSerialHex("A 55")).toThrow();
    expect(() => parseSerialHex("GG")).toThrow();
  });

  it("maps extended Mark/Space parity codes", () => {
    expect(getSerialParityCode("none")).toBe("N");
    expect(getSerialParityCode("odd")).toBe("O");
    expect(getSerialParityCode("even")).toBe("E");
    expect(getSerialParityCode("mark")).toBe("M");
    expect(getSerialParityCode("space")).toBe("S");
  });

  it("matches half-duplex Send-Ack payloads in literal, regex, and HEX modes", () => {
    const modbusResp = Uint8Array.from([0x01, 0x03, 0x02, 0x00, 0x1a]);
    expect(matchesSerialAck("", modbusResp, "03 02", true)).toBe(true);
    expect(matchesSerialAck("", modbusResp, "01 06", true)).toBe(false);
    expect(matchesSerialAck("AT+OK\r\n$GPGGA,12", new Uint8Array(), "AT+OK", false)).toBe(true);
    expect(matchesSerialAck("AT+OK\r\n$GPGGA,12", new Uint8Array(), "$GPGGA", false)).toBe(true);
    expect(matchesSerialAck("READY\r\n", new Uint8Array(), "OK|READY", false, false)).toBe(false);
    expect(matchesSerialAck("READY\r\n", new Uint8Array(), "OK|READY", false, true)).toBe(true);
  });

  it("re-matches drifted COM ports by USB VID/PID/serialNumber before portName fallback", () => {
    const ports = [
      { portName: "COM4", vid: 0x1a86, pid: 0x7523, serialNumber: "OTHER-SN" },
      { portName: "COM9", vid: 0x10c4, pid: 0xea60, serialNumber: "CP2102-8899" },
    ];
    // 原来在 COM3，重插漂移到 COM9，通过 SN 准确找回 COM9
    const matched = matchReconnectedSerialPort(ports, {
      portName: "COM3",
      deviceVid: 0x10c4,
      devicePid: 0xea60,
      deviceSerialNumber: "CP2102-8899",
    });
    expect(matched?.portName).toBe("COM9");

    // 无 USB 信息时回退按端口名大小写不敏感匹配
    const fallback = matchReconnectedSerialPort(ports, {
      portName: "\\\\.\\com4",
    });
    expect(fallback?.portName).toBe("COM4");
  });
});

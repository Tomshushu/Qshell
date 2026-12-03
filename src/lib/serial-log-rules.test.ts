import { describe, expect, it } from "vitest";
import {
  DEFAULT_SERIAL_HIGHLIGHT_RULES,
  SerialLineFilterStream,
  highlightSerialLogText,
  type SerialLogFilterConfig,
} from "./serial-log-rules";

describe("serial log highlighting & streaming filter", () => {
  it("highlights keywords while preserving ANSI escape codes untouched", () => {
    const input = "\x1b[90m[12:00:00.001]\x1b[0m System READY but ERROR occurred";
    const out = highlightSerialLogText(input, DEFAULT_SERIAL_HIGHLIGHT_RULES, true);
    expect(out.startsWith("\x1b[90m[12:00:00.001]\x1b[0m ")).toBe(true);
    expect(out).toContain("READY\x1b[39m");
    expect(out).toContain("ERROR\x1b[39m");
  });

  it("safely filters split chunks in include and exclude modes without crashing on invalid regex", () => {
    const stream = new SerialLineFilterStream();
    const cfgInclude: SerialLogFilterConfig = {
      enabled: true,
      pattern: "ERR|FAIL",
      mode: "include",
      isRegex: true,
      caseSensitive: false,
    };

    expect(stream.pushChunk("INFO boot ok\r\n[ERR", cfgInclude)).toBe("");
    expect(stream.pushChunk("] sensor fail\r\nDEBUG idle\r\n", cfgInclude)).toBe(
      "[ERR] sensor fail\r\n",
    );

    const cfgExcludeInvalidRegex: SerialLogFilterConfig = {
      enabled: true,
      pattern: "[unclosed",
      mode: "exclude",
      isRegex: true,
      caseSensitive: false,
    };
    const all = "line1 [unclosed ok\r\nline2 normal\r\n";
    expect(stream.filterAllText(all, cfgExcludeInvalidRegex)).toBe("line2 normal\r\n");
  });
});

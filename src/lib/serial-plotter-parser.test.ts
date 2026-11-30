import { describe, expect, it } from "vitest";
import { parseSerialPlotterLine } from "./serial-plotter-parser";

describe("parseSerialPlotterLine", () => {
  it("parses CSV and space-delimited numeric rows", () => {
    expect(parseSerialPlotterLine("12.3, 45.6, -7.8")).toEqual([
      { name: "CH1", value: 12.3 },
      { name: "CH2", value: 45.6 },
      { name: "CH3", value: -7.8 },
    ]);
    expect(parseSerialPlotterLine("100 200 300")).toEqual([
      { name: "CH1", value: 100 },
      { name: "CH2", value: 200 },
      { name: "CH3", value: 300 },
    ]);
  });

  it("parses labeled key:value / key=value values with units and timestamps", () => {
    expect(
      parseSerialPlotterLine("[14:22:01.123] temp:25.4 C, volt=3.31V, rpm:-120"),
    ).toEqual([
      { name: "temp", value: 25.4 },
      { name: "volt", value: 3.31 },
      { name: "rpm", value: -120 },
    ]);
  });

  it("ignores non-numeric log lines", () => {
    expect(parseSerialPlotterLine("[INFO] System boot complete")).toEqual([]);
    expect(parseSerialPlotterLine("Ready >")).toEqual([]);
  });
});

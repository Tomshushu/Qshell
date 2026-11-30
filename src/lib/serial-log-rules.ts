import { hexToAnsi } from "@/utils/terminal-highlighter";

export interface SerialLogHighlightRule {
  id: string;
  label: string;
  pattern: string;
  color: string;
  isRegex: boolean;
  caseSensitive: boolean;
  enabled: boolean;
}

export interface SerialLogFilterConfig {
  enabled: boolean;
  pattern: string;
  mode: "include" | "exclude";
  isRegex: boolean;
  caseSensitive: boolean;
}

export const DEFAULT_SERIAL_HIGHLIGHT_RULES: SerialLogHighlightRule[] = [
  {
    id: "serial-hl-err",
    label: "ERROR",
    pattern: "\\b(?:ERR|ERROR|FATAL|PANIC|FAIL|FAILED)\\b",
    color: "#f43f5e",
    isRegex: true,
    caseSensitive: false,
    enabled: true,
  },
  {
    id: "serial-hl-warn",
    label: "WARN",
    pattern: "\\b(?:WARN|WARNING|TIMEOUT|RETRY)\\b",
    color: "#f59e0b",
    isRegex: true,
    caseSensitive: false,
    enabled: true,
  },
  {
    id: "serial-hl-ok",
    label: "OK",
    pattern: "\\b(?:OK|READY|SUCCESS|PASS|CONNECTED)\\b",
    color: "#10b981",
    isRegex: true,
    caseSensitive: false,
    enabled: true,
  },
];

const ESC = String.fromCharCode(0x1b);
const ANSI_SPLIT_RE = new RegExp(`(${ESC}\\[[0-9;?]*[a-zA-Z])`, "g");
const ANSI_STRIP_RE = new RegExp(`${ESC}\\[[0-9;?]*[a-zA-Z]`, "g");

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function stripAnsiSequences(text: string): string {
  return text.replace(ANSI_STRIP_RE, "");
}

export function compileSerialMatchRegex(
  pattern: string,
  isRegex: boolean,
  caseSensitive: boolean,
): RegExp | null {
  const trimmed = pattern.trim();
  if (!trimmed) return null;
  const source = isRegex ? trimmed : escapeRegExp(trimmed);
  const flags = caseSensitive ? "g" : "gi";
  try {
    return new RegExp(source, flags);
  } catch {
    return null;
  }
}

export function highlightSerialLogText(
  text: string,
  rules: SerialLogHighlightRule[],
  enabled: boolean,
): string {
  if (!enabled || !text || rules.length === 0) return text;
  if (text.length > 48 * 1024) return text;

  const compiled: Array<{ re: RegExp; ansi: string }> = [];
  for (const r of rules) {
    if (!r.enabled || !r.pattern.trim()) continue;
    const re = compileSerialMatchRegex(r.pattern, r.isRegex, r.caseSensitive);
    if (re) {
      compiled.push({ re, ansi: hexToAnsi(r.color) });
    }
  }
  if (compiled.length === 0) return text;

  const parts = text.split(ANSI_SPLIT_RE);
  const resetFg = `${ESC}[39m`;
  for (let i = 0; i < parts.length; i += 2) {
    let seg = parts[i];
    if (!seg) continue;
    for (const item of compiled) {
      item.re.lastIndex = 0;
      seg = seg.replace(item.re, `${item.ansi}$&${resetFg}`);
    }
    parts[i] = seg;
  }
  return parts.join("");
}

export function matchesSerialLogFilter(
  line: string,
  config: SerialLogFilterConfig,
): boolean {
  if (!config.enabled || !config.pattern.trim()) return true;
  const plain = stripAnsiSequences(line);
  const re = compileSerialMatchRegex(
    config.pattern,
    config.isRegex,
    config.caseSensitive,
  );
  let hit: boolean;
  if (re) {
    re.lastIndex = 0;
    hit = re.test(plain);
  } else {
    hit = config.caseSensitive
      ? plain.includes(config.pattern.trim())
      : plain.toLowerCase().includes(config.pattern.trim().toLowerCase());
  }
  return config.mode === "include" ? hit : !hit;
}

const MAX_FILTER_REMAINDER_CHARS = 8192;

export class SerialLineFilterStream {
  private remainder = "";

  public reset() {
    this.remainder = "";
  }

  public pushChunk(chunk: string, config: SerialLogFilterConfig): string {
    if (!config.enabled || !config.pattern.trim()) {
      const combined = this.remainder + chunk;
      this.remainder = "";
      return combined;
    }
    const combined = this.remainder + chunk;
    const lines = combined.split(/\r\n|\n/);
    this.remainder = lines.pop() ?? "";
    if (this.remainder.length > MAX_FILTER_REMAINDER_CHARS) {
      this.remainder = this.remainder.slice(-MAX_FILTER_REMAINDER_CHARS);
    }
    if (lines.length === 0) return "";
    const kept: string[] = [];
    for (const line of lines) {
      if (matchesSerialLogFilter(line, config)) {
        kept.push(`${line}\r\n`);
      }
    }
    return kept.join("");
  }

  public filterAllText(fullText: string, config: SerialLogFilterConfig): string {
    if (!fullText) return "";
    if (!config.enabled || !config.pattern.trim()) return fullText;
    const lines = fullText.split(/\r\n|\n/);
    const kept: string[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line && i === lines.length - 1) continue;
      if (matchesSerialLogFilter(line, config)) {
        kept.push(`${line}\r\n`);
      }
    }
    return kept.join("");
  }
}

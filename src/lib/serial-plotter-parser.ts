export interface PlotterSample {
  name: string;
  value: number;
}

const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]/g;
const LEADING_TS_RE = /^(?:\[\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?\]\s*)+/;
const LABELED_PAIR_RE = /([A-Za-z_][A-Za-z0-9_.-]*)\s*[:=]\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
const PURE_NUM_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

/**
 * 解析串口单行文本中的多通道数值（支持 Key:Value / Key=Value 带单位输出与纯数字 CSV/空格分隔）。
 */
export function parseSerialPlotterLine(rawLine: string): PlotterSample[] {
  const cleaned = rawLine
    .replace(ANSI_RE, "")
    .trim()
    .replace(LEADING_TS_RE, "")
    .trim();
  if (!cleaned) return [];

  // 1. 优先识别带标签的键值格式（如 temp:25.4 C, volt=3.31V, pitch=-1.2）
  const labeled: PlotterSample[] = [];
  LABELED_PAIR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LABELED_PAIR_RE.exec(cleaned)) !== null) {
    const num = Number(match[2]);
    if (Number.isFinite(num)) {
      labeled.push({ name: match[1], value: num });
    }
  }
  if (labeled.length > 0) {
    return labeled;
  }

  // 2. 纯数字分隔行（兼容 Arduino Serial Plotter / FireWater CSV）
  const tokens = cleaned
    .split(/[\s,;|\t]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return [];

  const csv: PlotterSample[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (!PURE_NUM_RE.test(tokens[i])) {
      return [];
    }
    const num = Number(tokens[i]);
    if (!Number.isFinite(num)) {
      return [];
    }
    csv.push({ name: `CH${i + 1}`, value: num });
  }
  return csv;
}

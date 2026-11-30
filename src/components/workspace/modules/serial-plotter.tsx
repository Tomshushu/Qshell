import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Activity, BarChart3, Download, Gauge, Pause, Play, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n";
import { parseSerialPlotterLine } from "@/lib/serial-plotter-parser";
import {
  SerialBinaryFrameDecoder,
  computeFftSpectrum,
  type SerialBinaryChecksum,
  type SerialBinaryDecoderConfig,
  type SerialBinaryFrameProtocol,
} from "@/lib/serial-binary-frame";

const CHANNEL_COLORS = [
  "#10b981", // emerald
  "#38bdf8", // sky
  "#f59e0b", // amber
  "#f43f5e", // rose
  "#a855f7", // purple
  "#ec4899", // pink
  "#14b8a6", // teal
  "#eab308", // yellow
];

const MAX_PLOTTER_CHANNELS = 16;
const MAX_LINE_REMAINDER_CHARS = 4096;
const MAX_STORED_POINTS = 5000;
const PLOTTER_WINDOW_OPTIONS = [200, 600, 2000, 5000] as const;

export interface SerialPlotterHandle {
  pushTextChunk: (text: string) => void;
  pushRawBytes: (bytes: Uint8Array) => void;
  clear: () => void;
}

interface SerialPlotterChannelInfo {
  name: string;
  color: string;
  latest: number | null;
  min: number | null;
  max: number | null;
  avg: number | null;
  hidden: boolean;
}

const DEFAULT_BINARY_CONFIG: SerialBinaryDecoderConfig = {
  protocol: "header",
  headerHex: "AA 55",
  littleEndian: true,
  checksum: "crc16_modbus",
  schemaExpr: "ch1:i16*0.1, ch2:f32",
};

interface SerialPlotterProps {
  open: boolean;
  onClose: () => void;
  maxPoints?: number;
}

export const SerialPlotter = React.forwardRef<SerialPlotterHandle, SerialPlotterProps>(
  function SerialPlotter({ open, onClose, maxPoints = 600 }, ref) {
    const { t, language } = useTranslation();
    const tr = useCallback((zh: string, en: string) => (language.startsWith("zh") ? zh : en), [language]);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const lineRemainderRef = useRef("");
    const remainderTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const channelsRef = useRef<Map<string, Array<number | null>>>(new Map());
    const channelOrderRef = useRef<string[]>([]);
    const sampleCountRef = useRef(0);
    const hiddenChannelsRef = useRef<Set<string>>(new Set());
    const pausedRef = useRef(false);
    const rafIdRef = useRef<number | null>(null);
    const lastLegendSyncRef = useRef(0);
    const prevChannelCountRef = useRef(0);
    const windowPointsRef = useRef(Math.min(MAX_STORED_POINTS, Math.max(50, maxPoints)));
    const yAxisLockRef = useRef<{ auto: boolean; min: number; max: number }>({
      auto: true,
      min: 0,
      max: 5,
    });
    const hoverXRef = useRef<number | null>(null);

    const [paused, setPaused] = useState(false);
    const [windowPoints, setWindowPoints] = useState(() =>
      Math.min(MAX_STORED_POINTS, Math.max(50, maxPoints)),
    );
    const [yAuto, setYAuto] = useState(true);
    const [yMinInput, setYMinInput] = useState("0");
    const [yMaxInput, setYMaxInput] = useState("5");
    const [viewMode, setViewMode] = useState<"wave" | "dashboard" | "fft">("wave");
    const viewModeRef = useRef<"wave" | "dashboard" | "fft">("wave");
    const [parserMode, setParserMode] = useState<"text" | "binary">("text");
    const parserModeRef = useRef<"text" | "binary">("text");
    const [binaryConfig, setBinaryConfig] = useState<SerialBinaryDecoderConfig>(() => {
      try {
        const raw = localStorage.getItem("qshell_serial_binary_frame_cfg");
        if (raw) {
          return { ...DEFAULT_BINARY_CONFIG, ...JSON.parse(raw) };
        }
      } catch {
        /* ignore */
      }
      return DEFAULT_BINARY_CONFIG;
    });
    const binaryConfigRef = useRef(binaryConfig);
    const binaryDecoderRef = useRef(new SerialBinaryFrameDecoder());
    const binaryStatsRef = useRef({ frames: 0, errors: 0 });
    const [binaryStats, setBinaryStats] = useState({ frames: 0, errors: 0 });
    const [fftChannel, setFftChannel] = useState("");
    const fftChannelRef = useRef("");
    const [fftSampleRateHz, setFftSampleRateHz] = useState(100);
    const fftSampleRateRef = useRef(100);
    const fftPeakLastSyncRef = useRef(0);
    const [fftPeakHz, setFftPeakHz] = useState<number | null>(null);
    const [channels, setChannels] = useState<SerialPlotterChannelInfo[]>([]);

    const updateBinaryConfig = useCallback((patch: Partial<SerialBinaryDecoderConfig>) => {
      setBinaryConfig((prev) => {
        const next = { ...prev, ...patch };
        binaryConfigRef.current = next;
        try {
          localStorage.setItem("qshell_serial_binary_frame_cfg", JSON.stringify(next));
        } catch {
          /* ignore */
        }
        return next;
      });
    }, []);

    const syncLegend = useCallback((force = false) => {
      const now = performance.now();
      const order = channelOrderRef.current;
      if (!force && order.length === prevChannelCountRef.current && now - lastLegendSyncRef.current < 120) {
        return;
      }
      lastLegendSyncRef.current = now;
      prevChannelCountRef.current = order.length;
      if (parserModeRef.current === "binary") {
        setBinaryStats({ ...binaryStatsRef.current });
      }
      setChannels(
        order.map((name, idx) => {
          const arr = channelsRef.current.get(name) || [];
          let latest: number | null = null;
          let min = Number.POSITIVE_INFINITY;
          let max = Number.NEGATIVE_INFINITY;
          let sum = 0;
          let cnt = 0;
          for (let i = 0; i < arr.length; i += 1) {
            const v = arr[i];
            if (typeof v === "number" && Number.isFinite(v)) {
              latest = v;
              if (v < min) min = v;
              if (v > max) max = v;
              sum += v;
              cnt += 1;
            }
          }
          return {
            name,
            color: CHANNEL_COLORS[idx % CHANNEL_COLORS.length],
            latest,
            min: cnt > 0 ? min : null,
            max: cnt > 0 ? max : null,
            avg: cnt > 0 ? sum / cnt : null,
            hidden: hiddenChannelsRef.current.has(name),
          };
        }),
      );
      if (order.length > 0 && (!fftChannelRef.current || !order.includes(fftChannelRef.current))) {
        fftChannelRef.current = order[0];
        setFftChannel(order[0]);
      }
    }, []);

    const drawCanvas = useCallback(() => {
      rafIdRef.current = null;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.floor(rect.width * dpr);
      const targetH = Math.floor(rect.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      const w = rect.width;
      const h = rect.height;
      ctx.clearRect(0, 0, w, h);

      const padL = 44;
      const padR = 10;
      const padT = 10;
      const padB = 14;
      const plotW = Math.max(10, w - padL - padR);
      const plotH = Math.max(10, h - padT - padB);

      const order = channelOrderRef.current;
      const totalSamples = sampleCountRef.current;

      if (viewModeRef.current === "fft") {
        const targetCh = fftChannelRef.current || order[0];
        const rawArr = targetCh ? channelsRef.current.get(targetCh) ?? [] : [];
        const numericVals = rawArr.filter((v): v is number => typeof v === "number");
        const bins = computeFftSpectrum(numericVals, fftSampleRateRef.current);
        if (bins.length === 0) {
          setFftPeakHz(null);
          ctx.fillStyle = "rgba(148, 163, 184, 0.7)";
          ctx.font = "11px ui-monospace, monospace";
          ctx.textAlign = "center";
          ctx.fillText(tr("至少需要 16 个采样点计算 FFT 频谱...", "Waiting for at least 16 samples for FFT..."), w / 2, h / 2 + 4);
          ctx.restore();
          return;
        }
        let maxMag = 1e-6;
        let peakBin = bins[0];
        for (const b of bins) {
          if (b.magnitude > maxMag) {
            maxMag = b.magnitude;
            peakBin = b;
          }
        }
        const nowMs = performance.now();
        if (nowMs - fftPeakLastSyncRef.current >= 150) {
          fftPeakLastSyncRef.current = nowMs;
          setFftPeakHz((prev) =>
            prev !== null && Math.abs(prev - peakBin.freq) < 0.05 ? prev : peakBin.freq,
          );
        }
        const yMaxFft = maxMag * 1.15;
        ctx.strokeStyle = "rgba(148, 163, 184, 0.18)";
        ctx.lineWidth = 1;
        ctx.fillStyle = "rgba(148, 163, 184, 0.85)";
        ctx.font = "10px ui-monospace, monospace";
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        for (let r = 0; r <= 4; r += 1) {
          const frac = r / 4;
          const y = padT + frac * plotH;
          ctx.beginPath();
          ctx.moveTo(padL, y);
          ctx.lineTo(padL + plotW, y);
          ctx.stroke();
          const val = yMaxFft * (1 - frac);
          ctx.fillText(val >= 10 ? val.toFixed(1) : val.toFixed(2), padL - 6, y);
        }
        const barW = Math.max(1.5, plotW / Math.max(1, bins.length));
        const chColor = CHANNEL_COLORS[Math.max(0, order.indexOf(targetCh)) % CHANNEL_COLORS.length];
        ctx.fillStyle = chColor;
        for (let i = 0; i < bins.length; i += 1) {
          const bh = Math.min(plotH, (bins[i].magnitude / yMaxFft) * plotH);
          const bx = padL + (i / Math.max(1, bins.length)) * plotW;
          ctx.fillRect(bx, padT + plotH - bh, Math.max(1, barW - 0.5), bh);
        }
        ctx.textAlign = "left";
        ctx.fillStyle = "rgba(148, 163, 184, 0.9)";
        ctx.fillText(`0 Hz`, padL, h - 5);
        ctx.textAlign = "right";
        ctx.fillText(`${(fftSampleRateRef.current / 2).toFixed(0)} Hz (Nyquist)`, padL + plotW, h - 5);
        ctx.restore();
        return;
      }

      const visibleCount = Math.max(10, windowPointsRef.current);
      const startIdx = Math.max(0, totalSamples - visibleCount);
      const shownCount = Math.max(0, totalSamples - startIdx);

      const lockCfg = yAxisLockRef.current;
      const useLockedRange =
        !lockCfg.auto &&
        Number.isFinite(lockCfg.min) &&
        Number.isFinite(lockCfg.max) &&
        lockCfg.max > lockCfg.min;

      let yMin = useLockedRange ? lockCfg.min : Number.POSITIVE_INFINITY;
      let yMax = useLockedRange ? lockCfg.max : Number.NEGATIVE_INFINITY;

      if (!useLockedRange) {
        for (const name of order) {
          if (hiddenChannelsRef.current.has(name)) continue;
          const pts = channelsRef.current.get(name);
          if (!pts) continue;
          for (let i = startIdx; i < pts.length; i += 1) {
            const v = pts[i];
            if (typeof v !== "number") continue;
            if (v < yMin) yMin = v;
            if (v > yMax) yMax = v;
          }
        }
      }

      if (totalSamples === 0 || (!useLockedRange && (!Number.isFinite(yMin) || !Number.isFinite(yMax)))) {
        ctx.fillStyle = "rgba(148, 163, 184, 0.7)";
        ctx.font = "11px ui-monospace, monospace";
        ctx.textAlign = "center";
        ctx.fillText(t("serial_plotter_waiting"), w / 2, h / 2 + 4);
        ctx.restore();
        return;
      }

      if (!useLockedRange) {
        if (Math.abs(yMax - yMin) < 1e-9) {
          yMin -= 1;
          yMax += 1;
        } else {
          const margin = (yMax - yMin) * 0.1;
          yMin -= margin;
          yMax += margin;
        }
      }

      ctx.strokeStyle = "rgba(148, 163, 184, 0.18)";
      ctx.lineWidth = 1;
      ctx.fillStyle = "rgba(148, 163, 184, 0.85)";
      ctx.font = "10px ui-monospace, monospace";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";

      const gridRows = 4;
      for (let r = 0; r <= gridRows; r += 1) {
        const frac = r / gridRows;
        const y = padT + frac * plotH;
        const val = yMax - frac * (yMax - yMin);
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.stroke();
        const label = Math.abs(val) >= 1000 ? val.toFixed(0) : Math.abs(val) >= 10 ? val.toFixed(1) : val.toFixed(2);
        ctx.fillText(label, padL - 6, y);
      }

      const denom = Math.max(1, visibleCount - 1);
      const xOffset = visibleCount - shownCount;
      ctx.save();
      ctx.beginPath();
      ctx.rect(padL, padT, plotW, plotH);
      ctx.clip();

      order.forEach((name, idx) => {
        if (hiddenChannelsRef.current.has(name)) return;
        const pts = channelsRef.current.get(name);
        if (!pts || pts.length === 0) return;
        const color = CHANNEL_COLORS[idx % CHANNEL_COLORS.length];
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        let drawing = false;
        for (let i = startIdx; i < pts.length; i += 1) {
          const val = pts[i];
          if (typeof val !== "number") {
            drawing = false;
            continue;
          }
          const j = i - startIdx;
          const x = padL + ((xOffset + j) / denom) * plotW;
          const yNorm = (val - yMin) / (yMax - yMin);
          const y = padT + (1 - yNorm) * plotH;
          if (!drawing) {
            ctx.moveTo(x, y);
            drawing = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
      });

      ctx.restore();

      // 悬停十字准星与多通道实时采样值读数悬浮框
      const hoverX = hoverXRef.current;
      if (hoverX !== null && shownCount > 0 && hoverX >= padL && hoverX <= padL + plotW) {
        const jHover = Math.round(((hoverX - padL) / plotW) * denom - xOffset);
        if (jHover >= 0 && jHover < shownCount) {
          const sampleIdx = startIdx + jHover;
          const snapX = padL + ((xOffset + jHover) / denom) * plotW;

          ctx.save();
          ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(snapX, padT);
          ctx.lineTo(snapX, padT + plotH);
          ctx.stroke();
          ctx.setLineDash([]);

          const rows: Array<{ name: string; color: string; val: number }> = [];
          order.forEach((name, idx) => {
            if (hiddenChannelsRef.current.has(name)) return;
            const val = channelsRef.current.get(name)?.[sampleIdx];
            if (typeof val !== "number") return;
            const color = CHANNEL_COLORS[idx % CHANNEL_COLORS.length];
            rows.push({ name, color, val });
            const yNorm = (val - yMin) / (yMax - yMin);
            const y = Math.min(padT + plotH, Math.max(padT, padT + (1 - yNorm) * plotH));
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(snapX, y, 3, 0, Math.PI * 2);
            ctx.fill();
          });

          if (rows.length > 0) {
            const shownRows = rows.slice(0, 6);
            const lines = shownRows.map((r) => {
              const formatted = Number.isInteger(r.val)
                ? String(r.val)
                : Math.abs(r.val) >= 100
                ? r.val.toFixed(1)
                : r.val.toFixed(3);
              return `${r.name}: ${formatted}`;
            });
            ctx.font = "10px ui-monospace, monospace";
            const header = `#${sampleIdx + 1}`;
            let boxW = ctx.measureText(header).width;
            for (const ln of lines) {
              boxW = Math.max(boxW, ctx.measureText(ln).width + 12);
            }
            boxW += 14;
            const lineH = 13;
            const boxH = 10 + (1 + lines.length) * lineH;
            const boxX =
              snapX > padL + plotW * 0.55
                ? Math.max(padL + 4, snapX - boxW - 8)
                : Math.min(padL + plotW - boxW - 4, snapX + 8);
            const boxY = padT + 4;

            ctx.fillStyle = "rgba(15, 23, 42, 0.86)";
            ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(boxX, boxY, boxW, boxH, 4);
            ctx.fill();
            ctx.stroke();

            ctx.textAlign = "left";
            ctx.textBaseline = "top";
            ctx.fillStyle = "rgba(148, 163, 184, 0.9)";
            ctx.fillText(header, boxX + 7, boxY + 5);
            shownRows.forEach((r, idx) => {
              const ry = boxY + 5 + (idx + 1) * lineH;
              ctx.fillStyle = r.color;
              ctx.fillRect(boxX + 7, ry + 3, 5, 5);
              ctx.fillStyle = "rgba(241, 245, 249, 0.95)";
              ctx.fillText(lines[idx], boxX + 16, ry);
            });
          }
          ctx.restore();
        }
      }

      ctx.restore();
    }, [tr, t]);

    const scheduleDraw = useCallback(
      (forceLegend = false) => {
        if (forceLegend) syncLegend(true);
        if (rafIdRef.current !== null) return;
        rafIdRef.current = requestAnimationFrame(() => {
          drawCanvas();
          syncLegend(false);
        });
      },
      [drawCanvas, syncLegend],
    );

    const pushSamples = useCallback((samples: Array<{ name: string; value: number }>): boolean => {
      if (samples.length === 0) return false;

      const prevSamples = sampleCountRef.current;
      const nextCount = Math.min(MAX_STORED_POINTS, prevSamples + 1);
      const valueMap = new Map<string, number>();
      for (const s of samples) {
        if (!channelsRef.current.has(s.name)) {
          if (channelOrderRef.current.length >= MAX_PLOTTER_CHANNELS) continue;
          channelsRef.current.set(s.name, new Array<number | null>(prevSamples).fill(null));
          channelOrderRef.current.push(s.name);
        }
        valueMap.set(s.name, s.value);
      }

      for (const name of channelOrderRef.current) {
        const arr = channelsRef.current.get(name)!;
        arr.push(valueMap.get(name) ?? null);
        if (arr.length > MAX_STORED_POINTS) {
          arr.splice(0, arr.length - MAX_STORED_POINTS);
        }
      }
      sampleCountRef.current = nextCount;
      return true;
    }, []);

    const commitLine = useCallback(
      (line: string): boolean => {
        const samples = parseSerialPlotterLine(line);
        return pushSamples(samples);
      },
      [pushSamples],
    );

    const clearAll = useCallback(() => {
      lineRemainderRef.current = "";
      if (remainderTimerRef.current) {
        clearTimeout(remainderTimerRef.current);
        remainderTimerRef.current = null;
      }
      binaryDecoderRef.current.reset();
      binaryStatsRef.current = { frames: 0, errors: 0 };
      setBinaryStats({ frames: 0, errors: 0 });
      setFftPeakHz(null);
      channelsRef.current.clear();
      channelOrderRef.current = [];
      sampleCountRef.current = 0;
      hiddenChannelsRef.current.clear();
      setChannels([]);
      scheduleDraw(true);
    }, [scheduleDraw]);

    useImperativeHandle(
      ref,
      () => ({
        pushTextChunk(text: string) {
          if (!open || pausedRef.current || parserModeRef.current !== "text" || !text) return;
          if (remainderTimerRef.current) {
            clearTimeout(remainderTimerRef.current);
            remainderTimerRef.current = null;
          }
          let combined = lineRemainderRef.current + text;
          if (combined.length > MAX_LINE_REMAINDER_CHARS * 4) {
            combined = combined.slice(-MAX_LINE_REMAINDER_CHARS * 2);
          }
          const lines = combined.split(/\r\n|\r|\n/);
          let remainder = lines.pop() ?? "";
          if (remainder.length > MAX_LINE_REMAINDER_CHARS) {
            remainder = remainder.slice(-MAX_LINE_REMAINDER_CHARS);
          }
          lineRemainderRef.current = remainder;

          let added = false;
          for (const line of lines) {
            if (commitLine(line)) added = true;
          }
          if (added) {
            scheduleDraw();
          }

          if (remainder.trim()) {
            remainderTimerRef.current = setTimeout(() => {
              remainderTimerRef.current = null;
              if (
                !pausedRef.current &&
                parserModeRef.current === "text" &&
                lineRemainderRef.current.trim()
              ) {
                const flushed = lineRemainderRef.current;
                lineRemainderRef.current = "";
                if (commitLine(flushed)) scheduleDraw();
              }
            }, 180);
          }
        },
        pushRawBytes(bytes: Uint8Array) {
          if (!open || pausedRef.current || parserModeRef.current !== "binary" || bytes.length === 0) {
            return;
          }
          const res = binaryDecoderRef.current.push(bytes, binaryConfigRef.current);
          if (res.checksumErrors > 0) {
            binaryStatsRef.current.errors += res.checksumErrors;
          }
          if (res.frames.length > 0) {
            binaryStatsRef.current.frames += res.frames.length;
            for (const frameSamples of res.frames) {
              pushSamples(frameSamples);
            }
            scheduleDraw();
          } else if (res.checksumErrors > 0) {
            setBinaryStats({ ...binaryStatsRef.current });
          }
        },
        clear: clearAll,
      }),
      [open, commitLine, pushSamples, scheduleDraw, clearAll],
    );

    useEffect(() => {
      if (!open) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const observer = new ResizeObserver(() => scheduleDraw());
      observer.observe(canvas);
      scheduleDraw(true);
      return () => {
        observer.disconnect();
        if (rafIdRef.current !== null) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
        if (remainderTimerRef.current) {
          clearTimeout(remainderTimerRef.current);
          remainderTimerRef.current = null;
        }
      };
    }, [open, scheduleDraw]);

    const exportCsv = () => {
      const order = channelOrderRef.current;
      const total = sampleCountRef.current;
      if (order.length === 0 || total === 0) return;
      const escapeCsv = (val: string) =>
        /[",\r\n]/.test(val) ? `"${val.replace(/"/g, '""')}"` : val;
      const rows: string[] = [order.map(escapeCsv).join(",")];
      for (let i = 0; i < total; i += 1) {
        rows.push(
          order
            .map((name) => {
              const v = channelsRef.current.get(name)?.[i];
              return typeof v === "number" ? String(v) : "";
            })
            .join(","),
        );
      }
      const blob = new Blob([rows.join("\n")], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `serial-waveform-${Date.now()}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    };

    if (!open) return null;

    return (
      <div className="shrink-0 border-b border-border/70 bg-card/90 px-3 py-2 select-none">
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span className="flex items-center gap-1 text-[11px] font-semibold text-foreground shrink-0">
              <Activity className="h-3.5 w-3.5 text-emerald-500" />
              {t("serial_plotter_title")}
            </span>
            {channels.map((ch) => (
              <button
                key={ch.name}
                type="button"
                onClick={() => {
                  if (hiddenChannelsRef.current.has(ch.name)) {
                    hiddenChannelsRef.current.delete(ch.name);
                  } else {
                    hiddenChannelsRef.current.add(ch.name);
                  }
                  scheduleDraw(true);
                }}
                className={cn(
                  "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] transition-opacity",
                  ch.hidden
                    ? "border-border/50 bg-muted/30 text-muted-foreground opacity-50 line-through"
                    : "border-border/70 bg-background/70 text-foreground",
                )}
              >
                <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: ch.color }} />
                <span>{ch.name}</span>
                {typeof ch.latest === "number" && (
                  <span className="text-muted-foreground">{Number.isInteger(ch.latest) ? ch.latest : ch.latest.toFixed(2)}</span>
                )}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1 shrink-0">
            {/* 视图切换：波形 / 仪表盘 / FFT */}
            <div className="flex h-6 items-center rounded border border-border/60 bg-muted/40 p-0.5 text-[10px]">
              <button
                type="button"
                onClick={() => {
                  viewModeRef.current = "wave";
                  setViewMode("wave");
                  scheduleDraw();
                }}
                className={cn(
                  "flex h-5 items-center gap-1 rounded px-1.5 cursor-pointer",
                  viewMode === "wave" ? "bg-background font-semibold text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
                title={tr("波形视图", "Waveform")}
              >
                <Activity className="h-3 w-3" />
                <span className="hidden sm:inline">{tr("波形", "Wave")}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  viewModeRef.current = "dashboard";
                  setViewMode("dashboard");
                  syncLegend(true);
                }}
                className={cn(
                  "flex h-5 items-center gap-1 rounded px-1.5 cursor-pointer",
                  viewMode === "dashboard" ? "bg-background font-semibold text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
                title={tr("仪表盘数值卡", "KPI Dashboard")}
              >
                <Gauge className="h-3 w-3" />
                <span className="hidden sm:inline">{tr("仪表", "Gauge")}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  viewModeRef.current = "fft";
                  setViewMode("fft");
                  scheduleDraw();
                }}
                className={cn(
                  "flex h-5 items-center gap-1 rounded px-1.5 cursor-pointer",
                  viewMode === "fft" ? "bg-background font-semibold text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
                title={tr("FFT 频谱分析", "FFT Spectrum")}
              >
                <BarChart3 className="h-3 w-3" />
                <span>FFT</span>
              </button>
            </div>

            {/* 解析模式切换：文本数值 vs 二进制结构体帧 */}
            <div className="flex h-6 items-center rounded border border-border/60 bg-muted/40 p-0.5 text-[10px]">
              <button
                type="button"
                onClick={() => {
                  parserModeRef.current = "text";
                  setParserMode("text");
                  binaryDecoderRef.current.reset();
                }}
                className={cn(
                  "h-5 rounded px-1.5 cursor-pointer",
                  parserMode === "text" ? "bg-background font-semibold text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {tr("文本", "Text")}
              </button>
              <button
                type="button"
                onClick={() => {
                  parserModeRef.current = "binary";
                  setParserMode("binary");
                  binaryDecoderRef.current.reset();
                }}
                className={cn(
                  "h-5 rounded px-1.5 cursor-pointer",
                  parserMode === "binary" ? "bg-background font-semibold text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {tr("二进制帧", "Binary")}
              </button>
            </div>

            {viewMode === "wave" && (
              <>
                {/* 采样窗口点数选择 */}
                <select
                  value={windowPoints}
                  onChange={(e) => {
                    const next = Number(e.target.value) || 600;
                    windowPointsRef.current = next;
                    setWindowPoints(next);
                    scheduleDraw();
                  }}
                  className="h-6 rounded border border-border/60 bg-background px-1.5 font-mono text-[10px] text-foreground outline-none"
                  title="Window samples"
                >
                  {PLOTTER_WINDOW_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt} pts
                    </option>
                  ))}
                </select>

                {/* Y 轴自动/手动范围锁定 */}
                <button
                  type="button"
                  onClick={() => {
                    const nextAuto = !yAuto;
                    const parsedMin = Number.parseFloat(yMinInput);
                    const parsedMax = Number.parseFloat(yMaxInput);
                    yAxisLockRef.current = {
                      auto: nextAuto,
                      min: Number.isFinite(parsedMin) ? parsedMin : 0,
                      max: Number.isFinite(parsedMax) ? parsedMax : 5,
                    };
                    setYAuto(nextAuto);
                    scheduleDraw();
                  }}
                  className={cn(
                    "flex h-6 items-center rounded border px-1.5 font-mono text-[10px] transition-colors",
                    yAuto
                      ? "border-border/60 bg-background text-muted-foreground hover:bg-muted"
                      : "border-sky-500/40 bg-sky-500/15 text-sky-600 dark:text-sky-300",
                  )}
                  title="Y-Axis Auto / Manual Lock"
                >
                  {yAuto ? "Y:Auto" : "Y:Lock"}
                </button>

                {!yAuto && (
                  <div className="flex items-center gap-1 font-mono text-[10px]">
                    <input
                      type="number"
                      step="any"
                      value={yMinInput}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setYMinInput(raw);
                        const val = Number.parseFloat(raw);
                        if (Number.isFinite(val)) {
                          yAxisLockRef.current.min = val;
                          scheduleDraw();
                        }
                      }}
                      className="h-6 w-12 rounded border border-border/60 bg-background px-1 text-center text-[10px] outline-none"
                      title="Y Min"
                      aria-label="Y Min"
                    />
                    <span className="text-muted-foreground">~</span>
                    <input
                      type="number"
                      step="any"
                      value={yMaxInput}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setYMaxInput(raw);
                        const val = Number.parseFloat(raw);
                        if (Number.isFinite(val)) {
                          yAxisLockRef.current.max = val;
                          scheduleDraw();
                        }
                      }}
                      className="h-6 w-12 rounded border border-border/60 bg-background px-1 text-center text-[10px] outline-none"
                      title="Y Max"
                      aria-label="Y Max"
                    />
                  </div>
                )}
              </>
            )}

            {viewMode === "fft" && (
              <div className="flex items-center gap-1 font-mono text-[10px]">
                <select
                  value={fftChannel}
                  onChange={(e) => {
                    fftChannelRef.current = e.target.value;
                    setFftChannel(e.target.value);
                    scheduleDraw();
                  }}
                  className="h-6 rounded border border-border/60 bg-background px-1.5 text-[10px] outline-none"
                  title="FFT Channel"
                >
                  {channels.map((ch) => (
                    <option key={ch.name} value={ch.name}>
                      {ch.name}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={1}
                  max={100000}
                  value={fftSampleRateHz}
                  onChange={(e) => {
                    const hz = Math.max(1, Number(e.target.value) || 100);
                    fftSampleRateRef.current = hz;
                    setFftSampleRateHz(hz);
                    scheduleDraw();
                  }}
                  className="h-6 w-14 rounded border border-border/60 bg-background px-1 text-center text-[10px] outline-none"
                  title={tr("采样率 (Hz)", "Sample Rate (Hz)")}
                />
                <span className="text-muted-foreground">Hz</span>
                {fftPeakHz !== null && (
                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-600 dark:text-emerald-400">
                    Peak {fftPeakHz.toFixed(1)}Hz
                  </span>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                const next = !paused;
                pausedRef.current = next;
                setPaused(next);
              }}
              className={cn(
                "flex h-6 items-center gap-1 rounded border px-2 text-[10.5px]",
                paused
                  ? "border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-300"
                  : "border-border/60 bg-background text-muted-foreground hover:bg-muted",
              )}
              title={paused ? t("serial_resume_display") : t("serial_pause_display")}
            >
              {paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
            </button>
            <button
              type="button"
              onClick={exportCsv}
              disabled={channels.length === 0}
              className="flex h-6 items-center gap-1 rounded border border-border/60 bg-background px-2 text-[10.5px] text-muted-foreground hover:bg-muted disabled:opacity-40"
              title="CSV"
            >
              <Download className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={clearAll}
              className="flex h-6 items-center gap-1 rounded border border-border/60 bg-background px-2 text-[10.5px] text-muted-foreground hover:bg-muted"
              title={t("serial_clear_buffers")}
            >
              <Trash2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex h-6 w-6 items-center justify-center rounded border border-border/60 bg-background text-muted-foreground hover:bg-muted"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </div>

        {/* 二进制结构体帧解析配置条 */}
        {parserMode === "binary" && (
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5 rounded-md border border-border/60 bg-muted/35 px-2 py-1 font-mono text-[10px]">
            <select
              value={binaryConfig.protocol}
              onChange={(e) => {
                binaryDecoderRef.current.reset();
                updateBinaryConfig({ protocol: e.target.value as SerialBinaryFrameProtocol });
              }}
              className="h-6 rounded border border-border/60 bg-background px-1.5 outline-none"
            >
              <option value="header">{tr("自定义帧头", "Header Frame")}</option>
              <option value="justfloat">JustFloat (00 00 80 7F)</option>
            </select>
            {binaryConfig.protocol === "header" && (
              <>
                <span className="text-muted-foreground">{tr("帧头", "Hdr")}:</span>
                <input
                  type="text"
                  value={binaryConfig.headerHex}
                  onChange={(e) => updateBinaryConfig({ headerHex: e.target.value })}
                  placeholder="AA 55"
                  className="h-6 w-16 rounded border border-border/60 bg-background px-1.5 outline-none"
                />
                <button
                  type="button"
                  onClick={() => updateBinaryConfig({ littleEndian: !binaryConfig.littleEndian })}
                  className="h-6 rounded border border-border/60 bg-background px-1.5 hover:bg-muted cursor-pointer"
                  title={tr("切换大端/小端", "Toggle Endianness")}
                >
                  {binaryConfig.littleEndian ? "LE" : "BE"}
                </button>
                <select
                  value={binaryConfig.checksum}
                  onChange={(e) =>
                    updateBinaryConfig({ checksum: e.target.value as SerialBinaryChecksum })
                  }
                  className="h-6 rounded border border-border/60 bg-background px-1.5 outline-none"
                  title={tr("帧校验", "Checksum")}
                >
                  <option value="none">NoChk</option>
                  <option value="sum8">Sum8</option>
                  <option value="xor8">XOR8</option>
                  <option value="crc16_modbus">CRC16</option>
                </select>
                <span className="text-muted-foreground">{tr("结构", "Fields")}:</span>
                <input
                  type="text"
                  value={binaryConfig.schemaExpr}
                  onChange={(e) => updateBinaryConfig({ schemaExpr: e.target.value })}
                  placeholder="temp:i16*0.1, volt:f32"
                  className="h-6 min-w-[160px] flex-1 rounded border border-border/60 bg-background px-1.5 outline-none"
                  title="u8/i8/u16/i16/u32/i32/f32/f64, e.g. temp:i16*0.1-40, cur:f32"
                />
              </>
            )}
            <span className="ml-auto text-muted-foreground">
              OK:{binaryStats.frames} Err:{binaryStats.errors}
            </span>
          </div>
        )}

        {viewMode === "dashboard" ? (
          <div className="h-44 overflow-y-auto rounded-md border border-border/60 bg-background/80 p-2">
            {channels.length === 0 ? (
              <div className="flex h-full items-center justify-center font-mono text-[11px] text-muted-foreground">
                {t("serial_plotter_waiting")}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                {channels.map((ch) => {
                  const span = ch.min !== null && ch.max !== null ? Math.max(1e-9, ch.max - ch.min) : 1;
                  const pct =
                    ch.latest !== null && ch.min !== null && ch.max !== null
                      ? Math.max(0, Math.min(100, ((ch.latest - ch.min) / span) * 100))
                      : 0;
                  const fmt = (v: number | null) =>
                    v === null ? "--" : Number.isInteger(v) ? String(v) : v.toFixed(2);
                  return (
                    <div
                      key={ch.name}
                      className="flex flex-col justify-between rounded-md border border-border/60 bg-card/70 px-2.5 py-2 font-mono"
                    >
                      <div className="flex items-center justify-between gap-1 text-[10px]">
                        <span className="flex items-center gap-1 font-semibold text-foreground truncate">
                          <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: ch.color }} />
                          {ch.name}
                        </span>
                      </div>
                      <div className="my-1 text-lg font-bold tracking-tight text-foreground tabular-nums">
                        {fmt(ch.latest)}
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full transition-all duration-150" style={{ width: `${pct}%`, backgroundColor: ch.color }} />
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[9px] text-muted-foreground tabular-nums">
                        <span>Min:{fmt(ch.min)}</span>
                        <span>Avg:{fmt(ch.avg)}</span>
                        <span>Max:{fmt(ch.max)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div className="h-44 w-full overflow-hidden rounded-md border border-border/60 bg-background/80">
            <canvas
              ref={canvasRef}
              className="h-full w-full block cursor-crosshair"
              onMouseMove={(e) => {
                if (viewMode !== "wave") return;
                const rect = e.currentTarget.getBoundingClientRect();
                hoverXRef.current = e.clientX - rect.left;
                scheduleDraw();
              }}
              onMouseLeave={() => {
                if (hoverXRef.current !== null) {
                  hoverXRef.current = null;
                  scheduleDraw();
                }
              }}
            />
          </div>
        )}
      </div>
    );
  },
);

import { useState, useMemo, useEffect } from "react";
import {
  Copy,
  Check,
  Binary,
  ClipboardPaste,
  Hash,
  ArrowLeftRight,
  Code2,
  Layers,
  HelpCircle,
  AlertCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/i18n";
import {
  convertRadix,
  parseToBigInt,
  formatBinaryBits,
  type RadixConvertResult,
} from "./tool-radix";

interface RadixConverterToolProps {
  initialSeed?: string;
  initialText?: string;
}

const PRESETS = [
  { labelKey: "dt_radix_preset_0", val: "0" },
  { labelKey: "dt_radix_preset_255", val: "255" },
  { labelKey: "dt_radix_preset_1024", val: "1024" },
  { labelKey: "dt_radix_preset_65535", val: "65535" },
  { labelKey: "dt_radix_preset_i32_max", val: "2147483647" },
  { labelKey: "dt_radix_preset_u32_max", val: "4294967295" },
  { labelKey: "dt_radix_preset_deadbeef", val: "0xDEADBEEF" },
];

export function RadixConverterTool({
  initialSeed,
  initialText,
}: RadixConverterToolProps) {
  const { t, language } = useTranslation();
  const seed = (initialSeed || initialText || "1024").trim();

  // 内部维护一个统一的 BigInt 数值字符串（以十进制为基准同步）
  const [decInput, setDecInput] = useState("");
  const [hexInput, setHexInput] = useState("");
  const [binInput, setBinInput] = useState("");
  const [octInput, setOctInput] = useState("");

  const [includePrefix, setIncludePrefix] = useState(true);
  const [isUppercaseHex, setIsUppercaseHex] = useState(true);
  const [groupBinaryBits, setGroupBinaryBits] = useState(true);
  const [activeBase, setActiveBase] = useState<number>(10);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // 初始化根据 seed 计算
  useEffect(() => {
    const s = seed.trim();
    if (!s) return;
    const res = convertRadix(s);
    if (res.valid && res.bigIntValue !== null) {
      updateAllFromBigInt(res.bigIntValue);
    } else {
      setDecInput(s);
    }
  }, [seed]);

  const updateAllFromBigInt = (bi: bigint) => {
    const isNeg = bi < 0n;
    const absBi = isNeg ? -bi : bi;

    const dec = bi.toString(10);
    const hex = isUppercaseHex
      ? absBi.toString(16).toUpperCase()
      : absBi.toString(16).toLowerCase();
    const bin = absBi.toString(2);
    const oct = absBi.toString(8);

    setDecInput(dec);
    setHexInput(
      isNeg
        ? `-0x${hex}`
        : includePrefix
          ? `0x${hex}`
          : hex,
    );
    setBinInput(
      isNeg
        ? `-0b${bin}`
        : includePrefix
          ? `0b${groupBinaryBits ? formatBinaryBits(bin) : bin}`
          : groupBinaryBits
            ? formatBinaryBits(bin)
            : bin,
    );
    setOctInput(
      isNeg
        ? `-0o${oct}`
        : includePrefix
          ? `0o${oct}`
          : oct,
    );
  };

  // 根据当前 Dec 输入计算主结果
  const result: RadixConvertResult = useMemo(() => {
    return convertRadix(decInput, 10);
  }, [decInput, language]);

  const handleDecChange = (val: string) => {
    setDecInput(val);
    setActiveBase(10);
    const bi = parseToBigInt(val, 10);
    if (bi !== null) {
      const isNeg = bi < 0n;
      const absBi = isNeg ? -bi : bi;
      const hex = isUppercaseHex
        ? absBi.toString(16).toUpperCase()
        : absBi.toString(16).toLowerCase();
      const bin = absBi.toString(2);
      const oct = absBi.toString(8);

      setHexInput(
        isNeg
          ? `-0x${hex}`
          : includePrefix
            ? `0x${hex}`
            : hex,
      );
      setBinInput(
        isNeg
          ? `-0b${bin}`
          : includePrefix
            ? `0b${groupBinaryBits ? formatBinaryBits(bin) : bin}`
            : groupBinaryBits
              ? formatBinaryBits(bin)
              : bin,
      );
      setOctInput(
        isNeg
          ? `-0o${oct}`
          : includePrefix
            ? `0o${oct}`
            : oct,
      );
    }
  };

  const handleHexChange = (val: string) => {
    setHexInput(val);
    setActiveBase(16);
    const bi = parseToBigInt(val, 16);
    if (bi !== null) {
      const isNeg = bi < 0n;
      const absBi = isNeg ? -bi : bi;
      setDecInput(bi.toString(10));
      const bin = absBi.toString(2);
      const oct = absBi.toString(8);
      setBinInput(
        isNeg
          ? `-0b${bin}`
          : includePrefix
            ? `0b${groupBinaryBits ? formatBinaryBits(bin) : bin}`
            : groupBinaryBits
              ? formatBinaryBits(bin)
              : bin,
      );
      setOctInput(
        isNeg
          ? `-0o${oct}`
          : includePrefix
            ? `0o${oct}`
            : oct,
      );
    }
  };

  const handleBinChange = (val: string) => {
    setBinInput(val);
    setActiveBase(2);
    const bi = parseToBigInt(val, 2);
    if (bi !== null) {
      const isNeg = bi < 0n;
      const absBi = isNeg ? -bi : bi;
      setDecInput(bi.toString(10));
      const hex = isUppercaseHex
        ? absBi.toString(16).toUpperCase()
        : absBi.toString(16).toLowerCase();
      const oct = absBi.toString(8);
      setHexInput(
        isNeg
          ? `-0x${hex}`
          : includePrefix
            ? `0x${hex}`
            : hex,
      );
      setOctInput(
        isNeg
          ? `-0o${oct}`
          : includePrefix
            ? `0o${oct}`
            : oct,
      );
    }
  };

  const handleOctChange = (val: string) => {
    setOctInput(val);
    setActiveBase(8);
    const bi = parseToBigInt(val, 8);
    if (bi !== null) {
      const isNeg = bi < 0n;
      const absBi = isNeg ? -bi : bi;
      setDecInput(bi.toString(10));
      const hex = isUppercaseHex
        ? absBi.toString(16).toUpperCase()
        : absBi.toString(16).toLowerCase();
      const bin = absBi.toString(2);
      setHexInput(
        isNeg
          ? `-0x${hex}`
          : includePrefix
            ? `0x${hex}`
            : hex,
      );
      setBinInput(
        isNeg
          ? `-0b${bin}`
          : includePrefix
            ? `0b${groupBinaryBits ? formatBinaryBits(bin) : bin}`
            : groupBinaryBits
              ? formatBinaryBits(bin)
              : bin,
      );
    }
  };

  const applyPreset = (v: string) => {
    const res = convertRadix(v);
    if (res.valid && res.bigIntValue !== null) {
      updateAllFromBigInt(res.bigIntValue);
    }
  };

  const copyText = async (text: string, key: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      /* ignore */
    }
  };

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        const res = convertRadix(text.trim());
        if (res.valid && res.bigIntValue !== null) {
          updateAllFromBigInt(res.bigIntValue);
        } else {
          setDecInput(text.trim());
        }
      }
    } catch {
      /* ignore */
    }
  };

  const handleClear = () => {
    setDecInput("");
    setHexInput("");
    setBinInput("");
    setOctInput("");
  };

  // 判断整数适配大小
  const getIntCapacityBadge = (bi: bigint | null) => {
    if (bi === null) return null;
    if (bi < 0n) {
      if (bi >= -128n && bi <= 127n) return t("dt_radix_cap_int8");
      if (bi >= -32768n && bi <= 32767n) return t("dt_radix_cap_int16");
      if (bi >= -2147483648n && bi <= 2147483647n) return t("dt_radix_cap_int32");
      if (bi >= -9223372036854775808n && bi <= 9223372036854775807n)
        return t("dt_radix_cap_int64");
      return t("dt_radix_cap_bigint");
    }
    if (bi <= 255n) return t("dt_radix_cap_uint8");
    if (bi <= 65535n) return t("dt_radix_cap_uint16");
    if (bi <= 4294967295n) return t("dt_radix_cap_uint32");
    if (bi <= 18446744073709551615n) return t("dt_radix_cap_uint64");
    return t("dt_radix_cap_bigint");
  };

  return (
    <div className="space-y-4 p-4 text-[13px]">
      {/* 预设与控制工具条 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/40 pb-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-medium text-muted-foreground mr-1">
            {t("dt_radix_presets_label")}
          </span>
          {PRESETS.map((p) => (
            <button
              key={p.val}
              type="button"
              onClick={() => applyPreset(p.val)}
              className="rounded-full border border-border/60 bg-muted/30 px-2.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground transition-colors font-mono"
            >
              {t(p.labelKey)}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {/* 前缀开关 */}
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs gap-1 border-border/60"
            onClick={() => {
              setIncludePrefix((prev) => !prev);
              if (result.valid && result.bigIntValue !== null) {
                setTimeout(() => updateAllFromBigInt(result.bigIntValue!), 0);
              }
            }}
            title={t("dt_radix_prefix_title")}
          >
            <Code2 className="h-3 w-3 text-sky-400" />
            {includePrefix ? t("dt_radix_prefix_on") : t("dt_radix_prefix_off")}
          </Button>

          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs gap-1 border-border/60"
            onClick={handlePaste}
          >
            <ClipboardPaste className="h-3 w-3 text-emerald-400" />
            {t("dt_radix_paste")}
          </Button>

          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs text-muted-foreground"
            onClick={handleClear}
          >
            {t("dt_clear")}
          </Button>
        </div>
      </div>

      {/* 四大核心进制输入区 (任意输入框均可直接编辑，双向同步) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        {/* 1. 十进制 (Decimal) */}
        <div
          className={`rounded-xl border p-3.5 space-y-2 transition-all ${
            activeBase === 10
              ? "border-sky-500/60 bg-sky-500/[0.03] shadow-sm"
              : "border-border/60 bg-card/60"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-foreground flex items-center gap-1.5">
              <Hash className="h-3.5 w-3.5 text-sky-400" /> {t("dt_radix_dec_label")}
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px] gap-1 text-muted-foreground hover:text-foreground"
              onClick={() => copyText(decInput, "dec")}
            >
              {copiedKey === "dec" ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" /> {t("dt_copied")}
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" /> {t("dt_copy")}
                </>
              )}
            </Button>
          </div>
          <Input
            value={decInput}
            onChange={(e) => handleDecChange(e.target.value)}
            placeholder={t("dt_radix_dec_placeholder")}
            className="font-mono text-sm tracking-wide bg-background/80"
          />
          <div className="flex items-center justify-between text-[11px] text-muted-foreground px-0.5">
            <span>{t("dt_radix_dec_base")}</span>
            {result.bigIntValue !== null && (
              <span className="text-emerald-500 font-medium">
                {getIntCapacityBadge(result.bigIntValue)}
              </span>
            )}
          </div>
        </div>

        {/* 2. 十六进制 (Hexadecimal) */}
        <div
          className={`rounded-xl border p-3.5 space-y-2 transition-all ${
            activeBase === 16
              ? "border-sky-500/60 bg-sky-500/[0.03] shadow-sm"
              : "border-border/60 bg-card/60"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-foreground flex items-center gap-1.5">
              <Code2 className="h-3.5 w-3.5 text-purple-400" /> {t("dt_radix_hex_label")}
            </span>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-1.5 text-[10px] text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setIsUppercaseHex((u) => !u);
                  if (result.valid && result.bigIntValue !== null) {
                    setTimeout(() => updateAllFromBigInt(result.bigIntValue!), 0);
                  }
                }}
                title={t("dt_radix_hex_case_title")}
              >
                {isUppercaseHex ? t("dt_radix_hex_upper") : t("dt_radix_hex_lower")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[11px] gap-1 text-muted-foreground hover:text-foreground"
                onClick={() => copyText(hexInput, "hex")}
              >
                {copiedKey === "hex" ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" /> {t("dt_copied")}
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" /> {t("dt_copy")}
                  </>
                )}
              </Button>
            </div>
          </div>
          <Input
            value={hexInput}
            onChange={(e) => handleHexChange(e.target.value)}
            placeholder={t("dt_radix_hex_placeholder")}
            className="font-mono text-sm tracking-wide bg-background/80"
          />
          <div className="flex items-center justify-between text-[11px] text-muted-foreground px-0.5">
            <span>{t("dt_radix_hex_base")}</span>
            <span>{t("dt_radix_byte_count", { count: result.valid ? Math.ceil(result.bitLength / 8) : 0 })}</span>
          </div>
        </div>

        {/* 3. 二进制 (Binary) */}
        <div
          className={`rounded-xl border p-3.5 space-y-2 transition-all ${
            activeBase === 2
              ? "border-sky-500/60 bg-sky-500/[0.03] shadow-sm"
              : "border-border/60 bg-card/60"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-foreground flex items-center gap-1.5">
              <Binary className="h-3.5 w-3.5 text-emerald-400" /> {t("dt_radix_bin_label")}
            </span>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-1.5 text-[10px] text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setGroupBinaryBits((g) => !g);
                  if (result.valid && result.bigIntValue !== null) {
                    setTimeout(() => updateAllFromBigInt(result.bigIntValue!), 0);
                  }
                }}
                title={t("dt_radix_bin_group_title")}
              >
                {groupBinaryBits ? t("dt_radix_bin_grouped") : t("dt_radix_bin_compact")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[11px] gap-1 text-muted-foreground hover:text-foreground"
                onClick={() => copyText(binInput, "bin")}
              >
                {copiedKey === "bin" ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-400" /> {t("dt_copied")}
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" /> {t("dt_copy")}
                  </>
                )}
              </Button>
            </div>
          </div>
          <Input
            value={binInput}
            onChange={(e) => handleBinChange(e.target.value)}
            placeholder={t("dt_radix_bin_placeholder")}
            className="font-mono text-sm tracking-wide bg-background/80"
          />
          <div className="flex items-center justify-between text-[11px] text-muted-foreground px-0.5">
            <span>{t("dt_radix_bin_base")}</span>
            <span>{t("dt_radix_bit_length", { bits: result.bitLength })}</span>
          </div>
        </div>

        {/* 4. 八进制 (Octal) */}
        <div
          className={`rounded-xl border p-3.5 space-y-2 transition-all ${
            activeBase === 8
              ? "border-sky-500/60 bg-sky-500/[0.03] shadow-sm"
              : "border-border/60 bg-card/60"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-foreground flex items-center gap-1.5">
              <Layers className="h-3.5 w-3.5 text-amber-400" /> {t("dt_radix_oct_label")}
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px] gap-1 text-muted-foreground hover:text-foreground"
              onClick={() => copyText(octInput, "oct")}
            >
              {copiedKey === "oct" ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" /> {t("dt_copied")}
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" /> {t("dt_copy")}
                </>
              )}
            </Button>
          </div>
          <Input
            value={octInput}
            onChange={(e) => handleOctChange(e.target.value)}
            placeholder={t("dt_radix_oct_placeholder")}
            className="font-mono text-sm tracking-wide bg-background/80"
          />
          <div className="flex items-center justify-between text-[11px] text-muted-foreground px-0.5">
            <span>{t("dt_radix_oct_base")}</span>
            <span>{t("dt_radix_oct_hint")}</span>
          </div>
        </div>
      </div>

      {/* 错误提示 */}
      {!result.valid && decInput.trim().length > 0 && (
        <div className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-2.5 text-destructive text-[11.5px]">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{result.error || t("dt_radix_err_fallback")}</span>
        </div>
      )}

      {/* 字符与拓展属性卡片 (ASCII 字符映射 & 整数大小端翻转) */}
      {result.valid && result.bigIntValue !== null && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {/* ASCII 字符预览 */}
          <div className="rounded-xl border border-border/60 bg-card/60 p-3.5 space-y-1.5">
            <div className="flex items-center justify-between text-muted-foreground">
              <span className="font-medium flex items-center gap-1 text-foreground">
                <Code2 className="h-3.5 w-3.5 text-sky-400" /> {t("dt_radix_ascii_title")}
              </span>
              {result.asciiChar && (
                <span className="text-[10px] text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded">
                  {t("dt_radix_ascii_in_range")}
                </span>
              )}
            </div>
            {result.asciiChar ? (
              <div className="flex items-center justify-between pt-1">
                <span className="font-mono text-2xl font-bold text-sky-400 px-2 py-0.5 bg-sky-500/10 rounded-lg">
                  {result.asciiChar}
                </span>
                <span className="text-muted-foreground font-mono text-[11px]">
                  {t("dt_radix_char_code", {
                    dec: result.decimal,
                    hex: result.bigIntValue.toString(16).toUpperCase(),
                  })}
                </span>
              </div>
            ) : (
              <p className="text-[11px] text-muted-foreground pt-1.5">
                {t("dt_radix_ascii_out_of_range", {
                  reason:
                    result.bigIntValue < 0n
                      ? t("dt_radix_ascii_reason_neg")
                      : result.bigIntValue < 32n
                        ? t("dt_radix_ascii_reason_ctrl")
                        : t("dt_radix_ascii_reason_high"),
                })}
              </p>
            )}
          </div>

          {/* 16位与32位 大小端字节序翻转 */}
          <div className="rounded-xl border border-border/60 bg-card/60 p-3.5 space-y-1.5 md:col-span-2">
            <div className="flex items-center justify-between text-muted-foreground">
              <span className="font-medium flex items-center gap-1 text-foreground">
                <ArrowLeftRight className="h-3.5 w-3.5 text-purple-400" /> {t("dt_radix_endian_title")}
              </span>
              <span className="text-[10px] text-muted-foreground">{t("dt_radix_endian_subtitle")}</span>
            </div>

            {result.endian16 && result.endian32 ? (
              <div className="grid grid-cols-2 gap-2 pt-1 font-mono text-[11px]">
                {/* 16位 */}
                <div className="rounded-lg bg-muted/40 p-2 space-y-1 border border-border/40">
                  <div className="text-[10px] text-muted-foreground font-sans font-medium">
                    {t("dt_radix_16bit_label")}
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">{t("dt_radix_be_short")}</span>
                    <span className="text-foreground font-bold">{result.endian16.be}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">{t("dt_radix_le_short")}</span>
                    <button
                      type="button"
                      onClick={() => copyText(result.endian16!.le, "e16")}
                      className="text-purple-400 font-bold hover:underline flex items-center gap-1"
                    >
                      {result.endian16.le}
                      {copiedKey === "e16" ? (
                        <Check className="h-2.5 w-2.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-2.5 w-2.5" />
                      )}
                    </button>
                  </div>
                </div>

                {/* 32位 */}
                <div className="rounded-lg bg-muted/40 p-2 space-y-1 border border-border/40">
                  <div className="text-[10px] text-muted-foreground font-sans font-medium">
                    {t("dt_radix_32bit_label")}
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">{t("dt_radix_be_short")}</span>
                    <span className="text-foreground font-bold">{result.endian32.be}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">{t("dt_radix_le_short")}</span>
                    <button
                      type="button"
                      onClick={() => copyText(result.endian32!.le, "e32")}
                      className="text-purple-400 font-bold hover:underline flex items-center gap-1"
                    >
                      {result.endian32.le}
                      {copiedKey === "e32" ? (
                        <Check className="h-2.5 w-2.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-2.5 w-2.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-[11px] text-muted-foreground pt-1.5">
                {t("dt_radix_endian_neg_hint")}
              </p>
            )}
          </div>
        </div>
      )}

      {/* 说明栏 */}
      <div className="rounded-xl border border-border/40 bg-muted/20 p-3 text-muted-foreground text-[11px] space-y-1 leading-relaxed">
        <div className="flex items-center gap-1.5 font-medium text-foreground">
          <HelpCircle className="h-3.5 w-3.5 text-sky-400" />
          <span>{t("dt_radix_tips_title")}</span>
        </div>
        <p>
          • <strong>{t("dt_radix_tip_1_title")}</strong>：{t("dt_radix_tip_1_body")}
        </p>
        <p>
          • <strong>{t("dt_radix_tip_2_title")}</strong>：{t("dt_radix_tip_2_body")}
        </p>
        <p>
          • <strong>{t("dt_radix_tip_3_title")}</strong>：{t("dt_radix_tip_3_body")}
        </p>
      </div>
    </div>
  );
}

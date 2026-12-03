import { translate } from '@/i18n'

// 常用终端字体选项预设
// 独立文件，避免 store <-> terminal.tsx 循环依赖
export const FONT_PRESETS = [
  // Cascadia Code & Mono variants
  { label: 'Cascadia Code', value: '"Cascadia Code", monospace' },
  { label: 'Cascadia Code Light', value: '"Cascadia Code Light", monospace' },
  { label: 'Cascadia Code SemiBold', value: '"Cascadia Code SemiBold", monospace' },
  { label: 'Cascadia Code ExtraLight', value: '"Cascadia Code ExtraLight", monospace' },
  { label: 'Cascadia Mono', value: '"Cascadia Mono", monospace' },
  { label: 'Cascadia Mono Light', value: '"Cascadia Mono Light", monospace' },
  { label: 'Cascadia Mono SemiBold', value: '"Cascadia Mono SemiBold", monospace' },
  { label: 'Cascadia Mono ExtraLight', value: '"Cascadia Mono ExtraLight", monospace' },
  // Professional Mono Fonts (Requested list)
  { label: 'Source Code Pro', value: '"Source Code Pro", monospace' },
  { label: 'Fira Code', value: '"Fira Code", monospace' },
  { label: 'JetBrains Mono', value: '"JetBrains Mono", monospace' },
  { label: 'DejaVu Sans Mono', value: '"DejaVu Sans Mono", monospace' },
  { label: 'Courier New', value: '"Courier New", monospace' },
  // Chinese Fonts
  { get label() { return translate('set_ext_font_simsun') }, value: 'SimSun, "新宋体", monospace' },
  { get label() { return translate('set_ext_font_fangsong') }, value: 'FangSong, "仿宋", monospace' },
  { get label() { return translate('set_ext_font_kaiti') }, value: 'KaiTi, "楷体", monospace' },
  { get label() { return translate('set_ext_font_simhei') }, value: 'SimHei, "黑体", monospace' },
  { get label() { return translate('set_ext_font_youyuan') }, value: 'YouYuan, "幼圆", monospace' },
  { get label() { return translate('set_ext_font_lisu') }, value: 'LiSu, "隶书", monospace' },
]

// CJK / 非 ASCII 字体预设（双重字体第二段）。
// 值只写字体族名，不追加 monospace（由 composeTerminalFontFamily 统一补齐），
// 否则通用回退会抢先接管中文字形，独立 CJK 字体失效。
export const CJK_FONT_PRESETS = [
  { get label() { return translate('set_ext_font_msyahei') }, value: '"Microsoft YaHei", "微软雅黑"' },
  { get label() { return translate('set_ext_font_simsun') }, value: 'SimSun, "新宋体"' },
  { get label() { return translate('set_ext_font_simhei') }, value: 'SimHei, "黑体"' },
  { get label() { return translate('set_ext_font_fangsong') }, value: 'FangSong, "仿宋"' },
  { get label() { return translate('set_ext_font_kaiti') }, value: 'KaiTi, "楷体"' },
  { get label() { return translate('set_ext_font_youyuan') }, value: 'YouYuan, "幼圆"' },
  { get label() { return translate('set_ext_font_pingfang') }, value: '"PingFang SC"' },
  { label: 'Noto Sans CJK SC', value: '"Noto Sans CJK SC"' },
  { label: 'Sarasa Mono SC', value: '"Sarasa Mono SC"' },
]

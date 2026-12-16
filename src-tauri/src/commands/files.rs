// 文件管理 commands
//
// 对应 Electron 版 ipc.js 中的:
//   files:list / files:read / files:write / files:mkdir / files:delete
//   files:rename / files:getPermissions / files:setPermissions / files:backup
//   files:download / files:downloadArchive / files:upload / files:uploadFromPaths
//   files:getSystemRoots / files:listLocalDirectory / files:getQuickAccess
//
// 上传/下载进度通过 `transfer:progress` 事件推送到前端

use std::path::Path as StdPath;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::files;

use super::{ssh_execute_command, CommandResult, OperationResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ArchiveKind {
    Zip,
    Tar,
    TarGz,
    TarBz2,
    TarXz,
    Gz,
    Bz2,
    Xz,
    SevenZip,
    Rar,
}

fn detect_archive_kind(path: &str) -> Option<ArchiveKind> {
    let name = path.rsplit(['/', '\\']).next()?.to_ascii_lowercase();
    let kind = if name.ends_with(".tar.gz") || name.ends_with(".tgz") { ArchiveKind::TarGz }
    else if name.ends_with(".tar.bz2") || name.ends_with(".tbz2") { ArchiveKind::TarBz2 }
    else if name.ends_with(".tar.xz") || name.ends_with(".txz") { ArchiveKind::TarXz }
    else if name.ends_with(".tar") { ArchiveKind::Tar }
    else if name.ends_with(".zip") { ArchiveKind::Zip }
    else if name.ends_with(".gz") { ArchiveKind::Gz }
    else if name.ends_with(".bz2") { ArchiveKind::Bz2 }
    else if name.ends_with(".xz") { ArchiveKind::Xz }
    else if name.ends_with(".7z") { ArchiveKind::SevenZip }
    else if name.ends_with(".rar") { ArchiveKind::Rar }
    else { return None };
    Some(kind)
}

fn archive_output_dir(path: &str, kind: ArchiveKind) -> String {
    let mut name = path.rsplit(['/', '\\']).next().unwrap_or("archive").to_string();
    let suffixes: &[&str] = match kind {
        ArchiveKind::TarGz => &[".tar.gz", ".tgz"],
        ArchiveKind::TarBz2 => &[".tar.bz2", ".tbz2"],
        ArchiveKind::TarXz => &[".tar.xz", ".txz"],
        ArchiveKind::Tar => &[".tar"],
        ArchiveKind::Zip => &[".zip"],
        ArchiveKind::Gz => &[".gz"],
        ArchiveKind::Bz2 => &[".bz2"],
        ArchiveKind::Xz => &[".xz"],
        ArchiveKind::SevenZip => &[".7z"],
        ArchiveKind::Rar => &[".rar"],
    };
    for suffix in suffixes {
        if name.ends_with(suffix) { name.truncate(name.len() - suffix.len()); break; }
    }
    // 纯后缀文件名（如 ".7z"）等退化场景：截断后为空或相对路径片段时，
    // 若直接拼接会得到父目录本身，导致解压内容直接落进压缩包所在目录
    if name.is_empty() || name == "." || name == ".." {
        name = "archive_extracted".to_string();
    }
    // 不能使用宿主系统的 std::path::Path 拼接远程路径：Windows 客户端处理
    // Linux 路径时会生成 `/home/user\\name`，导致远程命令在错误目录执行。
    // 直接保留输入路径最后一个分隔符的风格，兼容 POSIX、Windows 和 SFTP 路径。
    match path.rfind(['/', '\\']) {
        Some(0) => format!("{}{}", &path[..1], name),
        Some(index) => format!("{}{}{}", &path[..index], &path[index..=index], name),
        None => name,
    }
}

#[allow(dead_code)]
fn path_parent_preserving_separator(path: &str) -> String {
    match path.rfind(['/', '\\']) {
        Some(0) => path[..1].to_string(),
        Some(index) => path[..index].to_string(),
        None => ".".to_string(),
    }
}

fn archive_is_container(kind: ArchiveKind) -> bool {
    matches!(kind, ArchiveKind::Zip | ArchiveKind::Tar | ArchiveKind::TarGz | ArchiveKind::TarBz2 | ArchiveKind::TarXz | ArchiveKind::SevenZip | ArchiveKind::Rar)
}

fn archive_magic_matches(kind: ArchiveKind, bytes: &[u8]) -> bool {
    match kind {
        ArchiveKind::Zip => bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06") || bytes.starts_with(b"PK\x07\x08"),
        ArchiveKind::Gz | ArchiveKind::TarGz => bytes.starts_with(&[0x1f, 0x8b]),
        ArchiveKind::Bz2 | ArchiveKind::TarBz2 => bytes.starts_with(b"BZh"),
        ArchiveKind::Xz | ArchiveKind::TarXz => bytes.starts_with(&[0xfd, b'7', b'z', b'X', b'Z', 0x00]),
        ArchiveKind::SevenZip => bytes.starts_with(&[0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]),
        ArchiveKind::Rar => bytes.starts_with(b"Rar!\x1a\x07"),
        ArchiveKind::Tar => bytes.get(257..262) == Some(b"ustar"),
    }
}

fn archive_entries_are_safe(entries: &str) -> bool {
    entries.lines().filter(|line| !line.trim().is_empty()).all(|line| {
        let normalized = line.trim().replace('\\', "/");
        !(normalized.starts_with('/')
            || normalized.len() >= 2 && normalized.as_bytes()[1] == b':'
            || normalized.split('/').any(|part| part == ".."))
    })
}

fn validate_archive_path(path: &str) -> Result<(ArchiveKind, String), String> {
    let kind = detect_archive_kind(path).ok_or_else(||
        "Unsupported archive format. Supported: zip, tar, tar.gz/tgz, tar.bz2/tbz2, tar.xz/txz, gz, bz2, xz, 7z, rar".to_string())?;
    if path.trim().is_empty() || path.contains('\0') { return Err("Invalid archive path".to_string()); }
    Ok((kind, archive_output_dir(path, kind)))
}

fn extraction_tool_label(kind: ArchiveKind) -> &'static str {
    match kind {
        ArchiveKind::Zip => "unzip",
        ArchiveKind::Tar | ArchiveKind::TarGz | ArchiveKind::TarBz2 | ArchiveKind::TarXz => "tar",
        ArchiveKind::SevenZip | ArchiveKind::Rar => "7z",
        ArchiveKind::Gz => "gzip",
        ArchiveKind::Bz2 => "bzip2",
        ArchiveKind::Xz => "xz",
    }
}

fn extraction_tool_missing(tool: &str) -> OperationResult {
    OperationResult {
        success: false,
        error: Some("EXTRACT_TOOL_MISSING".to_string()),
        message: Some(tool.to_string()),
        id: None, os_type: None, os_info: None,
    }
}

fn linux_extraction_tool_probe(kind: ArchiveKind) -> &'static str {
    match kind {
        ArchiveKind::Zip => "if command -v unzip >/dev/null 2>&1 || command -v bsdtar >/dev/null 2>&1 || command -v python3 >/dev/null 2>&1; then echo __SW_TOOL_OK__; else echo __SW_TOOL_MISSING__; fi",
        ArchiveKind::Tar | ArchiveKind::TarGz | ArchiveKind::TarBz2 | ArchiveKind::TarXz => "if command -v tar >/dev/null 2>&1 || command -v bsdtar >/dev/null 2>&1 || command -v python3 >/dev/null 2>&1; then echo __SW_TOOL_OK__; else echo __SW_TOOL_MISSING__; fi",
        ArchiveKind::SevenZip => "if command -v 7z >/dev/null 2>&1 || command -v 7zz >/dev/null 2>&1 || command -v bsdtar >/dev/null 2>&1; then echo __SW_TOOL_OK__; else echo __SW_TOOL_MISSING__; fi",
        ArchiveKind::Rar => "if command -v unrar >/dev/null 2>&1 || command -v 7z >/dev/null 2>&1 || command -v 7zz >/dev/null 2>&1 || command -v bsdtar >/dev/null 2>&1; then echo __SW_TOOL_OK__; else echo __SW_TOOL_MISSING__; fi",
        ArchiveKind::Gz => "if command -v gzip >/dev/null 2>&1 || command -v python3 >/dev/null 2>&1; then echo __SW_TOOL_OK__; else echo __SW_TOOL_MISSING__; fi",
        ArchiveKind::Bz2 => "if command -v bzip2 >/dev/null 2>&1 || command -v python3 >/dev/null 2>&1; then echo __SW_TOOL_OK__; else echo __SW_TOOL_MISSING__; fi",
        ArchiveKind::Xz => "if command -v xz >/dev/null 2>&1 || command -v python3 >/dev/null 2>&1; then echo __SW_TOOL_OK__; else echo __SW_TOOL_MISSING__; fi",
    }
}

fn linux_extraction_install_script(kind: ArchiveKind) -> String {
    let (apt, rpm, apk, pacman, zypper) = match kind {
        ArchiveKind::Zip => ("unzip", "unzip", "unzip", "unzip", "unzip"),
        ArchiveKind::Tar | ArchiveKind::TarGz | ArchiveKind::TarBz2 | ArchiveKind::TarXz => ("tar", "tar", "tar", "tar", "tar"),
        // RAR 解码器在 Debian 系是独立的 non-free 包 p7zip-rar；RPM 系的 p7zip-plugins 已含
        ArchiveKind::SevenZip => ("p7zip-full", "p7zip p7zip-plugins", "p7zip", "p7zip", "p7zip"),
        ArchiveKind::Rar => ("p7zip-full p7zip-rar", "p7zip p7zip-plugins", "p7zip", "p7zip", "p7zip"),
        ArchiveKind::Gz => ("gzip", "gzip", "gzip", "gzip", "gzip"),
        ArchiveKind::Bz2 => ("bzip2", "bzip2", "bzip2", "bzip2", "bzip2"),
        ArchiveKind::Xz => ("xz-utils", "xz", "xz", "xz", "xz"),
    };
    // macOS 上没有 apt/dnf 等包管理器，7z/rar 依赖 Homebrew 安装 p7zip（zip/tar/gzip 系统自带）
    let brew_pkg = match kind { ArchiveKind::SevenZip | ArchiveKind::Rar => "p7zip", _ => "" };
    format!("if [ -n '{brew_pkg}' ] && command -v brew >/dev/null 2>&1; then brew install {brew_pkg} && echo __SW_INSTALL_OK__ && exit 0 || exit $?; fi; run_root() {{ if [ \"$(id -u)\" -eq 0 ]; then \"$@\"; elif command -v sudo >/dev/null 2>&1; then sudo -n \"$@\"; else echo 'Administrator privileges are required to install extraction tools' >&2; return 126; fi; }}; if command -v apt-get >/dev/null 2>&1; then run_root apt-get install -y {apt}; elif command -v dnf >/dev/null 2>&1; then run_root dnf install -y {rpm}; elif command -v yum >/dev/null 2>&1; then run_root yum install -y {rpm}; elif command -v apk >/dev/null 2>&1; then run_root apk add {apk}; elif command -v pacman >/dev/null 2>&1; then run_root pacman -S --noconfirm {pacman}; elif command -v zypper >/dev/null 2>&1; then run_root zypper --non-interactive install {zypper}; else echo 'No supported package manager was found' >&2; exit 127; fi; install_status=$?; if [ \"$install_status\" -eq 0 ]; then echo __SW_INSTALL_OK__; else exit \"$install_status\"; fi")
}

/// Windows 下定位 7z.exe：winget/官方安装器默认不会把 7-Zip 写入 PATH，
/// 且本进程的 PATH 是启动时的旧值——因此除 PATH 外还需探测常见安装目录。
/// 返回可直接执行的完整路径，找不到时回退 `where.exe` 查 PATH。
#[cfg(target_os = "windows")]
fn local_windows_7z_path() -> Option<String> {
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    if let Some(root) = std::env::var_os("ProgramFiles") {
        candidates.push(StdPath::new(&root).join("7-Zip").join("7z.exe"));
    }
    if let Some(root) = std::env::var_os("ProgramFiles(x86)") {
        candidates.push(StdPath::new(&root).join("7-Zip").join("7z.exe"));
    }
    if let Some(root) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(StdPath::new(&root).join("Programs").join("7-Zip").join("7z.exe"));
    }
    for candidate in candidates {
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().into_owned());
        }
    }
    let output = std::process::Command::new("where.exe").arg("7z").output().ok()?;
    if !output.status.success() { return None; }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .next()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
}

/// 解压真进度事件载荷
#[derive(Serialize, Clone)]
struct ExtractProgress {
    path: String,
    percent: f64,
}

/// 本地 Windows 7z/rar 解压：逐行读取 7z 输出统计已提取文件数，通过事件推送真实进度。
/// 行首 "- " 是 7z 的逐文件提取输出；读取完 stdout 后再收集 stderr 作为失败详情。
#[cfg(target_os = "windows")]
fn run_local_extract_with_progress(
    app: &AppHandle,
    command: &mut std::process::Command,
    archive_path: &str,
    total: usize,
) -> Result<std::process::Output, String> {
    use std::io::{BufRead, BufReader};
    use std::process::Stdio;
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|e| format!("Failed to start extraction tool: {}", e))?;
    let mut stdout = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let mut extracted: usize = 0;
    if let Some(handle) = stdout.as_mut() {
        let mut reader = BufReader::new(handle);
        let mut line: Vec<u8> = Vec::new();
        loop {
            line.clear();
            if reader.read_until(b'\n', &mut line).unwrap_or(0) == 0 { break; }
            if line.starts_with(b"- ") {
                extracted += 1;
                if total > 0 && (extracted % 5 == 0 || extracted == total) {
                    let percent = 8.0 + 80.0 * (extracted as f64 / total as f64);
                    let _ = app.emit("extract://progress", ExtractProgress { path: archive_path.to_string(), percent });
                }
            }
        }
    }
    let status = child.wait().map_err(|e| format!("Extraction process failed: {}", e))?;
    let mut stderr = Vec::new();
    if let Some(mut pipe) = stderr_pipe {
        use std::io::Read;
        let _ = pipe.read_to_end(&mut stderr);
    }
    Ok(std::process::Output { status, stdout: Vec::new(), stderr })
}

fn local_extraction_tool_available(kind: ArchiveKind) -> bool {
    #[cfg(target_os = "windows")]
    {
        if matches!(kind, ArchiveKind::Zip | ArchiveKind::Tar | ArchiveKind::TarGz | ArchiveKind::TarBz2 | ArchiveKind::TarXz) { return true; }
        local_windows_7z_path().is_some()
    }
    #[cfg(not(target_os = "windows"))]
    {
        let probe = match kind {
            ArchiveKind::Zip => "command -v unzip >/dev/null 2>&1",
            ArchiveKind::Tar | ArchiveKind::TarGz | ArchiveKind::TarBz2 | ArchiveKind::TarXz => "command -v tar >/dev/null 2>&1",
            ArchiveKind::SevenZip => "command -v 7z >/dev/null 2>&1",
            ArchiveKind::Rar => "if command -v unrar >/dev/null 2>&1 || command -v 7z >/dev/null 2>&1; then exit 0; else exit 127; fi",
            ArchiveKind::Gz => "command -v gzip >/dev/null 2>&1",
            ArchiveKind::Bz2 => "command -v bzip2 >/dev/null 2>&1",
            ArchiveKind::Xz => "command -v xz >/dev/null 2>&1",
        };
        std::process::Command::new("sh").args(["-c", probe]).status().map(|status| status.success()).unwrap_or(false)
    }
}

fn local_extract_command(kind: ArchiveKind, archive: &str, dest: &str) -> std::process::Command {
    #[cfg(target_os = "windows")]
    {
        match kind {
            ArchiveKind::Zip | ArchiveKind::Tar | ArchiveKind::TarGz | ArchiveKind::TarBz2 | ArchiveKind::TarXz => {
                let mut c = std::process::Command::new("powershell.exe");
                c.args(["-NoProfile", "-NonInteractive", "-Command"]);
                let a = archive.replace('\'', "''");
                let d = dest.replace('\'', "''");
                let script = if kind == ArchiveKind::Zip {
                    format!("New-Item -ItemType Directory -Force -LiteralPath '{}' | Out-Null; Expand-Archive -LiteralPath '{}' -DestinationPath '{}' -Force", d, a, d)
                } else {
                    format!("New-Item -ItemType Directory -Force -LiteralPath '{}' | Out-Null; tar -xf '{}' -C '{}'", d, a, d)
                };
                c.arg(script);
                c
            }
            // 7z/rar/gz/bz2/xz 统一交给定位到的 7z.exe：直接 argv 传参，
            // 中文/空格路径无需引号转义；rar 不再依赖单独的 unrar（7-Zip 自带 RAR 解码）。
            // 输出目录一律等于 dest：gz/bz2/xz 由调用方传入临时目录（Windows 上固定输出名的
            // tmp 方案），若按父目录推导会把内容解到临时目录之外，导致移动步骤找不到文件
            _ => {
                let mut c = match local_windows_7z_path() {
                    Some(tool) => std::process::Command::new(tool),
                    // 兜底：理论上不可达（调用前已探测工具可用）
                    None => std::process::Command::new("7z"),
                };
                c.args(["x", "-y", "-sccUTF-8", &format!("-o{}", dest), archive]);
                c
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let mut c = std::process::Command::new("sh");
        let q = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
        let script = match kind {
            ArchiveKind::Zip => format!("mkdir -p {} && unzip -o {} -d {}", q(dest), q(archive), q(dest)),
            ArchiveKind::Tar | ArchiveKind::TarGz | ArchiveKind::TarBz2 | ArchiveKind::TarXz => format!("mkdir -p {} && tar -xf {} -C {}", q(dest), q(archive), q(dest)),
            ArchiveKind::SevenZip => format!("mkdir -p {} && 7z x -y -o{} {}", q(dest), q(dest), q(archive)),
            ArchiveKind::Rar => format!("mkdir -p {} && if command -v unrar >/dev/null 2>&1; then unrar x -o+ {} {}; elif command -v 7z >/dev/null 2>&1; then 7z x -y -o{} {}; else echo 'RAR extraction requires unrar or 7z' >&2; exit 127; fi", q(dest), q(archive), q(dest), q(dest), q(archive)),
            ArchiveKind::Gz => format!("gzip -dc {} > {}", q(archive), q(dest)),
            ArchiveKind::Bz2 => format!("bzip2 -dc {} > {}", q(archive), q(dest)),
            ArchiveKind::Xz => format!("xz -dc {} > {}", q(archive), q(dest)),
        };
        c.args(["-c", &script]);
        c
    }
}

fn list_local_archive(kind: ArchiveKind, archive: &str) -> Result<Option<String>, String> {
    if !archive_is_container(kind) { return Ok(None); }
    #[cfg(target_os = "windows")]
    let output = {
        let escaped = archive.replace('\'', "''");
        let script = match kind {
            ArchiveKind::Zip => format!("[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;$a='{}';Add-Type -AssemblyName System.IO.Compression.FileSystem;$z=[IO.Compression.ZipFile]::OpenRead($a);try{{$z.Entries|ForEach-Object{{$_.FullName}}}}finally{{$z.Dispose()}}", escaped),
            ArchiveKind::Tar | ArchiveKind::TarGz | ArchiveKind::TarBz2 | ArchiveKind::TarXz => format!("tar -tf '{}'", escaped),
            ArchiveKind::SevenZip | ArchiveKind::Rar => {
                // 直接用定位到的 7z.exe 列表：不经 PowerShell，避免脚本转义与 PATH 陈旧问题
                let Some(tool) = local_windows_7z_path() else {
                    return Err("7-Zip is required for this archive format".to_string());
                };
                let output = std::process::Command::new(tool).args(["l", "-slt", "-sccUTF-8", archive]).output();
                // 提前返回：与下方统一走 from_utf8_lossy 解析
                let output = output.map_err(|e| format!("Required extraction tool is unavailable: {}", e))?;
                if !output.status.success() {
                    return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
                }
                return Ok(Some(
                    String::from_utf8_lossy(&output.stdout)
                        .lines()
                        .filter_map(|line| line.strip_prefix("Path = "))
                        .skip(1)
                        .collect::<Vec<_>>()
                        .join("\n"),
                ));
            }
            _ => String::new(),
        };
        std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .output()
    };
    #[cfg(not(target_os = "windows"))]
    let output = {
        let mut command = match kind {
            ArchiveKind::Zip => { let mut c = std::process::Command::new("unzip"); c.args(["-Z1", archive]); c }
            ArchiveKind::Tar | ArchiveKind::TarGz | ArchiveKind::TarBz2 | ArchiveKind::TarXz => { let mut c = std::process::Command::new("tar"); c.args(["-tf", archive]); c }
            ArchiveKind::SevenZip => { let mut c = std::process::Command::new("7z"); c.args(["l", "-slt", archive]); c }
            ArchiveKind::Rar => {
                // unrar 优先；缺失时回退 7z（输出为 "Path = x" 行，需解析为纯条目列表）
                let script = format!(
                    "if command -v unrar >/dev/null 2>&1; then unrar lb '{a}'; elif command -v 7z >/dev/null 2>&1; then 7z l -slt '{a}' | sed -n 's/^Path = //p' | tail -n +2; else exit 127; fi",
                    a = archive.replace('\'', "'\\''"),
                );
                let mut c = std::process::Command::new("sh");
                c.args(["-c", &script]);
                c
            }
            // 未来新增归档类型若遗漏此处，返回错误而不是 panic
            // （unreachable!() 在生产二进制里直接崩溃整个应用）
            _ => return Err("Unsupported archive kind for entry listing".to_string()),
        };
        command.output()
    };
    let output = output.map_err(|e| format!("Required extraction tool is unavailable: {}", e))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    let entries = String::from_utf8_lossy(&output.stdout).to_string();
    #[cfg(not(target_os = "windows"))]
    let entries = if kind == ArchiveKind::SevenZip {
        entries.lines()
            .filter_map(|line| line.strip_prefix("Path = "))
            .skip(1)
            .collect::<Vec<_>>()
            .join("\n")
    } else { entries };
    Ok(Some(entries))
}

/// 加载目标类型，失败回退为 linux
async fn load_target_type(server_id: &str) -> String {
    crate::commands::ssh::load_server_config(server_id)
        .await
        .map(|s| s.target_type)
        .unwrap_or_else(|_| "linux".to_string())
}

// ============================================================
// 传输取消注册表
// ============================================================

/// 递归传输最大深度，防止 symlink 循环导致栈溢出
/// 64 层足以覆盖正常使用场景（POSIX PATH_MAX 通常 4096，每层至少 1 字符 + /）
const MAX_RECURSION_DEPTH: u32 = 64;

/// 目录传输中单个子文件的失败记录（部分成功语义：单个失败不中止整体传输）
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TransferFailure {
    pub path: String,
    pub error: String,
}

/// 目录递归传输的汇总结果
#[derive(Default)]
pub(crate) struct TransferSummary {
    pub succeeded: u64,
    pub skipped: u64,
    pub failed: Vec<TransferFailure>,
    /// 致命错误（会话/连接级失败，或连续失败触发熔断）。
    /// 调用方据此把整条传输记录置为 failed；为 None 时即使有 failed 明细也算「部分成功」。
    pub fatal: Option<String>,
}

/// 熔断阈值：连续失败达到该数量即停止派发，避免磁盘满/权限异常时产生海量失败记录
pub(crate) const MAX_CONSECUTIVE_FAILURES: u64 = 20;

/// 发送目录传输失败明细事件（前端据此把记录标为「部分成功」并展示失败清单）
fn send_transfer_failures(
    app: &AppHandle,
    transfer_id: &str,
    transfer_type: &str,
    server_id: &str,
    summary: &TransferSummary,
) {
    if summary.failed.is_empty() {
        return;
    }
    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct FailuresPayload<'a> {
        transfer_id: &'a str,
        r#type: &'a str,
        server_id: &'a str,
        succeeded: u64,
        skipped: u64,
        failures: &'a [TransferFailure],
    }
    let _ = app.emit(
        "transfer:failures",
        FailuresPayload {
            transfer_id,
            r#type: transfer_type,
            server_id,
            succeeded: summary.succeeded,
            skipped: summary.skipped,
            failures: &summary.failed,
        },
    );
}

// 全局注册表：transfer_id -> cancel flag
// 传输开始时 register，SFTP 函数在 chunk 循环中检查 flag，用户点取消时 cancel_transfer 设 flag
// 传输结束（成功/失败/取消）时 unregister，避免内存泄漏
static TRANSFER_CANCEL_REGISTRY: std::sync::OnceLock<Mutex<std::collections::HashMap<String, Arc<AtomicBool>>>> = std::sync::OnceLock::new();

fn cancel_registry() -> &'static Mutex<std::collections::HashMap<String, Arc<AtomicBool>>> {
    TRANSFER_CANCEL_REGISTRY.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

/// 注册一个传输任务，返回其 cancel flag
/// SFTP 函数持有 flag 引用，在 chunk 循环中检查；用户调用 cancel_transfer 时 flag 被置 true
fn register_transfer(transfer_id: &str) -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    // 使用 unwrap_or_else(into_inner) 避免 mutex poison 时整个 SFTP 模块瘫痪
    cancel_registry().lock().unwrap_or_else(|e| e.into_inner()).insert(transfer_id.to_string(), flag.clone());
    flag
}

/// 注销传输任务（传输结束：成功/失败/取消）
fn unregister_transfer(transfer_id: &str) {
    cancel_registry().lock().unwrap_or_else(|e| e.into_inner()).remove(transfer_id);
}

/// RAII safety net for every command that registers a cancel flag. Preflight
/// failures can return before the normal completion path; the guard prevents
/// those branches from leaving a registry entry behind forever.
struct TransferRegistrationGuard {
    transfer_id: String,
}

impl TransferRegistrationGuard {
    fn new(transfer_id: &str) -> Self {
        Self { transfer_id: transfer_id.to_string() }
    }
}

impl Drop for TransferRegistrationGuard {
    fn drop(&mut self) {
        unregister_transfer(&self.transfer_id);
    }
}

/// 取消指定传输任务。返回 true 表示找到并已取消，false 表示传输不存在或已结束
fn cancel_transfer(transfer_id: &str) -> bool {
    if let Some(flag) = cancel_registry().lock().unwrap_or_else(|e| e.into_inner()).get(transfer_id) {
        flag.store(true, Ordering::Relaxed);
        true
    } else {
        false
    }
}

/// 取消所有活跃传输任务。返回取消的任务数量
fn cancel_all_transfers() -> usize {
    let registry = cancel_registry().lock().unwrap_or_else(|e| e.into_inner());
    let mut count = 0;
    for flag in registry.values() {
        flag.store(true, Ordering::Relaxed);
        count += 1;
    }
    count
}

/// 取消传输任务（前端调用）
#[tauri::command]
pub async fn files_cancel_transfer(transfer_id: String) -> Result<bool, String> {
    let found = cancel_transfer(&transfer_id);
    if !found {
        return Ok(false);
    }
    // Do not report cancellation before the worker has left its SFTP I/O. The
    // frontend cleans the temporary file immediately after this command; a
    // short bounded wait prevents that cleanup from racing an in-flight write.
    let deadline = tokio::time::Instant::now() + tokio::time::Duration::from_millis(1500);
    while tokio::time::Instant::now() < deadline {
        let still_registered = cancel_registry()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains_key(&transfer_id);
        if !still_registered {
            break;
        }
        tokio::time::sleep(tokio::time::Duration::from_millis(20)).await;
    }
    Ok(true)
}

/// 取消所有活跃传输任务并等待其在自身会话中完成临时文件清理与注销（前端在应用退出确认时调用）
/// 最多等待 1500ms 兜底，避免任何极端阻塞
#[tauri::command]
pub async fn files_cancel_all_transfers() -> Result<usize, String> {
    let count = cancel_all_transfers();
    if count == 0 {
        return Ok(0);
    }
    // 等待所有活跃传输任务响应取消信号、关闭句柄、删除会话内临时文件并注销自身
    let deadline = tokio::time::Instant::now() + tokio::time::Duration::from_millis(1500);
    while tokio::time::Instant::now() < deadline {
        let remaining = cancel_registry().lock().unwrap_or_else(|e| e.into_inner()).len();
        if remaining == 0 {
            break;
        }
        tokio::time::sleep(tokio::time::Duration::from_millis(20)).await;
    }
    Ok(count)
}

/// 设置全局传输限速（KB/s）
/// kbps=0 表示不限速；前端 store 持久化此值，应用启动时调用一次同步到后端
#[tauri::command]
pub async fn files_set_rate_limit(kbps: u64) -> Result<(), String> {
    crate::ssh::rate_limiter::GLOBAL_RATE_LIMITER.set_limit(kbps);
    Ok(())
}

pub(crate) fn local_mtime_ms(meta: &std::fs::Metadata) -> Option<i64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
}

/// 将无时区信息的远程时间字符串按「客户端本地时区」解释为毫秒时间戳。
/// 注意：远程 ls / FTP 列表常不带时区，若服务端与客户端跨时区，mtime 比较可能有数小时偏差；
/// 带时区的 RFC3339 字符串在 parse_modified_time_ms 中已优先按自身时区解析，不走此处。
/// 彻底修需要服务端时区协商，故此处保持既有行为并在文档标注限制。
fn naive_to_local_ms(naive: chrono::NaiveDateTime) -> i64 {
    use chrono::TimeZone as _;
    if let Some(local_dt) = chrono::Local.from_local_datetime(&naive).single() {
        local_dt.timestamp_millis()
    } else {
        naive.and_utc().timestamp_millis()
    }
}

pub(crate) fn parse_modified_time_ms(raw: &str) -> Option<i64> {
    use chrono::{Datelike as _, NaiveDate, NaiveDateTime};

    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.timestamp_millis());
    }
    for fmt in ["%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"] {
        if let Ok(naive) = NaiveDateTime::parse_from_str(trimmed, fmt) {
            return Some(naive_to_local_ms(naive));
        }
    }

    // 折叠连续空白，兼容 BSD/BusyBox `ls -lA` 与 Windows IIS FTP 列表时间格式
    let collapsed: String = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");

    // Windows IIS / DOS FTP: "MM-DD-YY HH:MMAM/PM" 或 "MM-DD-YYYY HH:MMAM/PM"
    for fmt in ["%m-%d-%y %I:%M%p", "%m-%d-%Y %I:%M%p"] {
        if let Ok(naive) = NaiveDateTime::parse_from_str(&collapsed, fmt) {
            return Some(naive_to_local_ms(naive));
        }
    }

    // BSD / BusyBox `ls -lA`: "Mon DD YYYY" (e.g. "Nov 15 2025")
    if let Ok(date) = NaiveDate::parse_from_str(&collapsed, "%b %e %Y") {
        if let Some(naive) = date.and_hms_opt(0, 0, 0) {
            return Some(naive_to_local_ms(naive));
        }
    }

    // BSD / BusyBox `ls -lA`: "Mon DD HH:MM" (无年份，按 ls 规则推算当年或上一年)
    let now = chrono::Local::now();
    let current_year = now.year();
    let with_curr_year = format!("{} {}", current_year, collapsed);
    if let Ok(mut naive) = NaiveDateTime::parse_from_str(&with_curr_year, "%Y %b %e %H:%M") {
        let mut ts = naive_to_local_ms(naive);
        let one_day_ms = 24 * 3600 * 1000;
        if ts > now.timestamp_millis() + one_day_ms {
            let with_prev_year = format!("{} {}", current_year - 1, collapsed);
            if let Ok(prev_naive) = NaiveDateTime::parse_from_str(&with_prev_year, "%Y %b %e %H:%M") {
                naive = prev_naive;
                ts = naive_to_local_ms(naive);
            }
        }
        return Some(ts);
    }

    None
}

async fn read_remote_gitignore_rules_from_fs(
    resolved_fs: &crate::files::remote_fs::ResolvedRemoteFs,
    entries: &[crate::parsers::FileEntry],
    rel_prefix: &str,
) -> Vec<String> {
    if !crate::validators::should_respect_gitignore() {
        return Vec::new();
    }
    const MAX_GITIGNORE_BYTES: usize = 64 * 1024;
    let Some(gi) = entries.iter().find(|e| !e.is_directory && e.name == ".gitignore") else {
        return Vec::new();
    };
    if gi.size > MAX_GITIGNORE_BYTES as i64 {
        return Vec::new();
    }
    match resolved_fs.read_bytes(&gi.path, MAX_GITIGNORE_BYTES).await {
        Ok(bytes) => {
            let content = String::from_utf8_lossy(&bytes);
            crate::validators::parse_gitignore_content_scoped(&content, rel_prefix)
        }
        Err(_) => Vec::new(),
    }
}

async fn read_remote_gitignore_rules(
    server_id: &str,
    entries: &[crate::parsers::FileEntry],
    rel_prefix: &str,
) -> Vec<String> {
    if !crate::validators::should_respect_gitignore() {
        return Vec::new();
    }
    if !entries.iter().any(|e| !e.is_directory && e.name == ".gitignore") {
        return Vec::new();
    }
    match crate::files::remote_fs::resolve_backend(server_id).await {
        Ok(fs) => read_remote_gitignore_rules_from_fs(&fs, entries, rel_prefix).await,
        Err(_) => Vec::new(),
    }
}

async fn resolve_server_audit_label(server_id: &str) -> String {
    match crate::commands::ssh::load_server_config(server_id).await {
        Ok(s) if !s.name.trim().is_empty() => s.name,
        _ => server_id.to_string(),
    }
}

async fn record_transfer_audit(
    server_name: Option<String>,
    event: &str,
    status: &str,
    details: Option<String>,
) {
    let ev = event.to_string();
    let st = status.to_string();
    let _ = tokio::task::spawn_blocking(move || {
        let _ = crate::db::add_audit_log(
            "transfer",
            server_name.as_deref(),
            &ev,
            &st,
            details.as_deref(),
        );
    })
    .await;
}

/// 设置 SFTP 传输排除过滤规则（包含预设、自定义模式、包含白名单、大小/修改时间/类型范围以及是否遵循 .gitignore）
#[tauri::command]
pub async fn files_set_exclusion_config(
    enabled: bool,
    patterns: Vec<String>,
    respect_gitignore: bool,
    include_patterns: Option<Vec<String>>,
    min_size_bytes: Option<u64>,
    max_size_bytes: Option<u64>,
    min_mtime_ms: Option<i64>,
    max_mtime_ms: Option<i64>,
    file_kinds: Option<Vec<String>>,
) -> Result<(), String> {
    crate::validators::update_exclusion_config(crate::validators::ExclusionConfig {
        enabled,
        patterns,
        respect_gitignore,
        include_patterns: include_patterns.unwrap_or_default(),
        min_size_bytes,
        max_size_bytes,
        min_mtime_ms,
        max_mtime_ms,
        file_kinds: file_kinds.unwrap_or_default(),
    });
    Ok(())
}

/// 全局符号链接（软链接）传输策略：0=Skip(跳过，默认安全), 1=Follow(跟随解析内容)
pub(crate) static SYMLINK_POLICY: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);

/// 设置 SFTP 传输软链接处理策略（"skip" | "follow"）
#[tauri::command]
pub async fn files_set_symlink_policy(policy: String) -> Result<(), String> {
    let val = match policy.to_ascii_lowercase().as_str() {
        "follow" => 1,
        _ => 0, // default "skip"
    };
    SYMLINK_POLICY.store(val, Ordering::Relaxed);
    Ok(())
}

/// 递归搜索远程文件
/// Linux 执行 `find <dir> -name '*<pattern>*' -type f`，Windows 执行 `Get-ChildItem -Recurse`。
/// 返回匹配的文件路径列表（JSON 字符串），限制结果数量为 `max_results`。
#[tauri::command]
pub async fn files_search_recursive(
    server_id: String,
    dir: String,
    pattern: String,
    max_results: i64,
) -> Result<String, String> {
    // 按目标类型校验路径
    let target_type = crate::commands::ssh::load_server_config(&server_id)
        .await
        .map(|s| s.target_type)
        .unwrap_or_else(|_| "linux".to_string());
    let final_dir = if target_type.eq_ignore_ascii_case("windows") {
        crate::targets::windows::validators::posix_to_windows_path(&dir)
    } else {
        dir.clone()
    };
    let path_validation = crate::validators::validate_path_for_target(final_dir.clone(), false, &target_type);
    if !path_validation.valid {
        return Err(path_validation.error.unwrap_or_default());
    }
    let trimmed_pattern = pattern.trim();
    if trimmed_pattern.is_empty() {
        return Ok(serde_json::to_string(&Vec::<String>::new()).unwrap_or_else(|_| "[]".to_string()));
    }
    let max = if max_results <= 0 {
        500
    } else if max_results > 1000 {
        1000
    } else {
        max_results
    };

    let results = if target_type.eq_ignore_ascii_case("windows") {
        let mut list = crate::targets::windows::files::files_search_recursive(
            server_id, final_dir, trimmed_pattern.to_string(), max as usize,
        )
        .await?;
        for path in &mut list {
            *path = crate::targets::windows::validators::windows_to_posix_path(path);
        }
        list
    } else {
        // Linux: find + -name glob
        let escaped_dir = crate::validators::escape_shell_arg(dir);
        let escaped_pattern = crate::validators::escape_shell_arg(format!("*{}*", trimmed_pattern));
        let cmd = format!(
            "find {} -name {} -type f 2>/dev/null | head -n {}",
            escaped_dir, escaped_pattern, max
        );
        let res = ssh_execute_command(&server_id, &cmd).await;
        if res.exit_code != 0 && !res.stdout.is_empty()
            && res.stdout.trim().is_empty() && !res.stderr.trim().is_empty() {
                return Err(format!("Search failed: {}", res.stderr));
            }
        res.stdout
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect()
    };

    serde_json::to_string(&results).map_err(|e| format!("Serialize error: {}", e))
}

// ============================================================
// 远程文件操作
// ============================================================

async fn to_target_path(server_id: &str, path: &str) -> String {
    let target_type = load_target_type(server_id).await;
    if target_type.eq_ignore_ascii_case("windows") {
        crate::targets::windows::validators::posix_to_windows_path(path)
    } else {
        path.to_string()
    }
}

/// 测试 FTP / FTPS 连通性、TLS 握手与登录认证（支持新建与编辑模式自动回退已存密码）
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FtpTestConfigInput {
    pub host: String,
    pub port: u16,
    pub protocol: String,
    #[serde(default)]
    pub tls_mode: Option<String>,
    #[serde(default)]
    pub anonymous: bool,
    #[serde(default)]
    pub use_server_credentials: bool,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub server_username: String,
    #[serde(default)]
    pub server_password: String,
    #[serde(default)]
    pub server_id: Option<String>,
    #[serde(default)]
    pub transfer_mode: Option<String>,
    #[serde(default)]
    pub encoding: Option<String>,
    #[serde(default)]
    pub allow_invalid_certs: bool,
}

#[tauri::command]
pub async fn files_test_ftp_connection(config: FtpTestConfigInput) -> Result<OperationResult, String> {
    let saved_server = if let Some(ref sid) = config.server_id {
        if !sid.trim().is_empty() {
            crate::commands::ssh::load_server_config(sid).await.ok()
        } else {
            None
        }
    } else {
        None
    };

    let (username, password) = if config.anonymous {
        ("anonymous".to_string(), "anonymous@qshell.local".to_string())
    } else if config.use_server_credentials {
        let user = if !config.server_username.trim().is_empty() {
            config.server_username.trim().to_string()
        } else {
            saved_server
                .as_ref()
                .map(|s| s.username.clone())
                .unwrap_or_else(|| "root".to_string())
        };
        let pass = if !config.server_password.is_empty() {
            config.server_password.clone()
        } else {
            saved_server
                .as_ref()
                .and_then(|s| s.password.clone())
                .unwrap_or_default()
        };
        (user, pass)
    } else {
        let user = if !config.username.trim().is_empty() {
            config.username.trim().to_string()
        } else if !config.server_username.trim().is_empty() {
            config.server_username.trim().to_string()
        } else {
            saved_server
                .as_ref()
                .map(|s| s.username.clone())
                .unwrap_or_default()
        };
        let saved_ft_pass = saved_server
            .as_ref()
            .and_then(|s| s.file_transfer_config.as_deref())
            .and_then(crate::ftp::parse_file_transfer_config)
            .map(|c| c.password)
            .filter(|p| !p.is_empty());
        let pass = if !config.password.is_empty() {
            config.password.clone()
        } else if let Some(p) = saved_ft_pass {
            p
        } else if !config.server_password.is_empty() {
            config.server_password.clone()
        } else {
            saved_server
                .as_ref()
                .and_then(|s| s.password.clone())
                .unwrap_or_default()
        };
        (user, pass)
    };

    let proto = config.protocol.trim().to_lowercase();
    let tls_mode = config
        .tls_mode
        .unwrap_or_else(|| "explicit".to_string())
        .to_lowercase();
    let is_ftps = proto == "ftps";
    let implicit_tls = is_ftps && tls_mode == "implicit";
    let port = if config.port > 0 {
        config.port
    } else if implicit_tls {
        990
    } else {
        21
    };

    let resolved = crate::ftp::ResolvedFtpConfig {
        host: config.host.trim().to_string(),
        port,
        is_ftps,
        implicit_tls,
        username,
        password,
        passive_mode: !config
            .transfer_mode
            .unwrap_or_else(|| "passive".to_string())
            .trim()
            .eq_ignore_ascii_case("active"),
        use_gbk: config
            .encoding
            .unwrap_or_else(|| "utf-8".to_string())
            .trim()
            .eq_ignore_ascii_case("gbk"),
        allow_invalid_certs: config.allow_invalid_certs,
        timeout_secs: 15,
    };

    match crate::ftp::ftp_test_connection(resolved).await {
        Ok(msg) => Ok(OperationResult {
            success: true,
            error: None,
            message: Some(msg),
            id: None,
            os_type: None,
            os_info: None,
        }),
        Err(e) => Ok(OperationResult::fail(e)),
    }
}

/// 查询目标服务器当前生效的远程文件系统后端能力（SFTP / SCP 自动降级 / FTP / FTPS）
#[tauri::command]
pub async fn files_get_backend_capabilities(
    server_id: String,
) -> Result<crate::files::remote_fs::RemoteFsCapabilities, String> {
    let fs = crate::files::remote_fs::resolve_backend(&server_id).await?;
    Ok(fs.capabilities())
}

/// 列出远程目录内容
/// 返回 JSON 字符串（FileEntry[]）
#[tauri::command]
pub async fn files_list(server_id: String, dir_path: String) -> Result<String, String> {
    let fs = crate::files::remote_fs::resolve_backend(&server_id).await?;
    let entries = fs.list_dir(&dir_path).await?;
    serde_json::to_string(&entries).map_err(|e| format!("Serialize error: {}", e))
}

/// 列出 Windows 服务器上的所有磁盘盘符
/// 返回 JSON 字符串（string[]），如 ["C:\\","D:\\"]
/// Linux 无盘符概念，直接返回空数组
#[tauri::command]
pub async fn files_list_drives(server_id: String) -> Result<String, String> {
    if crate::ftp::is_ftp_backed_server(&server_id).await {
        return Ok("[]".to_string());
    }
    let target_type = load_target_type(&server_id).await;
    if !target_type.eq_ignore_ascii_case("windows") {
        return Ok(serde_json::to_string(&Vec::<String>::new())
            .unwrap_or_else(|_| "[]".to_string()));
    }
    let drives = crate::targets::windows::files::files_list_drives(server_id).await?;
    serde_json::to_string(&drives).map_err(|e| format!("Serialize error: {}", e))
}

/// 诊断 Windows 服务端的 SFTP 配置
/// 返回 JSON 字符串，包含 status/issues/recommendations
#[tauri::command]
pub async fn files_diagnose_sftp(server_id: String) -> Result<String, String> {
    let target_type = load_target_type(&server_id).await;
    if !target_type.eq_ignore_ascii_case("windows") {
        return Ok(serde_json::json!({
            "server_id": server_id,
            "status": "skipped",
            "issues": [],
            "recommendations": [],
            "message": "SFTP diagnostics only available for Windows servers"
        }).to_string());
    }
    crate::targets::windows::files::diagnose_sftp_config(server_id).await
}

/// 读取远程文件内容
#[tauri::command]
pub async fn files_read(server_id: String, path: String) -> Result<CommandResult, String> {
    let fs = crate::files::remote_fs::resolve_backend(&server_id).await?;
    match &fs {
        crate::files::remote_fs::ResolvedRemoteFs::Ftp { .. }
        | crate::files::remote_fs::ResolvedRemoteFs::Scp { .. } => {
            return match fs.read_bytes(&path, 5 * 1024 * 1024).await {
                Ok(bytes) => match String::from_utf8(bytes) {
                    Ok(s) => Ok(CommandResult::ok(s)),
                    Err(err) => {
                        use base64::Engine as _;
                        let raw = err.into_bytes();
                        Ok(CommandResult::ok(format!(
                            "::base64::{}",
                            base64::engine::general_purpose::STANDARD.encode(&raw)
                        )))
                    }
                },
                Err(e) => Ok(CommandResult::err(e)),
            };
        }
        crate::files::remote_fs::ResolvedRemoteFs::Sftp { target_type, .. } => {
            let content_result = if target_type.eq_ignore_ascii_case("windows") {
                let win_path = crate::targets::windows::validators::posix_to_windows_path(&path);
                crate::targets::windows::files::files_read(server_id, win_path).await
            } else {
                crate::targets::linux::files::files_read(server_id, path).await
            };
            match content_result {
                Ok(content) => Ok(CommandResult::ok(content)),
                Err(e) => Ok(CommandResult::err(e)),
            }
        }
    }
}

/// 读取远程二进制文件为 base64 字符串
#[tauri::command]
pub async fn files_read_binary(server_id: String, path: String) -> Result<String, String> {
    let fs = crate::files::remote_fs::resolve_backend(&server_id).await?;
    match &fs {
        crate::files::remote_fs::ResolvedRemoteFs::Ftp { .. }
        | crate::files::remote_fs::ResolvedRemoteFs::Scp { .. } => {
            use base64::Engine as _;
            let bytes = fs.read_bytes(&path, 10 * 1024 * 1024).await?;
            Ok(base64::engine::general_purpose::STANDARD.encode(&bytes))
        }
        crate::files::remote_fs::ResolvedRemoteFs::Sftp { target_type, .. } => {
            let final_path = if target_type.eq_ignore_ascii_case("windows") {
                crate::targets::windows::validators::posix_to_windows_path(&path)
            } else {
                path.clone()
            };
            let path_validation =
                crate::validators::validate_path_for_target(final_path.clone(), false, target_type);
            if !path_validation.valid {
                return Err(path_validation.error.unwrap_or_default());
            }
            crate::ssh::manager::sftp_read_file_base64(&server_id, &final_path).await
        }
    }
}

/// 分块流式读取远程文件指定字节区间（单次上限 4MB）
#[tauri::command]
pub async fn files_read_chunk(
    server_id: String,
    path: String,
    offset: u64,
    len: u64,
) -> Result<crate::files::remote_fs::FileChunkResult, String> {
    let fs = crate::files::remote_fs::resolve_backend(&server_id).await?;
    fs.read_range(&path, offset, len).await
}

/// 写入远程文件
/// content 支持 ::base64:: 前缀（二进制安全）
#[tauri::command]
pub async fn files_write(
    server_id: String,
    path: String,
    content: String,
) -> Result<CommandResult, String> {
    let fs = crate::files::remote_fs::resolve_backend(&server_id).await?;
    fs.write_text_or_base64(&path, content).await
}

/// 创建远程目录
#[tauri::command]
pub async fn files_mkdir(server_id: String, path: String) -> Result<CommandResult, String> {
    let fs = crate::files::remote_fs::resolve_backend(&server_id).await?;
    fs.mkdir(&path).await
}

/// 删除远程文件或目录
/// 受限读取本地图片文件用于目录缩略图（仅允许图片扩展名且限制 5MB，避免开放 assetProtocol["**"]）。
#[tauri::command]
pub async fn files_read_local_thumbnail(path: String) -> Result<String, String> {
    const MAX_LOCAL_THUMBNAIL_BYTES: u64 = 5 * 1024 * 1024;
    let p = std::path::Path::new(&path);
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "ico" | "avif" | "svg"
    ) {
        return Err("Unsupported thumbnail extension".into());
    }
    let meta = tokio::fs::metadata(p)
        .await
        .map_err(|e| format!("Failed to stat thumbnail file: {}", e))?;
    if !meta.is_file() {
        return Err("Not a regular file".into());
    }
    if meta.len() > MAX_LOCAL_THUMBNAIL_BYTES {
        return Err("Local thumbnail exceeds 5MB limit".into());
    }
    let bytes = tokio::fs::read(p)
        .await
        .map_err(|e| format!("Failed to read thumbnail file: {}", e))?;
    if bytes.len() as u64 > MAX_LOCAL_THUMBNAIL_BYTES {
        return Err("Local thumbnail exceeds 5MB limit".into());
    }
    use base64::Engine as _;
    Ok(base64::engine::general_purpose::STANDARD.encode(&bytes))
}

#[tauri::command]
pub async fn files_delete(server_id: String, path: String) -> Result<CommandResult, String> {
    let server_label = resolve_server_audit_label(&server_id).await;
    let fs = match crate::files::remote_fs::resolve_backend(&server_id).await {
        Ok(fs) => fs,
        Err(e) => {
            record_transfer_audit(
                Some(server_label),
                "删除文件",
                "failed",
                Some(format!("path={}, error={}", path, e)),
            )
            .await;
            return Err(e);
        }
    };
    let res = fs.delete(&path).await;
    match &res {
        Ok(cmd) if cmd.exit_code == 0 => {
            record_transfer_audit(
                Some(server_label),
                "删除文件",
                "success",
                Some(format!("path={}", path)),
            )
            .await;
        }
        Ok(cmd) => {
            record_transfer_audit(
                Some(server_label),
                "删除文件",
                "failed",
                Some(format!("path={}, error={}", path, cmd.stderr)),
            )
            .await;
        }
        Err(e) => {
            record_transfer_audit(
                Some(server_label),
                "删除文件",
                "failed",
                Some(format!("path={}, error={}", path, e)),
            )
            .await;
        }
    }
    res
}

/// 重命名/移动远程文件
#[tauri::command]
pub async fn files_rename(
    server_id: String,
    old_path: String,
    new_path: String,
) -> Result<CommandResult, String> {
    let server_label = resolve_server_audit_label(&server_id).await;
    let fs = match crate::files::remote_fs::resolve_backend(&server_id).await {
        Ok(fs) => fs,
        Err(e) => {
            record_transfer_audit(
                Some(server_label),
                "重命名/移动文件",
                "failed",
                Some(format!("{} -> {}, error={}", old_path, new_path, e)),
            )
            .await;
            return Err(e);
        }
    };
    let res = fs.rename(&old_path, &new_path).await;
    match &res {
        Ok(cmd) if cmd.exit_code == 0 => {
            record_transfer_audit(
                Some(server_label),
                "重命名/移动文件",
                "success",
                Some(format!("{} -> {}", old_path, new_path)),
            )
            .await;
        }
        Ok(cmd) => {
            record_transfer_audit(
                Some(server_label),
                "重命名/移动文件",
                "failed",
                Some(format!("{} -> {}, error={}", old_path, new_path, cmd.stderr)),
            )
            .await;
        }
        Err(e) => {
            record_transfer_audit(
                Some(server_label),
                "重命名/移动文件",
                "failed",
                Some(format!("{} -> {}, error={}", old_path, new_path, e)),
            )
            .await;
        }
    }
    res
}

/// 获取远程文件权限
#[tauri::command]
pub async fn files_get_permissions(
    server_id: String,
    path: String,
) -> Result<CommandResult, String> {
    match crate::files::remote_fs::resolve_backend(&server_id).await? {
        crate::files::remote_fs::ResolvedRemoteFs::Ftp { .. } => return Ok(CommandResult::ok("755")),
        crate::files::remote_fs::ResolvedRemoteFs::Scp { .. } => {
            let scp_target_type = load_target_type(&server_id).await;
            let validation =
                crate::validators::validate_path_for_target(path.clone(), false, &scp_target_type);
            if !validation.valid {
                return Ok(CommandResult::err(validation.error.unwrap_or_else(|| "Invalid path".into())));
            }
            return match crate::files::scp::scp_get_permissions(&server_id, &path).await {
                Ok(msg) => Ok(CommandResult::ok(msg)),
                Err(e) => Ok(CommandResult::err(e)),
            };
        }
        crate::files::remote_fs::ResolvedRemoteFs::Sftp { .. } => {}
    }
    let target_type = load_target_type(&server_id).await;
    let result = if target_type.eq_ignore_ascii_case("windows") {
        let win_path = crate::targets::windows::validators::posix_to_windows_path(&path);
        crate::targets::windows::files::files_get_permissions(server_id, win_path).await
    } else {
        crate::targets::linux::files::files_get_permissions(server_id, path).await
    };
    match result {
        Ok(msg) => Ok(CommandResult::ok(msg)),
        Err(e) => Ok(CommandResult::err(e)),
    }
}

/// 设置远程文件权限
#[tauri::command]
pub async fn files_set_permissions(
    server_id: String,
    path: String,
    mode: String,
    recursive: Option<bool>,
) -> Result<CommandResult, String> {
    let fs = crate::files::remote_fs::resolve_backend(&server_id).await?;
    fs.set_permissions(&path, &mode, recursive.unwrap_or(false)).await
}

/// 备份远程文件（创建 .bak 副本）
#[tauri::command]
pub async fn files_backup(server_id: String, path: String) -> Result<CommandResult, String> {
    let fs = crate::files::remote_fs::resolve_backend(&server_id).await?;
    fs.backup(&path).await
}

/// 修改文件属主/属组 (chown)
#[tauri::command]
pub async fn files_chown(
    server_id: String,
    path: String,
    owner: String,
    group: String,
    recursive: bool,
) -> Result<CommandResult, String> {
    let target_type = load_target_type(&server_id).await;
    let result = if target_type.eq_ignore_ascii_case("windows") {
        let win_path = crate::targets::windows::validators::posix_to_windows_path(&path);
        crate::targets::windows::files::files_chown(server_id, win_path, owner, group, recursive).await
    } else {
        crate::targets::linux::files::files_chown(server_id, path, owner, group, recursive).await
    };
    match result {
        Ok(msg) => Ok(CommandResult::ok(msg)),
        Err(e) => Ok(CommandResult::err(e)),
    }
}

/// 创建符号链接 (ln -s)
#[tauri::command]
pub async fn files_create_symlink(
    server_id: String,
    target: String,
    link_path: String,
) -> Result<CommandResult, String> {
    match crate::files::remote_fs::resolve_backend(&server_id).await? {
        crate::files::remote_fs::ResolvedRemoteFs::Ftp { .. } => {
            return Ok(CommandResult::err("FTP/FTPS does not support symbolic links"));
        }
        crate::files::remote_fs::ResolvedRemoteFs::Scp { .. } => {
            let scp_target_type = load_target_type(&server_id).await;
            // link_path 是实际写入点，必须与 SFTP 分支同样拒绝穿越与非法字符；
            // target 允许相对路径（ln -s 标准用法），且 scp 模块已用 escape_shell_arg 防注入。
            let link_validation =
                crate::validators::validate_path_for_target(link_path.clone(), false, &scp_target_type);
            if !link_validation.valid {
                return Ok(CommandResult::err(link_validation.error.unwrap_or_else(|| "Invalid link path".into())));
            }
            return crate::files::scp::scp_create_symlink(&server_id, &target, &link_path).await;
        }
        crate::files::remote_fs::ResolvedRemoteFs::Sftp { .. } => {}
    }
    let target_type = load_target_type(&server_id).await;
    let result = if target_type.eq_ignore_ascii_case("windows") {
        let win_target = crate::targets::windows::validators::posix_to_windows_path(&target);
        let win_link = crate::targets::windows::validators::posix_to_windows_path(&link_path);
        crate::targets::windows::files::files_create_symlink(server_id, win_target, win_link).await
    } else {
        crate::targets::linux::files::files_create_symlink(server_id, target, link_path).await
    };
    match result {
        Ok(msg) => Ok(CommandResult::ok(msg)),
        Err(e) => Ok(CommandResult::err(e)),
    }
}

/// 获取文件详细属性信息 (stat)
/// 返回 JSON 字符串
#[tauri::command]
pub async fn files_stat_info(server_id: String, path: String) -> Result<String, String> {
    let fs = crate::files::remote_fs::resolve_backend(&server_id).await?;
    fs.stat_info(&path).await
}

// ============================================================
// 本地文件系统
// ============================================================

/// 获取系统根目录（用于本地文件选择器）
#[tauri::command]
pub async fn files_get_system_roots() -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(files::local::get_system_roots)
        .await
        .map_err(|e| format!("Failed to get system roots: {}", e))?
}

/// 获取快捷访问目录（桌面、下载、文档等）
#[tauri::command]
pub async fn files_get_quick_access() -> Result<String, String> {
    tokio::task::spawn_blocking(files::local::get_quick_access)
        .await
        .map_err(|e| format!("Failed to get quick access: {}", e))?
}

/// 列出本地目录内容
#[tauri::command]
pub async fn files_list_local_directory(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || files::local::list_local_directory(path))
        .await
        .map_err(|e| format!("Failed to list local directory: {}", e))?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFileStat {
    pub is_file: bool,
    pub is_directory: bool,
    pub size: u64,
}

const MAX_LOCAL_CHUNK_BYTES: usize = 16 * 1024 * 1024;

/// 在受控白名单路径规则下创建本地目录（阻止路径穿越与核心应用存储目录）
#[tauri::command]
pub async fn files_local_mkdir(path: String, recursive: Option<bool>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let validated = super::app_paths::validate_local_file_path(&path)?;
        if recursive.unwrap_or(false) {
            std::fs::create_dir_all(&validated)
        } else {
            std::fs::create_dir(&validated)
        }
        .map_err(|e| format!("Failed to create directory: {}", e))
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// 在受控白名单路径规则下重命名/移动本地文件或目录
#[tauri::command]
pub async fn files_local_rename(old_path: String, new_path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let validated_old = super::app_paths::validate_local_file_path(&old_path)?;
        let validated_new = super::app_paths::validate_local_file_path(&new_path)?;
        std::fs::rename(&validated_old, &validated_new)
            .map_err(|e| format!("Failed to rename file: {}", e))
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// 在受控白名单路径规则下删除本地文件或目录（拒绝根目录与核心敏感路径）
#[tauri::command]
pub async fn files_local_remove(path: String, recursive: Option<bool>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let validated = super::app_paths::validate_local_file_path(&path)?;
        if validated.parent().is_none() {
            return Err("Refusing to remove filesystem root path".to_string());
        }
        let meta = std::fs::symlink_metadata(&validated)
            .map_err(|e| format!("Failed to inspect target: {}", e))?;
        if meta.file_type().is_dir() {
            if recursive.unwrap_or(false) {
                std::fs::remove_dir_all(&validated)
            } else {
                std::fs::remove_dir(&validated)
            }
        } else {
            std::fs::remove_file(&validated)
        }
        .map_err(|e| format!("Failed to remove target: {}", e))
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// 按偏移与字节上限分块读取本地文件（Hex 预览与二进制 Diff 专用）
#[tauri::command]
pub async fn files_local_read_chunk(
    path: String,
    offset: u64,
    len: u32,
) -> Result<tauri::ipc::Response, String> {
    let bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        use std::io::{Read, Seek, SeekFrom};
        let validated = super::app_paths::validate_local_file_path(&path)?;
        let requested = (len as usize).min(MAX_LOCAL_CHUNK_BYTES);
        if requested == 0 {
            return Ok(Vec::new());
        }
        let mut file = std::fs::File::open(&validated)
            .map_err(|e| format!("Failed to open file: {}", e))?;
        if offset > 0 {
            file.seek(SeekFrom::Start(offset))
                .map_err(|e| format!("Failed to seek file: {}", e))?;
        }
        let mut buf = vec![0u8; requested];
        let mut total = 0usize;
        while total < requested {
            let n = file
                .read(&mut buf[total..])
                .map_err(|e| format!("Failed to read file chunk: {}", e))?;
            if n == 0 {
                break;
            }
            total += n;
        }
        buf.truncate(total);
        Ok(buf)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))??;

    Ok(tauri::ipc::Response::new(bytes))
}

/// 读取本地路径的轻量文件属性（isFile / isDirectory / size）
#[tauri::command]
pub async fn files_local_stat(path: String) -> Result<LocalFileStat, String> {
    tokio::task::spawn_blocking(move || -> Result<LocalFileStat, String> {
        let validated = super::app_paths::validate_local_file_path(&path)?;
        let meta = std::fs::metadata(&validated)
            .map_err(|e| format!("Failed to stat file: {}", e))?;
        Ok(LocalFileStat {
            is_file: meta.is_file(),
            is_directory: meta.is_dir(),
            size: meta.len(),
        })
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// 目录树扫描条目（用于目录差异比对与一键同步向导）
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncFileItem {
    pub relative_path: String,
    pub name: String,
    pub is_directory: bool,
    pub size: i64,
    pub modified_time: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncScanTreeProgress {
    pub server_id: Option<String>,
    pub current_path: String,
    pub count: usize,
}

fn scan_local_tree_inner(
    app: &AppHandle,
    base_path: &str,
    max_depth: u32,
    max_files: usize,
) -> Result<Vec<SyncFileItem>, String> {
    let mut results = Vec::new();
    let root = std::path::Path::new(base_path);
    if !root.exists() {
        return Err(format!("Local path does not exist: {}", base_path));
    }
    let norm_base = base_path.trim_end_matches(['/', '\\']).replace('\\', "/");
    let mut visited_dirs = std::collections::HashSet::new();
    if let Ok(canon) = std::fs::canonicalize(root) {
        visited_dirs.insert(canon);
    }
    let symlink_policy = SYMLINK_POLICY.load(Ordering::Relaxed);
    let mut queue = std::collections::VecDeque::new();
    queue.push_back((root.to_path_buf(), 0u32, Vec::<String>::new(), String::new()));

    while let Some((dir_path, depth, extra_rules, rel_prefix)) = queue.pop_front() {
        let _ = app.emit("files:scan-tree-progress", SyncScanTreeProgress {
            server_id: None,
            current_path: dir_path.to_string_lossy().to_string(),
            count: results.len(),
        });
        if depth > max_depth || results.len() >= max_files {
            // 截断后的结果不完整：若继续返回，目录同步会把「未扫描到的文件」
            // 误判为「仅存在于另一端」并在镜像删除模式下删除它们。
            // 因此显式失败，由前端禁止执行同步。
            return Err(format!(
                "目录树超过扫描上限（层数 {} / 文件数 {}），结果不完整，已中止扫描；请缩小目录范围或提高上限后重试",
                max_depth, max_files
            ));
        }
        let dir_rules = crate::validators::parse_gitignore_in_dir_scoped(&dir_path, &rel_prefix);
        let mut current_rules = extra_rules;
        if !dir_rules.is_empty() {
            current_rules.extend(dir_rules);
        }
        let read_dir = match std::fs::read_dir(&dir_path) {
            Ok(rd) => rd,
            Err(err) => {
                if depth == 0 {
                    return Err(format!("Failed to list directory '{}': {}", base_path, err));
                }
                continue;
            }
        };
        for entry in read_dir.flatten() {
            let file_name = entry.file_name().to_string_lossy().to_string();
            if file_name == "." || file_name == ".." {
                continue;
            }
            let path_buf = entry.path();
            // 先检查 entry.file_type()（不跟随符号链接），避免 .metadata() 在悬空软链或 skip 策略下误跟随/报错
            let ft = match entry.file_type() {
                Ok(ft) => ft,
                Err(_) => continue,
            };
            if ft.is_symlink() && symlink_policy == 0 {
                continue;
            }
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            let is_dir = meta.is_dir();
            if is_dir {
                if let Ok(canon) = std::fs::canonicalize(&path_buf) {
                    if !visited_dirs.insert(canon) {
                        continue;
                    }
                }
            }
            let full_str = path_buf.to_string_lossy().replace('\\', "/");
            let rel = if full_str.starts_with(&norm_base) {
                full_str[norm_base.len()..].trim_start_matches('/').to_string()
            } else {
                file_name.clone()
            };
            if rel.is_empty() {
                continue;
            }
            let mtime_ms = local_mtime_ms(&meta);
            let size_u64 = if is_dir { None } else { Some(meta.len()) };

            if is_dir {
                if crate::validators::is_ignored_entry(&file_name, &rel, true, &current_rules) {
                    continue;
                }
                if depth + 1 <= max_depth && results.len() < max_files {
                    queue.push_back((path_buf, depth + 1, current_rules.clone(), rel.clone()));
                }
                if !crate::validators::should_transfer_entry(
                    &file_name,
                    &rel,
                    true,
                    None,
                    mtime_ms,
                    &current_rules,
                ) {
                    continue;
                }
            } else if !crate::validators::should_transfer_entry(
                &file_name,
                &rel,
                false,
                size_u64,
                mtime_ms,
                &current_rules,
            ) {
                continue;
            }

            let size = if is_dir { 0 } else { meta.len() as i64 };
            let modified = meta.modified().ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let modified_str = if modified > 0 {
                let dt = chrono::DateTime::from_timestamp(modified as i64, 0).unwrap_or_default();
                let local_dt = chrono::DateTime::<chrono::Local>::from(dt);
                local_dt.format("%Y-%m-%d %H:%M:%S").to_string()
            } else {
                String::new()
            };

            results.push(SyncFileItem {
                relative_path: rel,
                name: file_name,
                is_directory: is_dir,
                size,
                modified_time: modified_str,
            });
        }
    }

    Ok(results)
}

async fn resolve_remote_canonical_dir(
    resolved_fs: &crate::files::remote_fs::ResolvedRemoteFs,
    server_id: &str,
    dir_path: &str,
) -> String {
    match resolved_fs {
        crate::files::remote_fs::ResolvedRemoteFs::Sftp { target_type, .. } => {
            let sftp_path = if target_type.eq_ignore_ascii_case("windows") {
                crate::targets::windows::path_resolver::PathResolver::to_sftp(dir_path)
            } else {
                dir_path.to_string()
            };
            crate::ssh::manager::sftp_canonicalize(server_id, &sftp_path)
                .await
                .unwrap_or_else(|_| dir_path.trim_end_matches('/').replace('\\', "/"))
        }
        crate::files::remote_fs::ResolvedRemoteFs::Scp { .. } => {
            let escaped = crate::validators::escape_shell_arg(dir_path.to_string());
            let cmd = format!("realpath -- {0} 2>/dev/null || readlink -f -- {0} 2>/dev/null", escaped);
            let res = ssh_execute_command(server_id, &cmd).await;
            let trimmed = res.stdout.trim();
            if res.exit_code == 0 && !trimmed.is_empty() {
                trimmed.to_string()
            } else {
                dir_path.trim_end_matches('/').replace('\\', "/")
            }
        }
        crate::files::remote_fs::ResolvedRemoteFs::Ftp { .. } => {
            // FTP 的 PWD 规范化需要独立连接（ftp_list_dir_with_canonical 内部已用于自身递归），
            // 此处仅做字符串规范化。FTP 服务端软链接行为各异且 files_create_symlink 在 FTP 上
            // 本来就不支持，循环环检测对 FTP 为尽力而为；S2S/同步向导已对 FTP 能力做降级说明。
            dir_path.trim_end_matches('/').replace('\\', "/")
        }
    }
}

async fn resolve_remote_symlink_target(
    resolved_fs: &crate::files::remote_fs::ResolvedRemoteFs,
    server_id: &str,
    path: &str,
) -> Option<(bool, i64)> {
    match resolved_fs {
        crate::files::remote_fs::ResolvedRemoteFs::Sftp { target_type, .. } => {
            let sftp_path = if target_type.eq_ignore_ascii_case("windows") {
                crate::targets::windows::path_resolver::PathResolver::to_sftp(path)
            } else {
                path.to_string()
            };
            let meta = crate::ssh::manager::sftp_stat(server_id, &sftp_path).await.ok()?;
            Some((meta.is_dir(), meta.len().min(i64::MAX as u64) as i64))
        }
        crate::files::remote_fs::ResolvedRemoteFs::Scp { .. } => {
            let (is_dir, sz) = crate::files::scp::scp_stat_basic(server_id, path).await.ok()?;
            Some((is_dir, sz.min(i64::MAX as u64) as i64))
        }
        crate::files::remote_fs::ResolvedRemoteFs::Ftp { cfg, .. } => {
            let (is_dir, sz) = crate::ftp::ftp_stat_basic(cfg, path).await.ok()?;
            Some((is_dir, sz.min(i64::MAX as u64) as i64))
        }
    }
}

async fn scan_remote_tree_inner(
    app: &AppHandle,
    server_id: &str,
    base_path: &str,
    max_depth: u32,
    max_files: usize,
) -> Result<Vec<SyncFileItem>, String> {
    let mut results = Vec::new();
    let norm_base = base_path.trim_end_matches(['/', '\\']).replace('\\', "/");
    let resolved_fs = crate::files::remote_fs::resolve_backend(server_id).await?;
    let symlink_policy = SYMLINK_POLICY.load(Ordering::Relaxed);
    let mut visited_dirs = std::collections::HashSet::new();
    visited_dirs.insert(resolve_remote_canonical_dir(&resolved_fs, server_id, base_path).await);

    let mut queue = std::collections::VecDeque::new();
    queue.push_back((base_path.to_string(), 0u32, Vec::<String>::new(), String::new()));

    while let Some((dir_path, depth, extra_rules, rel_prefix)) = queue.pop_front() {
        let _ = app.emit("files:scan-tree-progress", SyncScanTreeProgress {
            server_id: Some(server_id.to_string()),
            current_path: dir_path.clone(),
            count: results.len(),
        });
        if depth > max_depth || results.len() >= max_files {
            // 截断后的结果不完整：若继续返回，目录同步会把「未扫描到的文件」
            // 误判为「仅存在于另一端」并在镜像删除模式下删除它们。
            // 因此显式失败，由前端禁止执行同步。
            return Err(format!(
                "目录树超过扫描上限（层数 {} / 文件数 {}），结果不完整，已中止扫描；请缩小目录范围或提高上限后重试",
                max_depth, max_files
            ));
        }

        let entries = match resolved_fs.list_dir(&dir_path).await {
            Ok(e) => e,
            Err(err) => {
                if depth == 0 {
                    return Err(format!("Failed to list directory '{}': {}", dir_path, err));
                }
                continue;
            }
        };

        let dir_rules = read_remote_gitignore_rules_from_fs(&resolved_fs, &entries, &rel_prefix).await;
        let mut current_rules = extra_rules;
        if !dir_rules.is_empty() {
            current_rules.extend(dir_rules);
        }

        for mut entry in entries {
            if entry.name == "." || entry.name == ".." {
                continue;
            }
            if entry.is_symlink {
                if symlink_policy == 0 {
                    continue;
                }
                if let Some((is_dir, sz)) =
                    resolve_remote_symlink_target(&resolved_fs, server_id, &entry.path).await
                {
                    entry.is_directory = is_dir;
                    if !is_dir && sz > 0 {
                        entry.size = sz;
                    }
                } else {
                    continue;
                }
            }
            let full_str = entry.path.trim_end_matches(['/', '\\']).replace('\\', "/");
            let rel = if full_str.starts_with(&norm_base) {
                full_str[norm_base.len()..].trim_start_matches('/').to_string()
            } else {
                entry.name.clone()
            };
            if rel.is_empty() {
                continue;
            }
            let mtime_ms = parse_modified_time_ms(&entry.modified_time);
            let size_u64 = if entry.is_directory {
                None
            } else {
                Some(entry.size.max(0) as u64)
            };

            if entry.is_directory {
                if crate::validators::is_ignored_entry(&entry.name, &rel, true, &current_rules) {
                    continue;
                }
                let canon_sub = resolve_remote_canonical_dir(&resolved_fs, server_id, &entry.path).await;
                if !visited_dirs.insert(canon_sub) {
                    continue;
                }
                if depth + 1 <= max_depth && results.len() < max_files {
                    queue.push_back((entry.path, depth + 1, current_rules.clone(), rel.clone()));
                }
                if !crate::validators::should_transfer_entry(
                    &entry.name,
                    &rel,
                    true,
                    None,
                    mtime_ms,
                    &current_rules,
                ) {
                    continue;
                }
            } else if !crate::validators::should_transfer_entry(
                &entry.name,
                &rel,
                false,
                size_u64,
                mtime_ms,
                &current_rules,
            ) {
                continue;
            }

            results.push(SyncFileItem {
                relative_path: rel,
                name: entry.name,
                is_directory: entry.is_directory,
                size: entry.size,
                modified_time: entry.modified_time,
            });
        }
    }

    Ok(results)
}

/// 递归扫描指定本地或远程目录树，返回所有文件与子目录的相对路径元数据清单
#[tauri::command]
pub async fn files_scan_directory_tree(
    app: AppHandle,
    server_id: Option<String>,
    base_path: String,
    max_depth: Option<u32>,
    max_files: Option<usize>,
) -> Result<Vec<SyncFileItem>, String> {
    let depth = max_depth.unwrap_or(20);
    let limit = max_files.unwrap_or(50_000);

    match server_id {
        None => {
            let app_clone = app.clone();
            tokio::task::spawn_blocking(move || {
                scan_local_tree_inner(&app_clone, &base_path, depth, limit)
            })
            .await
            .map_err(|e| e.to_string())?
        }
        Some(sid) => {
            scan_remote_tree_inner(&app, &sid, &base_path, depth, limit).await
        }
    }
}

/// 校验并解压本地或远程压缩文件。server_id=None 表示左侧本地文件。
/// 容器归档解压到同级同名目录；单文件压缩（gz/bz2/xz）解压为同级去后缀文件。
#[tauri::command]
pub async fn files_extract_archive(app: AppHandle, server_id: Option<String>, path: String, conflict_action: Option<String>) -> Result<OperationResult, String> {
    let (kind, base_destination) = match validate_archive_path(&path) {
        Ok(value) => value,
        Err(error) => return Ok(OperationResult::fail(error)),
    };

    if let Some(server_id) = server_id {
        let target_type = load_target_type(&server_id).await;
        let validation = crate::validators::validate_path_for_target(path.clone(), false, &target_type);
        if !validation.valid {
            return Ok(OperationResult::fail(validation.error.unwrap_or_else(|| "Invalid archive path".to_string())));
        }

        let resolved_fs = crate::files::remote_fs::resolve_backend(&server_id).await?;
        let is_scp = match resolved_fs {
            crate::files::remote_fs::ResolvedRemoteFs::Ftp { .. } => {
                return Ok(OperationResult::fail("Archive extraction is not supported over FTP/FTPS"));
            }
            crate::files::remote_fs::ResolvedRemoteFs::Scp { .. } => true,
            crate::files::remote_fs::ResolvedRemoteFs::Sftp { .. } => false,
        };

        // 读取文件头，确保扩展名与实际格式一致。
        let normalized_archive = path.replace('\\', "/");
        let sftp_opt: Option<Arc<russh_sftp::client::SftpSession>> = if is_scp {
            let header = crate::files::scp::scp_read_prefix_bytes(&server_id, &normalized_archive, 512)
                .await
                .map_err(|e| format!("Cannot read archive header: {}", e))?;
            if !archive_magic_matches(kind, &header) {
                return Ok(OperationResult::fail("Archive extension does not match the actual file format"));
            }
            None
        } else {
            let conn = crate::ssh::manager::SshManager::global().get_connection(&server_id).map_err(|e| e.to_string())?;
            let sftp = conn.create_sftp_session().await.map_err(|e| format!("SFTP session failed: {}", e))?;
            let archive_bytes = crate::ssh::sftp_encoding::encode_sftp_path(&server_id, &normalized_archive).await;
            let mut file = sftp.open_bytes(&archive_bytes).await.map_err(|e| format!("Cannot open archive: {}", e))?;
            let mut header = vec![0u8; 512];
            let read = file.read(&mut header).await.map_err(|e| format!("Cannot read archive header: {}", e))?;
            let _ = file.shutdown().await;
            header.truncate(read);
            if !archive_magic_matches(kind, &header) {
                return Ok(OperationResult::fail("Archive extension does not match the actual file format"));
            }
            Some(sftp)
        };

        let is_windows = target_type.eq_ignore_ascii_case("windows");
        let mut destination = base_destination.clone();
        let exists = |candidate: &str| {
            let session_opt = sftp_opt.clone();
            let srv = server_id.clone();
            let raw_candidate = candidate.to_string();
            let normalized = candidate.replace('\\', "/");
            async move {
                if let Some(session) = session_opt {
                    let cand_bytes = crate::ssh::sftp_encoding::encode_sftp_path(&srv, &normalized).await;
                    session.metadata_bytes(&cand_bytes).await.is_ok()
                } else if is_windows {
                    let win_cand = crate::targets::windows::validators::posix_to_windows_path(&raw_candidate);
                    let ps_script = format!(
                        "if (Test-Path -LiteralPath '{}') {{ exit 0 }} else {{ exit 1 }}",
                        win_cand.replace('\'', "''")
                    );
                    ssh_execute_command(&srv, &crate::validators::build_powershell_command(&ps_script)).await.exit_code == 0
                } else {
                    let cmd = format!("test -e -- {}", crate::validators::escape_shell_arg(normalized));
                    ssh_execute_command(&srv, &cmd).await.exit_code == 0
                }
            }
        };
        if exists(&destination).await {
            match conflict_action.as_deref() {
                None => return Ok(OperationResult {
                    success: false,
                    error: Some("EXTRACT_TARGET_EXISTS".to_string()),
                    message: Some(destination),
                    id: None, os_type: None, os_info: None,
                }),
                Some("keep") => {
                    let backup_base = format!("{}_bak", base_destination);
                    destination = backup_base.clone();
                    let mut index = 2u32;
                    while exists(&destination).await {
                        destination = format!("{}_{}", backup_base, index);
                        index += 1;
                    }
                }
                // 覆盖=解压到现有目录并覆盖同名文件，不删除目录中归档未包含的文件。
                Some("overwrite") => {}
                _ => return Ok(OperationResult::fail("Invalid extraction conflict action")),
            }
        }

        // 远程 Windows 上定位 7z：优先 PATH，其次官方默认安装目录（7-Zip 安装器默认不写 PATH）。
        // 定位结果存入 $tool，供后续列表/解压脚本复用（& $tool ...）。
        let win_7z_locator = "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;$tool=$null;$cmd=Get-Command 7z -ErrorAction SilentlyContinue;if($cmd){$tool=$cmd.Source}else{$cand=Join-Path $env:ProgramFiles '7-Zip\\7z.exe';if(Test-Path $cand){$tool=$cand}};if(-not $tool){throw '7-Zip is required for this archive format'}";
        if is_windows && matches!(kind, ArchiveKind::SevenZip | ArchiveKind::Rar | ArchiveKind::Gz | ArchiveKind::Bz2 | ArchiveKind::Xz) {
            let probe = format!("{};if($tool){{Write-Output '__SW_TOOL_OK__'}}else{{Write-Output '__SW_TOOL_MISSING__'}}", win_7z_locator);
            let checked = ssh_execute_command(&server_id, &crate::validators::build_powershell_command(&probe)).await;
            if !checked.stdout.contains("__SW_TOOL_OK__") {
                // 远程 Windows 上 7z/rar/gz/bz2/xz 全部依赖 7-Zip，提示与实际安装内容保持一致
                return Ok(extraction_tool_missing("7z"));
            }
        } else if !is_windows {
            let checked = ssh_execute_command(&server_id, linux_extraction_tool_probe(kind)).await;
            if !checked.stdout.contains("__SW_TOOL_OK__") {
                return Ok(extraction_tool_missing(extraction_tool_label(kind)));
            }
        }
        if is_windows && archive_is_container(kind) {
            let archive = path.replace('\'', "''");
            let list_script = match kind {
                ArchiveKind::Zip => format!("[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;$a='{}';Add-Type -AssemblyName System.IO.Compression.FileSystem;$z=[IO.Compression.ZipFile]::OpenRead($a);try{{$z.Entries|ForEach-Object{{$_.FullName}}}}finally{{$z.Dispose()}}", archive),
                ArchiveKind::Tar | ArchiveKind::TarGz | ArchiveKind::TarBz2 | ArchiveKind::TarXz => format!("tar -tf '{}'", archive),
                ArchiveKind::SevenZip | ArchiveKind::Rar => format!("{};& $tool l -slt -sccUTF-8 '{}'|Where-Object{{$_ -like 'Path = *'}}|Select-Object -Skip 1|ForEach-Object{{$_.Substring(7)}}", win_7z_locator, archive),
                _ => String::new(),
            };
            let marked_list_script = format!("{};Write-Output '__SW_LIST_OK__'", list_script);
            let listed = ssh_execute_command(&server_id, &crate::validators::build_powershell_command(&marked_list_script)).await;
            if !listed.stdout.contains("__SW_LIST_OK__") {
                return Ok(OperationResult::fail(if listed.stderr.trim().is_empty() { listed.stdout } else { listed.stderr }));
            }
            let entries = listed.stdout.replace("__SW_LIST_OK__", "");
            if !archive_entries_are_safe(&entries) {
                return Ok(OperationResult::fail("Unsafe path found in archive; extraction was blocked"));
            }
        }
        let result = if is_windows {
            let psq = |value: &str| value.replace('\'', "''");
            let archive = psq(&path);
            let dest = psq(&destination);
            let script_body = match kind {
                ArchiveKind::Zip => format!("$a='{}';$d='{}';New-Item -ItemType Directory -Force -LiteralPath $d|Out-Null;Expand-Archive -LiteralPath $a -DestinationPath $d -Force", archive, dest),
                ArchiveKind::Tar | ArchiveKind::TarGz | ArchiveKind::TarBz2 | ArchiveKind::TarXz => format!("$a='{}';$d='{}';New-Item -ItemType Directory -Force -LiteralPath $d|Out-Null;tar -xf $a -C $d", archive, dest),
                ArchiveKind::SevenZip | ArchiveKind::Rar => format!("{};$a='{}';$d='{}';New-Item -ItemType Directory -Force -LiteralPath $d|Out-Null;& $tool x -y -sccUTF-8 \"-o$d\" $a", win_7z_locator, archive, dest),
                // gz/bz2/xz：7z 会按 gzip 头内原始文件名（FNAME）输出，与预期目标名可能不符；
                // 先解到同级临时目录，再把唯一文件移动到目标路径，保证输出路径确定
                ArchiveKind::Gz | ArchiveKind::Bz2 | ArchiveKind::Xz => format!(
                    "{};$a='{}';$dest='{}';$p=Split-Path -Parent $dest;$tmp=Join-Path $p ('.__sw_tmp_'+[guid]::NewGuid().ToString('N'));New-Item -ItemType Directory -Force -LiteralPath $tmp|Out-Null;& $tool x -y -sccUTF-8 \"-o$tmp\" $a|Out-Null;$f=@(Get-ChildItem -LiteralPath $tmp -File);if($f.Count -ne 1){{Remove-Item -LiteralPath $tmp -Force -Recurse -ErrorAction SilentlyContinue;throw 'Unexpected archive content; exactly one output file expected'}};Move-Item -LiteralPath $f[0].FullName -Destination $dest -Force;Remove-Item -LiteralPath $tmp -Force -Recurse",
                    win_7z_locator, archive, dest
                ),
            };
            let script = format!("{};Write-Output '__SW_EXTRACT_OK__'", script_body);
            ssh_execute_command(&server_id, &crate::validators::build_powershell_command(&script)).await
        } else {
            let archive = crate::validators::escape_shell_arg(path.clone());
            let dest = crate::validators::escape_shell_arg(destination.clone());
            // 优先使用系统工具；精简 Linux 镜像经常没有 unzip/tar，但通常仍带有
            // Python 标准库，因此提供 Python 兜底，避免直接报“工具不可用”。
            let list_cmd = match kind {
                ArchiveKind::Zip => format!("if command -v unzip >/dev/null 2>&1; then unzip -Z1 {}; elif command -v bsdtar >/dev/null 2>&1; then bsdtar -tf {}; elif command -v python3 >/dev/null 2>&1; then python3 -c \"import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); print('\\n'.join(i.filename for i in z.infolist()))\" {}; else echo 'ZIP extraction requires unzip, bsdtar, or python3' >&2; exit 127; fi", archive, archive, archive),
                ArchiveKind::Tar | ArchiveKind::TarGz | ArchiveKind::TarBz2 | ArchiveKind::TarXz => format!("if command -v tar >/dev/null 2>&1; then tar -tf {}; elif command -v bsdtar >/dev/null 2>&1; then bsdtar -tf {}; elif command -v python3 >/dev/null 2>&1; then python3 -c \"import tarfile,sys; t=tarfile.open(sys.argv[1]); print('\\n'.join(i.name for i in t.getmembers()))\" {}; else echo 'TAR extraction requires tar, bsdtar, or python3' >&2; exit 127; fi", archive, archive, archive),
                ArchiveKind::SevenZip => format!("if command -v 7z >/dev/null 2>&1; then 7z l -slt {} | sed -n 's/^Path = //p' | tail -n +2; elif command -v 7zz >/dev/null 2>&1; then 7zz l -slt {} | sed -n 's/^Path = //p' | tail -n +2; elif command -v bsdtar >/dev/null 2>&1; then bsdtar -tf {}; else echo '7z extraction requires 7z, 7zz, or bsdtar' >&2; exit 127; fi", archive, archive, archive),
                ArchiveKind::Rar => format!("if command -v unrar >/dev/null 2>&1; then unrar lb {}; elif command -v 7z >/dev/null 2>&1; then 7z l -slt {} | sed -n 's/^Path = //p' | tail -n +2; elif command -v 7zz >/dev/null 2>&1; then 7zz l -slt {} | sed -n 's/^Path = //p' | tail -n +2; elif command -v bsdtar >/dev/null 2>&1; then bsdtar -tf {}; else echo 'RAR extraction requires unrar, 7z, 7zz, or bsdtar' >&2; exit 127; fi", archive, archive, archive, archive),
                ArchiveKind::Gz | ArchiveKind::Bz2 | ArchiveKind::Xz => String::new(),
            };
            if !list_cmd.is_empty() {
                let marked_list_cmd = format!("({}) && printf '\\n__SW_LIST_OK__\\n'", list_cmd);
                let listed = ssh_execute_command(&server_id, &marked_list_cmd).await;
                if !listed.stdout.contains("__SW_LIST_OK__") {
                    let detail = if !listed.stderr.trim().is_empty() {
                        listed.stderr
                    } else if !listed.stdout.trim().is_empty() {
                        listed.stdout
                    } else {
                        format!("Archive validation failed (exit code {})", listed.exit_code)
                    };
                    return Ok(OperationResult::fail(detail));
                }
                let entries = listed.stdout.replace("__SW_LIST_OK__", "");
                if !archive_entries_are_safe(&entries) {
                    return Ok(OperationResult::fail("Unsafe path found in archive; extraction was blocked"));
                }
            }
            let extract_body = match kind {
                ArchiveKind::Zip => format!("mkdir -p {} && if command -v unzip >/dev/null 2>&1; then unzip -o {} -d {}; elif command -v bsdtar >/dev/null 2>&1; then bsdtar -xf {} -C {}; elif command -v python3 >/dev/null 2>&1; then python3 -c \"import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])\" {} {}; else echo 'ZIP extraction requires unzip, bsdtar, or python3' >&2; exit 127; fi", dest, archive, dest, archive, dest, archive, dest),
                ArchiveKind::Tar | ArchiveKind::TarGz | ArchiveKind::TarBz2 | ArchiveKind::TarXz => format!("mkdir -p {} && if command -v tar >/dev/null 2>&1; then tar -xf {} -C {}; elif command -v bsdtar >/dev/null 2>&1; then bsdtar -xf {} -C {}; elif command -v python3 >/dev/null 2>&1; then python3 -c \"import sys,tarfile; tarfile.open(sys.argv[1]).extractall(sys.argv[2])\" {} {}; else echo 'TAR extraction requires tar, bsdtar, or python3' >&2; exit 127; fi", dest, archive, dest, archive, dest, archive, dest),
                ArchiveKind::SevenZip => format!("mkdir -p {} && if command -v 7z >/dev/null 2>&1; then 7z x -y -o{} {}; elif command -v 7zz >/dev/null 2>&1; then 7zz x -y -o{} {}; elif command -v bsdtar >/dev/null 2>&1; then bsdtar -xf {} -C {}; else echo '7z extraction requires 7z, 7zz, or bsdtar' >&2; exit 127; fi", dest, dest, archive, dest, archive, archive, dest),
                ArchiveKind::Rar => format!("mkdir -p {} && if command -v unrar >/dev/null 2>&1; then unrar x -o+ {} {}; elif command -v 7z >/dev/null 2>&1; then 7z x -y -o{} {}; elif command -v 7zz >/dev/null 2>&1; then 7zz x -y -o{} {}; elif command -v bsdtar >/dev/null 2>&1; then bsdtar -xf {} -C {}; else echo 'RAR extraction requires unrar, 7z, 7zz, or bsdtar' >&2; exit 127; fi", dest, archive, dest, dest, archive, dest, archive, archive, dest),
                ArchiveKind::Gz => format!("if command -v gzip >/dev/null 2>&1; then gzip -dc {} > {}; elif command -v python3 >/dev/null 2>&1; then python3 -c \"import gzip,shutil,sys; shutil.copyfileobj(gzip.open(sys.argv[1],'rb'),open(sys.argv[2],'wb'))\" {} {}; else echo 'GZip extraction requires gzip or python3' >&2; exit 127; fi", archive, dest, archive, dest),
                ArchiveKind::Bz2 => format!("if command -v bzip2 >/dev/null 2>&1; then bzip2 -dc {} > {}; elif command -v python3 >/dev/null 2>&1; then python3 -c \"import bz2,shutil,sys; shutil.copyfileobj(bz2.open(sys.argv[1],'rb'),open(sys.argv[2],'wb'))\" {} {}; else echo 'BZip2 extraction requires bzip2 or python3' >&2; exit 127; fi", archive, dest, archive, dest),
                ArchiveKind::Xz => format!("if command -v xz >/dev/null 2>&1; then xz -dc {} > {}; elif command -v python3 >/dev/null 2>&1; then python3 -c \"import lzma,shutil,sys; shutil.copyfileobj(lzma.open(sys.argv[1],'rb'),open(sys.argv[2],'wb'))\" {} {}; else echo 'XZ extraction requires xz or python3' >&2; exit 127; fi", archive, dest, archive, dest),
            };
            let extract_cmd = format!("({}) && printf '\\n__SW_EXTRACT_OK__\\n'", extract_body);
            ssh_execute_command(&server_id, &extract_cmd).await
        };
        if result.exit_code == 0 || result.stdout.contains("__SW_EXTRACT_OK__") {
            Ok(OperationResult::ok_with_message(format!("Extracted to {}", destination)))
        } else {
            let detail = if !result.stderr.trim().is_empty() {
                result.stderr
            } else if !result.stdout.trim().is_empty() {
                result.stdout
            } else {
                format!("Extraction failed (exit code {})", result.exit_code)
            };
            Ok(OperationResult::fail(detail))
        }
    } else {
        // 探测涉及启动子进程（where.exe / 文件检查），放入阻塞线程池避免卡住 async worker
        let tool_ready = tokio::task::spawn_blocking(move || local_extraction_tool_available(kind))
            .await
            .unwrap_or(false);
        if !tool_ready {
            // 本地 Windows 上 7z/rar/gz/bz2/xz 全部依赖 7-Zip，提示与实际安装内容保持一致
            let label = if cfg!(target_os = "windows")
                && !matches!(kind, ArchiveKind::Zip | ArchiveKind::Tar | ArchiveKind::TarGz | ArchiveKind::TarBz2 | ArchiveKind::TarXz)
            { "7z" } else { extraction_tool_label(kind) };
            return Ok(extraction_tool_missing(label));
        }
        let mut destination = base_destination.clone();
        if StdPath::new(&destination).exists() {
            match conflict_action.as_deref() {
                None => return Ok(OperationResult {
                    success: false,
                    error: Some("EXTRACT_TARGET_EXISTS".to_string()),
                    message: Some(destination),
                    id: None, os_type: None, os_info: None,
                }),
                Some("keep") => {
                    let backup_base = format!("{}_bak", base_destination);
                    destination = backup_base.clone();
                    let mut index = 2u32;
                    while StdPath::new(&destination).exists() {
                        destination = format!("{}_{}", backup_base, index);
                        index += 1;
                    }
                }
                // 覆盖=合并到现有目录并覆盖同名文件，不删除无冲突内容。
                Some("overwrite") => {}
                _ => return Ok(OperationResult::fail("Invalid extraction conflict action")),
            }
        }
        // 非 Windows 平台无本地逐文件真进度，app 仅在 Windows 分支使用
        #[allow(unused_variables)]
        let app_for_task = app.clone();
        let path_for_task = path.clone();
        let destination_for_task = destination.clone();
        let conflict_action_for_task = conflict_action.clone();
        let output = tokio::task::spawn_blocking(move || {
            let mut file = std::fs::File::open(&path_for_task).map_err(|e| format!("Cannot open archive: {}", e))?;
            use std::io::Read;
            let mut header = vec![0u8; 512];
            let read = file.read(&mut header).map_err(|e| format!("Cannot read archive header: {}", e))?;
            header.truncate(read);
            if !archive_magic_matches(kind, &header) {
                return Err("Archive extension does not match the actual file format".to_string());
            }
            let entries_opt = list_local_archive(kind, &path_for_task)?;
            // 列表条目数作为真进度分母（gz/bz2/xz 无列表，total=0 表示无真进度，仅 Windows 进度上报使用）
            #[cfg(target_os = "windows")]
            let total = entries_opt
                .as_ref()
                .map(|entries| entries.lines().filter(|line| !line.trim().is_empty()).count())
                .unwrap_or(0);
            if let Some(entries) = &entries_opt {
                if !archive_entries_are_safe(entries) {
                    return Err("Unsafe path found in archive; extraction was blocked".to_string());
                }
            }
            // 「覆盖」= 干净覆盖：先清空既有目标（目录或单文件），避免旧文件混入解压结果
            if conflict_action_for_task.as_deref() == Some("overwrite") {
                let target = StdPath::new(&destination_for_task);
                if archive_is_container(kind) {
                    if target.is_dir() {
                        std::fs::remove_dir_all(target).map_err(|e| format!("Cannot clean existing directory: {}", e))?;
                    }
                } else if target.is_file() {
                    std::fs::remove_file(target).map_err(|e| format!("Cannot remove existing file: {}", e))?;
                }
            }
            let is_container = archive_is_container(kind);
            if is_container { std::fs::create_dir_all(&destination_for_task).map_err(|e| format!("Cannot create extraction directory: {}", e))?; }

            // 本地 Windows 上 7z/rar 解压逐文件上报真实进度（extract://progress 事件）
            #[cfg(target_os = "windows")]
            if is_container && matches!(kind, ArchiveKind::SevenZip | ArchiveKind::Rar) {
                let mut command = local_extract_command(kind, &path_for_task, &destination_for_task);
                return run_local_extract_with_progress(&app_for_task, &mut command, &path_for_task, total);
            }

            // gz/bz2/xz：7z 会按 gzip 头内原始文件名（FNAME）输出，与预期目标名可能不符；
            // 先解到同级临时目录，再把唯一文件移动到目标路径，保证输出路径确定
            #[cfg(target_os = "windows")]
            if !is_container {
                let parent = StdPath::new(&destination_for_task).parent().unwrap_or_else(|| StdPath::new(".")).to_path_buf();
                let tmp_dir = parent.join(format!(
                    ".__sw_ext_tmp_{}_{}",
                    std::process::id(),
                    uuid::Uuid::new_v4().simple()
                ));
                std::fs::create_dir_all(&tmp_dir).map_err(|e| format!("Cannot create temp directory: {}", e))?;
                let result = (|| -> Result<std::process::Output, String> {
                    let mut command = local_extract_command(kind, &path_for_task, tmp_dir.to_string_lossy().as_ref());
                    let out = command.output().map_err(|e| format!("Failed to start extraction tool: {}", e))?;
                    if !out.status.success() { return Ok(out); }
                    let mut files: Vec<std::path::PathBuf> = Vec::new();
                    for entry in std::fs::read_dir(&tmp_dir).map_err(|e| format!("Cannot inspect temp directory: {}", e))?.flatten() {
                        let entry_path = entry.path();
                        if entry_path.is_file() { files.push(entry_path); }
                    }
                    if files.len() != 1 {
                        return Err("Unexpected archive content; exactly one output file expected".to_string());
                    }
                    if std::fs::rename(&files[0], &destination_for_task).is_err() {
                        std::fs::copy(&files[0], &destination_for_task).map_err(|e| format!("Cannot move extracted file: {}", e))?;
                        let _ = std::fs::remove_file(&files[0]);
                    }
                    Ok(out)
                })();
                let _ = std::fs::remove_dir_all(&tmp_dir);
                return result;
            }

            local_extract_command(kind, &path_for_task, &destination_for_task).output().map_err(|e| format!("Failed to start extraction tool: {}", e))
        }).await.map_err(|e| format!("Extraction task failed: {}", e))?;
        match output {
            Ok(output) if output.status.success() => Ok(OperationResult::ok_with_message(format!("Extracted to {}", destination))),
            Ok(output) => Ok(OperationResult::fail(String::from_utf8_lossy(&output.stderr).trim().to_string())),
            Err(error) => Ok(OperationResult::fail(error)),
        }
    }
}

/// 用户确认后，为本机或远程服务器安装当前压缩格式所需的解压工具。
/// 软件包名称与命令均由后端白名单生成，不接受前端传入任意安装命令。
#[tauri::command]
pub async fn files_install_extraction_tool(server_id: Option<String>, path: String) -> Result<OperationResult, String> {
    let (kind, _) = match validate_archive_path(&path) {
        Ok(value) => value,
        Err(error) => return Ok(OperationResult::fail(error)),
    };
    let windows_script = "$winget=Get-Command winget -ErrorAction SilentlyContinue;$choco=Get-Command choco -ErrorAction SilentlyContinue;if($winget){winget install --id 7zip.7zip -e --accept-package-agreements --accept-source-agreements --silent}elseIf($choco){choco install 7zip -y}else{Write-Error 'Install 7-Zip with winget or Chocolatey, then retry';exit 127};if($LASTEXITCODE -eq 0){Write-Output '__SW_INSTALL_OK__'}else{exit $LASTEXITCODE}";
    let is_local_install = server_id.is_none();
    let mut installed_on_windows_target = false;
    let result = if let Some(server_id) = server_id {
        let target_type = load_target_type(&server_id).await;
        if target_type.eq_ignore_ascii_case("windows") {
            installed_on_windows_target = true;
            ssh_execute_command(&server_id, &crate::validators::build_powershell_command(windows_script)).await
        } else {
            ssh_execute_command(&server_id, &linux_extraction_install_script(kind)).await
        }
    } else {
        let script = if cfg!(target_os = "windows") { windows_script.to_string() } else { linux_extraction_install_script(kind) };
        let output = tokio::task::spawn_blocking(move || {
            if cfg!(target_os = "windows") {
                std::process::Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", &script]).output()
            } else {
                std::process::Command::new("sh").args(["-c", &script]).output()
            }
        }).await.map_err(|error| format!("Tool installation task failed: {}", error))?
          .map_err(|error| format!("Failed to start package manager: {}", error))?;
        CommandResult {
            stdout: String::from_utf8_lossy(&output.stdout).trim().to_string(),
            stderr: String::from_utf8_lossy(&output.stderr).trim().to_string(),
            exit_code: output.status.code().unwrap_or(-1),
        }
    };
    if result.stdout.contains("__SW_INSTALL_OK__") {
        // 本地 Windows 与远程 Windows 上 7z/rar/gz/bz2/xz 都安装 7-Zip，提示与实际一致
        let label = if ((is_local_install && cfg!(target_os = "windows")) || installed_on_windows_target)
            && !matches!(kind, ArchiveKind::Zip | ArchiveKind::Tar | ArchiveKind::TarGz | ArchiveKind::TarBz2 | ArchiveKind::TarXz)
        { "7z" } else { extraction_tool_label(kind) };
        Ok(OperationResult::ok_with_message(format!("Installed {}", label)))
    } else {
        let detail = if !result.stderr.trim().is_empty() { result.stderr } else if !result.stdout.trim().is_empty() { result.stdout } else { format!("Tool installation failed (exit code {})", result.exit_code) };
        Ok(OperationResult::fail(detail))
    }
}

#[cfg(test)]
mod local_upload_stats_tests {
    use super::{archive_output_dir, calculate_local_upload_stats, ArchiveKind};

    #[test]
    fn linux_archive_destination_uses_posix_separator() {
        assert_eq!(archive_output_dir("/home/ubuntu/app.tar.gz", ArchiveKind::TarGz), "/home/ubuntu/app");
        assert_eq!(archive_output_dir("/app.zip", ArchiveKind::Zip), "/app");
        assert_eq!(archive_output_dir(r"C:\Users\demo\app.zip", ArchiveKind::Zip), r"C:\Users\demo\app");
    }

    #[test]
    fn counts_multiple_files_and_nested_directory_bytes() {
        let root = std::env::temp_dir().join(format!("sw-upload-stats-{}", uuid::Uuid::new_v4()));
        let nested = root.join("nested");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(root.join("a.bin"), vec![1u8; 13]).unwrap();
        std::fs::write(nested.join("b.bin"), vec![2u8; 29]).unwrap();
        let paths = vec![root.to_string_lossy().to_string()];
        let stats = calculate_local_upload_stats(&paths);
        assert_eq!(stats.total_files, 2);
        assert_eq!(stats.total_bytes, 42);
        assert!(stats.has_directories);
        std::fs::remove_dir_all(&root).unwrap();
    }
}

/// 归档条目路径安全与归档路径解析的回归测试。
///
/// 这些是"解压即落盘"的最后一道防线：一旦 `archive_entries_are_safe` 判定漏掉
/// 绝对路径或 `..`，恶意压缩包就能把文件写到目标目录之外（Zip Slip）。
#[cfg(test)]
mod archive_security_tests {
    use super::{archive_entries_are_safe, validate_archive_path, ArchiveKind};

    #[test]
    fn accepts_plain_relative_entries() {
        assert!(archive_entries_are_safe("a.txt\nb/c.txt\n报告/2024.pdf"));
    }

    #[test]
    fn accepts_single_dot_segments() {
        // "./" 是合法的相对路径段，不属于穿越
        assert!(archive_entries_are_safe("a/./b.txt"));
    }

    #[test]
    fn ignores_blank_lines() {
        assert!(archive_entries_are_safe(""));
        assert!(archive_entries_are_safe("\n\n   \n"));
        assert!(archive_entries_are_safe("a.txt\n\n   \nb.txt"));
    }

    #[test]
    fn rejects_absolute_unix_paths() {
        assert!(!archive_entries_are_safe("/etc/passwd"));
        assert!(!archive_entries_are_safe("ok.txt\n/etc/shadow"));
        assert!(!archive_entries_are_safe("//server/share"));
    }

    #[test]
    fn rejects_windows_drive_letter_entries() {
        assert!(!archive_entries_are_safe(r"C:\Windows\System32\x.dll"));
        assert!(!archive_entries_are_safe("c:/windows/x"));
        assert!(!archive_entries_are_safe(r"D:\"));
    }

    #[test]
    fn rejects_parent_directory_traversal() {
        assert!(!archive_entries_are_safe("../evil.sh"));
        assert!(!archive_entries_are_safe("a/../../evil.sh"));
        assert!(!archive_entries_are_safe(".."));
        assert!(!archive_entries_are_safe("a/b/.."));
    }

    #[test]
    fn rejects_traversal_with_backslashes() {
        // 归档条目可能使用反斜杠；归一化后必须仍能识别 ..
        assert!(!archive_entries_are_safe(r"..\evil.sh"));
        assert!(!archive_entries_are_safe(r"a\..\..\evil.sh"));
    }

    #[test]
    fn rejects_any_bad_entry_in_the_list() {
        assert!(!archive_entries_are_safe("safe1.txt\nsafe2.txt\n/abs\n"));
    }

    #[test]
    fn detects_supported_archive_kinds() {
        assert_eq!(validate_archive_path("a.zip").unwrap().0, ArchiveKind::Zip);
        assert_eq!(validate_archive_path("a.tar.gz").unwrap().0, ArchiveKind::TarGz);
        assert_eq!(validate_archive_path("a.tgz").unwrap().0, ArchiveKind::TarGz);
        assert_eq!(validate_archive_path("a.tar.bz2").unwrap().0, ArchiveKind::TarBz2);
        assert_eq!(validate_archive_path("a.tar.xz").unwrap().0, ArchiveKind::TarXz);
        assert_eq!(validate_archive_path("a.7z").unwrap().0, ArchiveKind::SevenZip);
        assert_eq!(validate_archive_path("a.rar").unwrap().0, ArchiveKind::Rar);
    }

    #[test]
    fn rejects_unsupported_and_empty_archive_paths() {
        assert!(validate_archive_path("a.txt").is_err());
        assert!(validate_archive_path("").is_err());
        assert!(validate_archive_path("   ").is_err());
        assert!(validate_archive_path("noext").is_err());
    }

    #[test]
    fn rejects_null_byte_in_archive_path() {
        // 扩展名仍可识别，但路径含 null 字节必须拒绝
        assert!(validate_archive_path("a\0.zip").is_err());
    }

    #[test]
    fn strips_the_whole_compound_suffix() {
        let (kind, dir) = validate_archive_path("/data/app.tar.gz").unwrap();
        assert_eq!(kind, ArchiveKind::TarGz);
        assert_eq!(dir, "/data/app");
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalUploadStats {
    pub total_files: u64,
    pub total_bytes: u64,
    pub has_directories: bool,
}

fn calculate_local_upload_stats(paths: &[String]) -> LocalUploadStats {
    fn scan(
        path: &StdPath,
        rel_path: &str,
        is_root: bool,
        stats: &mut LocalUploadStats,
        extra_rules: &[String],
        symlink_policy: u8,
        visited_dirs: &mut std::collections::HashSet<std::path::PathBuf>,
        depth: u32,
    ) {
        if depth > MAX_RECURSION_DEPTH {
            return;
        }
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let sym_meta = match std::fs::symlink_metadata(path) {
            Ok(value) => value,
            Err(_) => return,
        };
        if sym_meta.file_type().is_symlink() && symlink_policy == 0 {
            return;
        }
        let metadata = if sym_meta.file_type().is_symlink() {
            match std::fs::metadata(path) {
                Ok(m) => m,
                Err(_) => return,
            }
        } else {
            sym_meta
        };
        let mtime_ms = local_mtime_ms(&metadata);
        if metadata.is_file() {
            let eff_rel = if rel_path.is_empty() { name } else { rel_path };
            if !crate::validators::should_transfer_entry(
                name,
                eff_rel,
                false,
                Some(metadata.len()),
                mtime_ms,
                extra_rules,
            ) {
                return;
            }
            stats.total_files = stats.total_files.saturating_add(1);
            stats.total_bytes = stats.total_bytes.saturating_add(metadata.len());
        } else if metadata.is_dir() {
            if !is_root && crate::validators::is_ignored_entry(name, rel_path, true, extra_rules) {
                return;
            }
            if let Ok(canon) = std::fs::canonicalize(path) {
                if !visited_dirs.insert(canon) {
                    return;
                }
            }
            stats.has_directories = true;
            let dir_rules = crate::validators::parse_gitignore_in_dir_scoped(path, rel_path);
            let mut current_rules = extra_rules.to_vec();
            if !dir_rules.is_empty() {
                current_rules.extend(dir_rules);
            }
            if let Ok(entries) = std::fs::read_dir(path) {
                for entry in entries.flatten() {
                    let child_path = entry.path();
                    let child_name = entry.file_name().to_string_lossy().to_string();
                    let child_rel = if rel_path.is_empty() {
                        child_name
                    } else {
                        format!("{}/{}", rel_path, child_name)
                    };
                    scan(
                        &child_path,
                        &child_rel,
                        false,
                        stats,
                        &current_rules,
                        symlink_policy,
                        visited_dirs,
                        depth + 1,
                    );
                }
            }
        }
    }

    let symlink_policy = SYMLINK_POLICY.load(Ordering::Relaxed);
    let mut visited_dirs = std::collections::HashSet::new();
    let mut stats = LocalUploadStats { total_files: 0, total_bytes: 0, has_directories: false };
    for path in paths {
        let p = StdPath::new(path);
        let root_rel = if p.is_dir() {
            ""
        } else {
            p.file_name().and_then(|n| n.to_str()).unwrap_or("")
        };
        scan(p, root_rel, true, &mut stats, &[], symlink_policy, &mut visited_dirs, 0);
    }
    stats
}

/// 递归统计拖拽上传内容。由 Rust 读取本地路径，避免 WebView 文件 API
/// 在 Windows 原生拖放路径上读取失败；目录中任意数量的文件都计入总量。
#[tauri::command]
pub async fn files_get_local_upload_stats(paths: Vec<String>) -> Result<LocalUploadStats, String> {
    tokio::task::spawn_blocking(move || calculate_local_upload_stats(&paths))
        .await
        .map_err(|e| format!("Local upload scan failed: {}", e))
}

// ============================================================
// 文件传输（上传/下载）
// ============================================================

/// 传输进度数据（与前端 TransferProgressData 对应）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferProgress {
    pub transfer_id: String,
    pub r#type: String,
    pub current: u64,
    pub total: u64,
    pub file_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub done: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phase: Option<String>,
    /// total 字段的语义类型："bytes"（字节级进度）或 "count"（文件计数进度，目录递归传输时使用）
    /// 前端据此决定进度展示格式，避免对 total 大小做启发式猜测
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_type: Option<String>,
    /// 临时文件路径（仅首个进度事件携带，前端用于断点续传）
    /// 上传：远程临时文件路径；下载：本地临时文件路径
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tmp_path: Option<String>,
    /// 失败原因（仅 done=false 的失败结束事件携带，前端用于将传输记录置为失败并显示原因）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// 下载结果
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDownloadResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_path: Option<String>,
}

/// 上传结果
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileUploadResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub results: Vec<UploadFileResult>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadFileResult {
    pub file_name: String,
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// 上传批次汇总：results 为顶层条目结果，failures 为目录内部的部分成功失败明细
struct UploadBatchOutcome {
    results: Vec<UploadFileResult>,
    succeeded: u64,
    skipped: u64,
    failures: Vec<TransferFailure>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TransferProgressWithMeta<'a> {
    #[serde(flatten)]
    base: &'a TransferProgress,
    #[serde(skip_serializing_if = "Option::is_none")]
    server_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    local_path: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    remote_path: Option<&'a str>,
}

/// 发送传输进度事件到前端
fn send_progress(app: &AppHandle, progress: TransferProgress) {
    let _ = app.emit("transfer:progress", &progress);
}

/// 发送附带服务器与源/目标路径元数据的传输进度事件，供跨模块（工作台/SFTP）统一断点续传。
fn send_progress_with_meta(
    app: &AppHandle,
    progress: TransferProgress,
    server_id: Option<&str>,
    local_path: Option<&str>,
    remote_path: Option<&str>,
) {
    let payload = TransferProgressWithMeta {
        base: &progress,
        server_id,
        local_path,
        remote_path,
    };
    let _ = app.emit("transfer:progress", &payload);
}

/// 获取本地指定路径所在磁盘的可用空间（字节）
/// 跨平台实现：Windows 用 GetDiskFreeSpaceExW，Unix 用 df 命令
/// 失败时返回 Err，调用方可选择跳过预检
fn get_local_available_space(path: &str) -> Result<u64, String> {
    // 取目标路径的父目录（文件场景）或目录本身，确保路径存在可查询
    let check_path = match StdPath::new(path).parent() {
        Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
        _ => std::path::PathBuf::from(path),
    };
    let check_str = check_path.to_string_lossy().to_string();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
        let wide: Vec<u16> = std::ffi::OsStr::new(&check_str)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut free_bytes: u64 = 0;
        let mut total_bytes: u64 = 0;
        let mut total_free_bytes: u64 = 0;
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free_bytes as *mut u64 as *mut _,
                &mut total_bytes as *mut u64 as *mut _,
                &mut total_free_bytes as *mut u64 as *mut _,
            )
        };
        if ok != 0 {
            Ok(free_bytes)
        } else {
            Err(format!("GetDiskFreeSpaceExW failed for {}", check_str))
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        // POSIX df -kP <path> 输出 1K-blocks，跨平台兼容（GNU/BSD/BusyBox/macOS 均支持）
        // 第二行字段：Filesystem 1024-blocks Used Available Capacity Mounted-on
        // Available（字节）= fields[3] * 1024
        let output = std::process::Command::new("df")
            .arg("-kP")
            .arg(&check_str)
            .output()
            .map_err(|e| format!("df command failed: {}", e))?;
        let stdout = String::from_utf8_lossy(&output.stdout);
        let lines: Vec<&str> = stdout.lines().collect();
        if lines.len() >= 2 {
            let fields: Vec<&str> = lines[1].split_whitespace().collect();
            if fields.len() >= 4 {
                if let Ok(free_kb) = fields[3].parse::<u64>() {
                    return Ok(free_kb * 1024);
                }
            }
        }
        Err("Could not parse df output".to_string())
    }
}

/// 查询远程目录所在磁盘的可用空间（字节）。
/// Linux 走 `df -kP`（2s 超时），Windows 走 PowerShell，失败返回 None（跳过预检）。
async fn get_remote_available_space(server_id: &str, remote_dir: &str) -> Option<u64> {
    let target_type = load_target_type(server_id).await;
    if target_type.eq_ignore_ascii_case("windows") {
        let escaped = remote_dir.replace('\'', "''");
        let cmd = format!(
            "powershell.exe -NoProfile -NonInteractive -Command \"(Get-PSDrive -Name (Split-Path -Qualifier '{}').TrimEnd(':')).Free\"",
            escaped
        );
        let out = crate::ssh::manager::SshManager::global()
            .execute(server_id, &cmd, 3)
            .await
            .ok()?;
        return out.stdout.trim().parse::<u64>().ok();
    }
    let escaped = crate::validators::escape_shell_arg(remote_dir.to_string());
    let cmd = format!("df -kP {} 2>/dev/null | tail -1 | awk '{{print $4}}'", escaped);
    let out = crate::ssh::manager::SshManager::global()
        .execute(server_id, &cmd, 2)
        .await
        .ok()?;
    out.stdout
        .trim()
        .parse::<u64>()
        .ok()
        .map(|kb| kb.saturating_mul(1024))
}

/// 递归统计本地路径集合的总字节数（遵循 SYMLINK_POLICY 并在跟随模式下做规范路径环路防护）。
/// 在 `spawn_blocking` 中调用，供上传前的远端空间预检使用。
fn local_paths_total_size(paths: &[String]) -> u64 {
    fn sum_path(
        path: &str,
        depth: u32,
        symlink_policy: u8,
        visited_dirs: &mut std::collections::HashSet<std::path::PathBuf>,
    ) -> u64 {
        if depth > MAX_RECURSION_DEPTH {
            return 0;
        }
        let sym_meta = match std::fs::symlink_metadata(path) {
            Ok(m) => m,
            Err(_) => return 0,
        };
        if sym_meta.file_type().is_symlink() && symlink_policy == 0 {
            return 0;
        }
        let meta = if sym_meta.file_type().is_symlink() {
            match std::fs::metadata(path) {
                Ok(m) => m,
                Err(_) => return 0,
            }
        } else {
            sym_meta
        };
        if !meta.is_dir() {
            return meta.len();
        }
        if let Ok(canon) = std::fs::canonicalize(path) {
            if !visited_dirs.insert(canon) {
                return 0;
            }
        }
        let mut total: u64 = 0;
        if let Ok(entries) = std::fs::read_dir(path) {
            for entry in entries.flatten() {
                total = total.saturating_add(sum_path(
                    &entry.path().to_string_lossy(),
                    depth + 1,
                    symlink_policy,
                    visited_dirs,
                ));
            }
        }
        total
    }
    let symlink_policy = SYMLINK_POLICY.load(Ordering::Relaxed);
    let mut visited_dirs = std::collections::HashSet::new();
    paths
        .iter()
        .map(|p| sum_path(p, 0, symlink_policy, &mut visited_dirs))
        .fold(0u64, |acc, v| acc.saturating_add(v))
}

/// 查询远程目录的总大小（字节）：`du -sb`，3 秒硬超时，失败返回 None。
/// 仅用于目录下载前的本地磁盘空间预检；大目录超时时跳过预检，不影响传输。
async fn get_remote_dir_size(server_id: &str, remote_dir: &str) -> Option<u64> {
    let target_type = load_target_type(server_id).await;
    if target_type.eq_ignore_ascii_case("windows") {
        return None;
    }
    let escaped = crate::validators::escape_shell_arg(remote_dir.to_string());
    let cmd = format!("du -sb {} 2>/dev/null | cut -f1", escaped);
    let out = crate::ssh::manager::SshManager::global()
        .execute(server_id, &cmd, 3)
        .await
        .ok()?;
    out.stdout.trim().parse::<u64>().ok()
}

/// 查询远程文件/目录的总大小（字节）
/// 单文件：stat -c %s；目录：du -sb（可能较慢，有 10s 超时）
/// 失败返回 None（调用方跳过预检）
/// 快速获取远程目录中的文件总数（避免耗时的 SFTP 逐层递归）
/// Linux 目标通过 find -type f | wc -l 由远程内核极速统计（耗时仅数十毫秒）；
/// 设置 2 秒硬超时，若超时或非 Linux 目标则返回 None，退化为流式动态计数模式。
async fn fast_count_remote_files(server_id: &str, remote_path: &str) -> Option<u64> {
    let target_type = load_target_type(server_id).await;
    if target_type.eq_ignore_ascii_case("windows") {
        None
    } else {
        let escaped = crate::validators::escape_shell_arg(remote_path.to_string());
        let cmd = format!("find {} -type f 2>/dev/null | wc -l", escaped);
        let out = crate::ssh::manager::SshManager::global()
            .execute(server_id, &cmd, 2)
            .await
            .ok()?;
        let stdout = out.stdout.trim();
        stdout.parse::<u64>().ok().filter(|&count| count > 0)
    }
}

async fn get_remote_size(server_id: &str, remote_path: &str, is_dir: bool) -> Option<u64> {
    if is_dir {
        // 目录场景跳过远程磁盘大小预检：
        // 1. 递归统计包含几千小文件的目录可能耗时 5~10 秒甚至触发 10s 硬超时，严重阻塞下载启动；
        // 2. 本地磁盘空间检查对目录下载性价比极低，若磁盘空间不足，后续写入文件时 OS 会返回 ENOSPC 自然失败并报错。
        return None;
    }
    let target_type = load_target_type(server_id).await;
    if target_type.eq_ignore_ascii_case("windows") {
        let meta = crate::ssh::manager::sftp_stat(server_id, remote_path).await.ok()?;
        Some(meta.len())
    } else {
        let escaped = crate::validators::escape_shell_arg(remote_path.to_string());
        let cmd = format!("stat -c %s {} 2>/dev/null", escaped);
        let out = crate::ssh::manager::SshManager::global()
            .execute(server_id, &cmd, 10)
            .await
            .ok()?;
        let stdout = out.stdout.trim();
        stdout.parse::<u64>().ok()
    }
}

/// 下载远程文件或目录
///
/// - 文件：弹出保存对话框，单文件下载
/// - 目录：弹出选择目录对话框，递归下载
#[tauri::command]
pub async fn files_download(
    app: AppHandle,
    server_id: String,
    remote_path: String,
    local_dest: Option<String>,
    concurrency: Option<usize>,
    // 目录续传：目标已存在且大小一致时跳过（仅目录传输生效）
    skip_existing: Option<bool>,
) -> Result<FileDownloadResult, String> {
    use tauri_plugin_dialog::DialogExt;

    let target_type = load_target_type(&server_id).await;

    // 校验路径（按目标类型分发，Windows 允许盘符路径 /C:/... 或 C:\...）
    let path_validation = crate::validators::validate_path_for_target(remote_path.clone(), false, &target_type);
    if !path_validation.valid {
        let err_msg = format!(
            "Invalid path: {}",
            path_validation.error.unwrap_or_default()
        );
        let server_label = resolve_server_audit_label(&server_id).await;
        record_transfer_audit(
            Some(server_label),
            "下载文件",
            "failed",
            Some(format!("remote={}, error={}", remote_path, err_msg)),
        )
        .await;
        return Ok(FileDownloadResult {
            success: false,
            error: Some(err_msg),
            local_path: None,
        });
    }

    let resolved_fs = crate::files::remote_fs::resolve_backend(&server_id).await?;
    let supports_resume = resolved_fs.capabilities().supports_resume;
    let is_scp = matches!(resolved_fs, crate::files::remote_fs::ResolvedRemoteFs::Scp { .. });
    let ftp_cfg = match resolved_fs {
        crate::files::remote_fs::ResolvedRemoteFs::Ftp { cfg, .. } => Some(cfg),
        _ => None,
    };

    let target_remote_path = if ftp_cfg.is_some() {
        remote_path.replace('\\', "/")
    } else if target_type.eq_ignore_ascii_case("windows") {
        crate::targets::windows::validators::posix_to_windows_path(&remote_path)
    } else {
        remote_path.clone()
    };

    let transfer_id = format!("dl-{}", uuid::Uuid::new_v4());
    // 文件名提取：兼容 / 和 \ 分隔符（Windows 路径可能用 \）
    let file_name = remote_path
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("file")
        .to_string();

    // 先做快速 stat 判断是文件还是目录，确保预检阶段就能正确下发 total_type（目录=count，单文件=bytes）
    let (is_remote_dir, stat_size_opt) = if let Some(ref fcfg) = ftp_cfg {
        match crate::ftp::ftp_stat_basic(fcfg, &target_remote_path).await {
            Ok((is_dir, sz)) => (is_dir, if !is_dir && sz > 0 { Some(sz) } else { None }),
            Err(_) => (false, None),
        }
    } else if is_scp {
        match crate::files::scp::scp_stat_basic(&server_id, &target_remote_path).await {
            Ok((is_dir, sz)) => (is_dir, if !is_dir && sz > 0 { Some(sz) } else { None }),
            Err(_) => {
                if target_type.eq_ignore_ascii_case("windows") {
                    (false, None)
                } else {
                    let escaped_path = crate::validators::escape_shell_arg(target_remote_path.clone());
                    let stat_cmd = format!("test -d {} && echo \"dir\" || echo \"file\"", escaped_path);
                    let stat_res = ssh_execute_command(&server_id, &stat_cmd).await;
                    (stat_res.stdout.trim() == "dir", None)
                }
            }
        }
    } else {
        let is_dir = match crate::ssh::manager::sftp_stat(&server_id, &target_remote_path).await {
            Ok(meta) => meta.is_dir(),
            Err(_) => {
                if target_type.eq_ignore_ascii_case("windows") {
                    false
                } else {
                    let escaped_path = crate::validators::escape_shell_arg(target_remote_path.clone());
                    let stat_cmd = format!("test -d {} && echo \"dir\" || echo \"file\"", escaped_path);
                    let stat_res = ssh_execute_command(&server_id, &stat_cmd).await;
                    stat_res.stdout.trim() == "dir"
                }
            }
        };
        (is_dir, None)
    };

    let initial_total_type = if is_remote_dir { "count" } else { "bytes" };

    // 提前注册传输任务并发送 preflight 事件，让前端立即创建传输记录
    let cancel_flag = register_transfer(&transfer_id);
    let _transfer_guard = TransferRegistrationGuard::new(&transfer_id);
    send_progress_with_meta(
        &app,
        TransferProgress {
            transfer_id: transfer_id.clone(),
            r#type: "download".to_string(),
            current: 0,
            total: 0,
            file_name: file_name.clone(),
            done: None,
            phase: Some("preflight".to_string()),
            total_type: Some(initial_total_type.to_string()),
            tmp_path: None,
            error: None,
        },
        Some(&server_id),
        None,
        Some(&target_remote_path),
    );

    // 弹出对话框选择保存位置
    let local_path = if let Some(dest) = local_dest {
        let path_buf = std::path::Path::new(&dest);
        if is_remote_dir {
            // 如果 dest 已经是完整目标目录路径（即 basename 与 remote 目录名一致，或为副本名如 name(1)），
            // 直接作为目标目录；若 dest 是父目录（如 files.tsx 批量下载传入的已存在目标目录），
            // 则将其拼接 file_name
            let dest_name = path_buf.file_name().and_then(|n| n.to_str()).unwrap_or("");
            let is_same_or_dup = dest_name == file_name 
                || (dest_name.starts_with(&file_name) && dest_name.ends_with(')'));
            if is_same_or_dup || !path_buf.is_dir() {
                dest
            } else {
                path_buf.join(&file_name).to_string_lossy().to_string()
            }
        } else if path_buf.is_dir() {
            path_buf.join(&file_name).to_string_lossy().to_string()
        } else {
            dest
        }
    } else if is_remote_dir {
        // 目录：选择目标文件夹（放到阻塞线程池，避免阻塞 Tokio worker）
        let app_dlg = app.clone();
        let folder = tokio::task::spawn_blocking(move || {
            app_dlg
                .dialog()
                .file()
                .set_title("Download to Folder")
                .blocking_pick_folder()
        })
        .await
        .map_err(|e| format!("Dialog task failed: {}", e))?;
        match folder {
            Some(p) => std::path::Path::new(&p.to_string()).join(&file_name).to_string_lossy().to_string(),
            None => {
                // 已发送 preflight 事件，需通知前端传输取消
                send_progress_with_meta(&app, TransferProgress {
                    transfer_id: transfer_id.clone(),
                    r#type: "download".to_string(),
                    current: 0, total: 0,
                    file_name: file_name.clone(),
                    done: Some(false),
                    phase: None,
                    total_type: Some("bytes".to_string()),
                    tmp_path: None,
                    error: Some("User canceled".to_string()),
                }, Some(&server_id), None, Some(&target_remote_path));
                unregister_transfer(&transfer_id);
                return Ok(FileDownloadResult {
                    success: false,
                    error: Some("User canceled".to_string()),
                    local_path: None,
                })
            }
        }
    } else {
        // 文件：选择保存位置（放到阻塞线程池，避免阻塞 Tokio worker）
        let app_dlg = app.clone();
        let fname_dlg = file_name.clone();
        let file = tokio::task::spawn_blocking(move || {
            app_dlg
                .dialog()
                .file()
                .set_title("Save File")
                .set_file_name(&fname_dlg)
                .blocking_save_file()
        })
        .await
        .map_err(|e| format!("Dialog task failed: {}", e))?;
        match file {
            Some(p) => p.to_string(),
            None => {
                // 已发送 preflight 事件，需通知前端传输取消
                send_progress_with_meta(&app, TransferProgress {
                    transfer_id: transfer_id.clone(),
                    r#type: "download".to_string(),
                    current: 0, total: 0,
                    file_name: file_name.clone(),
                    done: Some(false),
                    phase: None,
                    total_type: Some("bytes".to_string()),
                    tmp_path: None,
                    error: Some("User canceled".to_string()),
                }, Some(&server_id), None, Some(&target_remote_path));
                unregister_transfer(&transfer_id);
                return Ok(FileDownloadResult {
                    success: false,
                    error: Some("User canceled".to_string()),
                    local_path: None,
                })
            }
        }
    };

    // 磁盘空间预检：查询远程文件/目录大小，与本地可用空间对比
    // 失败（查询不到大小、超时或磁盘空间查询失败）时跳过预检，不阻塞下载
    let remote_size_hint = if ftp_cfg.is_some() || is_scp {
        stat_size_opt
    } else if is_remote_dir {
        // 目录用 du -sb（3s 超时）；超时返回 None 直接跳过，避免阻塞下载启动
        get_remote_dir_size(&server_id, &target_remote_path).await
    } else {
        get_remote_size(&server_id, &target_remote_path, false).await
    };
    if let Some(remote_size) = remote_size_hint {
        let lp_space = local_path.clone();
        let space_res = tokio::task::spawn_blocking(move || get_local_available_space(&lp_space))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        match space_res {
            Ok(available) => {
                // 5% 安全余量：文件系统元数据、簇对齐等开销
                let needed = remote_size + remote_size / 20;
                if needed > available {
                    let msg = format!(
                        "Insufficient disk space: required ~{} bytes ({} with 5% margin), available {} bytes",
                        remote_size, needed, available
                    );
                    // 已发送 preflight 事件，需通知前端传输失败
                    send_progress_with_meta(&app, TransferProgress {
                        transfer_id: transfer_id.clone(),
                        r#type: "download".to_string(),
                        current: 0, total: 0,
                        file_name: file_name.clone(),
                        done: Some(false),
                        phase: None,
                        total_type: Some("bytes".to_string()),
                        tmp_path: None,
                        error: Some(msg.clone()),
                    }, Some(&server_id), Some(&local_path), Some(&target_remote_path));
                    unregister_transfer(&transfer_id);
                    let server_label = resolve_server_audit_label(&server_id).await;
                    record_transfer_audit(
                        Some(server_label),
                        "下载文件",
                        "failed",
                        Some(format!("remote={}, local={}, error={}", remote_path, local_path, msg)),
                    )
                    .await;
                    return Ok(FileDownloadResult {
                        success: false,
                        error: Some(msg),
                        local_path: None,
                    });
                }
            }
            Err(e) => {
                // 磁盘空间查询失败：记录但不阻塞下载
                eprintln!("[Disk Space] Pre-check skipped: {}", e);
            }
        }
    }

    let app_send = app.clone();
    let tid_send = transfer_id.clone();
    let send: Arc<dyn Fn(u64, u64, &str, &str, Option<bool>) + Send + Sync + 'static> = Arc::new(move |current: u64, total: u64, name: &str, total_type: &str, done: Option<bool>| {
        send_progress(
            &app_send,
            TransferProgress {
                transfer_id: tid_send.clone(),
                r#type: "download".to_string(),
                current,
                total,
                file_name: name.to_string(),
                done,
                phase: None,
                total_type: Some(total_type.to_string()),
                tmp_path: None,
                error: None,
            },
        );
    });

    // cancel_flag 和 TransferRegistrationGuard 已在 preflight 阶段注册
    let cancel_ref: Option<&Arc<AtomicBool>> = Some(&cancel_flag);

    // 执行下载
    let result = if is_remote_dir {
        // 文件夹下载：先发送一个携带顶层文件夹名的初始事件，让前端能绑定源/目标路径
        // 后续子文件进度事件的 file_name 是子文件名，但此时记录已存在，不会再查 pendingPathsRef
        send_progress_with_meta(
            &app,
            TransferProgress {
                transfer_id: transfer_id.clone(),
                r#type: "download".to_string(),
                current: 0,
                total: 0,
                file_name: file_name.clone(),
                done: None,
                phase: None,
                total_type: Some("count".to_string()),
                tmp_path: None,
                error: None,
            },
            Some(&server_id),
            Some(&local_path),
            Some(&target_remote_path),
        );
        // 递归下载目录
        let local_base = local_path.clone();
        if let Some(ref fcfg) = ftp_cfg {
            let completed = Arc::new(AtomicU64::new(0));
            match crate::ftp::ftp_download_dir_recursive(
                fcfg,
                &target_remote_path,
                &local_base,
                &send,
                &completed,
                skip_existing.unwrap_or(false),
                cancel_ref,
            )
            .await
            {
                Ok(summary) => {
                    send_transfer_failures(&app, &transfer_id, "download", &server_id, &summary);
                    match summary.fatal {
                        Some(fatal) => Err(fatal),
                        None => Ok(()),
                    }
                }
                Err(e) => Err(e),
            }
        } else {
            match download_dir_recursive(
                &app,
                &server_id,
                &target_remote_path,
                &local_base,
                send.clone(),
                cancel_ref,
                &transfer_id,
                &file_name,
                skip_existing.unwrap_or(false),
                concurrency.unwrap_or(3),
            )
            .await
            {
                Ok(summary) => {
                    // 部分成功：先下发失败明细，再由前端把记录标为 partial
                    send_transfer_failures(&app, &transfer_id, "download", &server_id, &summary);
                    match summary.fatal {
                        Some(fatal) => Err(fatal),
                        None => Ok(()),
                    }
                }
                Err(e) => Err(e),
            }
        }
    } else {
        // 单文件下载：生成临时文件路径，仅在支持断点续传的后端（SFTP）下发 tmp_path
        let tmp_local_path = format!("{}.sw-dl-tmp-{}", local_path, uuid::Uuid::new_v4());
        send_progress_with_meta(
            &app,
            TransferProgress {
                transfer_id: transfer_id.clone(),
                r#type: "download".to_string(),
                current: 0,
                total: 0,
                file_name: file_name.clone(),
                done: None,
                phase: None,
                total_type: Some("bytes".to_string()),
                tmp_path: if supports_resume { Some(tmp_local_path.clone()) } else { None },
                error: None,
            },
            Some(&server_id),
            Some(&local_path),
            Some(&target_remote_path),
        );
        if let Some(ref fcfg) = ftp_cfg {
            let send_clone = send.clone();
            let fname_clone = file_name.clone();
            crate::ftp::ftp_download_file(
                fcfg,
                &target_remote_path,
                &local_path,
                &tmp_local_path,
                None,
                move |transferred, total| {
                    send_clone(transferred, total, &fname_clone, "bytes", None);
                },
                cancel_ref,
            )
            .await
        } else {
            download_single_file(&server_id, &target_remote_path, &local_path, &tmp_local_path, &|c, t, n, tt, d| send(c, t, n, tt, d), cancel_ref).await
        }
    };

    // 无论成功/失败/取消都注销，避免内存泄漏和过期取消
    unregister_transfer(&transfer_id);

    let server_label = resolve_server_audit_label(&server_id).await;
    match result {
        Ok(()) => {
            // current/total 设为 0 表示不更新进度值，只标记完成
            let finish_total_type = if is_remote_dir { "count" } else { "bytes" };
            send(0, 0, &file_name, finish_total_type, Some(true));
            record_transfer_audit(
                Some(server_label),
                "下载文件",
                "success",
                Some(format!("remote={} -> local={}", remote_path, local_path)),
            )
            .await;
            Ok(FileDownloadResult {
                success: true,
                error: None,
                local_path: Some(local_path),
            })
        }
        Err(e) => {
            // 失败也必须发送 done=false 终态事件：前端传输记录只有收到该事件才会置为 failed，
            // 否则记录永久卡在 transferring（spinner 永转、无法清空列表、定时器空转），
            // 只有断开连接才能解锁。error 一并携带，前端用于展示失败原因。
            send_progress(
                &app,
                TransferProgress {
                    transfer_id: transfer_id.clone(),
                    r#type: "download".to_string(),
                    current: 0,
                    total: 0,
                    file_name: file_name.clone(),
                    done: Some(false),
                    phase: None,
                    total_type: Some("bytes".to_string()),
                    tmp_path: None,
                    error: Some(e.clone()),
                },
            );
            record_transfer_audit(
                Some(server_label),
                "下载文件",
                "failed",
                Some(format!("remote={}, local={}, error={}", remote_path, local_path, e)),
            )
            .await;
            Ok(FileDownloadResult {
                success: false,
                error: Some(e),
                local_path: None,
            })
        }
    }
}

// ── 传输自动重连基础设施 ─────────────────────────────────────────────────────
// OpenSSH 服务端默认在 1GiB 流量处发起 rekey（RekeyLimit 默认 1G），russh 0.45
// 客户端在传输中途收到服务端 KEXINIT 时会话会崩溃（客户端侧 rekey 已通过
// limits 禁用，但无法阻止服务端发起）。表现为大文件传输在 ~1023MB 处必然断开。
// 此处实现应用层「自动重连 + 断点续传重试」，让 rekey 断点对用户无感。

/// 连续零推进重试上限：重试后数据偏移毫无推进（连上即断 / 服务端拒绝）达
/// 到上限即放弃并返回原始错误。只要有推进就不消耗预算，任意大的文件都能
/// 跨过多次 1GiB rekey 断点。
const TRANSFER_RETRY_ZERO_PROGRESS_MAX: u32 = 4;
/// 重试退避基数（ms）：800ms × 2^n，封顶 5s
const TRANSFER_RETRY_BACKOFF_BASE_MS: u64 = 800;

/// 判定传输错误是否不可重试（用户主动取消 / 本地文件系统 / 数据校验类）。
/// 其余错误（连接断开、rekey 崩溃、SFTP 通道错误、远端超时等）一律允许自动
/// 重连重试——断点续传的 TOCTOU 校验 + 尾部采样比对保证重试不会损坏数据。
fn is_non_retryable_transfer_error(e: &str) -> bool {
    let e = e.trim();
    e.contains("canceled by user")
        || e.contains("User canceled")
        // 本地文件系统错误（重试必然同样失败）
        || e.starts_with("Local file")
        || e.starts_with("Local rename")
        || e.starts_with("Local tmp")
        || e.starts_with("Failed to create local")
        || e.starts_with("Failed to open local")
        || e.starts_with("Failed to read local")
        || e.contains("local directory")
        // 续传数据校验失败（数据已不一致，重试同样失败，需全新传输）
        || e.contains("TOCTOU")
        || e.contains("Resume verification failed")
        || e.contains("shrank")
        || e.contains("Insufficient disk space")
        // 路径/参数/安全校验
        || e.contains("Invalid path")
        || e.contains("Invalid temporary")
        || e.contains("Refused to")
        || e.contains("Max recursion depth")
        // 协议违规（服务端行为异常，重试无意义）
        || e.contains("more data than requested")
}

/// 判定错误是否为底层网络连接或 SFTP 会话级致命断开（需从池中丢弃并重建）。
/// 非连接级错误（如单个文件的本地读取失败、特定路径权限拒绝、特殊文件名非法字符等）
/// 表明底层 SFTP 通道仍然完好，会话可继续安全放回池中复用。
fn is_session_fatal_error(e: &str) -> bool {
    let lower = e.to_lowercase();
    lower.contains("connection lost")
        || lower.contains("not connected")
        || lower.contains("broken pipe")
        || lower.contains("connection reset")
        || lower.contains("channel open failure")
        || lower.contains("channel closed")
        || lower.contains("eof")
        || lower.contains("disconnected")
        || lower.contains("auto-reconnect failed")
}

/// 重试退避时长：800ms → 1.6s → 3.2s → 5s（封顶）
fn transfer_retry_backoff(retry_no: u32) -> std::time::Duration {
    let shift = retry_no.min(3);
    let ms = TRANSFER_RETRY_BACKOFF_BASE_MS
        .saturating_mul(1u64 << shift)
        .min(5000);
    std::time::Duration::from_millis(ms)
}

/// 重试前等待（退避），等待前后均响应取消标志。
async fn transfer_retry_wait(cancel: Option<&Arc<AtomicBool>>, retry_no: u32) -> Result<(), String> {
    if let Some(f) = cancel {
        if f.load(Ordering::Relaxed) {
            return Err("Transfer canceled by user".to_string());
        }
    }
    tokio::time::sleep(transfer_retry_backoff(retry_no)).await;
    if let Some(f) = cancel {
        if f.load(Ordering::Relaxed) {
            return Err("Transfer canceled by user".to_string());
        }
    }
    Ok(())
}

/// 重连进度预算：跟踪断点偏移，只有连续多次「零推进」才放弃重试。
struct TransferRetryBudget {
    zero_progress: u32,
    last_offset: u64,
}

impl TransferRetryBudget {
    /// `initial_offset`：首次尝试的起始偏移（续传场景非 0）
    fn new(initial_offset: u64) -> Self {
        Self { zero_progress: 0, last_offset: initial_offset }
    }

    /// 断连后记录当前数据偏移（tmp 文件实际大小）。
    /// 返回 false 表示连续零推进超限，应放弃重试。
    fn register_offset(&mut self, current: u64) -> bool {
        if current > self.last_offset {
            self.zero_progress = 0;
            self.last_offset = current;
            true
        } else {
            self.zero_progress += 1;
            self.zero_progress < TRANSFER_RETRY_ZERO_PROGRESS_MAX
        }
    }
}

/// 确保传输用连接可用：连接仍健康则直接复用；已断开则清理池内死连接（触发
/// 状态广播与心跳停止）并按 DB 配置自动重连（支持 sftp:/ws: 前缀连接 ID）。
async fn ensure_transfer_connection(server_id: &str, err_msg: &str) -> Result<(), String> {
    let manager = crate::ssh::manager::SshManager::global();
    if let Ok(conn) = manager.get_connection(server_id) {
        if conn.is_connected() {
            return Ok(());
        }
        crate::ssh::manager::SshManager::handle_connection_loss(server_id, &conn, err_msg).await;
    }
    let server = crate::commands::ssh::load_server_config(server_id).await?;
    crate::commands::ssh::connect_server_entry(&server, server_id).await
}

/// SFTP 下载 + 断连自动重连重试驱动（各下载入口共用）。
///
/// - `shared_sftp`：目录流的共享会话（首轮复用；断连后随旧连接失效，重试
///   一律由 `sftp_download_file_stream` 新建独立会话）
/// - `initial_resume`：续传场景的起始偏移（全新传输传 None）
/// - 断连（含服务端 1GiB rekey 崩溃）时自动重连并从本地 tmp 实际大小续传
///   （引擎 FIFO 顺序落盘保证 tmp 大小 == 已确认写入字节数）
/// - 重试期间始终保留 tmp；`keep_tmp_on_final_failure` 决定最终失败/取消时
///   是否保留（单文件流传 true 供前端展示续传入口；目录/归档流传 false）
async fn download_file_with_auto_retry(
    server_id: &str,
    remote_path: &str,
    local_path: &str,
    tmp_local_path: &str,
    shared_sftp: Option<&russh_sftp::client::SftpSession>,
    on_progress: impl Fn(u64, u64),
    cancel: Option<&Arc<AtomicBool>>,
    initial_resume: Option<u64>,
    keep_tmp_on_final_failure: bool,
    // 目录批量传输传 false：跳过逐文件 fsync（数据已 flush，万级小文件下 fsync 是主要耗时）
    durable: bool,
) -> Result<(), String> {
    let mut budget = TransferRetryBudget::new(initial_resume.unwrap_or(0));
    let mut retry_no: u32 = 0;
    let mut resume_offset = initial_resume;

    loop {
        let attempt = if let Some(sftp) = shared_sftp {
            crate::ssh::manager::sftp_download_file_with_session(
                sftp,
                server_id,
                remote_path,
                local_path,
                &on_progress,
                cancel,
                tmp_local_path,
                resume_offset,
                true,
                durable,
            )
            .await
        } else {
            crate::ssh::manager::sftp_download_file_stream(
                server_id,
                remote_path,
                local_path,
                &on_progress,
                cancel,
                tmp_local_path,
                resume_offset,
                true,
                durable,
            )
            .await
        };
        match attempt {
            Ok(()) => return Ok(()),
            Err(e) => {
                if is_non_retryable_transfer_error(&e) {
                    if !keep_tmp_on_final_failure {
                        let _ = tokio::fs::remove_file(tmp_local_path).await;
                    }
                    return Err(e);
                }
                // 共享会话模式下若遇底层会话断开，立即返回由外层连接池回收，绝不在重试时盲目新建无配额通道
                if shared_sftp.is_some() && is_session_fatal_error(&e) {
                    return Err(e);
                }
                let tmp_size = tokio::fs::metadata(tmp_local_path)
                    .await
                    .map(|m| m.len())
                    .unwrap_or(0);
                if !budget.register_offset(tmp_size) {
                    if !keep_tmp_on_final_failure {
                        let _ = tokio::fs::remove_file(tmp_local_path).await;
                    }
                    return Err(e);
                }
                resume_offset = if tmp_size > 0 { Some(tmp_size) } else { None };
                eprintln!(
                    "[Transfer] download interrupted at {} bytes ({}), auto-reconnect & resume",
                    tmp_size, e
                );
                if let Err(re) = ensure_transfer_connection(server_id, &e).await {
                    if !keep_tmp_on_final_failure {
                        let _ = tokio::fs::remove_file(tmp_local_path).await;
                    }
                    return Err(format!("{} (auto-reconnect failed: {})", e, re));
                }
                if let Err(ce) = transfer_retry_wait(cancel, retry_no).await {
                    if !keep_tmp_on_final_failure {
                        let _ = tokio::fs::remove_file(tmp_local_path).await;
                    }
                    return Err(ce);
                }
                retry_no += 1;
            }
        }
    }
}

/// SFTP 上传 + 断连自动重连重试驱动（各上传入口共用）。
///
/// - `shared_sftp`：perform_upload / files_resume_upload 的共享会话（首轮复用；
///   断连后随旧连接失效，重试一律新建专用会话）
/// - `initial_resume`：续传场景的起始偏移（全新传输传 None）
/// - 断连（含服务端 1GiB rekey 崩溃）时自动重连，新建专用会话并从远端 tmp
///   实际大小续传（查不到 = tmp 不存在 → 全新传输）
/// - 重试期间始终保留远端 tmp；`keep_tmp_on_final_failure` 决定最终失败/取消
///   时是否保留（单文件流传 true；目录流传 false，尽力清理）
async fn upload_file_with_auto_retry(
    server_id: &str,
    local_path: &str,
    remote_path: &str,
    tmp_remote_path: &str,
    shared_sftp: Option<&russh_sftp::client::SftpSession>,
    on_progress: impl Fn(u64, u64),
    cancel: Option<&Arc<AtomicBool>>,
    initial_resume: Option<u64>,
    keep_tmp_on_final_failure: bool,
    // 目录批量传输传 false：跳过逐文件 fsync（数据已 flush，万级小文件下 fsync 是主要耗时）
    durable: bool,
) -> Result<(), String> {
    let sftp_tmp_posix = tmp_remote_path.replace('\\', "/");
    let mut budget = TransferRetryBudget::new(initial_resume.unwrap_or(0));
    let mut retry_no: u32 = 0;
    let mut resume_offset = initial_resume;

    // 最近一次的专用会话：最终失败清理远端 tmp 时优先复用（可能仍存活）
    let mut last_session: Option<russh_sftp::client::SftpSession> = None;
    let cleanup_remote_tmp = async |session: Option<&russh_sftp::client::SftpSession>| {
        if let Some(s) = session {
            let tmp_bytes = crate::ssh::sftp_encoding::encode_sftp_path(server_id, &sftp_tmp_posix).await;
            let _ = s.remove_file_bytes(&tmp_bytes).await;
        }
    };
    loop {
        let attempt = if let Some(sftp) = shared_sftp {
            crate::ssh::manager::sftp_upload_file_with_session(
                sftp,
                server_id,
                local_path,
                remote_path,
                &on_progress,
                cancel,
                tmp_remote_path,
                resume_offset,
                true,
                durable,
            )
            .await
        } else {
            let conn = match crate::ssh::manager::SshManager::global().get_connection(server_id) {
                Ok(c) => c,
                Err(e) => {
                    if !keep_tmp_on_final_failure {
                        cleanup_remote_tmp(last_session.as_ref().or(shared_sftp)).await;
                    }
                    return Err(e.to_string());
                }
            };
            let session = match conn.create_dedicated_sftp_session().await {
                Ok(s) => s,
                Err(e) => {
                    if !keep_tmp_on_final_failure {
                        cleanup_remote_tmp(last_session.as_ref().or(shared_sftp)).await;
                    }
                    return Err(format!("SFTP session failed: {}", e));
                }
            };
            let mut tmp_size_opt = None;
            if retry_no > 0 {
                let tmp_bytes = crate::ssh::sftp_encoding::encode_sftp_path(server_id, &sftp_tmp_posix).await;
                let tmp_size = session
                    .metadata_bytes(&tmp_bytes)
                    .await
                    .ok()
                    .map(|m| m.len())
                    .unwrap_or(0);
                // 零推进预算在重试轮开始时判定（远端 tmp 大小此刻才可查）
                if !budget.register_offset(tmp_size) {
                    if !keep_tmp_on_final_failure {
                        cleanup_remote_tmp(Some(&session)).await;
                    }
                    return Err("SFTP upload failed after repeated retries".to_string());
                }
                resume_offset = if tmp_size > 0 { Some(tmp_size) } else { None };
                tmp_size_opt = Some(tmp_size);
                eprintln!(
                    "[Transfer] upload retry from {} bytes (server tmp)",
                    tmp_size
                );
            }
            let _ = tmp_size_opt;
            let res = crate::ssh::manager::sftp_upload_file_with_session(
                &session,
                server_id,
                local_path,
                remote_path,
                &on_progress,
                cancel,
                tmp_remote_path,
                resume_offset,
                true,
                durable,
            )
            .await;
            last_session = Some(session);
            res
        };
        match attempt {
            Ok(()) => return Ok(()),
            Err(e) => {
                if is_non_retryable_transfer_error(&e) {
                    if !keep_tmp_on_final_failure {
                        cleanup_remote_tmp(last_session.as_ref().or(shared_sftp)).await;
                    }
                    return Err(e);
                }
                // 共享会话模式下若遇底层会话断开，立即返回由外层连接池回收，绝不在重试时盲目新建无配额通道
                if shared_sftp.is_some() && is_session_fatal_error(&e) {
                    return Err(e);
                }
                if let Some(sftp) = shared_sftp {
                    let tmp_size = sftp
                        .metadata(&sftp_tmp_posix)
                        .await
                        .ok()
                        .map(|m| m.len())
                        .unwrap_or(0);
                    if !budget.register_offset(tmp_size) {
                        if !keep_tmp_on_final_failure {
                            cleanup_remote_tmp(Some(sftp)).await;
                        }
                        return Err(e);
                    }
                    resume_offset = if tmp_size > 0 { Some(tmp_size) } else { None };
                }
                if let Err(re) = ensure_transfer_connection(server_id, &e).await {
                    if !keep_tmp_on_final_failure {
                        cleanup_remote_tmp(last_session.as_ref().or(shared_sftp)).await;
                    }
                    return Err(format!("{} (auto-reconnect failed: {})", e, re));
                }
                if let Err(ce) = transfer_retry_wait(cancel, retry_no).await {
                    if !keep_tmp_on_final_failure {
                        cleanup_remote_tmp(last_session.as_ref().or(shared_sftp)).await;
                    }
                    return Err(ce);
                }
                retry_no += 1;
            }
        }
    }
}

/// 下载单个文件
/// Windows: 使用新 transfer 模块（512KB 分块，PathResolver 路径统一，.downloading 临时文件）
/// Linux: 使用 SFTP 子系统流式传输（32KB 分块，.sw-dl-tmp-{uuid} 临时文件）
/// `cancel`: 可选的取消标志，传输过程中检查
async fn download_single_file(
    server_id: &str,
    remote_path: &str,
    local_path: &str,
    tmp_local_path: &str,
    send: &impl Fn(u64, u64, &str, &str, Option<bool>),
    cancel: Option<&Arc<AtomicBool>>,
) -> Result<(), String> {
    // 确保本地目录存在
    let local_dir = StdPath::new(local_path)
        .parent()
        .ok_or_else(|| "Invalid local path".to_string())?;
    // tokio 异步版本：同步 std::fs 在 Tauri 异步命令线程上会阻塞运行时
    tokio::fs::create_dir_all(local_dir)
        .await
        .map_err(|e| format!("Failed to create local directory: {}", e))?;

    let file_name = remote_path.rsplit(['/', '\\']).next().unwrap_or("file");
    if let Some(scp_res) = crate::files::remote_fs::try_scp_download_single(
        server_id,
        remote_path,
        local_path,
        tmp_local_path,
        |transferred, total| send(transferred, total, file_name, "bytes", None),
        cancel,
    )
    .await
    {
        return scp_res;
    }
    // 统一使用 manager.rs 成熟的 SFTP 流式传输（具备超时、取消、TOCTOU 续传校验和 Windows 路径兼容）
    // keep_tmp_on_failure=true：失败/暂停保留临时文件供断点续传
    // （download_single_file 传入的 tmp_local_path 会通过初始进度事件发给
    // 前端，前端据此展示续传入口）；取消时由前端显式清理。
    // 断连（含服务端 1GiB rekey 崩溃）时自动重连并从本地 tmp 实际大小续传
    let _permit = crate::ssh::manager::acquire_transfer_channel_with_cancel(
        server_id,
        cancel.map(|c| c.as_ref()),
    )
    .await
    .ok_or_else(|| "Transfer canceled or channel unavailable".to_string())?;
    let sftp_result = download_file_with_auto_retry(
        server_id,
        remote_path,
        local_path,
        tmp_local_path,
        None,
        |transferred, total| {
            send(transferred, total, file_name, "bytes", None);
        },
        cancel,
        None,
        true,
        true,
    )
    .await;

    sftp_result?;
    Ok(())
}

/// 递归下载远程目录
/// `cancel`: 可选的取消标志，每个文件传输前检查；用户点取消时立即返回错误
struct RemoteDownloadItem {
    remote_path: String,
    local_path: String,
}

/// 递归遍历远程目录结构并流式投递待下载文件到 MPSC Channel（生产者）
/// 支持毫秒级启动，首个文件发现后立即触发下载，边扫边传，避免数千文件前置全量阻塞。
async fn walk_remote_dir_to_channel(
    server_id: &str,
    remote_path: &str,
    local_base: &str,
    tx: &tokio::sync::mpsc::Sender<RemoteDownloadItem>,
    cancel: Option<&Arc<AtomicBool>>,
    target_type: &str,
    is_scp: bool,
    // 目录续传：目标已存在且大小一致时跳过
    skip_existing: bool,
    skipped: &Arc<AtomicU64>,
    depth: u32,
    rel_base: &str,
    extra_rules: &[String],
    visited_dirs: &mut std::collections::HashSet<String>,
    send: &Arc<dyn Fn(u64, u64, &str, &str, Option<bool>) + Send + Sync + 'static>,
) -> Result<(), String> {
    if depth > MAX_RECURSION_DEPTH {
        return Err(format!(
            "Max recursion depth ({}) exceeded at '{}': possible symlink loop",
            MAX_RECURSION_DEPTH, remote_path
        ));
    }
    if let Some(flag) = cancel {
        if flag.load(Ordering::Relaxed) {
            return Ok(());
        }
    }

    // 符号链接循环防护：按远端规范路径去重
    let canonical_dir = if is_scp {
        let escaped = crate::validators::escape_shell_arg(remote_path.to_string());
        let cmd = format!("realpath -- {0} 2>/dev/null || readlink -f -- {0} 2>/dev/null", escaped);
        let res = ssh_execute_command(server_id, &cmd).await;
        let t = res.stdout.trim();
        if res.exit_code == 0 && !t.is_empty() {
            t.to_string()
        } else {
            remote_path.trim_end_matches('/').replace('\\', "/")
        }
    } else {
        let sftp_path = if target_type.eq_ignore_ascii_case("windows") {
            crate::targets::windows::path_resolver::PathResolver::to_sftp(remote_path)
        } else {
            remote_path.to_string()
        };
        crate::ssh::manager::sftp_canonicalize(server_id, &sftp_path)
            .await
            .unwrap_or_else(|_| remote_path.trim_end_matches('/').replace('\\', "/"))
    };
    if !visited_dirs.insert(canonical_dir) {
        return Ok(());
    }

    // 顶层（depth == 1）的 local_base 已是完整目标目录（调用方 files_download 已把顶层目录名拼好，
    // 见 files.rs 中 local_path 的构造），这里不能再 join 一次目录名，否则会多嵌套一层同名目录
    // （下载 proj 实际落到 .../proj/proj）。仅子目录递归（depth > 1）需要拼接子目录名。
    let local_dir = if depth <= 1 {
        StdPath::new(local_base).to_path_buf()
    } else {
        let dir_name = remote_path.rsplit(['/', '\\']).next().unwrap_or("root");
        StdPath::new(local_base).join(dir_name)
    };
    tokio::fs::create_dir_all(&local_dir)
        .await
        .map_err(|e| format!("Failed to create local directory: {}", e))?;

    let entries = if is_scp {
        crate::files::scp::scp_list_dir(server_id, remote_path).await?
    } else {
        crate::files::remote::files_list_with_target(
            server_id.to_string(),
            remote_path.to_string(),
            target_type,
        )
        .await?
    };

    let dir_rules = read_remote_gitignore_rules(server_id, &entries, rel_base).await;
    let mut current_rules = extra_rules.to_vec();
    if !dir_rules.is_empty() {
        current_rules.extend(dir_rules);
    }

    let symlink_policy = SYMLINK_POLICY.load(Ordering::Relaxed);

    for mut entry in entries {
        if let Some(flag) = cancel {
            if flag.load(Ordering::Relaxed) {
                return Ok(());
            }
        }
        if entry.name == "." || entry.name == ".." {
            continue;
        }
        // 符号链接处理策略：0=Skip(跳过并记入 skipped), 1=Follow(跟随解析真实目标类型与大小)
        if entry.is_symlink {
            if symlink_policy == 0 {
                skipped.fetch_add(1, Ordering::Relaxed);
                continue;
            }
            let resolved_stat = if is_scp {
                crate::files::scp::scp_stat_basic(server_id, &entry.path)
                    .await
                    .ok()
            } else {
                let sftp_path = if target_type.eq_ignore_ascii_case("windows") {
                    crate::targets::windows::path_resolver::PathResolver::to_sftp(&entry.path)
                } else {
                    entry.path.clone()
                };
                crate::ssh::manager::sftp_stat(server_id, &sftp_path)
                    .await
                    .ok()
                    .map(|m| (m.is_dir(), m.len()))
            };
            match resolved_stat {
                Some((is_dir, sz)) => {
                    entry.is_directory = is_dir;
                    if !is_dir && sz > 0 {
                        entry.size = sz.min(i64::MAX as u64) as i64;
                    }
                }
                None => {
                    skipped.fetch_add(1, Ordering::Relaxed);
                    continue;
                }
            }
        }

        let item_rel = if rel_base.is_empty() {
            entry.name.clone()
        } else {
            format!("{}/{}", rel_base, entry.name)
        };
        let mtime_ms = parse_modified_time_ms(&entry.modified_time);

        if entry.is_directory {
            if crate::validators::is_ignored_entry(&entry.name, &item_rel, true, &current_rules) {
                continue;
            }
            Box::pin(walk_remote_dir_to_channel(
                server_id,
                &entry.path,
                local_dir.to_str().unwrap_or(""),
                tx,
                cancel,
                target_type,
                is_scp,
                skip_existing,
                skipped,
                depth + 1,
                &item_rel,
                &current_rules,
                visited_dirs,
                send,
            ))
            .await?;
        } else {
            if !crate::validators::should_transfer_entry(
                &entry.name,
                &item_rel,
                false,
                Some(entry.size.max(0) as u64),
                mtime_ms,
                &current_rules,
            ) {
                continue;
            }
            let local_file = local_dir.join(&entry.name);
            let local_file_str = local_file.to_str().unwrap_or("").to_string();
            if let Some(parent) = local_file.parent() {
                let _ = tokio::fs::create_dir_all(parent).await;
            }
            // 目录续传：本地已存在同名且大小一致的普通文件时直接跳过
            if skip_existing {
                if let Ok(local_meta) = tokio::fs::metadata(&local_file).await {
                    if local_meta.is_file() && local_meta.len() == entry.size.max(0) as u64 {
                        skipped.fetch_add(1, Ordering::Relaxed);
                        continue;
                    }
                }
            }
            send(0, entry.size.max(0) as u64, &entry.path, "manifest", None);
            if tx.send(RemoteDownloadItem {
                remote_path: entry.path,
                local_path: local_file_str,
            }).await.is_err() {
                // 接收端已关闭（如用户取消或遇错退出），提早中止扫描
                return Ok(());
            }
        }
    }
    Ok(())
}

/// 递归下载远程目录（生产者-消费者并发架构 + Dedicated SFTP 会话池）
/// `concurrency`: 最大并发传输的子文件数（1~8，默认 3）
/// `cancel`: 可选的取消标志，用户点击取消时立即终止并清理
async fn download_dir_recursive(
    app: &AppHandle,
    server_id: &str,
    remote_path: &str,
    target_local_dir: &str,
    send: Arc<dyn Fn(u64, u64, &str, &str, Option<bool>) + Send + Sync + 'static>,
    cancel: Option<&Arc<AtomicBool>>,
    transfer_id: &str,
    file_name: &str,
    // 目录续传：目标已存在且大小一致时跳过
    skip_existing: bool,
    concurrency: usize,
) -> Result<TransferSummary, String> {
    let completed = Arc::new(AtomicU64::new(0));
    let total_files = Arc::new(AtomicU64::new(0));
    let skipped = Arc::new(AtomicU64::new(0));

    // 采用异步后台快速计数，避免阻塞主传输流程。
    // Linux 远端通过 find -type f | wc -l 统计，由远程内核完成（仅需数十毫秒）；
    // 同时不阻塞当前线程，立即建立 SFTP 会话并启动首个文件下载。
    let fast_count_handle = {
        let server_id_owned = server_id.to_string();
        let remote_path_owned = remote_path.to_string();
        let total_files_clone = total_files.clone();
        let completed_clone = completed.clone();
        let app_clone = app.clone();
        let transfer_id_clone = transfer_id.to_string();
        let file_name_clone = file_name.to_string();

        tokio::spawn(async move {
            if let Some(count) = fast_count_remote_files(&server_id_owned, &remote_path_owned).await {
                total_files_clone.store(count, Ordering::Relaxed);
                let current = completed_clone.load(Ordering::Relaxed);
                send_progress(
                    &app_clone,
                    TransferProgress {
                        transfer_id: transfer_id_clone,
                        r#type: "download".to_string(),
                        current,
                        total: count,
                        file_name: file_name_clone,
                        done: None,
                        phase: None,
                        total_type: Some("count".to_string()),
                        tmp_path: None,
                        error: None,
                    },
                );
            }
        })
    };

    let local_dir = StdPath::new(target_local_dir);
    tokio::fs::create_dir_all(&local_dir)
        .await
        .map_err(|e| format!("Failed to create local directory: {}", e))?;

    // 预留通道配额给短命令与扫描，worker_limit 封顶到 TRANSFER_CHANNELS_PER_SERVER - 1
    let worker_limit = concurrency
        .max(1)
        .min(crate::ssh::manager::TRANSFER_CHANNELS_PER_SERVER.saturating_sub(1).max(1));
    let (tx, rx) = tokio::sync::mpsc::channel::<RemoteDownloadItem>(worker_limit * 8);

    // 启动目录树流式扫描生产者（边扫边产出，首个文件毫秒级立即启动传输）
    // 一次查询目标类型与协议后端，供整个目录树扫描与 Worker 复用
    let is_scp = matches!(
        crate::files::remote_fs::resolve_backend(server_id).await,
        Ok(crate::files::remote_fs::ResolvedRemoteFs::Scp { .. })
    );
    let target_type_producer = load_target_type(server_id).await;
    let server_id_producer = server_id.to_string();
    let remote_path_producer = remote_path.to_string();
    let local_base_producer = target_local_dir.to_string();
    let cancel_producer = cancel.cloned();
    let skipped_producer = skipped.clone();

    let send_producer = send.clone();

    let scan_handle = tokio::spawn(async move {
        let mut visited_dirs = std::collections::HashSet::new();
        walk_remote_dir_to_channel(
            &server_id_producer,
            &remote_path_producer,
            &local_base_producer,
            &tx,
            cancel_producer.as_ref(),
            &target_type_producer,
            is_scp,
            skip_existing,
            &skipped_producer,
            1,
            "",
            &[],
            &mut visited_dirs,
            &send_producer,
        )
        .await
    });

    let conn = crate::ssh::manager::SshManager::global()
        .get_connection(server_id)
        .map_err(|e| e.to_string())?;

    let shared_rx = Arc::new(tokio::sync::Mutex::new(rx));
    let mut join_set = tokio::task::JoinSet::new();
    let fatal_error = Arc::new(tokio::sync::Mutex::new(None::<String>));
    let failures = Arc::new(tokio::sync::Mutex::new(Vec::<TransferFailure>::new()));
    let fail_streak = Arc::new(AtomicU64::new(0));

    // 启动固定数量的持久 Worker 线程。
    // SFTP 模式下每个 Worker 持有 1 个专用 SFTP 会话及 1 个全局通道名额；
    // SCP 模式下每个 Worker 持有 1 个全局通道名额并经由 scp_download_file 流式下载。
    for _ in 0..worker_limit {
        let rx = shared_rx.clone();
        let conn = conn.clone();
        let send = send.clone();
        let completed = completed.clone();
        let total_files = total_files.clone();
        let server_id = server_id.to_string();
        let cancel = cancel.cloned();
        let fatal_error = fatal_error.clone();
        let failures = failures.clone();
        let fail_streak = fail_streak.clone();

        join_set.spawn(async move {
            let mut worker_session: Option<(
                russh_sftp::client::SftpSession,
                tokio::sync::OwnedSemaphorePermit,
            )> = None;
            let mut scp_permit: Option<tokio::sync::OwnedSemaphorePermit> = None;

            loop {
                if let Some(ref flag) = cancel {
                    if flag.load(Ordering::Relaxed) {
                        break;
                    }
                }
                if fatal_error.lock().await.is_some() {
                    break;
                }

                let task = {
                    let mut guard = rx.lock().await;
                    guard.recv().await
                };

                let task = match task {
                    Some(t) => t,
                    None => break,
                };

                let dl_tmp_path = format!("{}.sw-dl-tmp-{}", task.local_path, uuid::Uuid::new_v4());
                let send_bytes = send.clone();
                let file_remote = task.remote_path.clone();

                let dl_res = if is_scp {
                    if scp_permit.is_none() {
                        match crate::ssh::manager::acquire_transfer_channel_with_cancel(
                            &server_id,
                            cancel.as_ref().map(|a| a.as_ref()),
                        )
                        .await
                        {
                            Some(p) => scp_permit = Some(p),
                            None => {
                                let mut err_guard = fatal_error.lock().await;
                                if err_guard.is_none() {
                                    *err_guard = Some("Transfer canceled or channel closed".to_string());
                                }
                                break;
                            }
                        }
                    }
                    crate::files::scp::scp_download_file(
                        &server_id,
                        &task.remote_path,
                        &task.local_path,
                        &dl_tmp_path,
                        move |transferred, total| {
                            send_bytes(transferred, total, &file_remote, "bytes", None);
                        },
                        cancel.as_ref(),
                    )
                    .await
                } else {
                    if worker_session.is_none() {
                        let permit = match crate::ssh::manager::acquire_transfer_channel_with_cancel(
                            &server_id,
                            cancel.as_ref().map(|a| a.as_ref()),
                        )
                        .await
                        {
                            Some(p) => p,
                            None => {
                                let mut err_guard = fatal_error.lock().await;
                                if err_guard.is_none() {
                                    *err_guard = Some("Transfer canceled or channel closed".to_string());
                                }
                                break;
                            }
                        };

                        match conn.create_dedicated_sftp_session().await {
                            Ok(s) => {
                                worker_session = Some((s, permit));
                            }
                            Err(e) => {
                                let mut err_guard = fatal_error.lock().await;
                                if err_guard.is_none() {
                                    *err_guard = Some(format!("SFTP session failed: {}", e));
                                }
                                break;
                            }
                        }
                    }

                    let (ref sftp, _) = worker_session.as_ref().unwrap();
                    download_file_with_auto_retry(
                        &server_id,
                        &task.remote_path,
                        &task.local_path,
                        &dl_tmp_path,
                        Some(sftp),
                        move |transferred, total| {
                            send_bytes(transferred, total, &file_remote, "bytes", None);
                        },
                        cancel.as_ref(),
                        None,
                        false,
                        // 目录批量下载：跳过逐文件 fsync
                        false,
                    )
                    .await
                };

                match dl_res {
                    Ok(()) => {
                        fail_streak.store(0, Ordering::Relaxed);
                        let done = completed.fetch_add(1, Ordering::SeqCst) + 1;
                        let total = total_files.load(Ordering::Relaxed);
                        send(done, total, &task.remote_path, "count", None);
                    }
                    Err(e) => {
                        if is_session_fatal_error(&e) {
                            worker_session = None;
                            scp_permit = None;
                        }
                        fail_streak.fetch_add(1, Ordering::Relaxed);
                        failures.lock().await.push(TransferFailure {
                            path: task.remote_path.clone(),
                            error: e,
                        });
                        if fail_streak.load(Ordering::Relaxed) >= MAX_CONSECUTIVE_FAILURES {
                            let mut err_guard = fatal_error.lock().await;
                            if err_guard.is_none() {
                                *err_guard = Some(format!(
                                    "Aborted after {} consecutive file failures",
                                    MAX_CONSECUTIVE_FAILURES
                                ));
                            }
                            break;
                        }
                    }
                }
            }
        });
    }

    // 仅由 Worker 持有 receiver，避免 Worker 提前退出时父作用域保活 rx 导致 scan_handle 死锁
    drop(shared_rx);

    // 等待所有在途并发下载任务全部完成
    while let Some(res) = join_set.join_next().await {
        if let Err(e) = res {
            eprintln!("[download_dir] task panicked: {}", e);
        }
    }

    // 中止后台快速计数任务，避免传输结束/失败/取消后仍滞后补发 count 进度事件
    fast_count_handle.abort();

    // 检查扫描任务是否报错
    if let Ok(Err(scan_err)) = scan_handle.await {
        return Err(scan_err);
    }

    // 致命错误（会话/连接级或熔断）随汇总返回，由调用方决定记录状态
    let fatal = fatal_error.lock().await.take();

    // 检查是否取消
    if let Some(flag) = cancel {
        if flag.load(Ordering::Relaxed) {
            return Err("Transfer canceled by user".to_string());
        }
    }

    let failed = std::mem::take(&mut *failures.lock().await);
    let succeeded = completed.load(Ordering::Relaxed);
    let final_total = total_files.load(Ordering::Relaxed);

    // 对齐事件：全部成功时才对齐到 total；存在失败时保留真实完成数，绝不伪造 100%
    if failed.is_empty() {
        let (aligned_done, aligned_total) = if final_total > 0 {
            (final_total, final_total)
        } else {
            (succeeded, succeeded)
        };
        send(aligned_done, aligned_total, file_name, "count", None);
    } else {
        send(succeeded, final_total.max(succeeded), file_name, "count", None);
    }

    Ok(TransferSummary {
        succeeded,
        skipped: skipped.load(Ordering::Relaxed),
        failed,
        fatal,
    })
}

/// 下载远程目录为压缩包
///
/// 在远程服务器上打包，然后 base64 传输到本地
#[tauri::command]
pub async fn files_download_archive(
    app: AppHandle,
    server_id: String,
    remote_path: String,
    format: Option<String>,
    transfer_id: Option<String>,
) -> Result<FileDownloadResult, String> {
    use tauri_plugin_dialog::DialogExt;

    if matches!(
        crate::files::remote_fs::resolve_backend(&server_id).await?,
        crate::files::remote_fs::ResolvedRemoteFs::Ftp { .. }
    ) {
        return Ok(FileDownloadResult {
            success: false,
            error: Some("Archived download is not supported over FTP/FTPS".to_string()),
            local_path: None,
        });
    }

    let target_type = load_target_type(&server_id).await;
    if target_type.eq_ignore_ascii_case("windows") {
        return Ok(FileDownloadResult {
            success: false,
            error: Some("Archived download is not supported on Windows servers".to_string()),
            local_path: None,
        });
    }

    // 校验路径（按目标类型分发；Windows 已在上方提前返回错误）
    let path_validation = crate::validators::validate_path_for_target(remote_path.clone(), false, &target_type);
    if !path_validation.valid {
        return Ok(FileDownloadResult {
            success: false,
            error: Some(format!(
                "Invalid path: {}",
                path_validation.error.unwrap_or_default()
            )),
            local_path: None,
        });
    }

    // 安全检查：拒绝打包系统根路径（/、/etc、/usr 等），防止打包整个文件系统
    if crate::files::remote::is_dangerous_root_path(&remote_path) {
        return Ok(FileDownloadResult {
            success: false,
            error: Some(
                "Refused to archive a system root path for safety. \
                 Use a more specific path.".to_string()
            ),
            local_path: None,
        });
    }

    // 校验格式
    let fmt = format.unwrap_or_else(|| "tar.gz".to_string());
    let valid_formats = ["tar.gz", "tar.bz2", "tar.xz", "zip", "tar"];
    if !valid_formats.contains(&fmt.as_str()) {
        return Ok(FileDownloadResult {
            success: false,
            error: Some("Invalid archive format".to_string()),
            local_path: None,
        });
    }

    let dir_name = remote_path
        .rsplit(['/', '\\']).find(|s| !s.is_empty())
        .unwrap_or("archive")
        .to_string();
    let ext_map = [
        ("tar.gz", ".tar.gz"),
        ("tar.bz2", ".tar.bz2"),
        ("tar.xz", ".tar.xz"),
        ("zip", ".zip"),
        ("tar", ".tar"),
    ];
    let ext = ext_map
        .iter()
        .find(|(k, _)| *k == fmt)
        .map(|(_, v)| *v)
        .unwrap_or(".tar.gz");
    let archive_name = format!("{}{}", dir_name, ext);
    // 使用 UUID 命名避免并发归档冲突（毫秒时间戳在同一毫秒内会碰撞）
    let tmp_archive = format!("/tmp/sw-archive-{}{}", uuid::Uuid::new_v4(), ext);
    let transfer_id = transfer_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("dl-archive-{}", uuid::Uuid::new_v4()));

    let send = |current: u64, total: u64, name: &str, phase: &str, done: Option<bool>| {
        send_progress_with_meta(
            &app,
            TransferProgress {
                transfer_id: transfer_id.clone(),
                r#type: "download".to_string(),
                current,
                total,
                file_name: name.to_string(),
                done,
                phase: Some(phase.to_string()),
                // 压缩包下载阶段 total 为字节数；packing 阶段 total=0，total_type 无意义
                total_type: Some("bytes".to_string()),
                tmp_path: None,
                error: None,
            },
            Some(&server_id),
            None,
            Some(&remote_path),
        );
    };
    let send_fail = |name: &str, err_msg: &str| {
        send_progress_with_meta(
            &app,
            TransferProgress {
                transfer_id: transfer_id.clone(),
                r#type: "download".to_string(),
                current: 0,
                total: 0,
                file_name: name.to_string(),
                done: Some(false),
                phase: None,
                total_type: Some("bytes".to_string()),
                tmp_path: None,
                error: Some(err_msg.to_string()),
            },
            Some(&server_id),
            None,
            Some(&remote_path),
        );
    };

    // 转义路径（复用统一 escape_shell_arg，自带外层单引号）
    let escaped_remote_path = crate::validators::escape_shell_arg(remote_path.clone());
    let escaped_tmp = crate::validators::escape_shell_arg(tmp_archive.clone());
    let escaped_dir = crate::validators::escape_shell_arg(dir_name.clone());

    // 打包命令（escape_shell_arg 已带外层单引号，无需再加）
    let pack_cmd = match fmt.as_str() {
        "tar.gz" => format!(
            "cd {}/.. && tar czf {} {} 2>&1",
            escaped_remote_path, escaped_tmp, escaped_dir
        ),
        "tar.bz2" => format!(
            "cd {}/.. && tar cjf {} {} 2>&1",
            escaped_remote_path, escaped_tmp, escaped_dir
        ),
        "tar.xz" => format!(
            "cd {}/.. && tar cJf {} {} 2>&1",
            escaped_remote_path, escaped_tmp, escaped_dir
        ),
        "zip" => format!("cd {} && zip -r {} . 2>&1", escaped_remote_path, escaped_tmp),
        "tar" => format!(
            "cd {}/.. && tar cf {} {} 2>&1",
            escaped_remote_path, escaped_tmp, escaped_dir
        ),
        _ => {
            return Ok(FileDownloadResult {
                success: false,
                error: Some(format!("Invalid archive format: {}", fmt)),
                local_path: None,
            });
        }
    };

    // 提前注册传输任务，确保 packing 阶段即可被 files_cancel_transfer 取消
    let cancel_flag = register_transfer(&transfer_id);
    let _transfer_guard = TransferRegistrationGuard::new(&transfer_id);

    send(0, 0, &dir_name, "packing", None);

    // 执行打包（支持取消打断）
    let pack_res = tokio::select! {
        biased;
        _ = crate::ssh::manager::sleep_until_cancel(Some(&cancel_flag)) => {
            let _ = ssh_execute_command(&server_id, &format!("rm -f {}", escaped_tmp)).await;
            let err_msg = "Transfer canceled by user".to_string();
            send_fail(&dir_name, &err_msg);
            return Ok(FileDownloadResult {
                success: false,
                error: Some(err_msg),
                local_path: None,
            });
        }
        res = ssh_execute_command(&server_id, &pack_cmd) => res,
    };

    // 检查权限拒绝：按行匹配 stderr 行首模式，避免文件名含 "Permission denied" 子串时误计数
    let output = format!("{}{}", pack_res.stderr, pack_res.stdout);
    let perm_denied_count = output
        .lines()
        .filter(|line| {
            let l = line.trim_start();
            // tar/cpio 等工具的权限拒绝错误通常以 "tar: " 或路径开头，后跟 ": Permission denied" / ": Cannot open"
            l.contains(": Permission denied") || l.contains(": Cannot open: ")
        })
        .count();
    if perm_denied_count > 0 {
        let _ = ssh_execute_command(&server_id, &format!("rm -f {}", escaped_tmp)).await;
        let err_msg = format!(
            "{} file(s) have no access permission. Packaging canceled. Please use sudo or choose a directory with permissions.",
            perm_denied_count
        );
        send_fail(&dir_name, &err_msg);
        return Ok(FileDownloadResult {
            success: false,
            error: Some(err_msg),
            local_path: None,
        });
    }

    // 检查打包是否成功
    let check_cmd = format!("test -f {} && echo \"exists\" || echo \"missing\"", escaped_tmp);
    let check_res = ssh_execute_command(&server_id, &check_cmd).await;
    if check_res.stdout.trim() != "exists" {
        let detail = if !pack_res.stderr.trim().is_empty() {
            pack_res.stderr
        } else {
            pack_res.stdout
        };
        let err_msg = format!("Packaging failed: {}", detail);
        send_fail(&dir_name, &err_msg);
        return Ok(FileDownloadResult {
            success: false,
            error: Some(err_msg),
            local_path: None,
        });
    }

    // 检查压缩包大小（限制 10GB）；兼容 GNU stat / BSD stat / wc -c，解析失败时返回错误而非降级为 0
    let size_cmd = format!(
        "stat -c '%s' {} 2>/dev/null || stat -f '%z' {} 2>/dev/null || wc -c < {} 2>/dev/null",
        escaped_tmp, escaped_tmp, escaped_tmp
    );
    let size_res = ssh_execute_command(&server_id, &size_cmd).await;
    let archive_size: u64 = match size_res.stdout.trim().parse() {
        Ok(value) => value,
        Err(e) => {
            // 清理临时文件后返回错误
            let _ = ssh_execute_command(&server_id, &format!("rm -f {}", escaped_tmp)).await;
            let err_msg = format!(
                "Failed to parse archive size: {} (output: {:?})",
                e, size_res.stdout
            );
            send_fail(&dir_name, &err_msg);
            return Err(err_msg);
        }
    };
    const MAX_ARCHIVE_SIZE: u64 = 10 * 1024 * 1024 * 1024;
    if archive_size > MAX_ARCHIVE_SIZE {
        let _ = ssh_execute_command(&server_id, &format!("rm -f {}", escaped_tmp)).await;
        let err_msg = format!(
            "Compressed archive too large ({}MB), exceeding 10GB limit",
            archive_size / 1024 / 1024
        );
        send_fail(&dir_name, &err_msg);
        return Ok(FileDownloadResult {
            success: false,
            error: Some(err_msg),
            local_path: None,
        });
    }

    if cancel_flag.load(Ordering::Relaxed) {
        let _ = ssh_execute_command(&server_id, &format!("rm -f {}", escaped_tmp)).await;
        let err_msg = "Transfer canceled by user".to_string();
        send_fail(&dir_name, &err_msg);
        return Ok(FileDownloadResult {
            success: false,
            error: Some(err_msg),
            local_path: None,
        });
    }

    send(1, 1, &dir_name, "packed", None);

    // 弹出保存对话框（放到阻塞线程池，避免阻塞 Tokio worker）
    let app_dlg = app.clone();
    let archive_name_dlg = archive_name.clone();
    let file_path = match tokio::task::spawn_blocking(move || {
        app_dlg
            .dialog()
            .file()
            .set_title("Save Archive")
            .set_file_name(&archive_name_dlg)
            .blocking_save_file()
    })
    .await
    {
        Ok(p) => p,
        Err(e) => {
            let _ = ssh_execute_command(&server_id, &format!("rm -f {}", escaped_tmp)).await;
            let err_msg = format!("Dialog task failed: {}", e);
            send_fail(&archive_name, &err_msg);
            return Err(err_msg);
        }
    };
    let local_path = match file_path {
        Some(p) => p.to_string(),
        None => {
            let _ = ssh_execute_command(&server_id, &format!("rm -f {}", escaped_tmp)).await;
            let err_msg = "已取消下载".to_string();
            send_fail(&archive_name, &err_msg);
            return Ok(FileDownloadResult {
                success: false,
                error: Some(err_msg),
                local_path: None,
            });
        }
    };

    // 磁盘空间预检：与 files_download 对齐，5% 安全余量；查询失败时跳过检查
    let lp_space = local_path.clone();
    if let Ok(Ok(free)) =
        tokio::task::spawn_blocking(move || get_local_available_space(&lp_space)).await
    {
        const SAFETY_MARGIN: f64 = 1.05;
        let required = (archive_size as f64 * SAFETY_MARGIN) as u64;
        if free < required {
            let _ = ssh_execute_command(&server_id, &format!("rm -f {}", escaped_tmp)).await;
            let err_msg = format!(
                "Insufficient local disk space: required {} bytes (with 5% safety margin), available {} bytes",
                required, free
            );
            send_fail(&archive_name, &err_msg);
            return Ok(FileDownloadResult {
                success: false,
                error: Some(err_msg),
                local_path: None,
            });
        }
    }

    // 下载压缩包（优先 SCP 若当前后端已切换，否则使用 SFTP 流式传输）
    send(0, 0, &archive_name, "downloading", None);
    // 归档下载最终失败/取消时清理本地 tmp（不支持对外断点续传，但内部断连可自愈）
    let dl_tmp_local = format!("{}.sw-dl-tmp-{}", local_path, uuid::Uuid::new_v4());
    let write_result = if let Some(scp_res) = crate::files::remote_fs::try_scp_download_single(
        &server_id,
        &tmp_archive,
        &local_path,
        &dl_tmp_local,
        |transferred, total| {
            send(transferred, total, &archive_name, "downloading", None);
        },
        Some(&cancel_flag),
    )
    .await
    {
        scp_res
    } else {
        match crate::ssh::manager::acquire_transfer_channel_with_cancel(
            &server_id,
            Some(&*cancel_flag),
        )
        .await
        {
            Some(_permit) => {
                download_file_with_auto_retry(
                    &server_id,
                    &tmp_archive,
                    &local_path,
                    &dl_tmp_local,
                    None,
                    |transferred, total| {
                        send(transferred, total, &archive_name, "downloading", None);
                    },
                    Some(&cancel_flag),
                    None,
                    false,
                    true,
                )
                .await
            }
            None => Err("Transfer canceled or channel unavailable".to_string()),
        }
    };
    // 注销传输任务（无论成功/失败/取消）
    unregister_transfer(&transfer_id);

    // 清理远程临时文件
    let _ = ssh_execute_command(&server_id, &format!("rm -f {}", escaped_tmp)).await;

    match write_result {
        Ok(()) => {
            // current/total 设为 0 表示不更新进度值，只标记完成
            send(0, 0, &archive_name, "downloading", Some(true));
            Ok(FileDownloadResult {
                success: true,
                error: None,
                local_path: Some(local_path),
            })
        }
        Err(e) => {
            send_fail(&archive_name, &e);
            Ok(FileDownloadResult {
                success: false,
                error: Some(e),
                local_path: None,
            })
        }
    }
}

/// 上传文件（弹出文件选择对话框）
#[tauri::command]
pub async fn files_upload(
    app: AppHandle,
    server_id: String,
    remote_dir: String,
    upload_type: String,
    concurrency: Option<usize>,
    // 目录续传：远端已存在且大小一致时跳过
    skip_existing: Option<bool>,
) -> Result<FileUploadResult, String> {
    use tauri_plugin_dialog::DialogExt;

    let target_type = load_target_type(&server_id).await;
    // 校验路径（按目标类型分发）
    let path_validation = crate::validators::validate_path_for_target(remote_dir.clone(), false, &target_type);
    if !path_validation.valid {
        let err_msg = format!(
            "Invalid path: {}",
            path_validation.error.unwrap_or_default()
        );
        let server_label = resolve_server_audit_label(&server_id).await;
        record_transfer_audit(
            Some(server_label),
            "上传文件",
            "failed",
            Some(format!("remote_dir={}, error={}", remote_dir, err_msg)),
        )
        .await;
        return Ok(FileUploadResult {
            success: false,
            error: Some(err_msg),
            results: Vec::new(),
        });
    }

    // 根据类型弹出文件选择对话框（放到阻塞线程池，避免阻塞 Tokio worker）
    let app_dlg = app.clone();
    let upload_type_dlg = upload_type.clone();
    let file_paths: Vec<String> = tokio::task::spawn_blocking(move || match upload_type_dlg.as_str() {
        "file" => {
            let files = app_dlg
                .dialog()
                .file()
                .set_title("Select Upload Files")
                .blocking_pick_files();
            match files {
                Some(paths) => paths.into_iter().map(|p| p.to_string()).collect(),
                None => Vec::new(),
            }
        }
        "dir" | "directory" => {
            let folders = app_dlg
                .dialog()
                .file()
                .set_title("Select Upload Folder")
                .blocking_pick_folders();
            match folders {
                Some(paths) => paths.into_iter().map(|p| p.to_string()).collect(),
                None => Vec::new(),
            }
        }
        _ => {
            // auto: 先文件后文件夹
            let files = app_dlg
                .dialog()
                .file()
                .set_title("Select Upload Files (Press ESC to cancel and select folder)")
                .blocking_pick_files();
            match files {
                Some(paths) if !paths.is_empty() => {
                    paths.into_iter().map(|p| p.to_string()).collect()
                }
                _ => {
                    let folders = app_dlg
                        .dialog()
                        .file()
                        .set_title("Select Upload Folder")
                        .blocking_pick_folders();
                    match folders {
                        Some(paths) => paths.into_iter().map(|p| p.to_string()).collect(),
                        None => Vec::new(),
                    }
                }
            }
        }
    })
    .await
    .map_err(|e| format!("Dialog task failed: {}", e))?;

    if file_paths.is_empty() {
        return Ok(FileUploadResult {
            success: false,
            error: Some("User canceled".to_string()),
            results: Vec::new(),
        });
    }

    // target_type 已在函数开头加载（用于路径校验），此处复用
    let is_windows = target_type.eq_ignore_ascii_case("windows");

    // 执行上传
    let transfer_id = format!("ul-{}", uuid::Uuid::new_v4());
    let app_clone = app.clone();
    let transfer_id_clone = transfer_id.clone();
    let send: Arc<dyn Fn(u64, u64, &str, &str) + Send + Sync + 'static> = Arc::new(move |current: u64, total: u64, name: &str, total_type: &str| {
        send_progress(
            &app_clone,
            TransferProgress {
                transfer_id: transfer_id_clone.clone(),
                r#type: "upload".to_string(),
                current,
                total,
                file_name: name.to_string(),
                done: None,
                phase: None,
                total_type: Some(total_type.to_string()),
                tmp_path: None,
                error: None,
            },
        );
    });

    // 注册传输任务，获取 cancel flag（用户可调用 files_cancel_transfer 取消）
    let cancel_flag = register_transfer(&transfer_id);
    let _transfer_guard = TransferRegistrationGuard::new(&transfer_id);
    let cancel_ref: Option<&Arc<AtomicBool>> = Some(&cancel_flag);

    // 单文件上传：预生成 tmp_path 并发送携带 tmp_path 的初始事件（前端用于断点续传）
    // 多文件/目录上传：不支持断点续传，传 None
    let is_single = if file_paths.len() == 1 {
        tokio::fs::metadata(&file_paths[0])
            .await
            .map(|m| !m.is_dir())
            .unwrap_or(false)
    } else {
        false
    };

    let target_remote_dir = if is_windows {
        crate::targets::windows::validators::posix_to_windows_path(&remote_dir)
    } else {
        remote_dir.clone()
    };

    let resolved_fs = crate::files::remote_fs::resolve_backend(&server_id).await?;
    let supports_resume = resolved_fs.capabilities().supports_resume;

    let tmp_path_override: Option<String> = if is_single {
        let base_name = StdPath::new(&file_paths[0])
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file")
            .to_string();
        let remote_path = if is_windows {
            let clean_dir = target_remote_dir.trim_end_matches(['/', '\\']);
            if clean_dir.is_empty() {
                format!("C:\\{}", base_name)
            } else {
                format!("{}\\{}", clean_dir, base_name)
            }
        } else {
            let clean_dir = remote_dir.trim_end_matches('/');
            if clean_dir.is_empty() {
                format!("/{}", base_name)
            } else {
                format!("{}/{}", clean_dir, base_name)
            }
        };
        let tmp_opt = if supports_resume {
            let tmp = if is_windows {
                // Windows: 使用新 transfer 模块的 .uploading 命名（正斜杠）
                let sftp_path = crate::targets::windows::path_resolver::PathResolver::to_sftp(&remote_path);
                crate::targets::windows::path_resolver::PathResolver::uploading_tmp(&sftp_path)
            } else {
                format!("{}.sw-upload-tmp-{}", remote_path, uuid::Uuid::new_v4())
            };
            Some(tmp)
        } else {
            None
        };
        send_progress_with_meta(
            &app,
            TransferProgress {
                transfer_id: transfer_id.clone(),
                r#type: "upload".to_string(),
                current: 0,
                total: 0,
                file_name: base_name,
                done: None,
                phase: None,
                total_type: Some("bytes".to_string()),
                tmp_path: tmp_opt.clone(),
                error: None,
            },
            Some(&server_id),
            Some(&file_paths[0]),
            Some(&remote_path),
        );
        tmp_opt
    } else {
        None
    };

    // 远端空间预检：按待传总字节数 + 5% 余量检查（预检失败不阻塞传输）
    if let Some(available) = get_remote_available_space(&server_id, &target_remote_dir).await {
        let paths_for_size: Vec<String> = file_paths.clone();
        let needed = tokio::task::spawn_blocking(move || local_paths_total_size(&paths_for_size))
            .await
            .unwrap_or(0);
        let required = needed.saturating_add(needed / 20);
        if needed > 0 && required > available {
            let msg = format!(
                "Insufficient remote disk space: required ~{} bytes ({} with 5% margin), available {} bytes",
                needed, required, available
            );
            send_progress_with_meta(&app, TransferProgress {
                transfer_id: transfer_id.clone(),
                r#type: "upload".to_string(),
                current: 0,
                total: 0,
                file_name: String::new(),
                done: Some(false),
                phase: None,
                total_type: None,
                tmp_path: None,
                error: Some(msg.clone()),
            }, Some(&server_id), None, Some(&target_remote_dir));
            unregister_transfer(&transfer_id);
            let server_label = resolve_server_audit_label(&server_id).await;
            record_transfer_audit(
                Some(server_label),
                "上传文件",
                "failed",
                Some(format!("remote_dir={}, count={}, error={}", remote_dir, file_paths.len(), msg)),
            )
            .await;
            return Ok(FileUploadResult { success: false, error: Some(msg), results: Vec::new() });
        }
    }

    let UploadBatchOutcome { results, succeeded, skipped, failures } = perform_upload(
        &server_id,
        &file_paths,
        &target_remote_dir,
        None,
        send.clone(),
        cancel_ref,
        tmp_path_override.as_deref(),
        skip_existing.unwrap_or(false),
        concurrency.unwrap_or(3),
    )
    .await;
    // 目录内部部分成功：下发失败明细，前端据此把记录标为 partial
    send_transfer_failures(
        &app,
        &transfer_id,
        "upload",
        &server_id,
        &TransferSummary { succeeded, skipped, failed: failures, fatal: None },
    );

    // 无论成功/失败/取消都注销，避免内存泄漏和过期取消
    unregister_transfer(&transfer_id);

    // success: 至少一个文件成功即为 true（前端会刷新列表并检查个别失败）
    let any_success = results.iter().any(|r| r.success);
    let first_failure = results.iter().find(|r| !r.success).and_then(|r| r.error.clone());
    let error = if !any_success {
        Some(first_failure.unwrap_or_else(|| "All files failed to upload".to_string()))
    } else if results.iter().any(|r| !r.success) {
        Some(first_failure.map(|e| format!("Some files failed to upload: {}", e))
            .unwrap_or_else(|| "Some files failed to upload".to_string()))
    } else {
        None
    };

    // 发送结束事件：done 携带真实成败；失败时带上原因，前端据此将传输记录置为失败
    // （避免无权限等失败时记录仍显示「完成」）
    send_progress(
        &app,
        TransferProgress {
            transfer_id,
            r#type: "upload".to_string(),
            current: 0,
            total: 0,
            file_name: String::new(),
            done: Some(any_success),
            phase: None,
            total_type: None,
            tmp_path: None,
            error: if any_success { None } else { error.clone() },
        },
    );

    let server_label = resolve_server_audit_label(&server_id).await;
    record_transfer_audit(
        Some(server_label),
        "上传文件",
        if any_success { "success" } else { "failed" },
        Some(match &error {
            Some(e) => format!(
                "remote_dir={}, files={}, succeeded={}, error={}",
                remote_dir,
                file_paths.len(),
                succeeded,
                e
            ),
            None => format!(
                "remote_dir={}, files={}, succeeded={}",
                remote_dir,
                file_paths.len(),
                succeeded
            ),
        }),
    )
    .await;

    Ok(FileUploadResult {
        success: any_success,
        error,
        results,
    })
}

/// 从指定本地路径上传（用于自定义文件选择器）
#[tauri::command]
pub async fn files_upload_from_paths(
    app: AppHandle,
    server_id: String,
    remote_dir: String,
    local_paths: Vec<String>,
    target_file_name: Option<String>,
    concurrency: Option<usize>,
    // 目录续传：远端已存在且大小一致时跳过
    skip_existing: Option<bool>,
) -> Result<FileUploadResult, String> {
    let target_type = load_target_type(&server_id).await;
    let is_windows = target_type.eq_ignore_ascii_case("windows");

    // 校验路径（按目标类型分发，Windows 允许盘符路径）
    let path_validation = crate::validators::validate_path_for_target(remote_dir.clone(), false, &target_type);
    if !path_validation.valid {
        let err_msg = format!(
            "Invalid path: {}",
            path_validation.error.unwrap_or_default()
        );
        let server_label = resolve_server_audit_label(&server_id).await;
        record_transfer_audit(
            Some(server_label),
            "上传文件",
            "failed",
            Some(format!("remote_dir={}, error={}", remote_dir, err_msg)),
        )
        .await;
        return Ok(FileUploadResult {
            success: false,
            error: Some(err_msg),
            results: Vec::new(),
        });
    }

    // target_file_name 仅在单文件上传时生效（duplicate 冲突处理：上传到副本名）
    // 多文件场景忽略此参数，沿用本地 basename
    let override_name: Option<String> = if local_paths.len() == 1 {
        target_file_name.filter(|s| !s.trim().is_empty())
    } else {
        None
    };
    // 校验 override_name：拒绝路径分隔符和危险字符（defense-in-depth）
    // Windows 额外拒绝 \ : * ? " < > | 等非法文件名字符
    if let Some(ref name) = override_name {
        let name_validation = if is_windows {
            crate::validators::validate_path_for_target(
                format!("C:\\{}", name),
                false,
                &target_type,
            )
        } else {
            crate::validators::validate_path(format!("/{}", name), false)
        };
        if !name_validation.valid {
            return Ok(FileUploadResult {
                success: false,
                error: Some(format!(
                    "Invalid target file name: {}",
                    name_validation.error.unwrap_or_default()
                )),
                results: Vec::new(),
            });
        }
        // Windows 额外检查非法字符（validate_path_for_target 不覆盖文件名专属字符）
        if is_windows {
            const WIN_ILLEGAL: &[char] = &[':', '*', '?', '"', '<', '>', '|'];
            if name.chars().any(|c| WIN_ILLEGAL.contains(&c)) {
                return Ok(FileUploadResult {
                    success: false,
                    error: Some("Invalid target file name: contains Windows illegal character".to_string()),
                    results: Vec::new(),
                });
            }
        }
    }

    let transfer_id = format!("ul-{}", uuid::Uuid::new_v4());
    let app_clone = app.clone();
    let transfer_id_clone = transfer_id.clone();
    let send: Arc<dyn Fn(u64, u64, &str, &str) + Send + Sync + 'static> = Arc::new(move |current: u64, total: u64, name: &str, total_type: &str| {
        send_progress(
            &app_clone,
            TransferProgress {
                transfer_id: transfer_id_clone.clone(),
                r#type: "upload".to_string(),
                current,
                total,
                file_name: name.to_string(),
                done: None,
                phase: None,
                total_type: Some(total_type.to_string()),
                tmp_path: None,
                error: None,
            },
        );
    });

    // 注册传输任务，获取 cancel flag（用户可调用 files_cancel_transfer 取消）
    let cancel_flag = register_transfer(&transfer_id);
    let _transfer_guard = TransferRegistrationGuard::new(&transfer_id);
    let cancel_ref: Option<&Arc<AtomicBool>> = Some(&cancel_flag);

    // 单文件上传：预生成 tmp_path 并发送携带 tmp_path 的初始事件（前端用于断点续传）
    // 多文件/目录上传：不支持断点续传，传 None
    let is_single = if local_paths.len() == 1 {
        tokio::fs::metadata(&local_paths[0])
            .await
            .map(|m| !m.is_dir())
            .unwrap_or(false)
    } else {
        false
    };

    let target_remote_dir = if is_windows {
        crate::targets::windows::validators::posix_to_windows_path(&remote_dir)
    } else {
        remote_dir.clone()
    };

    let resolved_fs = crate::files::remote_fs::resolve_backend(&server_id).await?;
    let supports_resume = resolved_fs.capabilities().supports_resume;
    let is_ftp = matches!(resolved_fs, crate::files::remote_fs::ResolvedRemoteFs::Ftp { .. });
    let is_scp = matches!(resolved_fs, crate::files::remote_fs::ResolvedRemoteFs::Scp { .. });

    let tmp_path_override: Option<String> = if is_single {
        let base_name = override_name
            .clone()
            .unwrap_or_else(|| {
                StdPath::new(&local_paths[0])
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("file")
                    .to_string()
            });
        let remote_path = if is_windows {
            let clean_dir = target_remote_dir.trim_end_matches(['/', '\\']);
            if clean_dir.is_empty() {
                format!("C:\\{}", base_name)
            } else {
                format!("{}\\{}", clean_dir, base_name)
            }
        } else {
            let clean_dir = remote_dir.trim_end_matches('/');
            if clean_dir.is_empty() {
                format!("/{}", base_name)
            } else {
                format!("{}/{}", clean_dir, base_name)
            }
        };
        let tmp_opt = if supports_resume {
            Some(format!(
                "{}.sw-upload-tmp-{}",
                remote_path.replace('\\', "/"),
                uuid::Uuid::new_v4()
            ))
        } else {
            None
        };
        send_progress_with_meta(
            &app,
            TransferProgress {
                transfer_id: transfer_id.clone(),
                r#type: "upload".to_string(),
                current: 0,
                total: 0,
                file_name: base_name,
                done: None,
                phase: Some("preflight".to_string()),
                total_type: Some("bytes".to_string()),
                tmp_path: tmp_opt.clone(),
                error: None,
            },
            Some(&server_id),
            Some(&local_paths[0]),
            Some(&remote_path),
        );
        tmp_opt
    } else {
        // 多文件/目录上传：提前发送 preflight 事件，让前端立即创建传输记录。
        // 原本需要等写权限预检 + 文件计数完成后才发，高延迟下用户需等 ~1s 才能看到记录。
        let preflight_name = if local_paths.len() == 1 {
            StdPath::new(&local_paths[0])
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("file")
                .to_string()
        } else {
            format!("{} file(s)", local_paths.len())
        };
        send_progress_with_meta(
            &app,
            TransferProgress {
                transfer_id: transfer_id.clone(),
                r#type: "upload".to_string(),
                current: 0,
                total: 0,
                file_name: preflight_name,
                done: None,
                phase: Some("preflight".to_string()),
                total_type: Some("count".to_string()),
                tmp_path: None,
                error: None,
            },
            Some(&server_id),
            local_paths.first().map(|s| s.as_str()),
            Some(&target_remote_dir),
        );
        None
    };

    // 写权限预检：在目标目录尝试创建一个 0 字节临时文件并立即删除（FTP 在 STOR 时校验；SCP 走 shell 探测）。
    // 无写入权限或目录不存在时立即返回明确错误，避免静默上传到错误位置（如用户目录）。
    if is_scp {
        if let Err(e) = crate::ssh::manager::SshManager::global().get_connection(&server_id) {
            send_progress_with_meta(&app, TransferProgress {
                transfer_id: transfer_id.clone(),
                r#type: "upload".to_string(),
                current: 0,
                total: 0,
                file_name: String::new(),
                done: Some(false),
                phase: None,
                total_type: None,
                tmp_path: None,
                error: Some(format!("Connection not found: {}", e)),
            }, Some(&server_id), local_paths.first().map(|s| s.as_str()), Some(&target_remote_dir));
            return Ok(FileUploadResult { success: false, error: Some(e.to_string()), results: Vec::new() });
        }
        if !is_windows {
            let clean_dir = target_remote_dir.replace('\\', "/");
            let dir_check = ssh_execute_command(
                &server_id,
                &format!("test -d {} && echo '__SW_DIR_OK__'", crate::validators::escape_shell_arg(clean_dir.clone())),
            ).await;
            if !dir_check.stdout.contains("__SW_DIR_OK__") {
                let msg = format!("Target directory does not exist: '{}'", target_remote_dir);
                send_progress(&app, TransferProgress {
                    transfer_id: transfer_id.clone(),
                    r#type: "upload".to_string(),
                    current: 0,
                    total: 0,
                    file_name: String::new(),
                    done: Some(false),
                    phase: None,
                    total_type: None,
                    tmp_path: None,
                    error: Some(msg.clone()),
                });
                return Ok(FileUploadResult { success: false, error: Some(msg), results: Vec::new() });
            }
            let probe_name = format!(".sw-perm-probe-{}.tmp", uuid::Uuid::new_v4());
            let probe_path = if clean_dir == "/" {
                format!("/{}", probe_name)
            } else {
                format!("{}/{}", clean_dir.trim_end_matches('/'), probe_name)
            };
            let escaped_probe = crate::validators::escape_shell_arg(probe_path);
            let write_check = ssh_execute_command(
                &server_id,
                &format!("touch -- {} && rm -f -- {}", escaped_probe, escaped_probe),
            ).await;
            if write_check.exit_code != 0 {
                let reason = if write_check.stderr.trim().is_empty() {
                    "permission denied".to_string()
                } else {
                    write_check.stderr.trim().to_string()
                };
                let msg = format!("No write permission to '{}': {}", target_remote_dir, reason);
                send_progress(&app, TransferProgress {
                    transfer_id: transfer_id.clone(),
                    r#type: "upload".to_string(),
                    current: 0,
                    total: 0,
                    file_name: String::new(),
                    done: Some(false),
                    phase: None,
                    total_type: None,
                    tmp_path: None,
                    error: Some(msg.clone()),
                });
                return Ok(FileUploadResult { success: false, error: Some(msg), results: Vec::new() });
            }
        }
    } else if !is_ftp {
        let conn = match crate::ssh::manager::SshManager::global().get_connection(&server_id) {
            Ok(c) => c,
            Err(e) => {
                send_progress(&app, TransferProgress {
                    transfer_id: transfer_id.clone(),
                    r#type: "upload".to_string(),
                    current: 0,
                    total: 0,
                    file_name: String::new(),
                    done: Some(false),
                    phase: None,
                    total_type: None,
                    tmp_path: None,
                    error: Some(format!("Connection not found: {}", e)),
                });
                return Ok(FileUploadResult { success: false, error: Some(e.to_string()), results: Vec::new() });
            }
        };
        let probe_sftp = match conn.create_sftp_session().await {
            Ok(s) => s,
            Err(e) => {
                send_progress(&app, TransferProgress {
                    transfer_id: transfer_id.clone(),
                    r#type: "upload".to_string(),
                    current: 0,
                    total: 0,
                    file_name: String::new(),
                    done: Some(false),
                    phase: None,
                    total_type: None,
                    tmp_path: None,
                    error: Some(format!("SFTP session failed: {}", e)),
                });
                return Ok(FileUploadResult { success: false, error: Some(format!("SFTP session failed: {}", e)), results: Vec::new() });
            }
        };
        // 目标目录不存在：metadata 失败
        let target_dir_bytes = crate::ssh::sftp_encoding::encode_sftp_path(&server_id, &target_remote_dir).await;
        if probe_sftp.metadata_bytes(&target_dir_bytes).await.is_err() {
            let msg = format!("Target directory does not exist: '{}'", target_remote_dir);
            send_progress_with_meta(&app, TransferProgress {
                transfer_id: transfer_id.clone(),
                r#type: "upload".to_string(),
                current: 0,
                total: 0,
                file_name: String::new(),
                done: Some(false),
                phase: None,
                total_type: None,
                tmp_path: None,
                error: Some(msg.clone()),
            }, Some(&server_id), None, Some(&target_remote_dir));
            return Ok(FileUploadResult { success: false, error: Some(msg), results: Vec::new() });
        }
        // 写权限探测：创建临时文件再删除
        let probe_name = format!(".sw-perm-probe-{}.tmp", uuid::Uuid::new_v4());
        let probe_path = if target_remote_dir == "/" {
            format!("/{}", probe_name)
        } else {
            format!("{}/{}", target_remote_dir, probe_name)
        };
        let probe_bytes = crate::ssh::sftp_encoding::encode_sftp_path(&server_id, &probe_path).await;
        match probe_sftp.create_bytes(&probe_bytes).await {
            Ok(mut h) => {
                let _ = h.shutdown().await;
                drop(h);
                let _ = probe_sftp.remove_file_bytes(&probe_bytes).await;
            }
            Err(e) => {
                let msg = format!("No write permission to '{}': {}", target_remote_dir, e);
                send_progress(&app, TransferProgress {
                    transfer_id: transfer_id.clone(),
                    r#type: "upload".to_string(),
                    current: 0,
                    total: 0,
                    file_name: String::new(),
                    done: Some(false),
                    phase: None,
                    total_type: None,
                    tmp_path: None,
                    error: Some(msg.clone()),
                });
                return Ok(FileUploadResult { success: false, error: Some(msg), results: Vec::new() });
            }
        }
    }

    // 远端空间预检：按待传总字节数 + 5% 余量检查（预检失败不阻塞传输）
    if !is_ftp {
        if let Some(available) = get_remote_available_space(&server_id, &target_remote_dir).await {
            let paths_for_size: Vec<String> = local_paths.clone();
            let needed = tokio::task::spawn_blocking(move || local_paths_total_size(&paths_for_size))
                .await
                .unwrap_or(0);
            let required = needed.saturating_add(needed / 20);
            if needed > 0 && required > available {
                let msg = format!(
                    "Insufficient remote disk space: required ~{} bytes ({} with 5% margin), available {} bytes",
                    needed, required, available
                );
                send_progress(&app, TransferProgress {
                    transfer_id: transfer_id.clone(),
                    r#type: "upload".to_string(),
                    current: 0,
                    total: 0,
                    file_name: String::new(),
                    done: Some(false),
                    phase: None,
                    total_type: None,
                    tmp_path: None,
                    error: Some(msg.clone()),
                });
                unregister_transfer(&transfer_id);
                return Ok(FileUploadResult { success: false, error: Some(msg), results: Vec::new() });
            }
        }
    }

    let UploadBatchOutcome { results, succeeded, skipped, failures } = perform_upload(
        &server_id,
        &local_paths,
        &target_remote_dir,
        override_name.as_deref(),
        send.clone(),
        cancel_ref,
        tmp_path_override.as_deref(),
        skip_existing.unwrap_or(false),
        concurrency.unwrap_or(3),
    )
    .await;
    // 目录内部部分成功：下发失败明细，前端据此把记录标为 partial
    send_transfer_failures(
        &app,
        &transfer_id,
        "upload",
        &server_id,
        &TransferSummary { succeeded, skipped, failed: failures, fatal: None },
    );

    // 无论成功/失败/取消都注销，避免内存泄漏和过期取消
    unregister_transfer(&transfer_id);

    // success: 至少一个文件成功即为 true（前端会刷新列表并检查个别失败）
    let any_success = results.iter().any(|r| r.success);
    let first_failure = results.iter().find(|r| !r.success).and_then(|r| r.error.clone());
    let error = if !any_success {
        Some(first_failure.unwrap_or_else(|| "All files failed to upload".to_string()))
    } else if results.iter().any(|r| !r.success) {
        Some(first_failure.map(|e| format!("Some files failed to upload: {}", e))
            .unwrap_or_else(|| "Some files failed to upload".to_string()))
    } else {
        None
    };

    // 发送结束事件：done 携带真实成败；失败时带上原因，前端据此将传输记录置为失败
    // （避免无权限等失败时记录仍显示「完成」）
    send_progress(
        &app,
        TransferProgress {
            transfer_id,
            r#type: "upload".to_string(),
            current: 0,
            total: 0,
            file_name: String::new(),
            done: Some(any_success),
            phase: None,
            total_type: None,
            tmp_path: None,
            error: error.clone(),
        },
    );

    let server_label = resolve_server_audit_label(&server_id).await;
    record_transfer_audit(
        Some(server_label),
        "上传文件",
        if any_success { "success" } else { "failed" },
        Some(match &error {
            Some(e) => format!(
                "remote_dir={}, files={}, succeeded={}, error={}",
                remote_dir,
                local_paths.len(),
                succeeded,
                e
            ),
            None => format!(
                "remote_dir={}, files={}, succeeded={}",
                remote_dir,
                local_paths.len(),
                succeeded
            ),
        }),
    )
    .await;

    Ok(FileUploadResult {
        success: any_success,
        error,
        results,
    })
}

/// 执行上传逻辑（遍历本地路径，逐个上传文件或目录）
/// 创建一次 SFTP 会话复用给所有文件上传，避免逐文件创建会话的性能开销
/// `override_name`: 单文件上传时覆盖远程文件名（duplicate 冲突处理用），多文件忽略
/// `cancel`: 可选的取消标志，每个文件传输前检查；用户点取消时立即返回错误
async fn perform_upload(
    server_id: &str,
    local_paths: &[String],
    remote_dir: &str,
    override_name: Option<&str>,
    send: Arc<dyn Fn(u64, u64, &str, &str) + Send + Sync + 'static>,
    cancel: Option<&Arc<AtomicBool>>,
    tmp_path_override: Option<&str>,
    skip_existing: bool,
    concurrency: usize,
) -> UploadBatchOutcome {
    // 判断是否为单文件上传（跳过递归统计文件数，减少文件IO/线程调度开销，使临时文件更快捷地生成）
    let is_single_file = if local_paths.len() == 1 {
        tokio::fs::metadata(&local_paths[0])
            .await
            .map(|m| !m.is_dir())
            .unwrap_or(false)
    } else {
        false
    };

    // 统计总文件数，用于进度显示
    // 用 spawn_blocking 避免同步递归阻塞 Tauri async 命令线程（深目录如 node_modules 可能阻塞数百毫秒）
    let total_files: u64 = if is_single_file {
        1
    } else {
        let paths_owned: Vec<String> = local_paths.iter().map(|s| s.to_string()).collect();
        tokio::task::spawn_blocking(move || {
            let mut count: u64 = 0;
            for path in &paths_owned {
                count += count_local_files(path);
            }
            count
        })
        .await
        .unwrap_or(0)
    };
    let completed = Arc::new(AtomicU64::new(0));
    // 目录内部的部分成功统计（单文件上传也按 succeeded=1 计入）
    let batch_succeeded = Arc::new(AtomicU64::new(0));
    let batch_skipped = Arc::new(AtomicU64::new(0));
    let batch_failures = Arc::new(tokio::sync::Mutex::new(Vec::<TransferFailure>::new()));

    // 发送初始进度事件
    // 单文件上传：不发送文件计数初始事件，由 upload_single_file 发送字节级进度
    // 目录上传/多文件：发送文件计数初始事件（total_type="count"）

    if !is_single_file {
        if local_paths.len() == 1 {
            let top_name = StdPath::new(&local_paths[0])
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("file");
            send(0, total_files, top_name, "count");
        } else {
            send(0, total_files, &format!("{} file(s)", local_paths.len()), "count");
        }
    }

    let resolved_fs = crate::files::remote_fs::resolve_backend(server_id).await.ok();
    let is_ftp = matches!(resolved_fs, Some(crate::files::remote_fs::ResolvedRemoteFs::Ftp { .. }));
    let is_scp = matches!(resolved_fs, Some(crate::files::remote_fs::ResolvedRemoteFs::Scp { .. }));

    // 仅在单文件上传或纯扁平文件批次（且当前后端为 SFTP）时创建预置会话；
    // 目录递归传输内部具备专用的生产者-消费者会话池，外部预创建的会话完全不被使用，
    // 若盲目创建会空占一个 SSH Channel 额度，导致大目录上传逼近或超过 OpenSSH MaxSessions 产生 ConnectFailed；
    // SCP / FTP 模式不走 SFTP 子系统，必须跳过 SFTP 会话预创建。
    let mut has_any_dir = false;
    for p in local_paths {
        if tokio::fs::metadata(p).await.map(|m| m.is_dir()).unwrap_or(false) {
            has_any_dir = true;
            break;
        }
    }

    let mut _batch_permit: Option<tokio::sync::OwnedSemaphorePermit> = None;
    let sftp: Option<Arc<russh_sftp::client::SftpSession>> = if has_any_dir || is_ftp || is_scp {
        None
    } else {
        let permit = match crate::ssh::manager::acquire_transfer_channel_with_cancel(
            server_id,
            cancel.map(|c| c.as_ref()),
        )
        .await
        {
            Some(p) => p,
            None => {
                return UploadBatchOutcome {
                    results: local_paths
                        .iter()
                        .map(|p| {
                            let name = StdPath::new(p)
                                .file_name()
                                .and_then(|n| n.to_str())
                                .unwrap_or("file")
                                .to_string();
                            UploadFileResult {
                                file_name: name,
                                success: false,
                                error: Some("Transfer canceled or channel unavailable".to_string()),
                            }
                        })
                        .collect(),
                    succeeded: 0,
                    skipped: 0,
                    failures: Vec::new(),
                };
            }
        };
        _batch_permit = Some(permit);
        match crate::ssh::manager::SshManager::global().get_connection(server_id) {
            Ok(conn) => match conn.create_dedicated_sftp_session().await {
                Ok(s) => Some(Arc::new(s)),
                Err(e) => {
                    return UploadBatchOutcome {
                        results: local_paths
                            .iter()
                            .map(|p| {
                                let name = StdPath::new(p)
                                    .file_name()
                                    .and_then(|n| n.to_str())
                                    .unwrap_or("file")
                                    .to_string();
                                UploadFileResult {
                                    file_name: name,
                                    success: false,
                                    error: Some(format!("SFTP session failed: {}", e)),
                                }
                            })
                            .collect(),
                        succeeded: 0,
                        skipped: 0,
                        failures: Vec::new(),
                    };
                }
            },
            Err(e) => {
                return UploadBatchOutcome {
                    results: local_paths
                        .iter()
                        .map(|p| {
                            let name = StdPath::new(p)
                                .file_name()
                                .and_then(|n| n.to_str())
                                .unwrap_or("file")
                                .to_string();
                            UploadFileResult {
                                file_name: name,
                                success: false,
                                error: Some(e.to_string()),
                            }
                        })
                        .collect(),
                    succeeded: 0,
                    skipped: 0,
                    failures: Vec::new(),
                };
            }
        }
    };

    let target_type = load_target_type(server_id).await;
    let is_windows = target_type.eq_ignore_ascii_case("windows");
    let target_remote_dir = if is_windows {
        crate::targets::windows::validators::posix_to_windows_path(remote_dir)
    } else {
        remote_dir.to_string()
    };

    let worker_limit = concurrency.max(1).min(8);
    let semaphore = Arc::new(tokio::sync::Semaphore::new(worker_limit));
    let mut join_set = tokio::task::JoinSet::new();
    let mut results = Vec::new();

    for local_path in local_paths {
        if let Some(ref flag) = cancel {
            if flag.load(Ordering::Relaxed) {
                break;
            }
        }

        let permit = match semaphore.clone().acquire_owned().await {
            Ok(p) => p,
            Err(_) => break,
        };

        let server_id = server_id.to_string();
        let local_path = local_path.clone();
        // 目录内部会在每个子文件完成后自行更新 completed；只有顶层普通文件
        // 需要在 upload_path 成功返回后补记一次，避免多文件上传一直显示 0/N。
        let is_top_level_file = tokio::fs::metadata(&local_path)
            .await
            .map(|metadata| !metadata.is_dir())
            .unwrap_or(false);
        let remote_dir = remote_dir.to_string();
        let target_remote_dir = target_remote_dir.clone();
        let override_name = override_name.map(|s| s.to_string());
        let send_clone = send.clone();
        let completed_clone = completed.clone();
        let sftp_clone = sftp.clone();
        let cancel_clone = cancel.cloned();
        let tmp_path_override = tmp_path_override.map(|s| s.to_string());
        let batch_succeeded_clone = batch_succeeded.clone();
        let batch_skipped_clone = batch_skipped.clone();
        let batch_failures_clone = batch_failures.clone();

        join_set.spawn(async move {
            let _permit = permit;
            // 每个文件开始前检查取消标志
            if let Some(ref flag) = cancel_clone {
                if flag.load(Ordering::Relaxed) {
                    let file_name = StdPath::new(&local_path)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("file")
                        .to_string();
                    let base_name = override_name
                        .unwrap_or(file_name);
                    return UploadFileResult {
                        file_name: base_name,
                        success: false,
                        error: Some("Transfer canceled by user".to_string()),
                    };
                }
            }

            let local_base = StdPath::new(&local_path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("file")
                .to_string();
            let base_name = override_name
                .clone()
                .unwrap_or(local_base);
            let remote_path = if is_windows {
                let clean_dir = target_remote_dir.trim_end_matches(['/', '\\']);
                if clean_dir.is_empty() {
                    format!("C:\\{}", base_name)
                } else {
                    format!("{}\\{}", clean_dir, base_name)
                }
            } else {
                let clean_dir = remote_dir.trim_end_matches('/');
                if clean_dir.is_empty() {
                    format!("/{}", base_name)
                } else {
                    format!("{}/{}", clean_dir, base_name)
                }
            };

            match upload_path(
                &server_id,
                &local_path,
                &remote_path,
                send_clone.clone(),
                &completed_clone,
                total_files,
                sftp_clone.as_deref(),
                cancel_clone.as_ref(),
                tmp_path_override.as_deref(),
                skip_existing,
                concurrency,
            ).await {
                Ok(summary) => {
                    if !summary.failed.is_empty() {
                        batch_failures_clone.lock().await.extend(summary.failed);
                    }
                    if summary.skipped > 0 {
                        batch_skipped_clone.fetch_add(summary.skipped, Ordering::Relaxed);
                    }
                    batch_succeeded_clone.fetch_add(summary.succeeded, Ordering::Relaxed);
                    // 致命错误（会话/连接级或熔断）仍按整体失败处理
                    if let Some(fatal) = summary.fatal {
                        return UploadFileResult {
                            file_name: base_name,
                            success: false,
                            error: Some(fatal),
                        };
                    }
                    if !is_single_file && is_top_level_file && total_files > 0 {
                        let done = completed_clone.fetch_add(1, Ordering::SeqCst) + 1;
                        send_clone(done, total_files, &remote_path, "count");
                    }
                    UploadFileResult {
                        file_name: base_name,
                        success: true,
                        error: None,
                    }
                },
                Err(e) => UploadFileResult {
                    file_name: base_name,
                    success: false,
                    error: Some(e),
                },
            }
        });

        while join_set.len() >= worker_limit * 2 {
            if let Some(res) = join_set.join_next().await {
                match res {
                    Ok(upload_res) => results.push(upload_res),
                    Err(e) => {
                        results.push(UploadFileResult {
                            file_name: "unknown".to_string(),
                            success: false,
                            error: Some(format!("Concurrent task failed: {}", e)),
                        });
                    }
                }
            }
        }
    }

    while let Some(res) = join_set.join_next().await {
        match res {
            Ok(upload_res) => results.push(upload_res),
            Err(e) => {
                results.push(UploadFileResult {
                    file_name: "unknown".to_string(),
                    success: false,
                    error: Some(format!("Concurrent task failed: {}", e)),
                });
            }
        }
    }

    // 先取出失败明细（临时 MutexGuard 需在构造返回值前释放）
    let failures = std::mem::take(&mut *batch_failures.lock().await);
    UploadBatchOutcome {
        results,
        succeeded: batch_succeeded.load(Ordering::Relaxed),
        skipped: batch_skipped.load(Ordering::Relaxed),
        failures,
    }
}

/// 递归统计本地路径下的文件数（遵循 SYMLINK_POLICY 并在跟随模式下做规范路径环路防护）。
/// 本函数在 spawn_blocking 中调用且 panic="abort"，防止 symlink 环导致无限递归崩溃。
fn count_local_files(path: &str) -> u64 {
    let symlink_policy = SYMLINK_POLICY.load(Ordering::Relaxed);
    let mut visited_dirs = std::collections::HashSet::new();
    count_local_files_inner(path, 0, "", &[], symlink_policy, &mut visited_dirs)
}

fn count_local_files_inner(
    path: &str,
    depth: u32,
    rel_path: &str,
    extra_rules: &[String],
    symlink_policy: u8,
    visited_dirs: &mut std::collections::HashSet<std::path::PathBuf>,
) -> u64 {
    if depth > MAX_RECURSION_DEPTH {
        return 0;
    }
    let file_name = StdPath::new(path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("");
    // symlink_metadata 不跟随符号链接：跟随版 metadata 会对指向目录的链接返回 is_dir=true，
    // 进而递归进入链接目标 —— 环形链接（如 ln -s . loop）即无限递归
    let sym_meta = match std::fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(_) => return if depth == 0 { 1 } else { 0 },
    };
    if sym_meta.file_type().is_symlink() && symlink_policy == 0 {
        return 0;
    }
    let metadata = if sym_meta.file_type().is_symlink() {
        match std::fs::metadata(path) {
            Ok(m) => m,
            Err(_) => return 0,
        }
    } else {
        sym_meta
    };
    if !metadata.is_dir() {
        let eff_rel = if rel_path.is_empty() { file_name } else { rel_path };
        if !crate::validators::should_transfer_entry(
            file_name,
            eff_rel,
            false,
            Some(metadata.len()),
            local_mtime_ms(&metadata),
            extra_rules,
        ) {
            return 0;
        }
        return 1;
    }

    if depth > 0 && crate::validators::is_ignored_entry(file_name, rel_path, true, extra_rules) {
        return 0;
    }

    if let Ok(canon) = std::fs::canonicalize(path) {
        if !visited_dirs.insert(canon) {
            return 0;
        }
    }

    let local_dir = std::path::Path::new(path);
    let dir_rules = crate::validators::parse_gitignore_in_dir_scoped(local_dir, rel_path);
    let mut current_rules = extra_rules.to_vec();
    if !dir_rules.is_empty() {
        current_rules.extend(dir_rules);
    }

    let mut count: u64 = 0;
    if let Ok(entries) = std::fs::read_dir(path) {
        for entry in entries.flatten() {
            let p = entry.path();
            let p_str = p.to_string_lossy().to_string();
            let child_name = entry.file_name().to_string_lossy().to_string();
            let child_rel = if rel_path.is_empty() {
                child_name
            } else {
                format!("{}/{}", rel_path, child_name)
            };
            count += count_local_files_inner(
                &p_str,
                depth + 1,
                &child_rel,
                &current_rules,
                symlink_policy,
                visited_dirs,
            );
        }
    }
    // 只统计真实文件数：此前 count.max(1) 会让每个空目录/仅含子目录的目录都虚增 1，
    // 目录树越深总数越失真（前端进度分母被放大，收尾还要靠对齐事件掩盖）
    count
}

/// 上传单个文件或目录
/// sftp 参数为 perform_upload 创建的共享会话；为 None 时回退到独立会话（向后兼容）
async fn upload_path(
    server_id: &str,
    local_path: &str,
    remote_path: &str,
    send: Arc<dyn Fn(u64, u64, &str, &str) + Send + Sync + 'static>,
    completed: &Arc<AtomicU64>,
    total_files: u64,
    sftp: Option<&russh_sftp::client::SftpSession>,
    cancel: Option<&Arc<AtomicBool>>,
    tmp_path_override: Option<&str>,
    skip_existing: bool,
    concurrency: usize,
) -> Result<TransferSummary, String> {
    let metadata = tokio::fs::metadata(local_path)
        .await
        .map_err(|e| format!("Failed to read local file: {}", e))?;

    if let Ok(Some(ftp_cfg)) = crate::ftp::resolve_ftp_config_for_server(server_id).await {
        let ftp_remote_path = remote_path.replace('\\', "/");
        if metadata.is_dir() {
            return crate::ftp::ftp_upload_dir_recursive(
                &ftp_cfg,
                local_path,
                &ftp_remote_path,
                &send,
                completed,
                total_files,
                skip_existing,
                cancel,
            )
            .await;
        } else {
            let file_name = StdPath::new(local_path)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("file")
                .to_string();
            let owned_tmp = format!("{}.sw-upload-tmp-{}", ftp_remote_path, uuid::Uuid::new_v4());
            let tmp_remote_path = tmp_path_override.unwrap_or(&owned_tmp);
            crate::ftp::ftp_upload_file(
                &ftp_cfg,
                local_path,
                &ftp_remote_path,
                tmp_remote_path,
                None,
                |transferred, total| {
                    send(transferred, total, &file_name, "bytes");
                },
                cancel,
            )
            .await?;
            return Ok(TransferSummary {
                succeeded: 1,
                skipped: 0,
                failed: Vec::new(),
                fatal: None,
            });
        }
    }

    if metadata.is_dir() {
        upload_dir_recursive(
            server_id,
            local_path,
            remote_path,
            send,
            completed,
            total_files,
            sftp,
            cancel,
            skip_existing,
            concurrency,
        ).await
    } else {
        // 单文件上传：tmp_path_override 来自 commands 层（支持断点续传）或 None（目录递归）
        upload_single_file(server_id, local_path, remote_path, &*send, sftp, cancel, tmp_path_override).await?;
        Ok(TransferSummary {
            succeeded: 1,
            skipped: 0,
            failed: Vec::new(),
            fatal: None,
        })
    }
}

/// 上传单个文件
/// Windows: 使用新 transfer 模块（512KB 分块，PathResolver 路径统一，.uploading 临时文件）
/// Linux: 使用 SFTP 子系统流式传输（256KB 分块，.sw-upload-tmp-{uuid} 临时文件）
/// sftp 参数为 None 时回退到 sftp_upload_file_stream（创建独立会话）
/// tmp_path_override: 外部预生成的临时文件路径（用于断点续传时由 commands 层发送初始事件）
///                   None 时内部生成（目录递归场景，不支持续传）
async fn upload_single_file(
    server_id: &str,
    local_path: &str,
    remote_path: &str,
    send: &(dyn Fn(u64, u64, &str, &str) + Send + Sync),
    sftp: Option<&russh_sftp::client::SftpSession>,
    cancel: Option<&Arc<AtomicBool>>,
    tmp_path_override: Option<&str>,
) -> Result<(), String> {
    let file_name = StdPath::new(local_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");

    if let Some(scp_res) = crate::files::remote_fs::try_scp_upload_single(
        server_id,
        local_path,
        remote_path,
        |transferred, total| send(transferred, total, file_name, "bytes"),
        cancel,
    )
    .await
    {
        return scp_res;
    }

    // 统一使用 manager.rs 成熟的 SFTP 流式传输（具备超时、取消、TOCTOU 续传校验、三步原子备份 rename 与 Windows 路径兼容）
    // 临时文件路径：外部传入（单文件，支持续传）或内部生成（目录递归，不支持续传）
    let owned_tmp = format!("{}.sw-upload-tmp-{}", remote_path.replace('\\', "/"), uuid::Uuid::new_v4());
    let tmp_remote_path = tmp_path_override.unwrap_or(&owned_tmp);
    // keep_tmp_on_failure=true：失败/暂停时保留临时文件供断点续传。
    // 用户主动取消时由前端 cancelTransfer 显式调用 files_cleanup_tmp_file 清理，
    // 「暂停」复用取消通道但前端不清理，正是断点续传的前提（否则暂停=从头重传）。
    //
    // 断连（含服务端 1GiB rekey 崩溃）时自动重连，新建专用会话并从远端 tmp
    // 实际大小续传；首轮复用外部共享会话（目录上传场景）
    let _permit = if sftp.is_none() {
        Some(
            crate::ssh::manager::acquire_transfer_channel_with_cancel(
                server_id,
                cancel.map(|c| c.as_ref()),
            )
            .await
            .ok_or_else(|| "Transfer canceled or channel unavailable".to_string())?,
        )
    } else {
        None
    };
    let sftp_result = upload_file_with_auto_retry(
        server_id,
        local_path,
        remote_path,
        tmp_remote_path,
        sftp,
        |transferred, total| {
            send(transferred, total, file_name, "bytes");
        },
        cancel,
        None,
        true,
        true,
    )
    .await;

    sftp_result?;
    Ok(())
}

struct LocalUploadItem {
    local_path: String,
    remote_path: String,
}

/// 递归遍历本地目录结构并流式投递待上传文件到 MPSC Channel（生产者）
/// 同时按需在远端创建目标目录结构（SFTP 使用专用会话，SCP 使用 mkdir）
async fn walk_local_dir_to_channel(
    server_id: &str,
    local_path: &str,
    remote_path: &str,
    sftp: Option<&russh_sftp::client::SftpSession>,
    tx: &tokio::sync::mpsc::Sender<LocalUploadItem>,
    cancel: Option<&Arc<AtomicBool>>,
    // 目录续传：远端已存在且大小一致时跳过
    skip_existing: bool,
    skipped: &Arc<AtomicU64>,
    depth: u32,
    rel_base: &str,
    extra_rules: &[String],
    visited_dirs: &mut std::collections::HashSet<std::path::PathBuf>,
    send: &Arc<dyn Fn(u64, u64, &str, &str) + Send + Sync + 'static>,
) -> Result<(), String> {
    if depth > MAX_RECURSION_DEPTH {
        return Err(format!(
            "Max recursion depth ({}) exceeded at '{}': possible symlink loop",
            MAX_RECURSION_DEPTH, remote_path
        ));
    }
    if let Some(flag) = cancel {
        if flag.load(Ordering::Relaxed) {
            return Ok(());
        }
    }

    if let Ok(canon) = tokio::fs::canonicalize(local_path).await {
        if !visited_dirs.insert(canon) {
            return Ok(());
        }
    }

    // 在远端创建目录（若已存在则忽略）
    let remote_dir_path = remote_path.replace('\\', "/");
    if let Some(sftp_sess) = sftp {
        if let Err(e) = sftp_sess.create_dir(&remote_dir_path).await {
            match sftp_sess.metadata(&remote_dir_path).await {
                Ok(meta) if meta.is_dir() => {}
                _ => return Err(format!("SFTP mkdir failed: {}", e)),
            }
        }
    } else {
        let mk_res = crate::files::scp::scp_mkdir(server_id, &remote_dir_path).await?;
        if mk_res.exit_code != 0 {
            return Err(format!(
                "SCP mkdir failed for '{}': {}",
                remote_dir_path,
                mk_res.stderr
            ));
        }
    }

    let mut current_rules = extra_rules.to_vec();
    if crate::validators::should_respect_gitignore() {
        let local_dir = std::path::PathBuf::from(local_path);
        let rel_owned = rel_base.to_string();
        if let Ok(dir_rules) = tokio::task::spawn_blocking(move || {
            crate::validators::parse_gitignore_in_dir_scoped(&local_dir, &rel_owned)
        })
        .await
        {
            if !dir_rules.is_empty() {
                current_rules.extend(dir_rules);
            }
        }
    }

    let mut rd = tokio::fs::read_dir(local_path)
        .await
        .map_err(|e| format!("Failed to read local directory: {}", e))?;

    let is_windows_path = remote_path.contains('\\')
        || (remote_path.len() >= 2
            && remote_path.chars().next().map(|c| c.is_ascii_alphabetic()).unwrap_or(false)
            && remote_path.chars().nth(1) == Some(':'));

    let symlink_policy = SYMLINK_POLICY.load(Ordering::Relaxed);

    while let Some(entry) = rd
        .next_entry()
        .await
        .map_err(|e| format!("Failed to read entry: {}", e))?
    {
        if let Some(flag) = cancel {
            if flag.load(Ordering::Relaxed) {
                return Ok(());
            }
        }
        // 先检查 file_type（不跟随软链），避免悬空软链在 SYMLINK_POLICY==0 时因 .metadata() 报错中断上传
        let file_type = entry
            .file_type()
            .await
            .map_err(|e| format!("Failed to read file type: {}", e))?;
        if file_type.is_symlink() && symlink_policy == 0 {
            // 符号链接记入 skipped（默认策略为跳过）
            skipped.fetch_add(1, Ordering::Relaxed);
            continue;
        }

        let item_name = entry.file_name().to_string_lossy().to_string();
        let item_rel = if rel_base.is_empty() {
            item_name.clone()
        } else {
            format!("{}/{}", rel_base, item_name)
        };
        let item_local_path = entry.path().to_string_lossy().to_string();
        let item_remote_path = if is_windows_path {
            if remote_path.ends_with('\\') {
                format!("{}{}", remote_path, item_name)
            } else {
                format!("{}\\{}", remote_path, item_name)
            }
        } else {
            if remote_path == "/" {
                format!("/{}", item_name)
            } else {
                format!("{}/{}", remote_path, item_name)
            }
        };

        let metadata = match tokio::fs::metadata(&item_local_path).await {
            Ok(m) => m,
            Err(e) => {
                if file_type.is_symlink() {
                    // 跟随模式下遇到悬空符号链接，记入 skipped 并继续其余条目
                    skipped.fetch_add(1, Ordering::Relaxed);
                    continue;
                }
                return Err(format!("Failed to read metadata: {}", e));
            }
        };

        if metadata.is_dir() {
            if crate::validators::is_ignored_entry(&item_name, &item_rel, true, &current_rules) {
                continue;
            }
            Box::pin(walk_local_dir_to_channel(
                server_id,
                &item_local_path,
                &item_remote_path,
                sftp,
                tx,
                cancel,
                skip_existing,
                skipped,
                depth + 1,
                &item_rel,
                &current_rules,
                visited_dirs,
                send,
            ))
            .await?;
        } else {
            if !crate::validators::should_transfer_entry(
                &item_name,
                &item_rel,
                false,
                Some(metadata.len()),
                local_mtime_ms(&metadata),
                &current_rules,
            ) {
                continue;
            }
            // 目录续传：远端已存在同名且大小一致的文件时直接跳过
            if skip_existing {
                if let Some(sftp_sess) = sftp {
                    if let Ok(remote_meta) = sftp_sess.metadata(&item_remote_path).await {
                        if remote_meta.len() == metadata.len() {
                            skipped.fetch_add(1, Ordering::Relaxed);
                            continue;
                        }
                    }
                } else if let Ok((false, remote_sz)) =
                    crate::files::scp::scp_stat_basic(server_id, &item_remote_path).await
                {
                    if remote_sz == metadata.len() {
                        skipped.fetch_add(1, Ordering::Relaxed);
                        continue;
                    }
                }
            }
            send(0, metadata.len(), &item_remote_path, "manifest");
            if tx.send(LocalUploadItem {
                local_path: item_local_path,
                remote_path: item_remote_path,
            }).await.is_err() {
                return Ok(());
            }
        }
    }

    Ok(())
}

/// 递归上传本地目录（生产者-消费者并发架构 + Dedicated SFTP 会话池）
/// 支持与 download_dir_recursive 相同的并发控制与全局限速
async fn upload_dir_recursive(
    server_id: &str,
    local_path: &str,
    remote_path: &str,
    send: Arc<dyn Fn(u64, u64, &str, &str) + Send + Sync + 'static>,
    completed: &Arc<AtomicU64>,
    total_files: u64,
    _sftp: Option<&russh_sftp::client::SftpSession>,
    cancel: Option<&Arc<AtomicBool>>,
    // 目录续传：远端已存在且大小一致时跳过
    skip_existing: bool,
    concurrency: usize,
) -> Result<TransferSummary, String> {
    let is_scp = matches!(
        crate::files::remote_fs::resolve_backend(server_id).await,
        Ok(crate::files::remote_fs::ResolvedRemoteFs::Scp { .. })
    );
    let conn = crate::ssh::manager::SshManager::global()
        .get_connection(server_id)
        .map_err(|e| e.to_string())?;
    let skipped = Arc::new(AtomicU64::new(0));
    let dir_succeeded = Arc::new(AtomicU64::new(0));

    // 预留通道配额给短命令与扫描，worker_limit 封顶到 TRANSFER_CHANNELS_PER_SERVER - 1
    let worker_limit = concurrency
        .max(1)
        .min(crate::ssh::manager::TRANSFER_CHANNELS_PER_SERVER.saturating_sub(1).max(1));
    let (tx, rx) = tokio::sync::mpsc::channel::<LocalUploadItem>(worker_limit * 8);

    let local_path_producer = local_path.to_string();
    let remote_path_producer = remote_path.to_string();
    let cancel_producer = cancel.cloned();
    let skipped_producer = skipped.clone();
    let send_producer = send.clone();
    let server_id_producer = server_id.to_string();
    let conn_producer = conn.clone();

    // 目录扫描在独立任务中进行：SFTP 模式下申请 1 个专用会话；SCP 模式下直接用 scp_mkdir
    let scan_handle = tokio::spawn(async move {
        let mut visited_dirs = std::collections::HashSet::new();
        if is_scp {
            walk_local_dir_to_channel(
                &server_id_producer,
                &local_path_producer,
                &remote_path_producer,
                None,
                &tx,
                cancel_producer.as_ref(),
                skip_existing,
                &skipped_producer,
                1,
                "",
                &[],
                &mut visited_dirs,
                &send_producer,
            )
            .await
        } else {
            let permit = match crate::ssh::manager::acquire_transfer_channel_with_cancel(
                &server_id_producer,
                cancel_producer.as_ref().map(|a| a.as_ref()),
            )
            .await
            {
                Some(p) => p,
                None => return Err("Transfer canceled or channel unavailable".to_string()),
            };

            let producer_sftp = conn_producer
                .create_dedicated_sftp_session()
                .await
                .map_err(|e| format!("SFTP session failed for directory scan: {}", e))?;

            let res = walk_local_dir_to_channel(
                &server_id_producer,
                &local_path_producer,
                &remote_path_producer,
                Some(&producer_sftp),
                &tx,
                cancel_producer.as_ref(),
                skip_existing,
                &skipped_producer,
                1,
                "",
                &[],
                &mut visited_dirs,
                &send_producer,
            )
            .await;

            drop(producer_sftp);
            drop(permit);
            res
        }
    });

    let shared_rx = Arc::new(tokio::sync::Mutex::new(rx));
    let mut join_set = tokio::task::JoinSet::new();
    let fatal_error = Arc::new(tokio::sync::Mutex::new(None::<String>));
    let failures = Arc::new(tokio::sync::Mutex::new(Vec::<TransferFailure>::new()));
    let fail_streak = Arc::new(AtomicU64::new(0));

    // 启动固定数量的持久 Worker 线程。
    // SFTP 模式下每个 Worker 持有 1 个专用 SFTP 会话及 1 个全局通道名额；
    // SCP 模式下每个 Worker 持有 1 个全局通道名额并经由 scp_upload_file 流式上传。
    for _ in 0..worker_limit {
        let rx = shared_rx.clone();
        let conn = conn.clone();
        let send = send.clone();
        let completed = completed.clone();
        let dir_succeeded = dir_succeeded.clone();
        let server_id = server_id.to_string();
        let cancel = cancel.cloned();
        let fatal_error = fatal_error.clone();
        let failures = failures.clone();
        let fail_streak = fail_streak.clone();

        join_set.spawn(async move {
            let mut worker_session: Option<(
                russh_sftp::client::SftpSession,
                tokio::sync::OwnedSemaphorePermit,
            )> = None;
            let mut scp_permit: Option<tokio::sync::OwnedSemaphorePermit> = None;

            loop {
                if let Some(ref flag) = cancel {
                    if flag.load(Ordering::Relaxed) {
                        break;
                    }
                }
                if fatal_error.lock().await.is_some() {
                    break;
                }

                // 尝试从管道获取下一个待上传文件
                let task = {
                    let mut guard = rx.lock().await;
                    guard.recv().await
                };

                let task = match task {
                    Some(t) => t,
                    None => break, // 生产者完成且管道已空，Worker 正常退出
                };

                let send_bytes = send.clone();
                let file_remote = task.remote_path.clone();

                let ul_res = if is_scp {
                    if scp_permit.is_none() {
                        match crate::ssh::manager::acquire_transfer_channel_with_cancel(
                            &server_id,
                            cancel.as_ref().map(|a| a.as_ref()),
                        )
                        .await
                        {
                            Some(p) => scp_permit = Some(p),
                            None => {
                                let mut err_guard = fatal_error.lock().await;
                                if err_guard.is_none() {
                                    *err_guard = Some("Transfer canceled or channel closed".to_string());
                                }
                                break;
                            }
                        }
                    }
                    crate::files::scp::scp_upload_file(
                        &server_id,
                        &task.local_path,
                        &task.remote_path,
                        move |transferred, total| {
                            send_bytes(transferred, total, &file_remote, "bytes");
                        },
                        cancel.as_ref(),
                    )
                    .await
                } else {
                    // 首次处理文件时延迟建立专用 SFTP 会话与申请通道租约（按需占用）
                    if worker_session.is_none() {
                        let permit = match crate::ssh::manager::acquire_transfer_channel_with_cancel(
                            &server_id,
                            cancel.as_ref().map(|a| a.as_ref()),
                        )
                        .await
                        {
                            Some(p) => p,
                            None => {
                                let mut err_guard = fatal_error.lock().await;
                                if err_guard.is_none() {
                                    *err_guard = Some("Transfer canceled or channel closed".to_string());
                                }
                                break;
                            }
                        };

                        match conn.create_dedicated_sftp_session().await {
                            Ok(s) => {
                                worker_session = Some((s, permit));
                            }
                            Err(e) => {
                                let mut err_guard = fatal_error.lock().await;
                                if err_guard.is_none() {
                                    *err_guard = Some(format!("SFTP session failed: {}", e));
                                }
                                break;
                            }
                        }
                    }

                    let (ref sftp, _) = worker_session.as_ref().unwrap();
                    let ul_tmp_path = format!(
                        "{}.sw-upload-tmp-{}",
                        task.remote_path.replace('\\', "/"),
                        uuid::Uuid::new_v4()
                    );

                    upload_file_with_auto_retry(
                        &server_id,
                        &task.local_path,
                        &task.remote_path,
                        &ul_tmp_path,
                        Some(sftp),
                        move |transferred, total| {
                            send_bytes(transferred, total, &file_remote, "bytes");
                        },
                        cancel.as_ref(),
                        None,
                        false,
                        // 目录批量上传：跳过逐文件 fsync
                        false,
                    )
                    .await
                };

                match ul_res {
                    Ok(()) => {
                        fail_streak.store(0, Ordering::Relaxed);
                        dir_succeeded.fetch_add(1, Ordering::Relaxed);
                        let done = completed.fetch_add(1, Ordering::SeqCst) + 1;
                        if total_files > 0 {
                            send(done, total_files, &task.remote_path, "count");
                        }
                    }
                    Err(e) => {
                        // 若遇底层网络断开或会话级致命错误，丢弃当前会话（下轮自动重连或熔断）
                        if is_session_fatal_error(&e) {
                            worker_session = None;
                            scp_permit = None;
                        }
                        fail_streak.fetch_add(1, Ordering::Relaxed);
                        failures.lock().await.push(TransferFailure {
                            path: task.remote_path.clone(),
                            error: e,
                        });
                        if fail_streak.load(Ordering::Relaxed) >= MAX_CONSECUTIVE_FAILURES {
                            let mut err_guard = fatal_error.lock().await;
                            if err_guard.is_none() {
                                *err_guard = Some(format!(
                                    "Aborted after {} consecutive file failures",
                                    MAX_CONSECUTIVE_FAILURES
                                ));
                            }
                            break;
                        }
                    }
                }
            }
        });
    }

    // 仅由 Worker 持有 receiver，避免 Worker 提前退出时父作用域保活 rx 导致 scan_handle 死锁
    drop(shared_rx);

    // 等待所有 Worker 完成
    while let Some(res) = join_set.join_next().await {
        if let Err(e) = res {
            eprintln!("[upload_dir] task panicked: {}", e);
        }
    }

    if let Ok(Err(scan_err)) = scan_handle.await {
        return Err(scan_err);
    }

    let fatal = fatal_error.lock().await.take();

    if let Some(flag) = cancel {
        if flag.load(Ordering::Relaxed) {
            return Err("Transfer canceled by user".to_string());
        }
    }

    // 不发送以 remote_path（完整远程目录路径）为 file_name 的「对齐」count 事件：
    // 顶层记录的 file_name 是 basename，完整路径会被前端判为子文件事件，
    // 生成一条与父目录同名的假子记录。父记录进度由每个子文件完成时的 count 事件推进，
    // 最终由命令结束时的 done 事件触发前端将 current/total 严丝合缝对齐。
    let failed = std::mem::take(&mut *failures.lock().await);
    Ok(TransferSummary {
        succeeded: dir_succeeded.load(Ordering::Relaxed),
        skipped: skipped.load(Ordering::Relaxed),
        failed,
        fatal,
    })
}

// ============================================================
// 断点续传（仅单文件，目录递归不支持）
// ============================================================

/// 续传上传：从 `offset` 字节处继续上传本地文件到远程临时文件，完成后 rename 覆盖目标。
///
/// - `transfer_id`：复用原传输记录的 ID（前端保持同一记录，仅状态切换为 transferring）
/// - `tmp_remote_path`：上次传输使用的远程临时文件路径（由初始进度事件携带）
/// - `offset`：上次已传输字节数（前端从最后进度事件 current 字段记录）
///
/// 失败/取消时仍保留临时文件（keep_tmp_on_failure=true），允许再次续传。
/// 前端可调用 files_cleanup_tmp_file 清理残留临时文件。
#[tauri::command]
pub async fn files_resume_upload(
    app: AppHandle,
    server_id: String,
    local_path: String,
    remote_path: String,
    tmp_remote_path: String,
    offset: u64,
    transfer_id: String,
    expected_source_size: Option<u64>,
) -> Result<FileUploadResult, String> {
    let file_name = StdPath::new(&local_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file")
        .to_string();

    let emit_early_fail = |err_msg: &str| {
        if !transfer_id.trim().is_empty() {
            send_progress(
                &app,
                TransferProgress {
                    transfer_id: transfer_id.clone(),
                    r#type: "upload".to_string(),
                    current: 0,
                    total: 0,
                    file_name: file_name.clone(),
                    done: Some(false),
                    phase: None,
                    total_type: None,
                    tmp_path: None,
                    error: Some(err_msg.to_string()),
                },
            );
        }
    };

    let resolved_fs = match crate::files::remote_fs::resolve_backend(&server_id).await {
        Ok(fs) => fs,
        Err(e) => {
            emit_early_fail(&e);
            return Err(e);
        }
    };
    if !resolved_fs.capabilities().supports_resume {
        let err_msg = format!(
            "Resume is not supported on {} backend",
            resolved_fs.capabilities().backend
        );
        emit_early_fail(&err_msg);
        return Ok(FileUploadResult {
            success: false,
            error: Some(err_msg),
            results: Vec::new(),
        });
    }
    let target_type = load_target_type(&server_id).await;
    // Windows 目标路径归一：前端记录的 targetPath 是 POSIX 形式（/C:/...），
    // 而首次上传实际使用盘符形式（C:\...，SFTP 层再统一为 C:/...）。续传若直接
    // 把 POSIX 形式传给 SFTP 层，会与 tmp 文件（盘符形式）的目录前缀不一致。
    // 此处统一转换为盘符形式，与首次上传对齐（posix_to_windows_path 对两种输入均幂等）。
    let remote_path = if target_type.eq_ignore_ascii_case("windows") {
        crate::targets::windows::validators::posix_to_windows_path(&remote_path)
    } else {
        remote_path
    };
    // 路径校验（defense-in-depth，按目标类型分发）
    let path_validation = crate::validators::validate_path_for_target(remote_path.clone(), false, &target_type);
    if !path_validation.valid {
        let err_msg = format!(
            "Invalid remote path: {}",
            path_validation.error.unwrap_or_default()
        );
        emit_early_fail(&err_msg);
        return Ok(FileUploadResult {
            success: false,
            error: Some(err_msg),
            results: Vec::new(),
        });
    }

    // 安全校验：tmp_remote_path 必须以 remote_path + ".sw-upload-tmp-" 开头
    // 防止攻击者构造 tmp_remote_path="/home/victim/.ssh/id_rsa" 触发任意文件 rename（窃取/丢失）
    let tmp_validation = crate::validators::validate_tmp_path(&tmp_remote_path, Some(&remote_path));
    if !tmp_validation.valid {
        let err_msg = format!(
            "Invalid temporary remote path: {}",
            tmp_validation.error.unwrap_or_default()
        );
        emit_early_fail(&err_msg);
        return Ok(FileUploadResult {
            success: false,
            error: Some(err_msg),
            results: Vec::new(),
        });
    }
    if crate::files::remote::is_dangerous_root_path(&tmp_remote_path) {
        let err_msg = format!("Refused to resume upload to dangerous root path: {}", tmp_remote_path);
        emit_early_fail(&err_msg);
        return Ok(FileUploadResult {
            success: false,
            error: Some(err_msg),
            results: Vec::new(),
        });
    }

    // 源文件一致性校验（H4）：续传从 offset 处 APPEND，若本地源文件在暂停期间被修改
    // （大小变化即足以判定），续传会产出"前半段旧内容 + 后半段新内容"的静默损坏文件。
    // 指纹由前端以传输发起时记录的 total 传入；未传（旧客户端）则跳过，保持兼容。
    if let Some(expected) = expected_source_size {
        match tokio::fs::metadata(&local_path).await {
            Ok(meta) => {
                if meta.len() != expected {
                    let err_msg = format!(
                        "Source file has changed since transfer started (size {} -> {}); \
                         resume aborted to prevent corruption. Please start a fresh transfer.",
                        expected,
                        meta.len()
                    );
                    emit_early_fail(&err_msg);
                    return Ok(FileUploadResult {
                        success: false,
                        error: Some(err_msg),
                        results: Vec::new(),
                    });
                }
            }
            Err(e) => {
                let err_msg = format!("Cannot stat source file to verify integrity: {}", e);
                emit_early_fail(&err_msg);
                return Ok(FileUploadResult {
                    success: false,
                    error: Some(err_msg),
                    results: Vec::new(),
                });
            }
        }
    }

    let send = |current: u64, total: u64, name: &str, total_type: &str| {
        send_progress(
            &app,
            TransferProgress {
                transfer_id: transfer_id.clone(),
                r#type: "upload".to_string(),
                current,
                total,
                file_name: name.to_string(),
                done: None,
                phase: None,
                total_type: Some(total_type.to_string()),
                tmp_path: None, // 续传不再重复发送 tmp_path
                error: None,
            },
        );
    };

    // 注册取消标志（前端可调用 files_cancel_transfer 取消）
    let cancel_flag = register_transfer(&transfer_id);
    let _transfer_guard = TransferRegistrationGuard::new(&transfer_id);
    let cancel_ref: Option<&Arc<AtomicBool>> = Some(&cancel_flag);

    if let Ok(Some(ftp_cfg)) = crate::ftp::resolve_ftp_config_for_server(&server_id).await {
        let ftp_remote_path = remote_path.replace('\\', "/");
        let ftp_tmp_remote_path = tmp_remote_path.replace('\\', "/");
        let (effective_tmp_path, effective_offset, need_reset_progress) =
            match crate::ftp::ftp_stat_basic(&ftp_cfg, &ftp_tmp_remote_path).await {
                Ok((false, actual_size)) if actual_size >= offset && actual_size > 0 => {
                    (ftp_tmp_remote_path.clone(), Some(actual_size), false)
                }
                Ok(_) => {
                    let _ = crate::ftp::ftp_delete(ftp_cfg.clone(), &ftp_tmp_remote_path).await;
                    (
                        format!("{}.sw-upload-tmp-{}", ftp_remote_path, uuid::Uuid::new_v4()),
                        None,
                        true,
                    )
                }
                Err(_) => (
                    format!("{}.sw-upload-tmp-{}", ftp_remote_path, uuid::Uuid::new_v4()),
                    None,
                    true,
                ),
            };
        if need_reset_progress {
            send_progress_with_meta(
                &app,
                TransferProgress {
                    transfer_id: transfer_id.clone(),
                    r#type: "upload".to_string(),
                    current: 0,
                    total: 0,
                    file_name: file_name.clone(),
                    done: None,
                    phase: Some("tmpLost".to_string()),
                    total_type: Some("bytes".to_string()),
                    tmp_path: Some(effective_tmp_path.clone()),
                    error: None,
                },
                Some(&server_id),
                Some(&local_path),
                Some(&ftp_remote_path),
            );
        }
        let result = crate::ftp::ftp_upload_file(
            &ftp_cfg,
            &local_path,
            &ftp_remote_path,
            &effective_tmp_path,
            effective_offset,
            |transferred, total| {
                send(transferred, total, &file_name, "bytes");
            },
            cancel_ref,
        )
        .await;
        unregister_transfer(&transfer_id);
        let dl_ok = result.is_ok();
        let dl_err = if dl_ok { None } else { result.as_ref().err().map(|e| e.to_string()) };
        send_progress(
            &app,
            TransferProgress {
                transfer_id,
                r#type: "upload".to_string(),
                current: 0,
                total: 0,
                file_name: String::new(),
                done: Some(dl_ok),
                phase: None,
                total_type: None,
                tmp_path: None,
                error: dl_err,
            },
        );
        return match result {
            Ok(()) => Ok(FileUploadResult {
                success: true,
                error: None,
                results: vec![UploadFileResult {
                    file_name,
                    success: true,
                    error: None,
                }],
            }),
            Err(e) => Ok(FileUploadResult {
                success: false,
                error: Some(e),
                results: Vec::new(),
            }),
        };
    }

    // 获取 SFTP 会话（申请传输通道名额）
    let _permit = match crate::ssh::manager::acquire_transfer_channel_with_cancel(
        &server_id,
        Some(&*cancel_flag),
    )
    .await
    {
        Some(p) => p,
        None => {
            let err_msg = "Transfer canceled or channel unavailable".to_string();
            emit_early_fail(&err_msg);
            unregister_transfer(&transfer_id);
            return Ok(FileUploadResult {
                success: false,
                error: Some(err_msg),
                results: Vec::new(),
            });
        }
    };
    let conn = match crate::ssh::manager::SshManager::global().get_connection(&server_id) {
        Ok(c) => c,
        Err(e) => {
            let err_msg = e.to_string();
            emit_early_fail(&err_msg);
            unregister_transfer(&transfer_id);
            return Ok(FileUploadResult {
                success: false,
                error: Some(err_msg),
                results: Vec::new(),
            });
        }
    };
    let sftp = match conn.create_dedicated_sftp_session().await {
        Ok(s) => s,
        Err(e) => {
            let err_msg = format!("SFTP session failed: {}", e);
            emit_early_fail(&err_msg);
            unregister_transfer(&transfer_id);
            return Ok(FileUploadResult {
                success: false,
                error: Some(err_msg),
                results: Vec::new(),
            });
        }
    };

    // 临时文件可用性检测 + 自动降级策略
    // - 存在且大小 == offset → 真续传（APPEND 模式）
    // - 不存在或大小不匹配 → 自动降级为全新传输（重新生成 tmpPath，offset 视为 0）
    //   场景：用户删除了临时文件、服务器重启清理 /tmp、上次传输异常导致文件不完整
    //   用户体验：进度条重置为 0，前端通过 phase=tmpLost 提示"临时文件已丢失，从头开始传输"
    let effective_tmp_path: String;
    let effective_offset: Option<u64>;
    let need_reset_progress: bool;

    let tmp_remote_bytes = crate::ssh::sftp_encoding::encode_sftp_path(&server_id, &tmp_remote_path).await;
    match sftp.metadata_bytes(&tmp_remote_bytes).await {
        Ok(meta) => {
            let actual_size = meta.size.unwrap_or(0);
            // 使用 >= 而非 ==：暂停场景下后端实际写入可能略大于前端 lastOffset
            // （cancel flag 在 chunk 之间检查，最后一个 chunk 写入后进度事件可能未送达前端）
            // 使用 actual_size 作为 offset，从临时文件实际末尾续传，避免重复写入
            if actual_size >= offset && actual_size > 0 {
                // 临时文件大小匹配 → 真续传
                effective_tmp_path = tmp_remote_path.clone();
                effective_offset = Some(actual_size);
                need_reset_progress = false;
            } else if actual_size > 0 {
                // 临时文件存在但比 offset 小（异常情况）→ 降级为全新传输
                let _ = sftp.remove_file_bytes(&tmp_remote_bytes).await;
                effective_tmp_path = format!("{}.sw-upload-tmp-{}", remote_path, uuid::Uuid::new_v4());
                effective_offset = None;
                need_reset_progress = true;
            } else {
                // 临时文件大小为 0 → 全新传输
                let _ = sftp.remove_file_bytes(&tmp_remote_bytes).await;
                effective_tmp_path = format!("{}.sw-upload-tmp-{}", remote_path, uuid::Uuid::new_v4());
                effective_offset = None;
                need_reset_progress = true;
            }
        }
        Err(_) => {
            // 临时文件不存在 → 降级为全新传输
            effective_tmp_path = format!("{}.sw-upload-tmp-{}", remote_path, uuid::Uuid::new_v4());
            effective_offset = None;
            need_reset_progress = true;
        }
    }

    // 降级场景：发送携带新 tmpPath 和 phase=tmpLost 的初始事件
    // 前端据此：1) 更新 tmpPath（用于下次续传）2) 重置 current=0 3) 显示 toast 提示用户
    if need_reset_progress {
        send_progress_with_meta(
            &app,
            TransferProgress {
                transfer_id: transfer_id.clone(),
                r#type: "upload".to_string(),
                current: 0,
                total: 0,
                file_name: file_name.clone(),
                done: None,
                phase: Some("tmpLost".to_string()),
                total_type: Some("bytes".to_string()),
                tmp_path: Some(effective_tmp_path.clone()),
                error: None,
            },
            Some(&server_id),
            Some(&local_path),
            Some(&remote_path),
        );
    }

    // 预先探测完远端 tmp 大小后释放此临时探测会话，避免 upload_file_with_auto_retry 走共享会话分支而在断连时放弃自动重连
    drop(sftp);

    // 执行传输：续传传入 Some(offset)，全新传输传入 None
    // keep_tmp_on_failure=true：与函数文档注释对齐——失败/暂停保留临时文件允许
    // 再次续传；取消时由前端显式调用 files_cleanup_tmp_file 清理
    // 断连（含 1GiB rekey 崩溃）时自动重连，新建专用会话并从远端 tmp 实际大小续传
    let result = upload_file_with_auto_retry(
        &server_id,
        &local_path,
        &remote_path,
        &effective_tmp_path,
        None,
        |transferred, total| {
            send(transferred, total, &file_name, "bytes");
        },
        cancel_ref,
        effective_offset,
        true,
        true,
    )
    .await;

    unregister_transfer(&transfer_id);

    // 发送完成事件：done 携带真实成败；失败时带上原因，前端据此将传输记录置为失败
    let dl_ok = result.is_ok();
    let dl_err = if dl_ok { None } else { result.as_ref().err().map(|e| e.to_string()) };
    send_progress(
        &app,
        TransferProgress {
            transfer_id,
            r#type: "upload".to_string(),
            current: 0,
            total: 0,
            file_name: String::new(),
            done: Some(dl_ok),
            phase: None,
            total_type: None,
            tmp_path: None,
            error: dl_err.clone(),
        },
    );

    match result {
        Ok(()) => Ok(FileUploadResult {
            success: true,
            error: None,
            results: vec![UploadFileResult {
                file_name,
                success: true,
                error: None,
            }],
        }),
        Err(e) => Ok(FileUploadResult {
            success: false,
            error: Some(e),
            results: Vec::new(),
        }),
    }
}

/// 续传下载：从 `offset` 字节处继续下载远程文件到本地临时文件，完成后 rename 覆盖目标。
///
/// - `transfer_id`：复用原传输记录的 ID
/// - `tmp_local_path`：上次传输使用的本地临时文件路径
/// - `offset`：上次已传输字节数
#[tauri::command]
pub async fn files_resume_download(
    app: AppHandle,
    server_id: String,
    remote_path: String,
    local_path: String,
    tmp_local_path: String,
    offset: u64,
    transfer_id: String,
) -> Result<FileDownloadResult, String> {
    let file_name = remote_path.rsplit(['/', '\\']).next().unwrap_or("file").to_string();
    let emit_early_fail = |err_msg: &str| {
        if !transfer_id.trim().is_empty() {
            send_progress(
                &app,
                TransferProgress {
                    transfer_id: transfer_id.clone(),
                    r#type: "download".to_string(),
                    current: 0,
                    total: 0,
                    file_name: file_name.clone(),
                    done: Some(false),
                    phase: None,
                    total_type: Some("bytes".to_string()),
                    tmp_path: None,
                    error: Some(err_msg.to_string()),
                },
            );
        }
    };

    let resolved_fs = match crate::files::remote_fs::resolve_backend(&server_id).await {
        Ok(fs) => fs,
        Err(e) => {
            emit_early_fail(&e);
            return Err(e);
        }
    };
    if !resolved_fs.capabilities().supports_resume {
        let err_msg = format!(
            "Resume is not supported on {} backend",
            resolved_fs.capabilities().backend
        );
        emit_early_fail(&err_msg);
        return Ok(FileDownloadResult {
            success: false,
            error: Some(err_msg),
            local_path: None,
        });
    }
    let target_type = load_target_type(&server_id).await;
    // 路径校验（按目标类型分发）
    let path_validation = crate::validators::validate_path_for_target(remote_path.clone(), false, &target_type);
    if !path_validation.valid {
        let err_msg = format!(
            "Invalid remote path: {}",
            path_validation.error.unwrap_or_default()
        );
        emit_early_fail(&err_msg);
        return Ok(FileDownloadResult {
            success: false,
            error: Some(err_msg),
            local_path: None,
        });
    }

    // 安全校验：tmp_local_path 必须以 local_path + ".sw-dl-tmp-" 开头
    // 防止攻击者构造 tmp_local_path="C:\Important\File" 触发任意本地文件删除/损坏
    let tmp_validation = crate::validators::validate_tmp_path(&tmp_local_path, Some(&local_path));
    if !tmp_validation.valid {
        let err_msg = format!(
            "Invalid temporary local path: {}",
            tmp_validation.error.unwrap_or_default()
        );
        emit_early_fail(&err_msg);
        return Ok(FileDownloadResult {
            success: false,
            error: Some(err_msg),
            local_path: None,
        });
    }

    let send = |current: u64, total: u64, name: &str, total_type: &str| {
        send_progress(
            &app,
            TransferProgress {
                transfer_id: transfer_id.clone(),
                r#type: "download".to_string(),
                current,
                total,
                file_name: name.to_string(),
                done: None,
                phase: None,
                total_type: Some(total_type.to_string()),
                tmp_path: None,
                error: None,
            },
        );
    };

    let cancel_flag = register_transfer(&transfer_id);
    let _transfer_guard = TransferRegistrationGuard::new(&transfer_id);
    let cancel_ref: Option<&Arc<AtomicBool>> = Some(&cancel_flag);

    // 临时文件可用性检测 + 自动降级策略（与 files_resume_upload 对称）
    // - 存在且大小 == offset → 真续传（APPEND 模式）
    // - 不存在或大小不匹配 → 自动降级为全新传输（重新生成 tmpPath，offset 视为 0）
    let effective_tmp_path: String;
    let effective_offset: Option<u64>;
    let need_reset_progress: bool;

    match tokio::fs::metadata(&tmp_local_path).await {
        Ok(meta) => {
            let actual_size = meta.len();
            // 使用 >= 而非 ==：暂停场景下后端实际写入可能略大于前端 lastOffset
            // 使用 actual_size 作为 offset，从临时文件实际末尾续传，避免重复写入
            if actual_size >= offset && actual_size > 0 {
                // 临时文件大小匹配 → 真续传
                effective_tmp_path = tmp_local_path.clone();
                effective_offset = Some(actual_size);
                need_reset_progress = false;
            } else if actual_size > 0 {
                // 临时文件存在但比 offset 小（异常情况）→ 降级为全新传输
                let _ = tokio::fs::remove_file(&tmp_local_path).await;
                effective_tmp_path = format!("{}.sw-dl-tmp-{}", local_path, uuid::Uuid::new_v4());
                effective_offset = None;
                need_reset_progress = true;
            } else {
                // 临时文件大小为 0 → 全新传输
                let _ = tokio::fs::remove_file(&tmp_local_path).await;
                effective_tmp_path = format!("{}.sw-dl-tmp-{}", local_path, uuid::Uuid::new_v4());
                effective_offset = None;
                need_reset_progress = true;
            }
        }
        Err(_) => {
            // 临时文件不存在 → 降级为全新传输
            effective_tmp_path = format!("{}.sw-dl-tmp-{}", local_path, uuid::Uuid::new_v4());
            effective_offset = None;
            need_reset_progress = true;
        }
    }

    // 降级场景：发送携带新 tmpPath 和 phase=tmpLost 的初始事件
    // 前端据此：1) 更新 tmpPath（用于下次续传）2) 重置 current=0 3) 显示 toast 提示用户
    if need_reset_progress {
        send_progress_with_meta(
            &app,
            TransferProgress {
                transfer_id: transfer_id.clone(),
                r#type: "download".to_string(),
                current: 0,
                total: 0,
                file_name: file_name.clone(),
                done: None,
                phase: Some("tmpLost".to_string()),
                total_type: Some("bytes".to_string()),
                tmp_path: Some(effective_tmp_path.clone()),
                error: None,
            },
            Some(&server_id),
            Some(&local_path),
            Some(&remote_path),
        );
    }

    // 执行传输：续传传入 Some(offset)，全新传输传入 None
    // keep_tmp_on_failure=true：失败/暂停保留临时文件供断点续传；
    // 取消时由前端显式调用 files_cleanup_tmp_file 清理
    // 断连（含 1GiB rekey 崩溃）时自动重连并从本地 tmp 实际大小续传
    let result = if let Ok(Some(ftp_cfg)) = crate::ftp::resolve_ftp_config_for_server(&server_id).await {
        let ftp_remote_path = remote_path.replace('\\', "/");
        crate::ftp::ftp_download_file(
            &ftp_cfg,
            &ftp_remote_path,
            &local_path,
            &effective_tmp_path,
            effective_offset,
            |transferred, total| {
                send(transferred, total, &file_name, "bytes");
            },
            cancel_ref,
        )
        .await
    } else {
        match crate::ssh::manager::acquire_transfer_channel_with_cancel(
            &server_id,
            Some(&*cancel_flag),
        )
        .await
        {
            Some(_permit) => {
                download_file_with_auto_retry(
                    &server_id,
                    &remote_path,
                    &local_path,
                    &effective_tmp_path,
                    None,
                    |transferred, total| {
                        send(transferred, total, &file_name, "bytes");
                    },
                    cancel_ref,
                    effective_offset,
                    true,
                    true,
                )
                .await
            }
            None => Err("Transfer canceled or channel unavailable".to_string()),
        }
    };

    unregister_transfer(&transfer_id);

    // 发送终态事件：done 必须真实反映传输结果（与 files_resume_upload 的 done: Some(dl_ok) 对齐）。
    // 此前硬编码 done=true：续传失败时前端会先把记录标记为"已完成"（假成功，目标文件从未生成），
    // 且事件先于 invoke 返回值到达，前端的失败兜底因记录已定型 completed 而被跳过。
    let (done_ok, fail_msg) = match &result {
        Ok(()) => (true, None),
        Err(e) => (false, Some(e.clone())),
    };
    send_progress(
        &app,
        TransferProgress {
            transfer_id,
            r#type: "download".to_string(),
            current: 0,
            total: 0,
            file_name: file_name.clone(),
            done: Some(done_ok),
            phase: None,
            total_type: Some("bytes".to_string()),
            tmp_path: None,
            error: fail_msg,
        },
    );

    match result {
        Ok(()) => Ok(FileDownloadResult {
            success: true,
            error: None,
            local_path: Some(local_path),
        }),
        Err(e) => Ok(FileDownloadResult {
            success: false,
            error: Some(e),
            local_path: None,
        }),
    }
}

/// 清理断点续传残留的临时文件（用户放弃续传时调用）。
///
/// - `is_remote=true`：清理远程临时文件（通过 SFTP remove_file）
/// - `is_remote=false`：清理本地临时文件（通过 tokio::fs::remove_file）
///
/// 文件不存在视为成功（已清理或已 rename）。
#[tauri::command]
pub async fn files_cleanup_tmp_file(
    server_id: String,
    tmp_path: String,
    is_remote: bool,
) -> Result<bool, String> {
    // 安全校验：tmp_path 必须匹配 .sw-(upload|dl)-tmp-<uuid> 模式
    // 防止恶意前端传入任意路径（如 /etc/passwd）删除任意文件
    let tmp_validation = crate::validators::validate_tmp_path(&tmp_path, None);
    if !tmp_validation.valid {
        return Err(tmp_validation.error.unwrap_or_default());
    }
    // 远程路径额外检查 dangerous root path
    if is_remote && crate::files::remote::is_dangerous_root_path(&tmp_path) {
        return Err(format!("Refused to clean up dangerous root path: {}", tmp_path));
    }

    if is_remote {
        match crate::files::remote_fs::resolve_backend(&server_id).await? {
            crate::files::remote_fs::ResolvedRemoteFs::Ftp { cfg, .. } => {
                let _ = crate::ftp::ftp_delete(cfg, &tmp_path.replace('\\', "/")).await;
                return Ok(true);
            }
            crate::files::remote_fs::ResolvedRemoteFs::Scp { .. } => {
                let res = crate::files::scp::scp_delete(&server_id, &tmp_path).await?;
                if res.exit_code == 0 {
                    return Ok(true);
                }
                let msg = res.stderr;
                let lower = msg.to_lowercase();
                if lower.contains("no such file") || lower.contains("not found") {
                    return Ok(true);
                }
                return Err(format!("Failed to remove remote tmp file: {}", msg));
            }
            crate::files::remote_fs::ResolvedRemoteFs::Sftp { .. } => {}
        }
        let conn = crate::ssh::manager::SshManager::global()
            .get_connection(&server_id)
            .map_err(|e| e.to_string())?;
        let sftp = conn
            .create_sftp_session()
            .await
            .map_err(|e| format!("SFTP session failed: {}", e))?;
        let tmp_bytes = crate::ssh::sftp_encoding::encode_sftp_path(&server_id, &tmp_path).await;
        match sftp.remove_file_bytes(&tmp_bytes).await {
            Ok(_) => Ok(true),
            Err(e) => {
                // 文件不存在视为已清理（可能已被 rename 或上次清理过）
                // 优先用 SFTP 状态码判断（StatusCode::NoSuchFile = 2），不依赖错误消息语言
                use russh_sftp::client::error::Error as SftpError;
                use russh_sftp::protocol::StatusCode;
                match &e {
                    SftpError::Status(status) if status.status_code == StatusCode::NoSuchFile => Ok(true),
                    _ => {
                        // 兜底：状态码不可用时回退到字符串匹配（向后兼容）
                        let msg = e.to_string().to_lowercase();
                        if msg.contains("no such file") || msg.contains("does not exist") || msg.contains("not found") {
                            Ok(true)
                        } else {
                            Err(format!("Failed to remove remote tmp file: {}", e))
                        }
                    }
                }
            }
        }
    } else {
        match tokio::fs::remove_file(&tmp_path).await {
            Ok(_) => Ok(true),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(true),
            Err(e) => Err(format!("Failed to remove local tmp file: {}", e)),
        }
    }
}

/// `tmp_dest_path`：由调用方生成并在断连重试间复用（支持断点续传）
/// `resume_offset`：Some(n) → 以 APPEND 模式从目标 tmp 的 n 字节处续传
/// `keep_tmp_on_failure`：失败时是否保留目标 tmp（重试驱动传 true；目录流
///   传 false 维持「失败即清理」的原行为）
async fn server_to_server_single_file(
    src_sftp: &russh_sftp::client::SftpSession,
    dest_sftp: &russh_sftp::client::SftpSession,
    src_server_id: &str,
    dest_server_id: &str,
    src_path: &str,
    dest_path: &str,
    total_bytes: u64,
    send_progress: impl Fn(u64, u64, Option<&str>),
    cancel: Option<&Arc<AtomicBool>>,
    tmp_dest_path: &str,
    resume_offset: Option<u64>,
    keep_tmp_on_failure: bool,
) -> Result<(), String> {
    use russh_sftp::protocol::OpenFlags;
    use tokio::io::{AsyncReadExt, AsyncSeekExt};

    let sftp_src_path = src_path.replace('\\', "/");
    let sftp_dest_path = dest_path.replace('\\', "/");
    let tmp_dest_path = tmp_dest_path.replace('\\', "/");
    let src_path_bytes = crate::ssh::sftp_encoding::encode_sftp_path(src_server_id, &sftp_src_path).await;
    let tmp_dest_bytes = crate::ssh::sftp_encoding::encode_sftp_path(dest_server_id, &tmp_dest_path).await;
    let mut src_file = src_sftp.open_bytes(&src_path_bytes).await
        .map_err(|e| format!("Failed to open source file: {}", e))?;

    // 续传模式：APPEND 打开目标 tmp；全新模式：CREATE+TRUNCATE
    let (dest_file, initial_written) = if let Some(offset) = resume_offset {
        // 源端防回退校验：源文件在断连期间变小则中止（防「旧前缀+新内容」静默损坏）
        if total_bytes > 0 && offset > total_bytes {
            return Err(format!(
                "Source file shrank since the transfer was interrupted ({} > {} bytes). \
                 Please start a fresh transfer.",
                offset, total_bytes
            ));
        }
        let f = dest_sftp
            .open_with_flags_bytes(&tmp_dest_bytes, OpenFlags::CREATE | OpenFlags::WRITE | OpenFlags::APPEND)
            .await
            .map_err(|e| format!("Failed to open destination temp file for resume: {}", e))?;

        // TOCTOU 防护：打开后校验目标 tmp 实际大小是否等于 offset
        let actual_size = dest_sftp
            .metadata_bytes(&tmp_dest_bytes)
            .await
            .map_err(|e| format!("Cannot verify dest tmp size (TOCTOU): {}", e))?
            .len();
        if actual_size != offset {
            return Err(format!(
                "Resume tmp file size mismatch (TOCTOU detected): expected {} bytes, actual {} bytes. \
                 Aborting to prevent data corruption.",
                offset, actual_size
            ));
        }

        // 内容采样校验：源文件与目标 tmp 在 offset 前最后 4KB 比对，
        // 防源文件在断连期间被同尺寸修改导致静默损坏
        const TAIL_SAMPLE_MAX: usize = 4096;
        let sample_len = (offset as usize).min(TAIL_SAMPLE_MAX);
        if sample_len > 0 {
            let sample_start = offset - sample_len as u64;
            let mut src_tail = vec![0u8; sample_len];
            src_file
                .seek(std::io::SeekFrom::Start(sample_start))
                .await
                .map_err(|e| format!("Source seek failed for tail sample: {}", e))?;
            tokio::time::timeout(std::time::Duration::from_secs(30), src_file.read_exact(&mut src_tail))
                .await
                .map_err(|_| "Source read timed out (tail sample)".to_string())?
                .map_err(|e| format!("Source read failed for tail sample: {}", e))?;
            src_file
                .seek(std::io::SeekFrom::Start(offset))
                .await
                .map_err(|e| format!("Source seek failed after tail sample: {}", e))?;

            let mut tmp_read = dest_sftp
                .open_with_flags_bytes(&tmp_dest_bytes, OpenFlags::READ)
                .await
                .map_err(|e| format!("Failed to open dest tmp for tail sample: {}", e))?;
            tmp_read
                .seek(std::io::SeekFrom::Start(sample_start))
                .await
                .map_err(|e| format!("Dest tmp seek failed for tail sample: {}", e))?;
            let mut tmp_tail = vec![0u8; sample_len];
            tokio::time::timeout(std::time::Duration::from_secs(30), tmp_read.read_exact(&mut tmp_tail))
                .await
                .map_err(|_| "Dest tmp read timed out (tail sample)".to_string())?
                .map_err(|e| format!("Dest tmp read failed for tail sample: {}", e))?;
            let _ = tmp_read.shutdown().await;
            if src_tail != tmp_tail {
                return Err(format!(
                    "Resume verification failed: dest tmp content does not match the source at offset {} \
                     (source file may have changed since the transfer was interrupted). \
                     Please start a fresh transfer.",
                    offset
                ));
            }
        }
        (f, offset)
    } else {
        let f = dest_sftp.create_bytes(&tmp_dest_bytes).await
            .map_err(|e| format!("Failed to create destination temp file: {}", e))?;
        (f, 0)
    };
    let mut dest_file = dest_file;

    send_progress(initial_written, total_bytes, Some(&tmp_dest_path));

    // ── SFTP 中继流水线参数（与下载引擎对齐）──────────────────────────────
    // 旧实现读侧为 256KB 停-等：吞吐被 RTT_src 钳制（≈ 256KB ÷ RTT_src）。
    // 改为 64 在途读请求（单请求 64KB，按 limits@openssh.com 协商值钳制），
    // 读侧管道 4MB 覆盖带宽时延积；写侧由补丁库 poll_write 维持 64 深度
    // 在途写流水线（单请求按 max_write_len 协商拆分），双腿并发后
    // 吞吐 ≈ min(源→本机, 本机→目标) 两条链路带宽，不再受单请求 RTT 限制
    const MAX_INFLIGHT: usize = 64;
    const TARGET_CHUNK_SIZE: usize = 64 * 1024;
    let chunk_size = TARGET_CHUNK_SIZE.min(src_file.max_read_len().max(1)) as u64;
    // s2s 直传的 read/write 60s 超时与普通上传/下载对齐，结合 sleep_until_cancel 毫秒级响应取消
    let stall_timeout = std::time::Duration::from_secs(60);

    // 在途读请求槽位：offset 用于短读补齐定位，len 用于检测短读
    struct InflightReadSlot {
        offset: u64,
        len: u32,
        read: russh_sftp::client::fs::InflightRead,
    }
    let mut inflight: std::collections::VecDeque<InflightReadSlot> =
        std::collections::VecDeque::with_capacity(MAX_INFLIGHT);
    let mut next_request_offset: u64 = initial_written;
    let mut written: u64 = initial_written;

    let copy_result: Result<(), String> = async {
        loop {
            if let Some(flag) = cancel {
                if flag.load(Ordering::Relaxed) {
                    return Err("Transfer canceled by user".to_string());
                }
            }

            // 1. 填充读侧流水线：read_at_nowait 同步直投（零 Task、微秒级），
            //    一次压满 64 个读请求，用 4MB 在途窗口覆盖源服务器往返时延
            while inflight.len() < MAX_INFLIGHT {
                let req_len = if total_bytes > 0 {
                    if next_request_offset >= total_bytes {
                        break;
                    }
                    chunk_size.min(total_bytes - next_request_offset)
                } else {
                    chunk_size
                };
                let pending = src_file
                    .read_at_nowait(next_request_offset, req_len as u32)
                    .map_err(|e| format!("Read request failed: {}", e))?;
                inflight.push_back(InflightReadSlot {
                    offset: next_request_offset,
                    len: req_len as u32,
                    read: pending,
                });
                next_request_offset += req_len;
            }
            if inflight.is_empty() {
                break;
            }

            // 2. FIFO 严格保序：只等队首读请求；到达后交写侧流水线异步吸收，
            //    目标临时文件偏移严格连续递增，原子 rename 前的完整性可靠
            let head = inflight.pop_front().unwrap();
            let chunk_res = tokio::select! {
                biased;
                _ = crate::ssh::manager::sleep_until_cancel(cancel) => {
                    return Err("Transfer canceled by user".to_string());
                }
                r = tokio::time::timeout(stall_timeout, head.read.wait()) => {
                    r.map_err(|_| "Read timeout (60s, source server may be stalled)".to_string())?
                        .map_err(|e| format!("Read error: {}", e))?
                }
            };

            match chunk_res {
                // EOF：以 StatusCode::Eof / 空载荷为准（SFTP 规范：短读不是 EOF）
                None => break,
                Some(bytes) => {
                    let n = bytes.len();
                    if n > head.len as usize {
                        return Err(
                            "Source server returned more data than requested".to_string()
                        );
                    }
                    tokio::select! {
                        biased;
                        _ = crate::ssh::manager::sleep_until_cancel(cancel) => {
                            return Err("Transfer canceled by user".to_string());
                        }
                        write_res = tokio::time::timeout(stall_timeout, dest_file.write_all(&bytes)) => {
                            write_res
                                .map_err(|_| "Write timeout (60s, destination server may be stalled)".to_string())?
                                .map_err(|e| format!("Write error: {}", e))?;
                        }
                    }
                    written += n as u64;
                    send_progress(written, total_bytes, Some(&tmp_dest_path));
                    crate::ssh::manager::apply_rate_limit(n as u64).await;

                    // 短读补齐：SFTP v3 允许服务端返回少于请求长度的数据（且不是
                    // EOF）。补发缺口区段并插回队首，已发出的大偏移请求继续排队，
                    // 中继落盘偏移保持严格连续，杜绝跳段产生文件空洞
                    if n < head.len as usize {
                        let gap_offset = head.offset + n as u64;
                        let gap_len = head.len - n as u32;
                        let known_eof = total_bytes > 0 && gap_offset >= total_bytes;
                        if !known_eof {
                            let pending = src_file
                                .read_at_nowait(gap_offset, gap_len)
                                .map_err(|e| format!("Read request failed: {}", e))?;
                            inflight.push_front(InflightReadSlot {
                                offset: gap_offset,
                                len: gap_len,
                                read: pending,
                            });
                        }
                    }
                }
            }

            // 主动让出 CPU，确保底层 russh channel 和 TCP 读写 runner 得以高频处理网络报文
            tokio::task::yield_now().await;
        }
        Ok(())
    }.await;

    // 优雅收尾：等待写缓冲区全部刷盘并关闭句柄
    let _ = tokio::time::timeout(std::time::Duration::from_secs(60), dest_file.flush()).await;
    let _ = tokio::time::timeout(std::time::Duration::from_secs(60), dest_file.shutdown()).await;
    let _ = tokio::time::timeout(std::time::Duration::from_secs(30), src_file.shutdown()).await;

    drop(dest_file);
    drop(src_file);

    if let Err(e) = copy_result {
        if !keep_tmp_on_failure {
            let _ = dest_sftp.remove_file_bytes(&tmp_dest_bytes).await;
        }
        return Err(e);
    }

    // 原子覆盖：迁移到三步备份法 sftp_atomic_rename_overwrite（备份目标→rename tmp→失败回滚）。
    let rename_result = crate::ssh::manager::sftp_atomic_rename_overwrite(dest_sftp, dest_server_id, &tmp_dest_path, &sftp_dest_path).await;
    if rename_result.is_err() {
        let _ = dest_sftp.remove_file_bytes(&tmp_dest_bytes).await;
    } else {
        // 元数据保留：目标文件沿用源文件 mtime（SETSTAT 不支持时静默忽略）
        if let Ok(meta) = src_sftp.metadata_bytes(&src_path_bytes).await {
            if let Some(mtime) = meta.mtime {
                let attrs = russh_sftp::protocol::FileAttributes {
                    size: None,
                    uid: None,
                    user: None,
                    gid: None,
                    group: None,
                    permissions: None,
                    atime: None,
                    mtime: Some(mtime),
                };
                let dest_bytes = crate::ssh::sftp_encoding::encode_sftp_path(dest_server_id, &sftp_dest_path).await;
                let _ = dest_sftp.set_metadata_bytes(&dest_bytes, attrs).await;
            }
        }
    }
    rename_result
}

struct ServerToServerItem {
    src_path: String,
    dest_path: String,
    size: u64,
}

async fn walk_s2s_dir_to_channel(
    server_id_src: &str,
    server_id_dest: &str,
    src_sftp: &russh_sftp::client::SftpSession,
    dest_sftp: &russh_sftp::client::SftpSession,
    src_path: &str,
    dest_path: &str,
    tx: &tokio::sync::mpsc::Sender<ServerToServerItem>,
    cancel: Option<&Arc<AtomicBool>>,
    target_type: &str,
    dest_target_type: &str,
    // 目录续传：目标已存在且大小一致时跳过
    skip_existing: bool,
    skipped: &Arc<AtomicU64>,
    depth: u32,
    rel_base: &str,
    extra_rules: &[String],
    visited_dirs: &mut std::collections::HashSet<String>,
    send: &Arc<dyn Fn(u64, u64, &str, &str) + Send + Sync + 'static>,
) -> Result<(), String> {
    if depth > MAX_RECURSION_DEPTH {
        return Err(format!("Max recursion depth exceeded at {}", src_path));
    }
    if let Some(flag) = cancel {
        if flag.load(Ordering::Relaxed) {
            return Ok(());
        }
    }

    let src_is_windows = target_type.eq_ignore_ascii_case("windows");
    let dest_is_windows = dest_target_type.eq_ignore_ascii_case("windows");
    let src_sftp_dir = if src_is_windows {
        crate::targets::windows::path_resolver::PathResolver::to_sftp(src_path)
    } else {
        src_path.to_string()
    };

    // 符号链接循环防护：按源端规范路径去重
    let src_dir_bytes = crate::ssh::sftp_encoding::encode_sftp_path(server_id_src, &src_sftp_dir).await;
    let src_encoding = crate::ssh::sftp_encoding::resolve_sftp_filename_encoding(server_id_src).await;
    let canonical_dir = match src_sftp.canonicalize_bytes(&src_dir_bytes).await {
        Ok(raw) => crate::ssh::sftp_encoding::decode_sftp_bytes(&raw, src_encoding),
        Err(_) => src_sftp_dir.trim_end_matches('/').to_string(),
    };
    if !visited_dirs.insert(canonical_dir) {
        return Ok(());
    }

    let remote_dest_dir = if dest_is_windows {
        crate::targets::windows::path_resolver::PathResolver::to_sftp(dest_path)
    } else {
        dest_path.replace('\\', "/")
    };
    let remote_dest_bytes = crate::ssh::sftp_encoding::encode_sftp_path(server_id_dest, &remote_dest_dir).await;
    if let Err(e) = dest_sftp.create_dir_bytes(&remote_dest_bytes).await {
        match dest_sftp.metadata_bytes(&remote_dest_bytes).await {
            Ok(meta) if meta.is_dir() => {}
            _ => return Err(format!("SFTP mkdir failed on dest: {}", e)),
        }
    }

    let entries = crate::files::remote::files_list_with_target(
        server_id_src.to_string(),
        src_sftp_dir.clone(),
        target_type,
    )
    .await?;

    let mut current_rules = extra_rules.to_vec();
    if crate::validators::should_respect_gitignore() {
        const MAX_GITIGNORE_BYTES: usize = 64 * 1024;
        if let Some(gi) = entries.iter().find(|e| !e.is_directory && e.name == ".gitignore") {
            if gi.size <= MAX_GITIGNORE_BYTES as i64 {
                let gi_sftp_path = if src_is_windows {
                    crate::targets::windows::path_resolver::PathResolver::to_sftp(&gi.path)
                } else {
                    gi.path.clone()
                };
                let gi_bytes = crate::ssh::sftp_encoding::encode_sftp_path(server_id_src, &gi_sftp_path).await;
                if let Ok(mut file) = src_sftp.open_bytes(&gi_bytes).await {
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 8192];
                    while buf.len() < MAX_GITIGNORE_BYTES {
                        match file.read(&mut chunk).await {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                let take = n.min(MAX_GITIGNORE_BYTES - buf.len());
                                buf.extend_from_slice(&chunk[..take]);
                            }
                        }
                    }
                    let text = String::from_utf8_lossy(&buf);
                    let dir_rules = crate::validators::parse_gitignore_content_scoped(&text, rel_base);
                    if !dir_rules.is_empty() {
                        current_rules.extend(dir_rules);
                    }
                }
            }
        }
    }

    let symlink_policy = SYMLINK_POLICY.load(Ordering::Relaxed);

    for mut entry in entries {
        if let Some(flag) = cancel {
            if flag.load(Ordering::Relaxed) {
                return Ok(());
            }
        }
        if entry.name == "." || entry.name == ".." {
            continue;
        }

        let entry_sftp_path = if src_is_windows {
            crate::targets::windows::path_resolver::PathResolver::to_sftp(&entry.path)
        } else {
            entry.path.clone()
        };

        // symlink 检测：默认策略为跳过并记入 skipped；Follow 策略下解析真实目标类型与大小
        if entry.is_symlink {
            if symlink_policy == 0 {
                skipped.fetch_add(1, Ordering::Relaxed);
                continue;
            }
            let entry_bytes = crate::ssh::sftp_encoding::encode_sftp_path(server_id_src, &entry_sftp_path).await;
            match src_sftp.metadata_bytes(&entry_bytes).await {
                Ok(meta) => {
                    entry.is_directory = meta.is_dir();
                    if !entry.is_directory && meta.len() > 0 {
                        entry.size = meta.len().min(i64::MAX as u64) as i64;
                    }
                }
                Err(_) => {
                    skipped.fetch_add(1, Ordering::Relaxed);
                    continue;
                }
            }
        }

        let item_rel = if rel_base.is_empty() {
            entry.name.clone()
        } else {
            format!("{}/{}", rel_base, entry.name)
        };
        let mtime_ms = parse_modified_time_ms(&entry.modified_time);

        let item_dest_path = if remote_dest_dir == "/" {
            format!("/{}", entry.name)
        } else {
            format!("{}/{}", remote_dest_dir.trim_end_matches('/'), entry.name)
        };

        if entry.is_directory {
            if crate::validators::is_ignored_entry(&entry.name, &item_rel, true, &current_rules) {
                continue;
            }
            Box::pin(walk_s2s_dir_to_channel(
                server_id_src,
                server_id_dest,
                src_sftp,
                dest_sftp,
                &entry_sftp_path,
                &item_dest_path,
                tx,
                cancel,
                target_type,
                dest_target_type,
                skip_existing,
                skipped,
                depth + 1,
                &item_rel,
                &current_rules,
                visited_dirs,
                send,
            ))
            .await?;
        } else {
            // readdir 已返回文件大小，无需再为每个文件发一次 metadata RTT
            let size = entry.size.max(0) as u64;
            if !crate::validators::should_transfer_entry(
                &entry.name,
                &item_rel,
                false,
                Some(size),
                mtime_ms,
                &current_rules,
            ) {
                continue;
            }

            // 目录续传：目标已存在同名且大小一致的文件时直接跳过
            if skip_existing {
                let item_dest_bytes = crate::ssh::sftp_encoding::encode_sftp_path(server_id_dest, &item_dest_path).await;
                if let Ok(meta) = dest_sftp.metadata_bytes(&item_dest_bytes).await {
                    if meta.len() == size {
                        skipped.fetch_add(1, Ordering::Relaxed);
                        continue;
                    }
                }
            }

            send(0, size, &entry_sftp_path, "manifest");
            if tx.send(ServerToServerItem {
                src_path: entry_sftp_path,
                dest_path: item_dest_path,
                size,
            }).await.is_err() {
                return Ok(());
            }
        }
    }

    Ok(())
}

async fn server_to_server_dir_recursive(
    server_id_src: &str,
    server_id_dest: &str,
    src_conn: &Arc<crate::ssh::connection::SshConnection>,
    dest_conn: &Arc<crate::ssh::connection::SshConnection>,
    src_path: &str,
    dest_path: &str,
    send: Arc<dyn Fn(u64, u64, &str, &str) + Send + Sync + 'static>,
    completed: &Arc<AtomicU64>,
    total_files: &Arc<AtomicU64>,
    cancel: Option<&Arc<AtomicBool>>,
    // 目录续传：目标已存在且大小一致时跳过
    skip_existing: bool,
    concurrency: usize,
) -> Result<TransferSummary, String> {
    let worker_limit = concurrency
        .max(1)
        .min(crate::ssh::manager::TRANSFER_CHANNELS_PER_SERVER.saturating_sub(1).max(1));
    let skipped = Arc::new(AtomicU64::new(0));
    let (tx, rx) = tokio::sync::mpsc::channel::<ServerToServerItem>(worker_limit * 8);

    let src_id_producer = server_id_src.to_string();
    let dest_id_producer = server_id_dest.to_string();
    let channel_server_src = server_id_src.to_string();
    let channel_server_dest = server_id_dest.to_string();
    let s_path = src_path.to_string();
    let d_path = dest_path.to_string();
    let cancel_producer = cancel.cloned();
    let skipped_producer = skipped.clone();
    let send_producer = send.clone();
    let src_conn_producer = src_conn.clone();
    let dest_conn_producer = dest_conn.clone();

    // 一次查询源/目标服务器类型，供整个目录树扫描复用（避免每个子目录都走 load_server_config）
    let target_type_producer = load_target_type(server_id_src).await;
    let dest_target_type_producer = load_target_type(server_id_dest).await;

    let scan_handle = tokio::spawn(async move {
        let mut visited_dirs = std::collections::HashSet::new();
        let src_permit = match crate::ssh::manager::acquire_transfer_channel_with_cancel(
            &src_id_producer,
            cancel_producer.as_ref().map(|a| a.as_ref()),
        )
        .await
        {
            Some(p) => p,
            None => return Err("Transfer canceled or src channel unavailable".to_string()),
        };
        let dest_permit = match crate::ssh::manager::acquire_transfer_channel_with_cancel(
            &dest_id_producer,
            cancel_producer.as_ref().map(|a| a.as_ref()),
        )
        .await
        {
            Some(p) => p,
            None => return Err("Transfer canceled or dest channel unavailable".to_string()),
        };

        let producer_src_sftp = src_conn_producer
            .create_dedicated_sftp_session()
            .await
            .map_err(|e| e.to_string())?;
        let producer_dest_sftp = dest_conn_producer
            .create_dedicated_sftp_session()
            .await
            .map_err(|e| e.to_string())?;

        let res = walk_s2s_dir_to_channel(
            &src_id_producer,
            &dest_id_producer,
            &producer_src_sftp,
            &producer_dest_sftp,
            &s_path,
            &d_path,
            &tx,
            cancel_producer.as_ref(),
            &target_type_producer,
            &dest_target_type_producer,
            skip_existing,
            &skipped_producer,
            1,
            "",
            &[],
            &mut visited_dirs,
            &send_producer,
        )
        .await;

        drop(producer_src_sftp);
        drop(producer_dest_sftp);
        drop(src_permit);
        drop(dest_permit);
        res
    });

    let shared_rx = Arc::new(tokio::sync::Mutex::new(rx));
    let mut join_set = tokio::task::JoinSet::new();
    let fatal_error = Arc::new(tokio::sync::Mutex::new(None::<String>));
    let failures = Arc::new(tokio::sync::Mutex::new(Vec::<TransferFailure>::new()));
    let fail_streak = Arc::new(AtomicU64::new(0));

    for _ in 0..worker_limit {
        let rx = shared_rx.clone();
        let src_conn = src_conn.clone();
        let dest_conn = dest_conn.clone();
        let send = send.clone();
        let completed = completed.clone();
        let total_files = total_files.clone();
        let cancel = cancel.cloned();
        let fatal_error = fatal_error.clone();
        let failures = failures.clone();
        let fail_streak = fail_streak.clone();
        let channel_server_src = channel_server_src.clone();
        let channel_server_dest = channel_server_dest.clone();

        join_set.spawn(async move {
            let mut worker_sessions: Option<(
                russh_sftp::client::SftpSession,
                tokio::sync::OwnedSemaphorePermit,
                russh_sftp::client::SftpSession,
                tokio::sync::OwnedSemaphorePermit,
            )> = None;

            loop {
                if let Some(ref flag) = cancel {
                    if flag.load(Ordering::Relaxed) {
                        break;
                    }
                }
                if fatal_error.lock().await.is_some() {
                    break;
                }

                let task = {
                    let mut guard = rx.lock().await;
                    guard.recv().await
                };

                let task = match task {
                    Some(t) => t,
                    None => break,
                };

                if worker_sessions.is_none() {
                    let src_permit = match crate::ssh::manager::acquire_transfer_channel_with_cancel(
                        &channel_server_src,
                        cancel.as_ref().map(|a| a.as_ref()),
                    )
                    .await
                    {
                        Some(p) => p,
                        None => {
                            let mut err_guard = fatal_error.lock().await;
                            if err_guard.is_none() {
                                *err_guard = Some("Transfer canceled or src channel closed".to_string());
                            }
                            break;
                        }
                    };

                    let dest_permit = match crate::ssh::manager::acquire_transfer_channel_with_cancel(
                        &channel_server_dest,
                        cancel.as_ref().map(|a| a.as_ref()),
                    )
                    .await
                    {
                        Some(p) => p,
                        None => {
                            let mut err_guard = fatal_error.lock().await;
                            if err_guard.is_none() {
                                *err_guard = Some("Transfer canceled or dest channel closed".to_string());
                            }
                            break;
                        }
                    };

                    let src_sftp = match src_conn.create_dedicated_sftp_session().await {
                        Ok(s) => s,
                        Err(e) => {
                            let mut err_guard = fatal_error.lock().await;
                            if err_guard.is_none() {
                                *err_guard = Some(format!("Src SFTP session failed: {}", e));
                            }
                            break;
                        }
                    };

                    let dest_sftp = match dest_conn.create_dedicated_sftp_session().await {
                        Ok(s) => s,
                        Err(e) => {
                            let mut err_guard = fatal_error.lock().await;
                            if err_guard.is_none() {
                                *err_guard = Some(format!("Dest SFTP session failed: {}", e));
                            }
                            break;
                        }
                    };

                    worker_sessions = Some((src_sftp, src_permit, dest_sftp, dest_permit));
                }

                let (ref src_sftp, _, ref dest_sftp, _) = worker_sessions.as_ref().unwrap();

                let item_tmp_path = format!(
                    "{}.sw-upload-tmp-{}",
                    task.dest_path.replace('\\', "/"),
                    uuid::Uuid::new_v4()
                );
                let send_bytes = send.clone();
                let src_path_display = task.src_path.clone();
                let last_emit_ms = Arc::new(AtomicU64::new(0));

                let transfer_res = server_to_server_single_file(
                    src_sftp,
                    dest_sftp,
                    &channel_server_src,
                    &channel_server_dest,
                    &task.src_path,
                    &task.dest_path,
                    task.size,
                    move |transferred, total, _| {
                        let now_ms = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or(0);
                        let prev = last_emit_ms.load(Ordering::Relaxed);
                        if transferred < total && now_ms.saturating_sub(prev) < 200 {
                            return;
                        }
                        last_emit_ms.store(now_ms, Ordering::Relaxed);
                        send_bytes(transferred, total, &src_path_display, "bytes");
                    },
                    cancel.as_ref(),
                    &item_tmp_path,
                    None,
                    false,
                )
                .await;

                match transfer_res {
                    Ok(()) => {
                        fail_streak.store(0, Ordering::Relaxed);
                        let done = completed.fetch_add(1, Ordering::SeqCst) + 1;
                        let total = total_files.load(Ordering::Relaxed);
                        send(done, total, &task.src_path, "count");
                    }
                    Err(e) => {
                        if is_session_fatal_error(&e) {
                            worker_sessions = None;
                        }
                        fail_streak.fetch_add(1, Ordering::Relaxed);
                        failures.lock().await.push(TransferFailure {
                            path: task.src_path.clone(),
                            error: e,
                        });
                        if fail_streak.load(Ordering::Relaxed) >= MAX_CONSECUTIVE_FAILURES {
                            let mut err_guard = fatal_error.lock().await;
                            if err_guard.is_none() {
                                *err_guard = Some(format!(
                                    "Aborted after {} consecutive file failures",
                                    MAX_CONSECUTIVE_FAILURES
                                ));
                            }
                            break;
                        }
                    }
                }
            }
        });
    }

    // 仅由 Worker 持有 receiver，避免 Worker 提前退出时父作用域保活 rx 导致 scan_handle 死锁
    drop(shared_rx);

    while let Some(res) = join_set.join_next().await {
        if let Err(e) = res {
            eprintln!("[s2s_dir] task panicked: {}", e);
        }
    }

    if let Ok(Err(scan_err)) = scan_handle.await {
        return Err(scan_err);
    }

    let fatal = fatal_error.lock().await.take();

    if let Some(flag) = cancel {
        if flag.load(Ordering::Relaxed) {
            return Err("Transfer canceled by user".to_string());
        }
    }

    let failed = std::mem::take(&mut *failures.lock().await);
    Ok(TransferSummary {
        succeeded: completed.load(Ordering::Relaxed),
        skipped: skipped.load(Ordering::Relaxed),
        failed,
        fatal,
    })
}

#[tauri::command]
pub async fn files_server_to_server_transfer(
    app: AppHandle,
    src_server_id: String,
    src_path: String,
    dest_server_id: String,
    dest_path: String,
    target_name: Option<String>,
    concurrency: Option<usize>,
    // 目录续传：目标已存在且大小一致时跳过
    skip_existing: Option<bool>,
) -> Result<CommandResult, String> {
    let src_target_type = load_target_type(&src_server_id).await;
    let dest_target_type = load_target_type(&dest_server_id).await;

    // S2S 直传目前仅实现 SFTP 通道；FTP/FTPS 与 SCP 降级后端尚未接入。
    // 与其在底层 create_dedicated_sftp_session 处报含糊错误或直接失败，
    // 不如在入口给出明确诊断，让用户知道需要改用 SFTP 或走本地中转。
    let src_backend = crate::files::remote_fs::resolve_backend(&src_server_id).await;
    let dest_backend = crate::files::remote_fs::resolve_backend(&dest_server_id).await;
    let backend_label = |r: &Result<crate::files::remote_fs::ResolvedRemoteFs, String>| match r {
        Ok(crate::files::remote_fs::ResolvedRemoteFs::Ftp { .. }) => "FTP/FTPS",
        Ok(crate::files::remote_fs::ResolvedRemoteFs::Scp { .. }) => "SCP",
        Ok(crate::files::remote_fs::ResolvedRemoteFs::Sftp { .. }) => "SFTP",
        Err(_) => "未知/未连接",
    };
    let src_ok = matches!(src_backend, Ok(crate::files::remote_fs::ResolvedRemoteFs::Sftp { .. }));
    let dest_ok = matches!(dest_backend, Ok(crate::files::remote_fs::ResolvedRemoteFs::Sftp { .. }));
    if !src_ok || !dest_ok {
        let err_msg = format!(
            "服务器间直传目前仅支持 SFTP 通道（源端: {}，目标端: {}）。 FTP/FTPS 或 SCP 会话请改用本地中转上传/下载。",
            backend_label(&src_backend), backend_label(&dest_backend)
        );
        let src_label = resolve_server_audit_label(&src_server_id).await;
        let dest_label = resolve_server_audit_label(&dest_server_id).await;
        record_transfer_audit(
            Some(format!("{} -> {}", src_label, dest_label)),
            "服务器间传输",
            "failed",
            Some(err_msg.clone()),
        ).await;
        return Ok(CommandResult::err(err_msg));
    }

    let src_validation = crate::validators::validate_path_for_target(src_path.clone(), false, &src_target_type);
    if !src_validation.valid {
        let err_msg = format!("Invalid source path: {}", src_validation.error.unwrap_or_default());
        let src_label = resolve_server_audit_label(&src_server_id).await;
        let dest_label = resolve_server_audit_label(&dest_server_id).await;
        record_transfer_audit(
            Some(format!("{} -> {}", src_label, dest_label)),
            "服务器间传输",
            "failed",
            Some(format!("{} -> {}, error={}", src_path, dest_path, err_msg)),
        )
        .await;
        return Ok(CommandResult::err(err_msg));
    }
    let dest_validation = crate::validators::validate_path_for_target(dest_path.clone(), false, &dest_target_type);
    if !dest_validation.valid {
        let err_msg = format!("Invalid dest path: {}", dest_validation.error.unwrap_or_default());
        let src_label = resolve_server_audit_label(&src_server_id).await;
        let dest_label = resolve_server_audit_label(&dest_server_id).await;
        record_transfer_audit(
            Some(format!("{} -> {}", src_label, dest_label)),
            "服务器间传输",
            "failed",
            Some(format!("{} -> {}, error={}", src_path, dest_path, err_msg)),
        )
        .await;
        return Ok(CommandResult::err(err_msg));
    }

    let transfer_id = format!("s2s-{}", uuid::Uuid::new_v4());
    // 文件名提取：兼容 / 和 \ 分隔符（Windows 路径可能用 \）
    let file_name = src_path
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("file")
        .to_string();
    let final_dest_name = target_name.unwrap_or(file_name.clone());
    let src_sftp_path = if src_target_type.eq_ignore_ascii_case("windows") {
        crate::targets::windows::path_resolver::PathResolver::to_sftp(&src_path)
    } else {
        src_path.clone()
    };
    let dest_dir_sftp = if dest_target_type.eq_ignore_ascii_case("windows") {
        crate::targets::windows::path_resolver::PathResolver::to_sftp(&dest_path)
    } else {
        dest_path.clone()
    };
    let clean_dest_dir = dest_dir_sftp.trim_end_matches('/');
    let final_dest_path = if clean_dest_dir.is_empty() {
        format!("/{}", final_dest_name)
    } else {
        format!("{}/{}", clean_dest_dir, final_dest_name)
    };

    // 判断源是否为目录：优先用 SFTP stat（跨平台），失败时回退 shell 命令
    // 注意：test -d 是 bash 内建，在 Windows PowerShell/cmd 默认 shell 下不可用
    let is_dir = match crate::ssh::manager::sftp_stat(&src_server_id, &src_sftp_path).await {
        Ok(meta) => meta.is_dir(),
        Err(_) => {
            // SFTP stat 失败时回退到 shell 判断（Linux 用 test -d，Windows 无可靠回退）
            if src_target_type.eq_ignore_ascii_case("windows") {
                false
            } else {
                let escaped = crate::validators::escape_shell_arg(src_path.clone());
                let check_cmd = format!("test -d {} && echo \"dir\" || echo \"file\"", escaped);
                let check_out = crate::ssh::manager::execute_command(src_server_id.clone(), check_cmd).await;
                check_out.map(|o| o.trim() == "dir").unwrap_or(false)
            }
        }
    };
    
    let send_progress_closure = |current: u64, total: u64, name: &str, total_type: &str, done: Option<bool>, tmp_path: Option<&str>| {
        send_progress(
            &app,
            TransferProgress {
                transfer_id: transfer_id.clone(),
                r#type: "s2s".to_string(),
                current,
                total,
                file_name: name.to_string(),
                done,
                phase: None,
                total_type: Some(total_type.to_string()),
                tmp_path: tmp_path.map(|s| s.to_string()),
                error: None,
            },
        );
    };
    
    let cancel_flag = register_transfer(&transfer_id);
    let _transfer_guard = TransferRegistrationGuard::new(&transfer_id);
    let cancel_ref = Some(&cancel_flag);
    
    let src_conn = crate::ssh::manager::SshManager::global().get_connection(&src_server_id).map_err(|e| e.to_string())?;
    let dest_conn = crate::ssh::manager::SshManager::global().get_connection(&dest_server_id).map_err(|e| e.to_string())?;
    
    let result = if is_dir {
        // 文件夹传输：先发送一个携带顶层文件夹名的初始事件，让前端能绑定源/目标路径
        // 后续子文件进度事件的 file_name 是子文件名，但此时记录已存在，不会再查 pendingPathsRef
        send_progress_closure(0, 0, &file_name, "count", None, None);
        let completed = Arc::new(AtomicU64::new(0));
        let total_files = Arc::new(AtomicU64::new(0));

        let fast_count_handle = {
            let src_server_id_clone = src_server_id.clone();
            let src_path_clone = src_path.clone();
            let total_files_clone = total_files.clone();
            let completed_clone = completed.clone();
            let app_clone = app.clone();
            let transfer_id_clone = transfer_id.clone();
            let file_name_clone = file_name.clone();

            tokio::spawn(async move {
                if let Some(count) = fast_count_remote_files(&src_server_id_clone, &src_path_clone).await {
                    total_files_clone.store(count, Ordering::Relaxed);
                    let current = completed_clone.load(Ordering::Relaxed);
                    send_progress(
                        &app_clone,
                        TransferProgress {
                            transfer_id: transfer_id_clone,
                            r#type: "s2s".to_string(),
                            current,
                            total: count,
                            file_name: file_name_clone,
                            done: None,
                            phase: None,
                            total_type: Some("count".to_string()),
                            tmp_path: None,
                            error: None,
                        },
                    );
                }
            })
        };

        let app_clone = app.clone();
        let transfer_id_clone = transfer_id.clone();
        let send_closure = Arc::new(move |done: u64, total: u64, name: &str, total_type: &str| {
            send_progress(
                &app_clone,
                TransferProgress {
                    transfer_id: transfer_id_clone.clone(),
                    r#type: "s2s".to_string(),
                    current: done,
                    total,
                    file_name: name.to_string(),
                    done: None,
                    phase: None,
                    total_type: Some(total_type.to_string()),
                    tmp_path: None,
                    error: None,
                },
            );
        });
        
        let dir_res = server_to_server_dir_recursive(
            &src_server_id,
            &dest_server_id,
            &src_conn,
            &dest_conn,
            &src_sftp_path,
            &final_dest_path,
            send_closure,
            &completed,
            &total_files,
            cancel_ref,
            skip_existing.unwrap_or(false),
            concurrency.unwrap_or(3),
        ).await;

        // 中止后台快速计数任务，避免传输结束后滞后补发 count 进度事件
        fast_count_handle.abort();

        if let Ok(summary) = &dir_res {
            // 部分成功：下发失败明细，前端据此把记录标为 partial
            send_transfer_failures(&app, &transfer_id, "s2s", &src_server_id, summary);
            let final_total = total_files.load(Ordering::Relaxed);
            let final_done = completed.load(Ordering::Relaxed);
            // 全部成功才对齐到 total；有失败时保留真实完成数，绝不伪造 100%
            let (aligned_done, aligned_total) = if !summary.failed.is_empty() {
                (final_done, final_total.max(final_done))
            } else if final_total > 0 {
                (final_total, final_total)
            } else {
                (final_done, final_done)
            };
            send_progress_closure(aligned_done, aligned_total, &file_name, "count", None, None);
        }

        // 致命错误（会话/连接级或熔断）转为 Err，让整条记录标记失败
        match dir_res {
            Ok(summary) => match summary.fatal {
                Some(fatal) => Err(fatal),
                None => Ok(()),
            },
            Err(e) => Err(e),
        }
    } else {
        let _src_permit = crate::ssh::manager::acquire_transfer_channel_with_cancel(
            &src_server_id,
            Some(&*cancel_flag),
        )
        .await
        .ok_or_else(|| "Transfer canceled or src channel unavailable".to_string())?;
        let _dest_permit = crate::ssh::manager::acquire_transfer_channel_with_cancel(
            &dest_server_id,
            Some(&*cancel_flag),
        )
        .await
        .ok_or_else(|| "Transfer canceled or dest channel unavailable".to_string())?;

        // 使用独立 SFTP 会话（与 perform_upload 一致）：create_sftp_session 返回缓存的
        // 共享会话，长时间传输与用户同时浏览目录的 readdir 交错复用同一 session，
        // Windows sftp-server 不支持这种交错，会互相干扰甚至句柄报错
        let src_sftp = src_conn.create_dedicated_sftp_session().await.map_err(|e| e.to_string())?;
        let dest_sftp = dest_conn.create_dedicated_sftp_session().await.map_err(|e| e.to_string())?;

        // 单文件传输：断连自动重连重试（双腿 1GiB rekey 均可能断）
        // tmp 路径只生成一次，重试间复用；续传偏移取目标 tmp 实际大小
        let src_path_bytes = crate::ssh::sftp_encoding::encode_sftp_path(&src_server_id, &src_sftp_path).await;
        let meta = src_sftp.metadata_bytes(&src_path_bytes).await.map_err(|e| e.to_string())?;
        let mut size = meta.size.unwrap_or(0);

        send_progress_closure(0, size, &file_name, "bytes", None, None);

        let tmp_dest_path = format!(
            "{}.sw-upload-tmp-{}",
            final_dest_path.replace('\\', "/"),
            uuid::Uuid::new_v4()
        );
        let tmp_dest_bytes = crate::ssh::sftp_encoding::encode_sftp_path(&dest_server_id, &tmp_dest_path).await;
        let mut src_sftp = src_sftp;
        let mut dest_sftp = dest_sftp;
        let mut budget = TransferRetryBudget::new(0);
        let mut retry_no: u32 = 0;
        let mut resume_offset: Option<u64> = None;
        // 循环携带状态：读取点均在首次赋值之后，初始值仅为类型占位
        #[allow(unused_assignments)]
        let mut last_error = String::from("SFTP transfer failed");
        // 与目录并发任务一致：chunk 级进度按 200ms 节流，完成时补发终值
        let last_emit_ms = Arc::new(AtomicU64::new(0));
        loop {
            let attempt = server_to_server_single_file(
                &src_sftp,
                &dest_sftp,
                &src_server_id,
                &dest_server_id,
                &src_sftp_path,
                &final_dest_path,
                size,
                |current, total, tmp| {
                    let now_ms = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_millis() as u64)
                        .unwrap_or(0);
                    let prev = last_emit_ms.load(Ordering::Relaxed);
                    if current < total && now_ms.saturating_sub(prev) < 200 {
                        return;
                    }
                    last_emit_ms.store(now_ms, Ordering::Relaxed);
                    send_progress_closure(current, total, &file_name, "bytes", None, tmp);
                },
                cancel_ref,
                &tmp_dest_path,
                resume_offset,
                true,
            )
            .await;
            match attempt {
                Ok(()) => break Ok(()),
                Err(e) => {
                    if is_non_retryable_transfer_error(&e) {
                        let _ = dest_sftp.remove_file_bytes(&tmp_dest_bytes).await;
                        break Err(e);
                    }
                    last_error = e.clone();
                    eprintln!(
                        "[Transfer] s2s interrupted ({}), auto-reconnect both legs & resume",
                        e
                    );
                    // 重连双腿（健康的一条会被 ensure_transfer_connection 短路复用）
                    if let Err(re) = ensure_transfer_connection(&src_server_id, &e).await {
                        let _ = dest_sftp.remove_file_bytes(&tmp_dest_bytes).await;
                        break Err(format!("{} (auto-reconnect source failed: {})", e, re));
                    }
                    if let Err(re) = ensure_transfer_connection(&dest_server_id, &e).await {
                        let _ = dest_sftp.remove_file_bytes(&tmp_dest_bytes).await;
                        break Err(format!("{} (auto-reconnect destination failed: {})", e, re));
                    }
                    if let Err(ce) = transfer_retry_wait(cancel_ref, retry_no).await {
                        let _ = dest_sftp.remove_file_bytes(&tmp_dest_bytes).await;
                        break Err(ce);
                    }
                    retry_no += 1;
                    // 新建双腿专用会话 + 查询目标 tmp 实际大小作为续传偏移
                    let sessions = async {
                        let s_conn = crate::ssh::manager::SshManager::global()
                            .get_connection(&src_server_id)
                            .map_err(|e| e.to_string())?;
                        let d_conn = crate::ssh::manager::SshManager::global()
                            .get_connection(&dest_server_id)
                            .map_err(|e| e.to_string())?;
                        let s = s_conn
                            .create_dedicated_sftp_session()
                            .await
                            .map_err(|e| e.to_string())?;
                        let d = d_conn
                            .create_dedicated_sftp_session()
                            .await
                            .map_err(|e| e.to_string())?;
                        Ok::<_, String>((s, d))
                    };
                    match sessions.await {
                        Ok((s, d)) => {
                            // 重取源文件大小（防断连期间源文件变化）+ 目标 tmp 实际大小
                            size = s
                                .metadata(&src_sftp_path)
                                .await
                                .ok()
                                .and_then(|m| m.size)
                                .unwrap_or(size);
                            let tmp_size = d
                                .metadata(&tmp_dest_path)
                                .await
                                .ok()
                                .map(|m| m.len())
                                .unwrap_or(0);
                            if !budget.register_offset(tmp_size) {
                                let _ = d.remove_file(&tmp_dest_path).await;
                                break Err(last_error);
                            }
                            resume_offset = if tmp_size > 0 { Some(tmp_size) } else { None };
                            src_sftp = s;
                            dest_sftp = d;
                        }
                        Err(se) => {
                            // 会话重建失败：消耗一次零推进预算后重走重连流程
                            if !budget.register_offset(0) {
                                break Err(format!(
                                    "{} (recreate SFTP sessions failed: {})",
                                    last_error, se
                                ));
                            }
                        }
                    }
                }
            }
        }
    };
    
    unregister_transfer(&transfer_id);

    let src_label = resolve_server_audit_label(&src_server_id).await;
    let dest_label = resolve_server_audit_label(&dest_server_id).await;
    let pair_label = format!("{} -> {}", src_label, dest_label);

    match result {
        Ok(()) => {
            send_progress_closure(0, 0, &file_name, "bytes", Some(true), None);
            record_transfer_audit(
                Some(pair_label),
                "服务器间传输",
                "success",
                Some(format!("{} -> {}", src_path, final_dest_path)),
            )
            .await;
            Ok(CommandResult::ok("Server to Server transfer completed successfully"))
        }
        Err(e) => {
            // 失败：发送 done:false 事件并带上原因，前端据此将传输记录置为失败
            send_progress(
                &app,
                TransferProgress {
                    transfer_id: transfer_id.clone(),
                    r#type: "s2s".to_string(),
                    current: 0,
                    total: 0,
                    file_name: String::new(),
                    done: Some(false),
                    phase: None,
                    total_type: None,
                    tmp_path: None,
                    error: Some(e.clone()),
                },
            );
            record_transfer_audit(
                Some(pair_label),
                "服务器间传输",
                "failed",
                Some(format!("{} -> {}, error={}", src_path, final_dest_path, e)),
            )
            .await;
            Ok(CommandResult::err(e))
        }
    }
}

// ---------------------------------------------------------------------------
// 外部编辑器联动回传 (External Editor Auto-Sync on Save)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalEditSession {
    pub session_id: String,
    pub server_id: String,
    pub remote_path: String,
    pub local_path: String,
    pub file_name: String,
    pub editor_cmd: Option<String>,
    pub last_synced_at: Option<String>,
    pub last_synced_size: u64,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalSyncEventPayload {
    pub session_id: String,
    pub server_id: String,
    pub remote_path: String,
    pub local_path: String,
    pub file_name: String,
    pub size: u64,
    pub timestamp: String,
}

struct ActiveExternalEdit {
    session: ExternalEditSession,
    cancel_flag: Arc<AtomicBool>,
}

static EXTERNAL_EDIT_REGISTRY: std::sync::OnceLock<
    Mutex<std::collections::HashMap<String, ActiveExternalEdit>>,
> = std::sync::OnceLock::new();

fn external_edit_registry() -> &'static Mutex<std::collections::HashMap<String, ActiveExternalEdit>> {
    EXTERNAL_EDIT_REGISTRY.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

fn format_size_limit(limit_bytes: u64) -> String {
    if limit_bytes >= 1024 * 1024 && limit_bytes % (1024 * 1024) == 0 {
        format!("{} MB", limit_bytes / (1024 * 1024))
    } else if limit_bytes >= 1024 * 1024 {
        format!("{:.2} MB", limit_bytes as f64 / (1024.0 * 1024.0))
    } else if limit_bytes >= 1024 {
        format!("{:.2} KB", limit_bytes as f64 / 1024.0)
    } else {
        format!("{} B", limit_bytes)
    }
}

/// 启动外部编辑器联动：下载远程文件到临时缓存目录，启动外部编辑器，并在后台监听保存自动同步回传
#[tauri::command]
pub async fn files_start_external_edit(
    app: AppHandle,
    server_id: String,
    remote_path: String,
    editor_cmd: Option<String>,
    max_size_bytes: Option<u64>,
) -> Result<ExternalEditSession, String> {
    // 默认限制 10 MB；传入 Some(0) 时放宽到安全上限 100 MB；否则按指定上限执行
    const DEFAULT_EXTERNAL_EDIT_MAX_SIZE: u64 = 10 * 1024 * 1024;
    const SAFETY_CEILING_EXTERNAL_EDIT_SIZE: u64 = 100 * 1024 * 1024;
    let effective_max_size = match max_size_bytes {
        None => DEFAULT_EXTERNAL_EDIT_MAX_SIZE,
        Some(0) => SAFETY_CEILING_EXTERNAL_EDIT_SIZE,
        Some(limit) => limit.min(SAFETY_CEILING_EXTERNAL_EDIT_SIZE),
    };
    let limit_label = format_size_limit(effective_max_size);
    let server_label = resolve_server_audit_label(&server_id).await;

    // 0. 预检远程文件大小，避免拉取超大文件消耗大量带宽和内存
    if let Ok(stat_json) = files_stat_info(server_id.clone(), remote_path.clone()).await {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&stat_json) {
            if let Some(size) = val.get("size").and_then(|s| s.as_u64()) {
                if size > effective_max_size {
                    let mb = size as f64 / (1024.0 * 1024.0);
                    let err_msg = format!(
                        "远程文件过大（{:.2} MB），外部编辑器仅支持打开不超过 {} 的文件",
                        mb, limit_label
                    );
                    record_transfer_audit(
                        Some(server_label),
                        "外部编辑器打开",
                        "failed",
                        Some(format!("path={}, error={}", remote_path, err_msg)),
                    )
                    .await;
                    return Err(err_msg);
                }
            }
        }
    }

    // 1. 统一经 RemoteFs::read_bytes 读取远程文件内容（兼容 SFTP / FTP / SCP，且严格受 effective_max_size 限制，无 base64 内存放大）
    let resolved_backend = match crate::files::remote_fs::resolve_backend(&server_id).await {
        Ok(fs) => fs,
        Err(e) => {
            record_transfer_audit(
                Some(server_label),
                "外部编辑器打开",
                "failed",
                Some(format!("path={}, error={}", remote_path, e)),
            )
            .await;
            return Err(e);
        }
    };
    let file_bytes: Vec<u8> = match resolved_backend
        .read_bytes(&remote_path, effective_max_size as usize)
        .await
    {
        Ok(bytes) => bytes,
        Err(e) => {
            record_transfer_audit(
                Some(server_label),
                "外部编辑器打开",
                "failed",
                Some(format!("path={}, error={}", remote_path, e)),
            )
            .await;
            return Err(e);
        }
    };

    if file_bytes.len() as u64 > effective_max_size {
        let mb = file_bytes.len() as f64 / (1024.0 * 1024.0);
        let err_msg = format!(
            "远程文件过大（{:.2} MB），外部编辑器仅支持打开不超过 {} 的文件",
            mb, limit_label
        );
        record_transfer_audit(
            Some(server_label),
            "外部编辑器打开",
            "failed",
            Some(format!("path={}, error={}", remote_path, err_msg)),
        )
        .await;
        return Err(err_msg);
    }

    // 2. 提取文件名并准备本地独立隔离临时目录
    let raw_file_name = remote_path
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("untitled")
        .to_string();
    let file_name = if raw_file_name.is_empty() {
        "untitled".to_string()
    } else {
        raw_file_name
    };

    // 检查并清理同一文件已有的旧会话，防止多余 watcher 泄露
    {
        let mut old_cleanup_path = None;
        if let Ok(mut reg) = external_edit_registry().lock() {
            let existing_id = reg
                .iter()
                .find(|(_, v)| v.session.server_id == server_id && v.session.remote_path == remote_path)
                .map(|(k, _)| k.clone());
            if let Some(old_id) = existing_id {
                if let Some(old_session) = reg.remove(&old_id) {
                    old_session.cancel_flag.store(true, Ordering::Relaxed);
                    old_cleanup_path = Some(old_session.session.local_path);
                }
            }
        }
        if let Some(old_path) = old_cleanup_path {
            let p = std::path::PathBuf::from(old_path);
            if let Some(parent) = p.parent() {
                let _ = tokio::fs::remove_dir_all(parent).await;
            }
        }
    }

    let session_id = uuid::Uuid::new_v4().to_string();
    let temp_base = std::env::temp_dir()
        .join("qshell_external_edits")
        .join(&session_id);

    tokio::fs::create_dir_all(&temp_base)
        .await
        .map_err(|e| format!("Create temp cache directory failed: {}", e))?;

    let local_file_path = temp_base.join(&file_name);
    if let Err(e) = tokio::fs::write(&local_file_path, &file_bytes).await {
        let _ = tokio::fs::remove_dir_all(&temp_base).await;
        return Err(format!("Write local temp file failed: {}", e));
    }

    let local_path_str = local_file_path.to_string_lossy().to_string();
    let initial_size = file_bytes.len() as u64;
    let initial_hash: [u8; 32] = {
        use sha2::{Digest, Sha256};
        Sha256::digest(&file_bytes).into()
    };
    drop(file_bytes);
    let initial_time = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();

    let session_info = ExternalEditSession {
        session_id: session_id.clone(),
        server_id: server_id.clone(),
        remote_path: remote_path.clone(),
        local_path: local_path_str.clone(),
        file_name: file_name.clone(),
        editor_cmd: editor_cmd.clone(),
        last_synced_at: Some(initial_time),
        last_synced_size: initial_size,
    };

    // 3. 启动后台文件监听与同步回传 Task
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let cancel_flag_clone = cancel_flag.clone();
    let app_clone = app.clone();
    let server_id_clone = server_id.clone();
    let remote_path_clone = remote_path.clone();
    let local_path_for_watch = local_file_path.clone();
    let session_id_clone = session_id.clone();
    let file_name_clone = file_name.clone();
    let limit_label_for_watch = limit_label.clone();

    // 3.1 先注册到全局活跃表，再启动 watcher。
    // 这样 watcher 运行期间的任何时刻调用 files_stop_external_edit 都能命中注册表并设置取消标志；
    // 若先 spawn 后注册，窗口期内的 stop 会找不到会话，导致 watcher 无法取消、临时目录无人回收。
    if let Ok(mut reg) = external_edit_registry().lock() {
        reg.insert(
            session_id.clone(),
            ActiveExternalEdit {
                session: session_info.clone(),
                cancel_flag: cancel_flag.clone(),
            },
        );
    }
    // 通知所有前端模块（SFTP 面板 / Files 工作台）刷新活跃外部编辑会话条。
    // 此前只有 SftpPanel 自己启动的会话会进入其本地列表，从 Files 模块启动的会话不可见也无法停止。
    let _ = app.emit("files:external-file-started", session_info.clone());

    tokio::spawn(async move {
        use sha2::{Digest, Sha256};
        let initial_meta = tokio::fs::metadata(&local_path_for_watch).await.ok();
        let mut last_mtime = initial_meta.as_ref().and_then(|m| m.modified().ok());
        let mut last_len = initial_meta.as_ref().map(|m| m.len()).unwrap_or(0);
        // 仅保留 32 字节 SHA-256 摘要作为基线，避免每个大文件会话长期常驻最高 100MB 字节缓冲
        let mut last_synced_hash = initial_hash;

        tracing::info!(
            "Started external editor watcher for session {} on file {}",
            session_id_clone,
            file_name_clone
        );

        let mut not_found_count = 0u32;
        while !cancel_flag_clone.load(Ordering::Relaxed) {
            tokio::time::sleep(tokio::time::Duration::from_millis(1000)).await;

            if cancel_flag_clone.load(Ordering::Relaxed) {
                break;
            }

            let meta = match tokio::fs::metadata(&local_path_for_watch).await {
                Ok(m) => {
                    not_found_count = 0;
                    m
                }
                Err(_) => {
                    not_found_count += 1;
                    // 文件若被用户或系统清理连续 15 秒不存在，自动退出 watcher 杜绝协程泄露
                    if not_found_count >= 15 {
                        tracing::info!(
                            "External file {} disappeared, exiting watcher",
                            file_name_clone
                        );
                        break;
                    }
                    continue;
                }
            };

            let pre_mtime = meta.modified().ok();
            let pre_len = meta.len();

            let mtime_changed = match (last_mtime, pre_mtime) {
                (Some(a), Some(b)) => a != b,
                _ => pre_mtime.is_some() != last_mtime.is_some(),
            };

            if mtime_changed || pre_len != last_len {
                // 防抖 debounce 600ms，等待外部编辑器完成磁盘写入
                tokio::time::sleep(tokio::time::Duration::from_millis(600)).await;
                if cancel_flag_clone.load(Ordering::Relaxed) {
                    break;
                }

                // 防抖后再读取最终 mtime/len，避免窗口期内二次写入导致后续基准过期
                let post_meta = tokio::fs::metadata(&local_path_for_watch).await.ok();
                let post_mtime = post_meta.as_ref().and_then(|m| m.modified().ok()).or(pre_mtime);
                let post_len = post_meta.as_ref().map(|m| m.len()).unwrap_or(pre_len);

                // 内存防护：读入本地编辑文件前先校验大小上限，防止大文件 OOM
                if post_len > effective_max_size {
                    let mb = post_len as f64 / (1024.0 * 1024.0);
                    let _ = app_clone.emit(
                        "files:external-file-sync-failed",
                        serde_json::json!({
                            "sessionId": session_id_clone.clone(),
                            "fileName": file_name_clone.clone(),
                            "error": format!(
                                "本地文件过大（{:.2} MB），超过外部编辑自动回传上限 {}",
                                mb, limit_label_for_watch
                            )
                        }),
                    );
                    last_mtime = post_mtime;
                    last_len = post_len;
                    continue;
                }

                if let Ok(new_bytes) = tokio::fs::read(&local_path_for_watch).await {
                    if new_bytes.len() as u64 > effective_max_size {
                        let mb = new_bytes.len() as f64 / (1024.0 * 1024.0);
                        let _ = app_clone.emit(
                            "files:external-file-sync-failed",
                            serde_json::json!({
                                "sessionId": session_id_clone.clone(),
                                "fileName": file_name_clone.clone(),
                                "error": format!(
                                    "本地文件过大（{:.2} MB），超过外部编辑自动回传上限 {}",
                                    mb, limit_label_for_watch
                                )
                            }),
                        );
                        last_mtime = post_mtime;
                        last_len = post_len;
                        continue;
                    }
                    let new_hash: [u8; 32] = Sha256::digest(&new_bytes).into();
                    // 若内容实际上未变化则跳过
                    if new_hash == last_synced_hash {
                        last_mtime = post_mtime;
                        last_len = post_len;
                        continue;
                    }

                    tracing::info!(
                        "External edit detected for {}: {} bytes, syncing back to server {} ...",
                        file_name_clone,
                        new_bytes.len(),
                        server_id_clone
                    );

                    let backend = match crate::files::remote_fs::resolve_backend(&server_id_clone).await {
                        Ok(fs) => fs,
                        Err(err) => {
                            let _ = app_clone.emit(
                                "files:external-file-sync-failed",
                                serde_json::json!({
                                    "sessionId": session_id_clone.clone(),
                                    "fileName": file_name_clone.clone(),
                                    "error": format!("解析远程文件后端失败: {}", err)
                                }),
                            );
                            last_mtime = post_mtime;
                            last_len = post_len;
                            continue;
                        }
                    };

                    // 写回前做冲突检测（使用受 effective_max_size 限制的 read_bytes）：
                    // 若远端文件已被改写或体积已超出限制，视为冲突并跳过自动覆盖；
                    // 仅当远端文件不存在（已被删除/新建场景）或瞬时读取失败时按策略处理。
                    let conflict_check = backend
                        .read_bytes(&remote_path_clone, effective_max_size as usize)
                        .await;
                    let has_conflict = match conflict_check {
                        Ok(bytes) => {
                            let remote_hash: [u8; 32] = Sha256::digest(&bytes).into();
                            remote_hash != last_synced_hash
                        }
                        Err(err) => {
                            let lower = err.to_ascii_lowercase();
                            if lower.contains("exceeds")
                                || lower.contains("too large")
                                || lower.contains("上限")
                                || lower.contains("limit")
                            {
                                true
                            } else if lower.contains("no such file")
                                || lower.contains("not found")
                                || lower.contains("does not exist")
                                || lower.contains("550")
                            {
                                // 远端文件已不存在，放行写回
                                false
                            } else {
                                tracing::warn!(
                                    "External edit: remote conflict check failed, aborting write-back to avoid silent overwrite: {}",
                                    err
                                );
                                let _ = app_clone.emit(
                                    "files:external-file-sync-failed",
                                    serde_json::json!({
                                        "sessionId": session_id_clone.clone(),
                                        "fileName": file_name_clone.clone(),
                                        "error": format!("写回前冲突检测失败，已中止自动覆盖: {}", err)
                                    }),
                                );
                                last_mtime = post_mtime;
                                last_len = post_len;
                                continue;
                            }
                        }
                    };
                    if has_conflict {
                        tracing::warn!(
                            "External edit conflict for {}: remote changed since last sync, skipping write-back",
                            file_name_clone
                        );
                        let _ = app_clone.emit(
                            "files:external-file-sync-failed",
                            serde_json::json!({
                                "sessionId": session_id_clone.clone(),
                                "fileName": file_name_clone.clone(),
                                "error": "远端文件已被其他会话修改，已跳过本次自动保存（请手动处理冲突）"
                            }),
                        );
                        // 记录本次本地状态，避免同一变更被反复告警
                        last_mtime = post_mtime;
                        last_len = post_len;
                        continue;
                    }

                    let synced_len = new_bytes.len() as u64;

                    match backend
                        .write_bytes_bounded(&remote_path_clone, new_bytes, effective_max_size as usize)
                        .await
                    {
                        Ok(res) if res.exit_code == 0 => {
                            last_synced_hash = new_hash;
                            last_len = synced_len;
                            last_mtime = tokio::fs::metadata(&local_path_for_watch)
                                .await
                                .ok()
                                .and_then(|m| m.modified().ok())
                                .or(post_mtime);

                            let now_str = chrono::Local::now()
                                .format("%Y-%m-%d %H:%M:%S")
                                .to_string();

                            // 更新注册表中的状态
                            if let Ok(mut reg) = external_edit_registry().lock() {
                                if let Some(active) = reg.get_mut(&session_id_clone) {
                                    active.session.last_synced_at = Some(now_str.clone());
                                    active.session.last_synced_size = synced_len;
                                }
                            }

                            // 发送前端事件，通知自动同步成功
                            let _ = app_clone.emit(
                                "files:external-file-synced",
                                ExternalSyncEventPayload {
                                    session_id: session_id_clone.clone(),
                                    server_id: server_id_clone.clone(),
                                    remote_path: remote_path_clone.clone(),
                                    local_path: local_path_for_watch.to_string_lossy().to_string(),
                                    file_name: file_name_clone.clone(),
                                    size: synced_len,
                                    timestamp: now_str,
                                },
                            );
                        }
                        Ok(res) => {
                            tracing::warn!(
                                "External file auto-sync returned error: {}",
                                res.stderr
                            );
                            let _ = app_clone.emit(
                                "files:external-file-sync-failed",
                                serde_json::json!({
                                    "sessionId": session_id_clone.clone(),
                                    "fileName": file_name_clone.clone(),
                                    "error": res.stderr
                                }),
                            );
                            // 记录已处理过的文件元数据，避免未再次保存前每 1 秒无限重试与弹窗轰炸
                            last_mtime = post_mtime;
                            last_len = post_len;
                        }
                        Err(e) => {
                            tracing::error!("External file auto-sync failed: {}", e);
                            let _ = app_clone.emit(
                                "files:external-file-sync-failed",
                                serde_json::json!({
                                    "sessionId": session_id_clone.clone(),
                                    "fileName": file_name_clone.clone(),
                                    "error": e
                                }),
                            );
                            // 记录已处理过的文件元数据，避免未再次保存前每 1 秒无限重试与弹窗轰炸
                            last_mtime = post_mtime;
                            last_len = post_len;
                        }
                    }
                }
            }
        }

        // 退出循环时，清理临时目录、全局注册表并通知前端移除会话
        if let Ok(mut reg) = external_edit_registry().lock() {
            reg.remove(&session_id_clone);
        }
        if let Some(parent) = local_path_for_watch.parent() {
            let _ = tokio::fs::remove_dir_all(parent).await;
        }
        let _ = app_clone.emit(
            "files:external-file-stopped",
            serde_json::json!({
                "sessionId": session_id_clone.clone()
            }),
        );

        tracing::info!(
            "External editor watcher stopped for session {}",
            session_id_clone
        );
    });

    // 4. 启动外部编辑器打开该本地文件（放到阻塞线程池，避免 spawn 阻塞 Tokio worker）
    // 安全白名单：只接受前端可下发的 "code" / "default"，其余一律回退系统默认程序。
    // 绝不把 IPC 传入的任意字符串当作可执行文件路径启动，避免渲染进程被注入后借命令执行任意程序。
    let editor_choice = match editor_cmd.as_deref() {
        Some("code") => "code".to_string(),
        _ => "default".to_string(),
    };
    let editor_choice_for_log = editor_choice.clone();
    let local_path_for_spawn = local_path_str.clone();
    let open_res = tokio::task::spawn_blocking(move || match editor_choice.as_str() {
        "code" => crate::commands::open::open_in_vscode(&local_path_for_spawn),
        _ => crate::commands::open::open_with_default_app(&local_path_for_spawn),
    })
    .await
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
    .and_then(|r| r);

    if let Err(e) = open_res {
        tracing::warn!(
            "Spawn external editor '{}' returned error: {}, but file is cached and being watched.",
            editor_choice_for_log,
            e
        );
    }

    record_transfer_audit(
        Some(server_label),
        "外部编辑器打开",
        "success",
        Some(format!("path={}, size={}", remote_path, initial_size)),
    )
    .await;

    Ok(session_info)
}

/// 停止外部编辑器监听并清理会话
#[tauri::command]
pub async fn files_stop_external_edit(session_id: String) -> Result<bool, String> {
    let removed_local_path = {
        let mut reg = external_edit_registry()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(active) = reg.remove(&session_id) {
            active.cancel_flag.store(true, Ordering::Relaxed);
            Some(active.session.local_path)
        } else {
            None
        }
    };

    if let Some(path_str) = removed_local_path {
        let local_path = std::path::PathBuf::from(path_str);
        if let Some(parent) = local_path.parent() {
            let _ = tokio::fs::remove_dir_all(parent).await;
        }
        Ok(true)
    } else {
        Ok(false)
    }
}

/// 列出所有当前活动的外部编辑器监听会话
#[tauri::command]
pub async fn files_list_active_external_edits() -> Result<Vec<ExternalEditSession>, String> {
    let reg = external_edit_registry()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let sessions = reg.values().map(|v| v.session.clone()).collect();
    Ok(sessions)
}

/// 进程生命周期边界统一清理：停止全部 watcher 并回收临时目录。
/// 刻意只在「应用启动 / 退出」调用，不改变面板切换或标签隐藏时的监听行为。
pub fn stop_all_external_edits() {
    let active_paths: Vec<String> = {
        let mut reg = external_edit_registry()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let paths = reg
            .values_mut()
            .map(|active| {
                active.cancel_flag.store(true, Ordering::Relaxed);
                active.session.local_path.clone()
            })
            .collect();
        reg.clear();
        paths
    };

    for path_str in active_paths {
        let p = std::path::PathBuf::from(path_str);
        if let Some(parent) = p.parent() {
            let _ = std::fs::remove_dir_all(parent);
        }
    }

    // 清理上次进程异常退出遗留的临时目录。只删除 24 小时未改动的目录，
    // 避免误删同一台机器上另一个 Qshell 实例正在使用的文件。
    let root = std::env::temp_dir().join("qshell_external_edits");
    if let Ok(entries) = std::fs::read_dir(&root) {
        for entry in entries.flatten() {
            let is_stale = entry
                .metadata()
                .and_then(|m| m.modified())
                .map(|t| t.elapsed().map(|d| d.as_secs() > 86_400).unwrap_or(false))
                .unwrap_or(false);
            if is_stale {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }
}

#[cfg(test)]
mod stage3_fix_tests {
    use super::parse_modified_time_ms;

    #[test]
    fn parses_iso_bsd_busybox_and_iis_modified_times() {
        assert!(parse_modified_time_ms("2026-11-15 10:20:30").is_some());
        assert!(parse_modified_time_ms("2026-11-15 10:20").is_some());
        assert!(parse_modified_time_ms("2026-11-15T10:20:30Z").is_some());
        assert!(parse_modified_time_ms("Nov 15 10:22").is_some());
        assert!(parse_modified_time_ms("Nov  5 09:05").is_some());
        assert!(parse_modified_time_ms("Nov 15 2025").is_some());
        assert!(parse_modified_time_ms("08-11-26  02:30PM").is_some());
        assert!(parse_modified_time_ms("08-11-26 02:30AM").is_some());
        assert!(parse_modified_time_ms("").is_none());
    }

    #[test]
    fn validate_local_file_path_blocks_traversal_and_sensitive_paths() {
        use super::super::app_paths::validate_local_file_path;
        assert!(validate_local_file_path("").is_err());
        assert!(validate_local_file_path("relative/path.txt").is_err());
        let parent_traversal = std::env::temp_dir().join("a").join("..").join("b.txt");
        assert!(validate_local_file_path(&parent_traversal.to_string_lossy()).is_err());

        let db_path = std::env::temp_dir().join("qshell.db");
        assert!(validate_local_file_path(&db_path.to_string_lossy()).is_err());

        let ssh_dir = std::env::temp_dir().join(".ssh").join("id_ed25519");
        assert!(validate_local_file_path(&ssh_dir.to_string_lossy()).is_err());

        let webview_dir = std::env::temp_dir().join("EBWebView").join("Local Storage");
        assert!(validate_local_file_path(&webview_dir.to_string_lossy()).is_err());

        let safe_path = std::env::temp_dir().join("qshell-safe-test.txt");
        assert!(validate_local_file_path(&safe_path.to_string_lossy()).is_ok());
    }
}




//! 用系统默认程序打开本地文件/文件夹。
//!
//! 前端日志功能需要"在系统文件管理器中打开日志目录 / 用默认程序打开日志文件"，
//! 但 tauri-plugin-shell 的 `open` 命令默认 scope 仅放行 http(s)://、mailto:、tel:，
//! 本地路径会被拦截（报错 "failed regex validation ..."）。
//! 因此这里直接用各平台的系统原生打开器执行，Windows 侧通过 ShellExecuteW / 原生进程
//! 彻底避开 `cmd.exe /C` shell 元字符解析，消除命令注入风险。

#[cfg(not(target_os = "windows"))]
use std::process::Command;

/// 校验待打开目标字符串合法性，禁止空字符串与控制字符（含 NUL / 换行）。
fn validate_open_target(path: &str) -> std::io::Result<&str> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "打开路径不能为空",
        ));
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "路径包含非法控制字符",
        ));
    }
    Ok(trimmed)
}

/// 定位 Windows 上原生 VS Code 可执行文件（Code.exe），避免通过 `cmd /c code` 触发 shell 解析。
#[cfg(target_os = "windows")]
fn resolve_vscode_executable() -> Option<std::path::PathBuf> {
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let exe = dir.join("Code.exe");
            if exe.is_file() {
                return Some(exe);
            }
            let lower_exe = dir.join("code.exe");
            if lower_exe.is_file() {
                return Some(lower_exe);
            }
            // VS Code CLI `bin/code.cmd` 同级上级目录即为 `Code.exe`
            if dir.join("code.cmd").is_file() {
                if let Some(parent) = dir.parent() {
                    let parent_exe = parent.join("Code.exe");
                    if parent_exe.is_file() {
                        return Some(parent_exe);
                    }
                }
            }
        }
    }

    for env_key in ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(base) = std::env::var_os(env_key) {
            let candidate = std::path::PathBuf::from(base)
                .join("Programs")
                .join("Microsoft VS Code")
                .join("Code.exe");
            if candidate.is_file() {
                return Some(candidate);
            }
            let direct = std::path::PathBuf::from(std::env::var_os(env_key)?)
                .join("Microsoft VS Code")
                .join("Code.exe");
            if direct.is_file() {
                return Some(direct);
            }
        }
    }

    None
}

/// 使用系统默认关联程序打开指定路径（文件或文件夹），不经过 shell 解释器。
pub(crate) fn open_with_default_app(path: &str) -> std::io::Result<()> {
    let target = validate_open_target(path)?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let wide_op: Vec<u16> = std::ffi::OsStr::new("open")
            .encode_wide()
            .chain(Some(0))
            .collect();
        let wide_file: Vec<u16> = std::ffi::OsStr::new(target)
            .encode_wide()
            .chain(Some(0))
            .collect();
        // 安全：以字面宽字符传给 ShellExecuteW，不经过 cmd.exe，& | ^ % 等元字符不会被解释
        let rc = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                wide_op.as_ptr(),
                wide_file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if (rc as isize) <= 32 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open").arg(target).spawn().map(|_| ())
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        Command::new("xdg-open").arg(target).spawn().map(|_| ())
    }
}

/// 使用 VS Code 打开本地文件；Windows 下直接启动 `Code.exe`，找不到时安全回退默认关联程序。
pub(crate) fn open_in_vscode(path: &str) -> std::io::Result<()> {
    let target = validate_open_target(path)?;

    #[cfg(target_os = "windows")]
    {
        if let Some(code_exe) = resolve_vscode_executable() {
            return std::process::Command::new(code_exe)
                .arg(target)
                .spawn()
                .map(|_| ());
        }
        open_with_default_app(target)
    }

    #[cfg(not(target_os = "windows"))]
    {
        Command::new("code").arg(target).spawn().map(|_| ())
    }
}

/// 用系统默认关联程序打开指定路径（文件或文件夹）。
#[tauri::command]
pub fn open_path(path: String) -> Result<(), String> {
    let raw = validate_open_target(&path).map_err(|e| format!("打开失败：{}", e))?;

    // 防御性处理：若传入的是 file:// 形式的 URL，还原为普通路径。
    let normalized = if let Some(stripped) = raw.strip_prefix("file://") {
        if cfg!(windows) {
            // Windows 形如 file:///C:/a/b -> 去掉前缀与首斜杠后转成反斜杠
            stripped.trim_start_matches('/').replace('/', "\\")
        } else {
            // Linux/macOS 形如 file:///home/a/b -> 直接保留 /home/a/b
            stripped.to_string()
        }
    } else {
        raw.to_string()
    };

    open_with_default_app(&normalized)
        .map_err(|e| format!("无法打开路径：{}（{}）", normalized, e))
}

#[cfg(test)]
mod tests {
    use super::validate_open_target;

    #[test]
    fn rejects_empty_and_control_characters() {
        assert!(validate_open_target("").is_err());
        assert!(validate_open_target("   \t  ").is_err());
        assert!(validate_open_target("C:\\temp\\a\0b.txt").is_err());
        assert!(validate_open_target("C:\\temp\\a\nb.txt").is_err());
        assert!(validate_open_target("C:\\temp\\a\rb.txt").is_err());
    }

    #[test]
    fn accepts_paths_with_spaces_and_shell_punctuation_without_shell_interpretation() {
        assert_eq!(
            validate_open_target(r"C:\Users\demo\my & file (1) %test%.txt").unwrap(),
            r"C:\Users\demo\my & file (1) %test%.txt"
        );
    }
}

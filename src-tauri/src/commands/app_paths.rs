// 应用数据目录解析与本地录制/导出文件 I/O commands
// 统一由 Rust 原生文件系统执行，避免 Linux/Ubuntu 下 tauri-plugin-fs 的
// deny-webview-data-linux ($APPLOCALDATA/** == $APPDATA/**) 规则误拦。

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use tauri::{AppHandle, Manager};

fn validate_subdir(subdir: &str) -> Result<&str, String> {
    let trimmed = subdir.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
    {
        return Err(format!("Invalid appData subdirectory: {subdir}"));
    }
    Ok(trimmed)
}

fn is_forbidden_sensitive_path(path: &Path) -> bool {
    for comp in path.components() {
        if let Component::Normal(os_str) = comp {
            let s = os_str.to_string_lossy();
            if s.eq_ignore_ascii_case(".ssh")
                || s.eq_ignore_ascii_case("EBWebView")
                || s.eq_ignore_ascii_case("webkitgtk")
                || s.eq_ignore_ascii_case("LocalStorage")
                || s.eq_ignore_ascii_case("IndexedDB")
            {
                return true;
            }
        }
    }
    if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
        let lower = name.to_ascii_lowercase();
        if lower.starts_with("qshell.db") || lower == "known_hosts" {
            return true;
        }
    }
    false
}

pub(crate) fn validate_local_file_path(raw_path: &str) -> Result<PathBuf, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("File path is empty".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err(format!("File path must be absolute: {trimmed}"));
    }
    if path
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(format!("Parent directory traversal is not allowed: {trimmed}"));
    }
    if is_forbidden_sensitive_path(&path) {
        return Err(format!("Access to sensitive path is denied: {trimmed}"));
    }
    if let Some(parent) = path.parent() {
        if parent.exists() {
            if let Ok(canon_parent) = fs::canonicalize(parent) {
                let candidate = match path.file_name() {
                    Some(name) => canon_parent.join(name),
                    None => canon_parent,
                };
                if is_forbidden_sensitive_path(&candidate) {
                    return Err(format!("Access to sensitive path is denied: {trimmed}"));
                }
            }
        }
    }
    if path.exists() {
        if let Ok(canon) = fs::canonicalize(&path) {
            if is_forbidden_sensitive_path(&canon) {
                return Err(format!("Access to sensitive path is denied: {trimmed}"));
            }
        }
    }
    Ok(path)
}

pub(crate) fn percent_decode_utf8(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("Invalid percent-encoded path".to_string());
            }
            let hex_str = std::str::from_utf8(&bytes[i + 1..i + 3])
                .map_err(|_| "Invalid percent-encoded UTF-8".to_string())?;
            let val = u8::from_str_radix(hex_str, 16)
                .map_err(|_| "Invalid hex sequence in path".to_string())?;
            out.push(val);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "Path is not valid UTF-8".to_string())
}

/// 解析 `<appDataDir>/<subdir>` 并按需自动创建目录
#[tauri::command]
pub async fn app_resolve_subdir(
    app: AppHandle,
    subdir: String,
    ensure_exists: bool,
) -> Result<String, String> {
    let clean = validate_subdir(&subdir)?.to_string();
    tokio::task::spawn_blocking(move || {
        let base = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("Failed to get app_data_dir: {}", e))?;
        let target = base.join(clean);
        if ensure_exists && !target.exists() {
            fs::create_dir_all(&target)
                .map_err(|e| format!("Failed to create directory {}: {}", target.display(), e))?;
        }
        Ok(target.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// 确保用户指定的绝对目录存在
#[tauri::command]
pub async fn app_ensure_dir(path: String) -> Result<String, String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err("Directory path is empty".to_string());
    }
    let pb = PathBuf::from(&trimmed);
    if !pb.is_absolute()
        || pb
            .components()
            .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(format!("Invalid directory path: {trimmed}"));
    }
    if is_forbidden_sensitive_path(&pb) {
        return Err(format!("Access to sensitive path is denied: {trimmed}"));
    }
    tokio::task::spawn_blocking(move || {
        if !pb.exists() {
            fs::create_dir_all(&pb)
                .map_err(|e| format!("Failed to create directory {}: {}", pb.display(), e))?;
        }
        Ok(trimmed)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// 写入或追加本地 UTF-8 文本文件（用于会话录制、审计日志与快照导出）
#[tauri::command]
pub async fn app_write_text_file(
    path: String,
    content: String,
    append: bool,
) -> Result<(), String> {
    let target = validate_local_file_path(&path)?;
    tokio::task::spawn_blocking(move || {
        if let Some(parent) = target.parent() {
            if !parent.exists() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed to create parent directory: {}", e))?;
            }
        }
        if append {
            let mut file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&target)
                .map_err(|e| format!("Failed to open file for append: {}", e))?;
            file.write_all(content.as_bytes())
                .map_err(|e| format!("Failed to append file: {}", e))?;
        } else {
            fs::write(&target, content.as_bytes())
                .map_err(|e| format!("Failed to write file: {}", e))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// 写入本地二进制文件（原始二进制 IPC 传输，用于串口原始记录导出等）
#[tauri::command]
pub async fn app_write_binary_file(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let encoded_path = request
        .headers()
        .get("x-file-path")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "Missing x-file-path header".to_string())?;
    let path = percent_decode_utf8(encoded_path)?;
    let target = validate_local_file_path(&path)?;

    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => raw.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("Expected raw binary payload for app_write_binary_file".to_string());
        }
    };

    tokio::task::spawn_blocking(move || {
        if let Some(parent) = target.parent() {
            if !parent.exists() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed to create parent directory: {}", e))?;
            }
        }
        fs::write(&target, &bytes).map_err(|e| format!("Failed to write binary file: {}", e))
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// 读取本地 UTF-8 文本文件（用于会话回放与日志读取）
#[tauri::command]
pub async fn app_read_text_file(path: String) -> Result<String, String> {
    let target = validate_local_file_path(&path)?;
    tokio::task::spawn_blocking(move || {
        fs::read_to_string(&target).map_err(|e| format!("Failed to read file: {}", e))
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// 读取本地二进制文件（用于会话回放读取分卷日志）
#[tauri::command]
pub async fn app_read_binary_file(path: String) -> Result<tauri::ipc::Response, String> {
    let target = validate_local_file_path(&path)?;
    let bytes = tokio::task::spawn_blocking(move || {
        fs::read(&target).map_err(|e| format!("Failed to read binary file: {}", e))
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::{percent_decode_utf8, validate_local_file_path, validate_subdir};

    #[test]
    fn validates_clean_subdirs() {
        assert_eq!(validate_subdir("recordings").unwrap(), "recordings");
        assert_eq!(validate_subdir("exports").unwrap(), "exports");
        assert!(validate_subdir("").is_err());
        assert!(validate_subdir("../etc").is_err());
        assert!(validate_subdir("a/b").is_err());
    }

    #[test]
    fn rejects_sensitive_or_traversal_paths() {
        let base = std::env::temp_dir();
        assert!(validate_local_file_path("").is_err());
        assert!(validate_local_file_path("relative/path.log").is_err());
        let traversal = base.join("recordings").join("..").join("secret.txt");
        assert!(validate_local_file_path(&traversal.to_string_lossy()).is_err());
        let db_path = base.join("qshell.db");
        assert!(validate_local_file_path(&db_path.to_string_lossy()).is_err());
        let ssh_dir = base.join(".ssh").join("id_rsa");
        assert!(validate_local_file_path(&ssh_dir.to_string_lossy()).is_err());
        let ok_path = base.join("recordings").join("session.jsonl");
        assert!(validate_local_file_path(&ok_path.to_string_lossy()).is_ok());
    }

    #[test]
    fn decodes_utf8_percent_encoded_paths() {
        let decoded = percent_decode_utf8("C%3A%5C%E7%94%A8%E6%88%B7%5Csession.log").unwrap();
        assert_eq!(decoded, "C:\\用户\\session.log");
    }
}

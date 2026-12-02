// 终端自定义背景图片、视频媒体库管理与云端同步 commands

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncBackgroundItem {
    pub name: String,
    pub media_type: String, // "image" or "video"
    pub data_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserBackgroundItem {
    pub id: String,
    pub name: String,
    pub path: String,
    pub media_type: String, // "image" or "video"
}

const MAX_SINGLE_MEDIA_BYTES: u64 = 15 * 1024 * 1024; // 单个同步文件上限 15MB
const MAX_TOTAL_MEDIA_BYTES: usize = 50 * 1024 * 1024; // 累计同步媒体上限 50MB
const MAX_VIDEO_UPLOAD_BYTES: usize = 10 * 1024 * 1024; // 视频背景上限 10MB
const MAX_LIBRARY_IMAGE_BYTES: usize = 20 * 1024 * 1024; // 图片库单图上限 20MB

const VIDEO_EXTENSIONS: &[&str] = &[".mp4", ".webm", ".ogv", ".mov"];
const IMAGE_EXTENSIONS: &[&str] = &[
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg",
    ".avif", ".ico", ".tif", ".tiff", ".heic", ".heif",
];

fn classify_media_type(file_name: &str) -> Option<&'static str> {
    let lower = file_name.to_ascii_lowercase();
    if VIDEO_EXTENSIONS.iter().any(|ext| lower.ends_with(ext)) {
        Some("video")
    } else if IMAGE_EXTENSIONS.iter().any(|ext| lower.ends_with(ext)) {
        Some("image")
    } else {
        None
    }
}

fn sanitize_stem(raw_name: &str) -> String {
    let without_ext = raw_name
        .rsplit_once('.')
        .map(|(stem, _)| stem)
        .unwrap_or(raw_name);
    let sanitized: String = without_ext
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = sanitized.trim_matches('.');
    if trimmed.is_empty() {
        return "img".to_string();
    }
    let len = trimmed.len();
    if len > 40 {
        trimmed[len - 40..].to_string()
    } else {
        trimmed.to_string()
    }
}

fn base36_u64(mut n: u64) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".to_string();
    }
    let mut buf = Vec::new();
    while n > 0 {
        buf.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    buf.reverse();
    String::from_utf8(buf).unwrap_or_else(|_| "0".to_string())
}

fn generate_unique_id() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let rand_suffix = (rand::random::<u32>() as u64) % 1_679_616; // 36^4
    format!("{}{:0>4}", base36_u64(millis), base36_u64(rand_suffix))
}

fn get_backgrounds_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app_data_dir: {}", e))?
        .join("backgrounds");
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| format!("Failed to create backgrounds dir: {}", e))?;
    }
    Ok(dir)
}

fn is_path_inside_backgrounds_dir(dir: &Path, target: &Path) -> bool {
    if target
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return false;
    }
    let Ok(canon_dir) = fs::canonicalize(dir) else {
        return false;
    };
    let Some(parent) = target.parent() else {
        return false;
    };
    let Ok(canon_parent) = fs::canonicalize(parent) else {
        return false;
    };
    if canon_parent != canon_dir {
        return false;
    }
    if target.exists() {
        if let Ok(canon_target) = fs::canonicalize(target) {
            return canon_target.parent() == Some(canon_dir.as_path());
        }
        return false;
    }
    true
}

/// 列出用户背景媒体库（供设置弹窗内图片库/视频选择，绕过前端 plugin-fs 在 Linux 下的 $APPLOCALDATA 限制）
#[tauri::command]
pub async fn backgrounds_list(app: AppHandle) -> Result<Vec<UserBackgroundItem>, String> {
    tokio::task::spawn_blocking(move || {
        let dir = get_backgrounds_dir(&app)?;
        let mut items = Vec::new();

        let entries = match fs::read_dir(&dir) {
            Ok(e) => e,
            Err(_) => return Ok(items),
        };

        for entry in entries.filter_map(|e| e.ok()) {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let Some(media_type) = classify_media_type(file_name) else {
                continue;
            };
            items.push(UserBackgroundItem {
                id: file_name.to_string(),
                name: file_name.to_string(),
                path: path.to_string_lossy().to_string(),
                media_type: media_type.to_string(),
            });
        }

        items.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(items)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// 保存用户上传的背景图片或视频到 appDataDir/backgrounds/（原始二进制 IPC 传输，避免 Base64/JSON 膨胀）
#[tauri::command]
pub async fn backgrounds_save(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let kind = request
        .headers()
        .get("x-bg-kind")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let ext_raw = request
        .headers()
        .get("x-bg-ext")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let name_base = request
        .headers()
        .get("x-bg-name-base")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("img")
        .to_string();

    let ext = if ext_raw.starts_with('.') {
        ext_raw
    } else if !ext_raw.is_empty() {
        format!(".{ext_raw}")
    } else {
        return Err("Missing file extension".to_string());
    };

    if ext.len() > 16 || ext.contains('/') || ext.contains('\\') {
        return Err(format!("Invalid file extension: {ext}"));
    }

    let expected_kind = classify_media_type(&format!("file{ext}"))
        .ok_or_else(|| format!("Unsupported media extension: {ext}"))?;
    if kind != expected_kind {
        return Err(format!("Media kind mismatch: expected {expected_kind}, got {kind}"));
    }

    let max_bytes = if kind == "video" {
        MAX_VIDEO_UPLOAD_BYTES
    } else {
        MAX_LIBRARY_IMAGE_BYTES
    };

    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw) => raw.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("Expected raw binary payload for backgrounds_save".to_string());
        }
    };

    if bytes.len() > max_bytes {
        return Err(format!(
            "File size exceeds limit ({} bytes > {} bytes)",
            bytes.len(),
            max_bytes
        ));
    }

    tokio::task::spawn_blocking(move || {
        let dir = get_backgrounds_dir(&app)?;
        let id = generate_unique_id();
        let filename = if kind == "video" {
            format!("bg-{id}{ext}")
        } else {
            let safe_base = sanitize_stem(&name_base);
            format!("lib-{id}-{safe_base}{ext}")
        };
        let target_path = dir.join(&filename);
        if let Err(err) = fs::write(&target_path, &bytes) {
            let _ = fs::remove_file(&target_path);
            return Err(format!(
                "Failed to write background file ({}): {}",
                target_path.display(),
                err
            ));
        }
        Ok(target_path.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// 删除 appDataDir/backgrounds/ 下的指定背景文件
#[tauri::command]
pub async fn backgrounds_delete(app: AppHandle, path: String) -> Result<(), String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Ok(());
    }
    tokio::task::spawn_blocking(move || {
        let dir = get_backgrounds_dir(&app)?;
        let target = PathBuf::from(&trimmed);
        if !is_path_inside_backgrounds_dir(&dir, &target) {
            return Err("Path is outside backgrounds directory".to_string());
        }
        if target.is_file() {
            if let Err(err) = fs::remove_file(&target) {
                if err.kind() != std::io::ErrorKind::NotFound {
                    return Err(format!("Failed to delete background file: {}", err));
                }
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// 列出所有自定义终端背景图片和视频并编码为 Base64（供端到端零知识云同步）
#[tauri::command]
pub async fn backgrounds_list_for_sync(app: AppHandle) -> Result<Vec<SyncBackgroundItem>, String> {
    tokio::task::spawn_blocking(move || {
        let dir = get_backgrounds_dir(&app)?;
        let mut items = Vec::new();
        let mut total_bytes = 0usize;

        let entries = match fs::read_dir(&dir) {
            Ok(e) => e,
            Err(_) => return Ok(items),
        };

        for entry in entries.filter_map(|e| e.ok()) {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            if meta.len() > MAX_SINGLE_MEDIA_BYTES {
                continue;
            }
            if total_bytes + (meta.len() as usize) > MAX_TOTAL_MEDIA_BYTES {
                break;
            }

            let file_name = match path.file_name().and_then(|n| n.to_str()) {
                Some(name) => name.to_string(),
                None => continue,
            };

            let Some(media_type) = classify_media_type(&file_name) else {
                continue;
            };

            let data = match fs::read(&path) {
                Ok(d) => d,
                Err(_) => continue,
            };
            total_bytes += data.len();

            let b64 = BASE64.encode(&data);
            items.push(SyncBackgroundItem {
                name: file_name,
                media_type: media_type.to_string(),
                data_base64: b64,
            });
        }

        Ok(items)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

/// 批量还原背景图片与视频文件至本地 appDataDir/backgrounds/
#[tauri::command]
pub async fn backgrounds_restore(
    app: AppHandle,
    items: Vec<SyncBackgroundItem>,
) -> Result<usize, String> {
    tokio::task::spawn_blocking(move || {
        let dir = get_backgrounds_dir(&app)?;
        let mut restored = 0usize;

        for item in items {
            let file_name = PathBuf::from(&item.name)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_string();
            if file_name.is_empty() || file_name.starts_with('.') {
                continue;
            }

            // 安全防御：严格限制仅允许图片与视频后缀，防止任意文件写入 (CWE-434)
            if classify_media_type(&file_name).is_none() {
                continue;
            }

            let target_path = dir.join(&file_name);
            if let Ok(bytes) = BASE64.decode(item.data_base64.trim()) {
                // 单文件大小不超过上限
                if bytes.len() > MAX_SINGLE_MEDIA_BYTES as usize {
                    continue;
                }
                if fs::write(&target_path, bytes).is_ok() {
                    restored += 1;
                }
            }
        }

        Ok(restored)
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::{
        classify_media_type, generate_unique_id, is_path_inside_backgrounds_dir, sanitize_stem,
    };
    use std::fs;

    #[test]
    fn generates_no_whitespace_unique_ids() {
        for _ in 0..100 {
            let id = generate_unique_id();
            assert!(!id.contains(' '));
            assert!(id.chars().all(|c| c.is_ascii_alphanumeric()));
        }
    }

    #[test]
    fn classifies_supported_images_and_videos() {
        assert_eq!(classify_media_type("wall.WEBP"), Some("image"));
        assert_eq!(classify_media_type("clip.mp4"), Some("video"));
        assert_eq!(classify_media_type("clip.MOV"), Some("video"));
        assert_eq!(classify_media_type("script.sh"), None);
    }

    #[test]
    fn sanitizes_non_ascii_and_long_stems() {
        assert_eq!(sanitize_stem("桌面壁纸!.png"), "_____");
        assert_eq!(sanitize_stem("..."), "img");
        let long_name = format!("{}.jpg", "a".repeat(60));
        assert_eq!(sanitize_stem(&long_name).len(), 40);
    }

    #[test]
    fn blocks_delete_outside_backgrounds_dir() {
        let tmp = std::env::temp_dir().join("qshell-bg-test-scope");
        let bg_dir = tmp.join("backgrounds");
        let outside = tmp.join("other.png");
        let _ = fs::create_dir_all(&bg_dir);
        let _ = fs::write(&outside, b"x");
        let inside = bg_dir.join("ok.png");
        let _ = fs::write(&inside, b"x");

        assert!(is_path_inside_backgrounds_dir(&bg_dir, &inside));
        assert!(!is_path_inside_backgrounds_dir(&bg_dir, &outside));
        assert!(!is_path_inside_backgrounds_dir(
            &bg_dir,
            &bg_dir.join("../other.png")
        ));

        let _ = fs::remove_dir_all(&tmp);
    }
}

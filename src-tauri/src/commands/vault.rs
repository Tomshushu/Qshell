// 通用加密凭据密库（Encrypted Secret Vault）commands
//
// 用于安全持久化同步令牌、主密码、AI Provider API Key、Supabase Session 等前端敏感凭据，
// 底层使用系统 Keychain 中的 32 字节 master_key + AES-256-GCM 加密后写入 SQLite `secret_vault` 表，
// 替代明文落盘的 WebView localStorage。

use std::collections::HashMap;

use crate::db;

/// 读取并解密密库中的全部键值对（桌面端启动水合用）
#[tauri::command]
pub async fn vault_get_all() -> Result<HashMap<String, String>, String> {
    tokio::task::spawn_blocking(db::vault_get_all)
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}

/// 写入或更新密库中的单个凭据（传入空字符串表示删除）
#[tauri::command]
pub async fn vault_set(key: String, value: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || db::vault_set(&key, &value))
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}

/// 原子批量写入密库条目（用于首次升级从 legacy localStorage 一次性安全迁移）
#[tauri::command]
pub async fn vault_set_many(entries: HashMap<String, String>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || db::vault_set_many(entries))
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}

/// 删除密库中的指定凭据
#[tauri::command]
pub async fn vault_delete(key: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || db::vault_delete(&key))
        .await
        .map_err(|e| format!("Task join error: {}", e))?
}

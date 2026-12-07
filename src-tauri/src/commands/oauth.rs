/// 前端在桌面端发起 OAuth 登录前调用，开启短期一次性回环接收窗口。
#[tauri::command]
pub fn oauth_prepare_login() {
    crate::oauth::arm_login_window();
}

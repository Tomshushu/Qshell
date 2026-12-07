use rand::RngCore;
use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const OAUTH_LOOPBACK_ADDR: &str = "127.0.0.1:45678";
const LOGIN_WINDOW_TTL: Duration = Duration::from_secs(10 * 60);
const NONCE_TTL: Duration = Duration::from_secs(5 * 60);
const MAX_PENDING_NONCES: usize = 8;

#[derive(Default)]
struct OAuthLoopbackState {
    /// 桌面端显式发起 OAuth 登录后的有效时间窗口，防止外部恶意页面在未发起登录时伪造 /callback 重定向
    login_deadline: Option<Instant>,
    /// 单次有效回传校验 nonce（仅同源 /callback 页注入并随 POST /auth-token 消费一次）
    nonces: VecDeque<(String, Instant)>,
}

impl OAuthLoopbackState {
    fn purge_expired(&mut self, now: Instant) {
        if self.login_deadline.is_some_and(|dl| dl <= now) {
            self.login_deadline = None;
        }
        self.nonces.retain(|(_, exp)| *exp > now);
    }

    fn arm_login_window(&mut self, now: Instant) {
        self.purge_expired(now);
        self.login_deadline = Some(now + LOGIN_WINDOW_TTL);
    }

    fn is_login_active(&mut self, now: Instant) -> bool {
        self.purge_expired(now);
        self.login_deadline.is_some()
    }

    fn issue_nonce(&mut self, now: Instant) -> Option<String> {
        if !self.is_login_active(now) {
            return None;
        }
        while self.nonces.len() >= MAX_PENDING_NONCES {
            self.nonces.pop_front();
        }
        let mut bytes = [0u8; 16];
        rand::rngs::OsRng.fill_bytes(&mut bytes);
        let nonce = hex::encode(bytes);
        self.nonces.push_back((nonce.clone(), now + NONCE_TTL));
        Some(nonce)
    }

    fn consume_nonce(&mut self, candidate: &str, now: Instant) -> bool {
        self.purge_expired(now);
        if candidate.is_empty() || self.login_deadline.is_none() {
            return false;
        }
        if let Some(pos) = self.nonces.iter().position(|(n, _)| n == candidate) {
            self.nonces.remove(pos);
            self.login_deadline = None;
            self.nonces.clear();
            return true;
        }
        false
    }
}

fn oauth_state() -> &'static Mutex<OAuthLoopbackState> {
    static STATE: OnceLock<Mutex<OAuthLoopbackState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(OAuthLoopbackState::default()))
}

/// 开启短期一次性 OAuth 回环接收窗口，供桌面端发起登录前调用。
pub(crate) fn arm_login_window() {
    let mut state = oauth_state().lock().unwrap_or_else(|e| e.into_inner());
    state.arm_login_window(Instant::now());
}

fn split_http_head_body(raw: &str) -> (&str, &str) {
    match raw.split_once("\r\n\r\n") {
        Some((head, body)) => (head, body),
        None => (raw, ""),
    }
}

fn extract_header_value<'a>(head: &'a str, header_name: &str) -> Option<&'a str> {
    for line in head.lines().skip(1) {
        if let Some((name, value)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case(header_name) {
                return Some(value.trim());
            }
        }
    }
    None
}

fn is_allowed_loopback_host(host: &str) -> bool {
    matches!(
        host.trim().to_ascii_lowercase().as_str(),
        "127.0.0.1:45678" | "localhost:45678"
    )
}

fn is_allowed_loopback_origin(origin: &str) -> bool {
    matches!(
        origin.trim().trim_end_matches('/').to_ascii_lowercase().as_str(),
        "http://127.0.0.1:45678" | "http://localhost:45678"
    )
}

fn build_http_response(
    status: &str,
    content_type: &str,
    allowed_origin: Option<&str>,
    body: &str,
) -> Vec<u8> {
    let mut headers = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\n",
        body.len()
    );
    if let Some(origin) = allowed_origin {
        headers.push_str(&format!(
            "Access-Control-Allow-Origin: {origin}\r\nVary: Origin\r\n"
        ));
    }
    headers.push_str("\r\n");
    headers.push_str(body);
    headers.into_bytes()
}

/// 启动本地 OAuth 授权回环监听服务（监听 127.0.0.1:45678）。
/// 当外部浏览器或 OAuth 窗口完成授权时，仅在桌面端主动发起登录的窗口期内签发同源一次性 nonce，
/// 并校验 Host / Origin / Nonce 后接收 Token 唤醒主窗口，防止任意第三方网页跨站注入伪造会话。
pub fn start_oauth_loopback(app_handle: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let listener = match TcpListener::bind(OAUTH_LOOPBACK_ADDR).await {
            Ok(l) => l,
            Err(e) => {
                eprintln!(
                    "[OAuth Loopback] Failed to bind {}: {}",
                    OAUTH_LOOPBACK_ADDR, e
                );
                return;
            }
        };

        loop {
            let (mut socket, _) = match listener.accept().await {
                Ok(conn) => conn,
                Err(_) => continue,
            };

            let app = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                let mut buf = [0u8; 8192];
                let n = match socket.read(&mut buf).await {
                    Ok(n) if n > 0 => n,
                    _ => return,
                };

                let req = String::from_utf8_lossy(&buf[..n]);
                let (head, body) = split_http_head_body(&req);
                let host_ok = extract_header_value(head, "Host")
                    .map(is_allowed_loopback_host)
                    .unwrap_or(false);
                if !host_ok {
                    let res = build_http_response(
                        "403 Forbidden",
                        "application/json",
                        None,
                        r#"{"error":"forbidden_host"}"#,
                    );
                    let _ = socket.write_all(&res).await;
                    return;
                }

                let origin = extract_header_value(head, "Origin");
                let allowed_origin = origin.filter(|o| is_allowed_loopback_origin(o));

                // 处理 CORS preflight OPTIONS 请求（仅放行精确回环同源，不再返回通配符 *）
                if head.starts_with("OPTIONS") {
                    let response = if let Some(valid_origin) = allowed_origin {
                        format!(
                            "HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: {valid_origin}\r\nAccess-Control-Allow-Methods: POST, GET, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type, X-Qshell-OAuth-Nonce\r\nVary: Origin\r\nContent-Length: 0\r\n\r\n"
                        )
                    } else {
                        "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n".to_string()
                    };
                    let _ = socket.write_all(response.as_bytes()).await;
                    return;
                }

                // 处理 POST /auth-token（要求精确 Origin 校验 + 单次有效 CSRF Nonce）
                if head.starts_with("POST /auth-token") {
                    if let Some(o) = origin {
                        if !is_allowed_loopback_origin(o) {
                            let res = build_http_response(
                                "403 Forbidden",
                                "application/json",
                                None,
                                r#"{"error":"forbidden_origin"}"#,
                            );
                            let _ = socket.write_all(&res).await;
                            return;
                        }
                    }

                    let nonce = extract_header_value(head, "X-Qshell-OAuth-Nonce").unwrap_or("");
                    let nonce_valid = {
                        let mut state = oauth_state().lock().unwrap_or_else(|e| e.into_inner());
                        state.consume_nonce(nonce, Instant::now())
                    };
                    if !nonce_valid {
                        let res = build_http_response(
                            "403 Forbidden",
                            "application/json",
                            allowed_origin,
                            r#"{"error":"invalid_or_expired_oauth_nonce"}"#,
                        );
                        let _ = socket.write_all(&res).await;
                        return;
                    }

                    if !body.trim().is_empty() {
                        let _ = app.emit("oauth-session-payload", body.trim().to_string());
                        if let Some(oauth_win) = app.get_webview_window("qshell-oauth") {
                            let _ = oauth_win.destroy();
                        }
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.unminimize();
                            let _ = win.set_focus();
                        }
                    }

                    let res = build_http_response(
                        "200 OK",
                        "application/json",
                        allowed_origin,
                        r#"{"success":true}"#,
                    );
                    let _ = socket.write_all(&res).await;
                    return;
                }

                // 处理 GET /focus (仅在有效同源下唤醒主窗口)
                if head.starts_with("GET /focus") {
                    if let Some(win) = app.get_webview_window("main") {
                        let _ = win.show();
                        let _ = win.unminimize();
                        let _ = win.set_focus();
                    }
                    let res = build_http_response(
                        "200 OK",
                        "application/json",
                        allowed_origin,
                        r#"{"focused":true}"#,
                    );
                    let _ = socket.write_all(&res).await;
                    return;
                }

                // 处理 GET /callback 或 GET / (同源回调页，禁止跨域读取响应以保护内联 nonce)
                if head.starts_with("GET /callback")
                    || head.starts_with("GET / ")
                    || head.starts_with("GET /?")
                {
                    let issued_nonce = {
                        let mut state = oauth_state().lock().unwrap_or_else(|e| e.into_inner());
                        state.issue_nonce(Instant::now())
                    };

                    let Some(nonce) = issued_nonce else {
                        let denied_html = r#"<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Qshell Auth Expired</title></head>
<body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#0c0a09;color:#f2f2f2;text-align:center;">
  <div style="background:#1c1917;border:1px solid #292524;border-radius:16px;padding:32px;max-width:420px;">
    <h2 style="margin:0 0 8px;color:#f59e0b;">授权会话未激活或已过期</h2>
    <p style="margin:0;font-size:13px;color:#a8a29e;line-height:1.6;">请在 Qshell 桌面客户端内重新点击登录后再完成授权跳转。</p>
  </div>
</body>
</html>"#;
                        let res = build_http_response(
                            "403 Forbidden",
                            "text/html; charset=utf-8",
                            None,
                            denied_html,
                        );
                        let _ = socket.write_all(&res).await;
                        return;
                    };

                    let html = format!(
                        r#"<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Qshell 登录成功</title>
  <style>
    body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #0c0a09; color: #f2f2f2; text-align: center; }}
    .card {{ background: #1c1917; border: 1px solid #292524; border-radius: 16px; padding: 40px 32px; max-width: 400px; box-shadow: 0 20px 40px rgba(0,0,0,0.6); }}
    .icon {{ font-size: 44px; margin-bottom: 12px; }}
    h2 {{ margin: 0 0 8px; font-size: 20px; color: #10b981; }}
    p {{ margin: 0; font-size: 13px; color: #a8a29e; line-height: 1.6; }}
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">🎉</div>
    <h2>GitHub 授权成功</h2>
    <p id="msg">正在同步登录态并返回 Qshell 客户端...</p>
  </div>
  <script>
    const hash = window.location.hash || window.location.search;
    if (hash) {{
      fetch('/auth-token', {{
        method: 'POST',
        headers: {{
          'Content-Type': 'application/json',
          'X-Qshell-OAuth-Nonce': '{nonce}'
        }},
        body: hash
      }}).then((res) => {{
        if (!res.ok) throw new Error('rejected');
        document.getElementById('msg').innerText = '登录成功！您可以关闭此页面并返回 Qshell 客户端。';
        setTimeout(() => window.close(), 1500);
      }}).catch(() => {{
        document.getElementById('msg').innerText = '登录凭证校验失败或已超时，请返回 Qshell 客户端重试。';
      }});
    }}
  </script>
</body>
</html>"#
                    );
                    let res = build_http_response(
                        "200 OK",
                        "text/html; charset=utf-8",
                        None,
                        &html,
                    );
                    let _ = socket.write_all(&res).await;
                    return;
                }

                let res = build_http_response("404 Not Found", "text/plain", None, "");
                let _ = socket.write_all(&res).await;
            });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_and_origin_validation_accepts_only_loopback_port() {
        assert!(is_allowed_loopback_host("127.0.0.1:45678"));
        assert!(is_allowed_loopback_host("localhost:45678"));
        assert!(!is_allowed_loopback_host("evil.com:45678"));
        assert!(!is_allowed_loopback_host("127.0.0.1:8080"));

        assert!(is_allowed_loopback_origin("http://127.0.0.1:45678"));
        assert!(is_allowed_loopback_origin("http://localhost:45678/"));
        assert!(!is_allowed_loopback_origin("https://evil.com"));
        assert!(!is_allowed_loopback_origin("null"));
    }

    #[test]
    fn loopback_state_requires_armed_login_and_single_use_nonce() {
        let mut state = OAuthLoopbackState::default();
        let now = Instant::now();

        // 未主动发起登录时拒绝签发 nonce 与接收 token
        assert!(state.issue_nonce(now).is_none());
        assert!(!state.consume_nonce("anything", now));

        // 发起登录后签发一次性 nonce，仅可消费一次
        state.arm_login_window(now);
        let nonce = state.issue_nonce(now).expect("expected nonce");
        assert!(!state.consume_nonce("wrong-nonce", now));
        assert!(state.consume_nonce(&nonce, now));
        assert!(!state.consume_nonce(&nonce, now));
        assert!(state.issue_nonce(now).is_none());
    }
}

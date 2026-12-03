// 常驻会话录制写入引擎（方案二）：
// 由专用后台线程常驻打开 `.log.txt` 分卷与 `.session.jsonl` 索引文件（64KB BufWriter + 1s 定时刷盘），
// 将 ANSI 剥离、UTF-8 边界分卷切分与双文件写入下沉到 Rust，避免高频日志流每批重复 canonicalize/open/close
// 以及 JS 主线程字符串爆内存。

use std::borrow::Cow;
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{sync_channel, RecvTimeoutError, SyncSender};
use std::sync::{Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};
use tokio::sync::oneshot;

use super::app_paths::{percent_decode_utf8, validate_local_file_path};

const WRITER_BUFFER_CAPACITY: usize = 64 * 1024;
const WRITER_QUEUE_CAPACITY: usize = 256;
const WRITER_FLUSH_INTERVAL: Duration = Duration::from_secs(1);
const WRITER_POLL_TIMEOUT: Duration = Duration::from_millis(500);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingFileStatus {
    pub recording_id: String,
    pub part: u32,
    pub path: String,
    pub session_path: String,
    pub bytes: u64,
}

enum RecordingMsg {
    AppendOutput {
        payload: Vec<u8>,
        strip_ansi: bool,
        at_ms: i64,
        reply: oneshot::Sender<Result<RecordingFileStatus, String>>,
    },
    AppendEvent {
        event_line: String,
        reply: oneshot::Sender<Result<(), String>>,
    },
    Flush {
        reply: oneshot::Sender<Result<RecordingFileStatus, String>>,
    },
    Close {
        final_event_line: Option<String>,
        reply: std::sync::mpsc::SyncSender<Result<RecordingFileStatus, String>>,
    },
}

struct RecordingHandle {
    window_label: String,
    tx: SyncSender<RecordingMsg>,
    join_handle: Option<JoinHandle<()>>,
}

static RECORDING_SESSIONS: OnceLock<Mutex<HashMap<String, RecordingHandle>>> = OnceLock::new();

fn sessions() -> &'static Mutex<HashMap<String, RecordingHandle>> {
    RECORDING_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn validate_base_name(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
        || trimmed.contains('\0')
    {
        return Err(format!("Invalid recording base name: {raw}"));
    }
    Ok(trimmed)
}

fn format_part_filename(base_name: &str, part: u32) -> String {
    format!("{base_name}-part-{part:03}.log.txt")
}

fn ensure_trailing_newline(line: &str) -> Cow<'_, str> {
    if line.ends_with('\n') {
        Cow::Borrowed(line)
    } else {
        Cow::Owned(format!("{line}\n"))
    }
}

/// 剥离终端渲染用 ANSI 控制序列与孤立控制符（语义与前端 `stripAnsiForRecording` 对齐）
pub(crate) fn strip_ansi_for_recording(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;

    while i < len {
        let b = bytes[i];
        if b == 0x1b {
            // 1. OSC: \x1b][^\x07\x1b]*(?:\x07|\x1b\\)
            if i + 1 < len && bytes[i + 1] == b']' {
                let mut j = i + 2;
                let mut matched_end = None;
                while j < len {
                    if bytes[j] == 0x07 {
                        matched_end = Some(j + 1);
                        break;
                    }
                    if bytes[j] == 0x1b {
                        if j + 1 < len && bytes[j + 1] == b'\\' {
                            matched_end = Some(j + 2);
                        }
                        break;
                    }
                    j += 1;
                }
                if let Some(end) = matched_end {
                    i = end;
                    continue;
                }
            }

            // 2. CSI: \x1b\[[0-?]*[ -/]*[@-~]
            if i + 1 < len && bytes[i + 1] == b'[' {
                if let Some(end) = match_csi_tail(bytes, i + 2) {
                    i = end;
                    continue;
                }
            }

            // 3. Charset designate: \x1b[()][0-9A-Z]
            if i + 2 < len
                && (bytes[i + 1] == b'(' || bytes[i + 1] == b')')
                && (bytes[i + 2].is_ascii_digit() || bytes[i + 2].is_ascii_uppercase())
            {
                i += 3;
                continue;
            }

            // 4. Single-char ESC sequences: \x1b[=><78]
            if i + 1 < len && matches!(bytes[i + 1], b'=' | b'>' | b'<' | b'7' | b'8') {
                i += 2;
                continue;
            }

            // 未匹配的裸 ESC (0x1b) 按 C0 控制符剔除
            i += 1;
            continue;
        }

        // 5. 8-bit CSI (U+009B, UTF-8 bytes 0xC2 0x9B): \u009b[0-?]*[ -/]*[@-~]
        if b == 0xC2 && i + 1 < len && bytes[i + 1] == 0x9B {
            if let Some(end) = match_csi_tail(bytes, i + 2) {
                i = end;
                continue;
            }
            out.push('\u{009b}');
            i += 2;
            continue;
        }

        // 6. 孤立 \r（不跟 \n）
        if b == b'\r' {
            if i + 1 < len && bytes[i + 1] == b'\n' {
                out.push('\r');
            }
            i += 1;
            continue;
        }

        // 7. 保留 \t 与 \n；剔除其余 C0 (0x00..=0x1f) 与 DEL (0x7f)
        if b < 0x20 {
            if b == b'\t' || b == b'\n' {
                out.push(b as char);
            }
            i += 1;
            continue;
        }
        if b == 0x7f {
            i += 1;
            continue;
        }

        if b < 0x80 {
            out.push(b as char);
            i += 1;
            continue;
        }

        // 完整 UTF-8 多字节字符直接整段拷贝（输入保证是有效 &str）
        let Some(ch) = input[i..].chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn match_csi_tail(bytes: &[u8], start: usize) -> Option<usize> {
    let len = bytes.len();
    let mut j = start;
    while j < len && (0x30..=0x3f).contains(&bytes[j]) {
        j += 1;
    }
    while j < len && (0x20..=0x2f).contains(&bytes[j]) {
        j += 1;
    }
    if j < len && (0x40..=0x7e).contains(&bytes[j]) {
        Some(j + 1)
    } else {
        None
    }
}

struct RecordingWorker {
    recording_id: String,
    directory: PathBuf,
    base_name: String,
    part: u32,
    bytes_in_part: u64,
    max_bytes: u64,
    started_at_ms: i64,
    current_path: String,
    session_path: String,
    log_writer: BufWriter<File>,
    index_writer: BufWriter<File>,
    dirty: bool,
    last_flush: Instant,
}

impl RecordingWorker {
    fn status(&self) -> RecordingFileStatus {
        RecordingFileStatus {
            recording_id: self.recording_id.clone(),
            part: self.part,
            path: self.current_path.clone(),
            session_path: self.session_path.clone(),
            bytes: self.bytes_in_part,
        }
    }

    fn flush_both(&mut self) -> Result<(), String> {
        self.log_writer
            .flush()
            .map_err(|e| format!("Failed to flush recording log: {e}"))?;
        self.index_writer
            .flush()
            .map_err(|e| format!("Failed to flush recording index: {e}"))?;
        self.dirty = false;
        self.last_flush = Instant::now();
        Ok(())
    }

    fn flush_if_due(&mut self) -> Result<(), String> {
        if self.dirty && self.last_flush.elapsed() >= WRITER_FLUSH_INTERVAL {
            self.flush_both()?;
        }
        Ok(())
    }

    fn write_index_line(&mut self, line: &str) -> Result<(), String> {
        let normalized = ensure_trailing_newline(line);
        self.index_writer
            .write_all(normalized.as_bytes())
            .map_err(|e| format!("Failed to append recording index: {e}"))?;
        self.dirty = true;
        Ok(())
    }

    fn rotate_part(&mut self, at_ms: i64) -> Result<(), String> {
        self.log_writer
            .flush()
            .map_err(|e| format!("Failed to flush previous part before rotation: {e}"))?;
        self.part += 1;
        self.bytes_in_part = 0;

        let file_name = format_part_filename(&self.base_name, self.part);
        let next_path = self.directory.join(&file_name);
        let next_path_str = next_path.to_string_lossy().into_owned();
        let validated = validate_local_file_path(&next_path_str)?;
        let file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&validated)
            .map_err(|e| format!("Failed to open rotated recording part: {e}"))?;
        self.log_writer = BufWriter::with_capacity(WRITER_BUFFER_CAPACITY, file);
        self.current_path = validated.to_string_lossy().into_owned();

        let part_event = serde_json::json!({
            "v": 1,
            "type": "part",
            "atMs": at_ms.max(0),
            "part": self.part,
            "file": file_name,
        })
        .to_string();
        self.write_index_line(&part_event)?;
        Ok(())
    }

    fn append_output(
        &mut self,
        raw_payload: &[u8],
        strip_ansi: bool,
        at_ms: i64,
    ) -> Result<RecordingFileStatus, String> {
        let decoded = String::from_utf8_lossy(raw_payload);
        let processed: Cow<'_, str> = if strip_ansi {
            Cow::Owned(strip_ansi_for_recording(decoded.as_ref()))
        } else {
            decoded
        };
        let mut remaining: &str = processed.as_ref();
        if remaining.is_empty() {
            return Ok(self.status());
        }

        let safe_at_ms = at_ms.max(0);
        while !remaining.is_empty() {
            let rem_cap = self.max_bytes.saturating_sub(self.bytes_in_part);
            if rem_cap == 0 {
                self.rotate_part(safe_at_ms)?;
                continue;
            }

            let rem_bytes = remaining.len() as u64;
            if rem_bytes <= rem_cap {
                let offset = self.bytes_in_part;
                self.log_writer
                    .write_all(remaining.as_bytes())
                    .map_err(|e| format!("Failed to write recording data: {e}"))?;
                self.bytes_in_part += rem_bytes;
                let output_event = serde_json::json!({
                    "v": 1,
                    "type": "output",
                    "atMs": safe_at_ms,
                    "part": self.part,
                    "offset": offset,
                    "bytes": rem_bytes,
                })
                .to_string();
                self.write_index_line(&output_event)?;
                self.dirty = true;
                break;
            }

            // O(1) UTF-8 字符边界切分，避免前端 Array.from 整块分配与二分编码
            let cap_usize = (rem_cap as usize).min(remaining.len());
            let mut split_at = cap_usize;
            while split_at > 0 && !remaining.is_char_boundary(split_at) {
                split_at -= 1;
            }
            if split_at == 0 {
                self.rotate_part(safe_at_ms)?;
                continue;
            }

            let chunk = &remaining[..split_at];
            let chunk_bytes = chunk.len() as u64;
            let offset = self.bytes_in_part;
            self.log_writer
                .write_all(chunk.as_bytes())
                .map_err(|e| format!("Failed to write split recording data: {e}"))?;
            self.bytes_in_part += chunk_bytes;
            let output_event = serde_json::json!({
                "v": 1,
                "type": "output",
                "atMs": safe_at_ms,
                "part": self.part,
                "offset": offset,
                "bytes": chunk_bytes,
            })
            .to_string();
            self.write_index_line(&output_event)?;
            self.dirty = true;
            remaining = &remaining[split_at..];
        }

        self.flush_if_due()?;
        Ok(self.status())
    }

    fn run(mut self, rx: std::sync::mpsc::Receiver<RecordingMsg>) {
        loop {
            match rx.recv_timeout(WRITER_POLL_TIMEOUT) {
                Ok(RecordingMsg::AppendOutput {
                    payload,
                    strip_ansi,
                    at_ms,
                    reply,
                }) => {
                    let res = self.append_output(&payload, strip_ansi, at_ms);
                    let _ = reply.send(res);
                }
                Ok(RecordingMsg::AppendEvent { event_line, reply }) => {
                    let res = self
                        .write_index_line(&event_line)
                        .and_then(|()| self.flush_if_due());
                    let _ = reply.send(res);
                }
                Ok(RecordingMsg::Flush { reply }) => {
                    let res = self.flush_both().map(|()| self.status());
                    let _ = reply.send(res);
                }
                Ok(RecordingMsg::Close {
                    final_event_line,
                    reply,
                }) => {
                    let line = final_event_line.unwrap_or_else(|| {
                        let at_ms = (now_unix_ms() - self.started_at_ms).max(0);
                        serde_json::json!({
                            "v": 1,
                            "type": "session_end",
                            "atMs": at_ms,
                            "parts": self.part,
                            "bytesInLastPart": self.bytes_in_part,
                        })
                        .to_string()
                    });
                    let res = self
                        .write_index_line(&line)
                        .and_then(|()| self.flush_both())
                        .map(|()| self.status());
                    let _ = reply.send(res);
                    break;
                }
                Err(RecvTimeoutError::Timeout) => {
                    let _ = self.flush_if_due();
                }
                Err(RecvTimeoutError::Disconnected) => {
                    let _ = self.flush_both();
                    break;
                }
            }
        }
    }
}

fn close_handle_sync(
    mut handle: RecordingHandle,
    final_event_line: Option<String>,
) -> Result<RecordingFileStatus, String> {
    let (reply_tx, reply_rx) = sync_channel(1);
    let send_res = handle.tx.send(RecordingMsg::Close {
        final_event_line,
        reply: reply_tx,
    });
    let close_res = match send_res {
        Ok(()) => reply_rx
            .recv_timeout(Duration::from_secs(10))
            .map_err(|e| format!("Timed out waiting for recording close flush: {e}"))?,
        Err(e) => Err(format!("Recording writer channel closed: {e}")),
    };
    if let Some(join_handle) = handle.join_handle.take() {
        let _ = join_handle.join();
    }
    close_res
}

fn close_matching_handles<F>(predicate: F)
where
    F: Fn(&RecordingHandle) -> bool,
{
    let extracted: Vec<RecordingHandle> = {
        let Ok(mut map) = sessions().lock() else {
            return;
        };
        let keys: Vec<String> = map
            .iter()
            .filter(|(_, h)| predicate(h))
            .map(|(k, _)| k.clone())
            .collect();
        keys.into_iter().filter_map(|k| map.remove(&k)).collect()
    };
    for handle in extracted {
        let _ = close_handle_sync(handle, None);
    }
}

/// 关闭并落盘指定窗口关联的所有录制会话（用于窗口销毁兜底清理）
pub(crate) fn close_recordings_for_window(window_label: &str) {
    close_matching_handles(|h| h.window_label == window_label);
}

/// 关闭并落盘所有活跃录制会话（用于应用退出兜底清理）
pub(crate) fn close_all_recordings() {
    close_matching_handles(|_| true);
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn open_recording_for_window(
    window_label: String,
    recording_id: String,
    directory: String,
    base_name: String,
    max_bytes: u64,
    started_at_ms: i64,
    initial_event_line: String,
) -> Result<RecordingFileStatus, String> {
    let clean_id = recording_id.trim().to_string();
    if clean_id.is_empty() {
        return Err("Recording ID is empty".to_string());
    }
    let clean_base = validate_base_name(&base_name)?.to_string();
    let dir_path = validate_local_file_path(&directory)?;

    let part1_name = format_part_filename(&clean_base, 1);
    let part1_path = validate_local_file_path(&dir_path.join(&part1_name).to_string_lossy())?;
    let session_path =
        validate_local_file_path(&dir_path.join(format!("{clean_base}.session.jsonl")).to_string_lossy())?;

    if !Path::new(&dir_path).exists() {
        fs::create_dir_all(&dir_path)
            .map_err(|e| format!("Failed to create recording directory: {e}"))?;
    }

    let log_file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&part1_path)
        .map_err(|e| format!("Failed to create recording file: {e}"))?;

    let mut index_file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&session_path)
        .map_err(|e| format!("Failed to create recording index file: {e}"))?;
    let init_line = ensure_trailing_newline(&initial_event_line);
    index_file
        .write_all(init_line.as_bytes())
        .map_err(|e| format!("Failed to write initial recording event: {e}"))?;
    index_file
        .flush()
        .map_err(|e| format!("Failed to flush initial recording index: {e}"))?;

    let current_path_str = part1_path.to_string_lossy().into_owned();
    let session_path_str = session_path.to_string_lossy().into_owned();
    let effective_max_bytes = max_bytes.max(64);

    let (tx, rx) = sync_channel(WRITER_QUEUE_CAPACITY);
    let worker = RecordingWorker {
        recording_id: clean_id.clone(),
        directory: dir_path,
        base_name: clean_base,
        part: 1,
        bytes_in_part: 0,
        max_bytes: effective_max_bytes,
        started_at_ms,
        current_path: current_path_str.clone(),
        session_path: session_path_str.clone(),
        log_writer: BufWriter::with_capacity(WRITER_BUFFER_CAPACITY, log_file),
        index_writer: BufWriter::with_capacity(WRITER_BUFFER_CAPACITY, index_file),
        dirty: false,
        last_flush: Instant::now(),
    };
    let initial_status = worker.status();

    let join_handle = std::thread::Builder::new()
        .name(format!(
            "rec-{}",
            &clean_id.chars().take(8).collect::<String>()
        ))
        .spawn(move || worker.run(rx))
        .map_err(|e| format!("Failed to start recording writer thread: {e}"))?;

    let mut guard = sessions()
        .lock()
        .map_err(|e| format!("Recording registry poisoned: {e}"))?;
    if let Some(prev) = guard.insert(
        clean_id,
        RecordingHandle {
            window_label,
            tx,
            join_handle: Some(join_handle),
        },
    ) {
        let _ = std::thread::spawn(move || {
            let _ = close_handle_sync(prev, None);
        });
    }

    Ok(initial_status)
}

fn get_session_tx(recording_id: &str) -> Result<SyncSender<RecordingMsg>, String> {
    let guard = sessions()
        .lock()
        .map_err(|e| format!("Recording registry poisoned: {e}"))?;
    guard
        .get(recording_id)
        .map(|h| h.tx.clone())
        .ok_or_else(|| format!("Recording session not found: {recording_id}"))
}

async fn send_to_worker(
    recording_id: &str,
    msg: RecordingMsg,
) -> Result<(), String> {
    let tx = get_session_tx(recording_id)?;
    tokio::task::spawn_blocking(move || tx.send(msg).map_err(|e| format!("Recording writer stopped: {e}")))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

/// 打开并创建常驻会话录制写入引擎（返回初始 part=1 路径状态）
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn recording_open(
    window: tauri::Window,
    recording_id: String,
    directory: String,
    base_name: String,
    max_bytes: u64,
    started_at_ms: i64,
    initial_event_line: String,
) -> Result<RecordingFileStatus, String> {
    let label = window.label().to_string();
    tokio::task::spawn_blocking(move || {
        open_recording_for_window(
            label,
            recording_id,
            directory,
            base_name,
            max_bytes,
            started_at_ms,
            initial_event_line,
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

/// 通过原始二进制 IPC 追加录制文本块（零 JSON 转义开销，后台自动清理 ANSI 与按 UTF-8 边界分卷）
#[tauri::command]
pub async fn recording_append(request: Request<'_>) -> Result<RecordingFileStatus, String> {
    let encoded_id = request
        .headers()
        .get("x-recording-id")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "Missing x-recording-id header".to_string())?;
    let recording_id = percent_decode_utf8(encoded_id)?;
    let strip_ansi = request
        .headers()
        .get("x-strip-ansi")
        .and_then(|v| v.to_str().ok())
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(true);
    let at_ms = request
        .headers()
        .get("x-at-ms")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(0);

    let payload = match request.body() {
        InvokeBody::Raw(raw) => raw.clone(),
        InvokeBody::Json(_) => {
            return Err("Expected raw binary payload for recording_append".to_string());
        }
    };

    let (reply_tx, reply_rx) = oneshot::channel();
    send_to_worker(
        &recording_id,
        RecordingMsg::AppendOutput {
            payload,
            strip_ansi,
            at_ms,
            reply: reply_tx,
        },
    )
    .await?;

    reply_rx
        .await
        .map_err(|_| "Recording writer dropped response".to_string())?
}

/// 向与分卷写入同一串行线程追加 `.session.jsonl` 元数据事件（command / resize / cwd / title 等）
#[tauri::command]
pub async fn recording_event(recording_id: String, event_line: String) -> Result<(), String> {
    let (reply_tx, reply_rx) = oneshot::channel();
    send_to_worker(
        &recording_id,
        RecordingMsg::AppendEvent {
            event_line,
            reply: reply_tx,
        },
    )
    .await?;

    reply_rx
        .await
        .map_err(|_| "Recording writer dropped event response".to_string())?
}

/// 立即刷盘当前录制缓冲并返回最新分卷状态（供录制中“打开当前日志文件”使用）
#[tauri::command]
pub async fn recording_flush(recording_id: String) -> Result<RecordingFileStatus, String> {
    let (reply_tx, reply_rx) = oneshot::channel();
    send_to_worker(&recording_id, RecordingMsg::Flush { reply: reply_tx }).await?;
    reply_rx
        .await
        .map_err(|_| "Recording writer dropped flush response".to_string())?
}

/// 关闭指定录制会话：排空队列、写入 `session_end`、flush 双文件并退出写线程
#[tauri::command]
pub async fn recording_close(
    recording_id: String,
    final_event_line: Option<String>,
) -> Result<Option<RecordingFileStatus>, String> {
    let handle = {
        let mut guard = sessions()
            .lock()
            .map_err(|e| format!("Recording registry poisoned: {e}"))?;
        guard.remove(&recording_id)
    };
    let Some(handle) = handle else {
        return Ok(None);
    };
    let status = tokio::task::spawn_blocking(move || close_handle_sync(handle, final_event_line))
        .await
        .map_err(|e| format!("Task join error: {e}"))??;
    Ok(Some(status))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("qshell_rec_{tag}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn strip_ansi_matches_frontend_rules_and_keeps_utf8() {
        let sample = concat!(
            "\x1b]0;user@server:~/\x07",
            "\x1b[1;32muser@server\x1b[0m:\x1b[1;34m~/中文目录\x1b[0m$ ls -la\r\n",
            "\u{009b}31mERR\u{009b}0m\tprogress 50%\r",
            "\x1b(B\x1b=done\x07\x08!\n"
        );
        let cleaned = strip_ansi_for_recording(sample);
        assert!(!cleaned.contains('\x1b'));
        assert!(!cleaned.contains('\x07'));
        assert!(!cleaned.contains('\x08'));
        assert_eq!(
            cleaned,
            "user@server:~/中文目录$ ls -la\r\nERR\tprogress 50%done!\n"
        );
    }

    #[test]
    fn rotates_parts_cleanly_at_utf8_boundaries_and_indexes_offsets() {
        let dir = make_temp_dir("rotate");
        let rec_id = format!(
            "rec-test-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let started_at = now_unix_ms() - 50;
        let init_line = serde_json::json!({
            "v": 1,
            "type": "session_start",
            "atMs": 0,
            "firstPart": "demo-part-001.log.txt",
        })
        .to_string();

        let status = open_recording_for_window(
            "test-win".to_string(),
            rec_id.clone(),
            dir.to_string_lossy().into_owned(),
            "demo".to_string(),
            16, // capped internally to 64 bytes minimum
            started_at,
            init_line,
        )
        .unwrap();
        assert_eq!(status.part, 1);

        // 100 bytes of multi-byte Chinese text -> spans part 1 (<= 64B) and part 2
        let text = "中文日志".repeat(10); // 12 bytes * 10 = 120 bytes
        let tx = get_session_tx(&rec_id).unwrap();
        let (rtx, rrx) = oneshot::channel();
        tx.send(RecordingMsg::AppendOutput {
            payload: text.as_bytes().to_vec(),
            strip_ansi: true,
            at_ms: 25,
            reply: rtx,
        })
        .unwrap();
        let after = rrx.blocking_recv().unwrap().unwrap();
        assert_eq!(after.part, 2);
        assert!(after.bytes > 0 && after.bytes <= 64);

        let handle = sessions().lock().unwrap().remove(&rec_id).unwrap();
        let final_status = close_handle_sync(handle, None).unwrap();
        assert_eq!(final_status.part, 2);

        let part1 = fs::read_to_string(dir.join("demo-part-001.log.txt")).unwrap();
        let part2 = fs::read_to_string(dir.join("demo-part-002.log.txt")).unwrap();
        assert_eq!(format!("{part1}{part2}"), text);
        assert!(part1.len() <= 64);

        let index_text = fs::read_to_string(dir.join("demo.session.jsonl")).unwrap();
        let lines: Vec<serde_json::Value> = index_text
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert!(lines.iter().any(|v| v["type"] == "session_start"));
        assert!(lines.iter().any(|v| v["type"] == "part" && v["part"] == 2));
        assert!(lines.iter().any(|v| v["type"] == "output" && v["part"] == 1));
        assert!(lines.iter().any(|v| v["type"] == "output" && v["part"] == 2));
        assert!(lines.iter().any(|v| v["type"] == "session_end"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn closes_recordings_by_window_label_cleanly() {
        let dir = make_temp_dir("winclose");
        let rec_id = "rec-win-close-1".to_string();
        let status = open_recording_for_window(
            "win-secondary".to_string(),
            rec_id.clone(),
            dir.to_string_lossy().into_owned(),
            "sess".to_string(),
            1024,
            now_unix_ms(),
            r#"{"v":1,"type":"session_start","atMs":0}"#.to_string(),
        )
        .unwrap();
        assert_eq!(status.part, 1);

        let tx = get_session_tx(&rec_id).unwrap();
        let (rtx, rrx) = oneshot::channel();
        tx.send(RecordingMsg::AppendOutput {
            payload: b"hello\n".to_vec(),
            strip_ansi: false,
            at_ms: 10,
            reply: rtx,
        })
        .unwrap();
        rrx.blocking_recv().unwrap().unwrap();

        close_recordings_for_window("win-secondary");
        assert!(get_session_tx(&rec_id).is_err());

        let log_content = fs::read_to_string(dir.join("sess-part-001.log.txt")).unwrap();
        assert_eq!(log_content, "hello\n");
        let index_content = fs::read_to_string(dir.join("sess.session.jsonl")).unwrap();
        assert!(index_content.contains("\"session_end\""));

        let _ = fs::remove_dir_all(&dir);
    }
}

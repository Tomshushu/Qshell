// 串口 (Serial / COM) 通信模块
//
// 原生串口终端（Serial / COM）核心能力：
// 1. 自动枚举系统可用串口（物理串口、USB-to-Serial: CH340, CP2102, FTDI, PL2303 等）；
// 2. 完整参数配置：波特率 (Baud Rate)、数据位 (5/6/7/8)、停止位 (1/2)、校验位 (None/Odd/Even)、流控 (None/Software/Hardware)；
// 3. 独立读写线程与双向非阻塞流式通信，集成 encoding_rs 多编码转码 (UTF-8, GBK, ASCII)；
// 4. 发送 Break 打断信号（路由器/交换机进入恢复模式、嵌入式 U-Boot 中断）；
// 5. DTR / RTS 硬件控制电平与 CTS / DSR 线路状态读取；
// 6. Ring Buffer 历史回溯，与 ssh:shell-output / ssh:shell-closed / ssh:shell-error 统一事件总线。

pub mod iap;

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, RwLock};
use std::time::Duration;
use base64::Engine;
use encoding_rs::{CoderResult, Encoding};
use lazy_static::lazy_static;
use serde::{Deserialize, Serialize};
use serialport::{ClearBuffer, DataBits, FlowControl, Parity, SerialPort, SerialPortType, StopBits};
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, oneshot};
use tracing::{info, warn};

/// 串口设备元信息
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialPortInfo {
    pub port_name: String,
    pub port_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manufacturer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub product: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vid: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub serial_number: Option<String>,
}

/// 串口线路信号状态
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialSignals {
    pub cts: bool,
    pub dsr: bool,
    pub ri: bool,
    pub cd: bool,
}

/// 串口会话累计收发统计。速率由前端根据相邻采样差值计算，避免后台额外定时任务。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialStats {
    pub rx_bytes: u64,
    pub tx_bytes: u64,
}

/// 串口实时落盘模式
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SerialCaptureMode {
    Raw,
    Text,
}

/// 串口实时落盘状态
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialCaptureStatus {
    pub active: bool,
    pub file_path: Option<String>,
    pub mode: String,
    pub bytes_written: u64,
}

pub struct SerialCaptureWriter {
    pub file_path: String,
    pub mode: SerialCaptureMode,
    pub tx: Option<std::sync::mpsc::SyncSender<Vec<u8>>>,
    pub join_handle: Option<std::thread::JoinHandle<()>>,
    pub bytes_written: Arc<std::sync::atomic::AtomicU64>,
    pub dropped_chunks: Arc<std::sync::atomic::AtomicU64>,
    pub write_failed: Arc<AtomicBool>,
}

impl SerialCaptureWriter {
    /// 启动独立落盘写线程（有界队列 1024 包，64KB 缓冲 + 1s 定时刷盘，绝不阻塞串口读线程）
    pub fn start(file_path: String, mode: SerialCaptureMode) -> Result<(Self, u64), String> {
        let path = std::path::Path::new(&file_path);
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("创建日志目录失败: {}", e))?;
            }
        }
        let file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|e| format!("打开日志文件失败: {}", e))?;
        let initial_size = file.metadata().map(|m| m.len()).unwrap_or(0);
        let bytes_written = Arc::new(AtomicU64::new(initial_size));
        let dropped_chunks = Arc::new(AtomicU64::new(0));
        let write_failed = Arc::new(AtomicBool::new(false));
        let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(1024);

        let bytes_clone = bytes_written.clone();
        let failed_clone = write_failed.clone();
        let path_clone = file_path.clone();
        let join_handle = std::thread::Builder::new()
            .name("serial-capture-writer".to_string())
            .spawn(move || {
                let mut writer = std::io::BufWriter::with_capacity(64 * 1024, file);
                let mut at_line_start = true;
                let mut last_flush = std::time::Instant::now();

                loop {
                    match rx.recv_timeout(Duration::from_millis(500)) {
                        Ok(payload) => {
                            let write_res = match mode {
                                SerialCaptureMode::Raw => {
                                    writer.write_all(&payload).map(|_| payload.len() as u64)
                                }
                                SerialCaptureMode::Text => {
                                    let text = String::from_utf8_lossy(&payload);
                                    let mut cached_ts = if at_line_start {
                                        Some(
                                            chrono::Local::now()
                                                .format("[%H:%M:%S%.3f] ")
                                                .to_string(),
                                        )
                                    } else {
                                        None
                                    };
                                    let mut out = String::with_capacity(text.len() + 32);
                                    for ch in text.chars() {
                                        if at_line_start && ch != '\r' && ch != '\n' {
                                            let stamp = cached_ts.get_or_insert_with(|| {
                                                chrono::Local::now()
                                                    .format("[%H:%M:%S%.3f] ")
                                                    .to_string()
                                            });
                                            out.push_str(stamp);
                                            at_line_start = false;
                                        }
                                        out.push(ch);
                                        if ch == '\n' {
                                            at_line_start = true;
                                            cached_ts = None;
                                        }
                                    }
                                    let bytes = out.as_bytes();
                                    writer.write_all(bytes).map(|_| bytes.len() as u64)
                                }
                            };
                            match write_res {
                                Ok(written) => {
                                    bytes_clone.fetch_add(written, Ordering::Relaxed);
                                    if last_flush.elapsed() >= Duration::from_secs(1) {
                                        let _ = writer.flush();
                                        last_flush = std::time::Instant::now();
                                    }
                                }
                                Err(e) => {
                                    warn!(
                                        "[Serial] 串口独立落盘线程写入失败 ({}): {}",
                                        path_clone, e
                                    );
                                    failed_clone.store(true, Ordering::Release);
                                    let _ = writer.flush();
                                    break;
                                }
                            }
                        }
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                            let _ = writer.flush();
                            break;
                        }
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                            if last_flush.elapsed() >= Duration::from_secs(1) {
                                let _ = writer.flush();
                                last_flush = std::time::Instant::now();
                            }
                        }
                    }
                }
            })
            .map_err(|e| format!("启动串口日志写入线程失败: {}", e))?;

        Ok((
            Self {
                file_path,
                mode,
                tx: Some(tx),
                join_handle: Some(join_handle),
                bytes_written,
                dropped_chunks,
                write_failed,
            },
            initial_size,
        ))
    }

    pub fn enqueue(&self, chunk: Vec<u8>) -> bool {
        if self.write_failed.load(Ordering::Acquire) {
            return false;
        }
        if let Some(ref tx) = self.tx {
            match tx.try_send(chunk) {
                Ok(()) => true,
                Err(std::sync::mpsc::TrySendError::Full(_)) => {
                    self.dropped_chunks.fetch_add(1, Ordering::Relaxed);
                    true
                }
                Err(std::sync::mpsc::TrySendError::Disconnected(_)) => false,
            }
        } else {
            false
        }
    }

    pub fn current_bytes(&self) -> u64 {
        self.bytes_written.load(Ordering::Relaxed)
    }

    pub fn stop(mut self) -> u64 {
        // 丢弃发送端使后台线程排空队列并在 Disconnected 时自动 flush 后退出
        drop(self.tx.take());
        if let Some(handle) = self.join_handle.take() {
            let _ = handle.join();
        }
        self.bytes_written.load(Ordering::Relaxed)
    }
}

/// 串口会话句柄
pub struct SerialSession {
    pub app: AppHandle,
    pub window_label: String,
    pub server_id: String,
    pub port_name: String,
    pub baud_rate: AtomicU64,
    pub encoding_state: Arc<RwLock<(&'static Encoding, bool, u64)>>,
    pub flow_control: Arc<RwLock<FlowControl>>,
    pub write_tx: mpsc::Sender<SerialWriteRequest>,
    pub is_closed: Arc<AtomicBool>,
    pub paused: Arc<AtomicBool>,
    pub pause_notify: Arc<(Mutex<()>, Condvar)>,
    pub rx_bytes: Arc<AtomicU64>,
    pub tx_bytes: Arc<AtomicU64>,
    pub history: Arc<Mutex<VecDeque<u8>>>,
    pub port_handle: Arc<Mutex<Option<Box<dyn SerialPort>>>>,
    pub write_raw_handle: AtomicUsize,
    pub read_raw_handle: Arc<AtomicUsize>,
    pub reader_done: Arc<(Mutex<bool>, Condvar)>,
    pub iap_rx_tx: Arc<Mutex<Option<mpsc::Sender<Vec<u8>>>>>,
    pub iap_capture_rx: Arc<AtomicBool>,
    pub iap_cancel_flag: Arc<AtomicBool>,
    pub iap_active: Arc<AtomicBool>,
    pub capture: Arc<Mutex<Option<SerialCaptureWriter>>>,
    pub zmodem_mode: Arc<AtomicBool>,
    pub clear_tail_req: Arc<AtomicBool>,
}

impl SerialSession {
    pub async fn write_raw_bytes(&self, data: Vec<u8>) -> Result<(), String> {
        let (tx, rx) = oneshot::channel();
        tokio::time::timeout(
            Duration::from_secs(6),
            self.write_tx.send(SerialWriteRequest {
                data,
                completion: tx,
            }),
        )
        .await
        .map_err(|_| "串口写入队列繁忙超时".to_string())?
        .map_err(|_| "串口写入通道已关闭".to_string())?;

        tokio::time::timeout(Duration::from_secs(8), rx)
            .await
            .map_err(|_| "等待串口硬件发送完成超时".to_string())?
            .map_err(|_| "等待写入完成响应失败".to_string())?
    }

    pub fn reserve_iap(&self) -> Result<(), String> {
        self.iap_active
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .map_err(|_| "当前串口已有固件升级任务正在运行".to_string())?;
        self.iap_cancel_flag.store(false, Ordering::SeqCst);
        Ok(())
    }

    pub fn attach_iap_channel(
        &self,
        capture_rx: bool,
    ) -> Result<(mpsc::Receiver<Vec<u8>>, Arc<AtomicBool>), String> {
        if !self.iap_active.load(Ordering::SeqCst) {
            return Err("固件升级任务尚未取得串口独占权限".to_string());
        }
        let (tx, rx) = mpsc::channel(256);
        let mut guard = self.iap_rx_tx.lock().map_err(|e| e.to_string())?;
        if guard.is_some() {
            return Err("固件升级接收通道已挂载".to_string());
        }
        self.iap_capture_rx.store(capture_rx, Ordering::SeqCst);
        *guard = Some(tx);
        Ok((rx, self.iap_cancel_flag.clone()))
    }

    pub fn detach_iap_channel(&self) {
        self.iap_capture_rx.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = self.iap_rx_tx.lock() {
            *guard = None;
        }
        self.iap_active.store(false, Ordering::SeqCst);
        self.iap_cancel_flag.store(false, Ordering::SeqCst);
    }

    pub fn cancel_iap(&self) {
        self.iap_cancel_flag.store(true, Ordering::SeqCst);
    }

    pub fn is_iap_active(&self) -> bool {
        self.iap_active.load(Ordering::SeqCst)
    }
}

/// 单次串口写入请求。completion 只有在驱动 write_all + flush 完成后才返回，
/// 避免前端把“已进入队列”误判为“硬件发送成功”。
pub struct SerialWriteRequest {
    data: Vec<u8>,
    completion: oneshot::Sender<Result<(), String>>,
}

lazy_static! {
    static ref SESSIONS: RwLock<HashMap<String, Arc<SerialSession>>> = RwLock::new(HashMap::new());
    static ref OPENING_PORTS: Mutex<HashSet<String>> = Mutex::new(HashSet::new());
}

struct PortOpeningGuard(String);

impl Drop for PortOpeningGuard {
    fn drop(&mut self) {
        if let Ok(mut ports) = OPENING_PORTS.lock() {
            ports.remove(&self.0);
        }
    }
}

const HISTORY_CAPACITY: usize = 512 * 1024; // 512KB 输出历史缓冲

/// 枚举系统中所有可用的物理与 USB 虚拟串口
pub fn list_available_ports() -> Result<Vec<SerialPortInfo>, String> {
    let ports = serialport::available_ports()
        .map_err(|e| format!("枚举串口失败: {}", e))?;

    let mut result = Vec::new();
    for p in ports {
        let (port_type, desc, mfr, prod, vid, pid, sn) = match p.port_type {
            SerialPortType::UsbPort(usb) => {
                let desc = usb.product.clone().or_else(|| {
                    Some(format!("USB 串口 (VID: {:04X}, PID: {:04X})", usb.vid, usb.pid))
                });
                (
                    "usb".to_string(),
                    desc,
                    usb.manufacturer,
                    usb.product,
                    Some(usb.vid),
                    Some(usb.pid),
                    usb.serial_number,
                )
            }
            SerialPortType::PciPort => ("pci".to_string(), Some("PCI 串口".to_string()), None, None, None, None, None),
            SerialPortType::BluetoothPort => ("bluetooth".to_string(), Some("蓝牙串口".to_string()), None, None, None, None, None),
            SerialPortType::Unknown => ("unknown".to_string(), Some("标准串口".to_string()), None, None, None, None, None),
        };

        result.push(SerialPortInfo {
            port_name: p.port_name,
            port_type,
            description: desc,
            manufacturer: mfr,
            product: prod,
            vid,
            pid,
            serial_number: sn,
        });
    }

    // 按端口名称自然排序 (COM1, COM2, COM10)，非 COM 设备按名称排序。
    result.sort_by(|a, b| {
        let parse_com = |name: &str| {
            name.to_ascii_uppercase()
                .strip_prefix("COM")
                .and_then(|value| value.parse::<u32>().ok())
        };
        match (parse_com(&a.port_name), parse_com(&b.port_name)) {
            (Some(left), Some(right)) => left.cmp(&right),
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => a.port_name.cmp(&b.port_name),
        }
    });
    Ok(result)
}

fn normalize_port_key(name: &str) -> String {
    let trimmed = name.trim();
    #[cfg(target_os = "windows")]
    {
        let stripped = trimmed
            .strip_prefix(r#"\\.\"#)
            .or_else(|| trimmed.strip_prefix(r#"\\?\"#))
            .unwrap_or(trimmed);
        stripped.to_ascii_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        trimmed.to_string()
    }
}

/// 测试打开指定的串口硬件端口并获取初始信号状态
pub fn test_serial_port(
    port_name: &str,
    baud_rate: u32,
    data_bits: u32,
    stop_bits: f64,
    parity: &str,
    flow_control: &str,
) -> Result<SerialSignals, String> {
    let d_bits = parse_data_bits(data_bits)?;
    let (par, s_bits, win_par, win_stop) =
        parse_extended_line_settings_with_data_bits(Some(data_bits), parity, stop_bits)?;
    let flow = parse_flow_control(flow_control);

    let trimmed_input = port_name.trim();
    let target_key = normalize_port_key(trimmed_input);

    // 确认端口在系统中可用（Windows 归一化 \\.\COM10；Unix 额外放行真实设备/符号链接路径）
    let available_ports = serialport::available_ports()
        .map_err(|e| format!("无法枚举系统串口: {}", e))?;
    let resolved_name = available_ports
        .iter()
        .find(|port| normalize_port_key(&port.port_name) == target_key)
        .map(|port| port.port_name.clone())
        .or_else(|| {
            #[cfg(not(target_os = "windows"))]
            {
                if std::path::Path::new(trimmed_input).exists() {
                    return Some(trimmed_input.to_string());
                }
            }
            None
        })
        .ok_or_else(|| {
            format!(
                "未找到串口 {}，请确认设备已连接且端口名称正确",
                trimmed_input
            )
        })?;
    let resolved_key = normalize_port_key(&resolved_name);

    if let Ok(opening) = OPENING_PORTS.lock() {
        if opening.contains(&resolved_key) {
            return Err(format!("串口 {} 正在建立连接，请稍候再试", resolved_name));
        }
    }

    // 串口是独占资源。复用本应用已打开的会话完成在线检查，避免被误报为“端口占用”。
    let active_session = SESSIONS.read().ok().and_then(|sessions| {
        sessions
            .values()
            .find(|session| {
                !session.is_closed.load(Ordering::Relaxed)
                    && normalize_port_key(&session.port_name) == resolved_key
            })
            .cloned()
    });
    if let Some(session) = active_session {
        let mut handle = session.port_handle.lock().map_err(|e| e.to_string())?;
        let port = handle
            .as_mut()
            .ok_or_else(|| format!("串口 {} 的连接句柄已失效", resolved_name))?;
        return Ok(SerialSignals {
            cts: port.read_clear_to_send().unwrap_or(false),
            dsr: port.read_data_set_ready().unwrap_or(false),
            ri: port.read_ring_indicator().unwrap_or(false),
            cd: port.read_carrier_detect().unwrap_or(false),
        });
    }

    let (mut port, _, _) = open_serial_port_with_line_settings(
        &resolved_name,
        baud_rate,
        d_bits,
        s_bits,
        par,
        flow,
        Duration::from_millis(150),
        win_par,
        win_stop,
        None,
        false,
    )?;

    let cts = port.read_clear_to_send().unwrap_or(false);
    let dsr = port.read_data_set_ready().unwrap_or(false);
    let ri = port.read_ring_indicator().unwrap_or(false);
    let cd = port.read_carrier_detect().unwrap_or(false);

    Ok(SerialSignals { cts, dsr, ri, cd })
}

/// 解析并校验数据位
pub fn parse_data_bits(bits: u32) -> Result<DataBits, String> {
    match bits {
        5 => Ok(DataBits::Five),
        6 => Ok(DataBits::Six),
        7 => Ok(DataBits::Seven),
        8 => Ok(DataBits::Eight),
        other => Err(format!("数据位 {} 无效，必须是 5、6、7 或 8", other)),
    }
}

/// 解析并校验（含 Windows 扩展 Mark/Space 校验与 1.5 停止位及数据位兼容性）串口帧参数
pub fn parse_extended_line_settings_with_data_bits(
    data_bits: Option<u32>,
    parity: &str,
    stop_bits: f64,
) -> Result<(Parity, StopBits, Option<u8>, Option<u8>), String> {
    if let Some(db) = data_bits {
        if db == 5 && (stop_bits - 2.0).abs() < f64::EPSILON {
            return Err("5 位数据位不能与 2 位停止位组合，请选择 1 或 1.5 停止位".to_string());
        }
        if db != 5 && (stop_bits - 1.5).abs() < 0.01 {
            return Err("1.5 位停止位按串口硬件规范仅可与 5 位数据位组合".to_string());
        }
    }
    parse_extended_line_settings(parity, stop_bits)
}

/// 解析并校验（含 Windows 扩展 Mark/Space 校验与 1.5 停止位）串口帧参数
pub fn parse_extended_line_settings(
    parity: &str,
    stop_bits: f64,
) -> Result<(Parity, StopBits, Option<u8>, Option<u8>), String> {
    let par_lower = parity.trim().to_ascii_lowercase();
    let (base_parity, win_parity) = match par_lower.as_str() {
        "none" => (Parity::None, None),
        "odd" => (Parity::Odd, None),
        "even" => (Parity::Even, None),
        "mark" => {
            #[cfg(target_os = "windows")]
            {
                (Parity::Odd, Some(windows_sys::Win32::Devices::Communication::MARKPARITY))
            }
            #[cfg(not(target_os = "windows"))]
            {
                return Err("Mark 校验位仅支持 Windows 原生串口驱动".to_string());
            }
        }
        "space" => {
            #[cfg(target_os = "windows")]
            {
                (Parity::Odd, Some(windows_sys::Win32::Devices::Communication::SPACEPARITY))
            }
            #[cfg(not(target_os = "windows"))]
            {
                return Err("Space 校验位仅支持 Windows 原生串口驱动".to_string());
            }
        }
        other => {
            return Err(format!(
                "当前串口驱动不支持 {} 校验，请选择 none/odd/even/mark/space",
                other
            ))
        }
    };

    let (base_stop, win_stop) = if (stop_bits - 1.0).abs() < f64::EPSILON {
        (StopBits::One, None)
    } else if (stop_bits - 2.0).abs() < f64::EPSILON {
        (StopBits::Two, None)
    } else if (stop_bits - 1.5).abs() < 0.01 {
        #[cfg(target_os = "windows")]
        {
            (StopBits::One, Some(windows_sys::Win32::Devices::Communication::ONE5STOPBITS))
        }
        #[cfg(not(target_os = "windows"))]
        {
            return Err("1.5 停止位仅支持 Windows 原生串口驱动".to_string());
        }
    } else {
        return Err(format!(
            "当前串口驱动不支持 {} 停止位，请选择 1、1.5 或 2",
            stop_bits
        ));
    };

    Ok((base_parity, base_stop, win_parity, win_stop))
}

/// 统一更新 Windows DCB `_bitfield` 中的 DTR / RTS 流控控制位：
/// - `fDtrControl` (bits 4..5): Some(true) -> DTR_CONTROL_ENABLE(1), Some(false) -> DISABLE(0), None -> 保留原位
/// - `fOutxCtsFlow` (bit 2) & `fRtsControl` (bits 12..13): Hardware 时置为 CTS 流控 + RTS_CONTROL_HANDSHAKE(2)
#[cfg(any(target_os = "windows", test))]
pub(crate) fn apply_dcb_control_bits(bitfield: &mut u32, dtr: Option<bool>, flow: FlowControl) {
    if let Some(level) = dtr {
        let dtr_mode: u32 = if level { 1 } else { 0 };
        *bitfield = (*bitfield & !(0x3 << 4)) | (dtr_mode << 4);
    }
    if matches!(flow, FlowControl::Hardware) {
        // fOutxCtsFlow = 1 (bit 2), fRtsControl = RTS_CONTROL_HANDSHAKE (2 at bits 12..13)
        *bitfield |= 1 << 2;
        *bitfield = (*bitfield & !(0x3 << 12)) | (2 << 12);
    }
}

#[cfg(target_os = "windows")]
fn apply_windows_dcb_overrides(
    raw_handle: usize,
    win_parity: Option<u8>,
    win_stop: Option<u8>,
    dtr: Option<bool>,
    flow_control: FlowControl,
    port_name: &str,
) -> Result<(), String> {
    use windows_sys::Win32::Devices::Communication::{GetCommState, SetCommState, DCB};
    use windows_sys::Win32::Foundation::HANDLE;

    let need_hw_rts = matches!(flow_control, FlowControl::Hardware);
    if raw_handle == 0
        || (win_parity.is_none() && win_stop.is_none() && dtr.is_none() && !need_hw_rts)
    {
        return Ok(());
    }
    let handle = raw_handle as HANDLE;
    let mut dcb: DCB = unsafe { std::mem::zeroed() };
    dcb.DCBlength = std::mem::size_of::<DCB>() as u32;
    if unsafe { GetCommState(handle, &mut dcb) } == 0 {
        return Err(format!(
            "读取串口 {} Windows DCB 状态失败: {}",
            port_name,
            std::io::Error::last_os_error()
        ));
    }
    if let Some(p) = win_parity {
        dcb.Parity = p;
    }
    if let Some(s) = win_stop {
        dcb.StopBits = s;
    }
    apply_dcb_control_bits(&mut dcb._bitfield, dtr, flow_control);
    if unsafe { SetCommState(handle, &dcb) } == 0 {
        return Err(format!(
            "设置串口 {} Windows 扩展帧参数 / 硬件流控 DCB 失败: {}",
            port_name,
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

#[allow(unused_variables)]
fn open_serial_port_with_line_settings(
    port_name: &str,
    baud_rate: u32,
    data_bits: DataBits,
    base_stop_bits: StopBits,
    base_parity: Parity,
    flow_control: FlowControl,
    timeout: Duration,
    win_parity: Option<u8>,
    win_stop: Option<u8>,
    dtr: Option<bool>,
    with_reader_clone: bool,
) -> Result<(Box<dyn SerialPort>, Option<Box<dyn SerialPort>>, usize), String> {
    let builder = serialport::new(port_name, baud_rate)
        .data_bits(data_bits)
        .stop_bits(base_stop_bits)
        .parity(base_parity)
        .flow_control(flow_control)
        .timeout(timeout);

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::io::AsRawHandle;

        let com_port = builder
            .open_native()
            .map_err(|e| format!("无法打开串口 {}: {}", port_name, e))?;
        let raw_handle = com_port.as_raw_handle() as usize;
        apply_windows_dcb_overrides(
            raw_handle,
            win_parity,
            win_stop,
            dtr,
            flow_control,
            port_name,
        )?;
        let reader_port: Option<Box<dyn SerialPort>> = if with_reader_clone {
            let cloned = com_port
                .try_clone()
                .map_err(|e| format!("克隆串口句柄失败: {}", e))?;
            Some(cloned)
        } else {
            None
        };
        return Ok((Box::new(com_port), reader_port, raw_handle));
    }

    #[cfg(not(target_os = "windows"))]
    {
        let mut port = builder
            .open()
            .map_err(|e| format!("无法打开串口 {}: {}", port_name, e))?;
        if let Some(d) = dtr {
            let _ = port.write_data_terminal_ready(d);
        }
        let reader_port = if with_reader_clone {
            Some(
                port.try_clone()
                    .map_err(|e| format!("克隆串口句柄失败: {}", e))?,
            )
        } else {
            None
        };
        Ok((port, reader_port, 0))
    }
}

/// 解析停止位
pub fn parse_stop_bits(bits: f64) -> Result<StopBits, String> {
    parse_extended_line_settings("none", bits).map(|(_, stop, _, _)| stop)
}

/// 解析奇偶校验
pub fn parse_parity(parity: &str) -> Result<Parity, String> {
    parse_extended_line_settings(parity, 1.0).map(|(par, _, _, _)| par)
}

fn resolve_encoding(label: &str) -> Result<&'static Encoding, String> {
    let normalized = match label.trim().to_ascii_lowercase().as_str() {
        "" | "default" | "system" | "auto" => "utf-8",
        _ => label.trim(),
    };
    Encoding::for_label(normalized.as_bytes())
        .ok_or_else(|| format!("不支持的串口编码: {}", label))
}

/// 按串口当前配置的字符编码将文本转换为真实字节的 HEX 表示。
pub fn encode_text_to_hex(text: &str, encoding_label: &str) -> Result<String, String> {
    let strict_ascii = encoding_label.eq_ignore_ascii_case("ascii")
        || encoding_label.eq_ignore_ascii_case("us-ascii");
    if strict_ascii && !text.is_ascii() {
        return Err("内容包含非 ASCII 字符，无法转换为 ASCII 字节".to_string());
    }
    let encoding = resolve_encoding(encoding_label)?;
    let (encoded, _, had_errors) = encoding.encode(text);
    if had_errors {
        return Err(format!(
            "内容包含无法用 {} 编码转换的字符",
            encoding.name()
        ));
    }
    Ok(encoded
        .iter()
        .map(|byte| format!("{:02X}", byte))
        .collect::<Vec<_>>()
        .join(" "))
}

/// 将 HEX 原始字节按串口当前配置的字符编码还原为文本。
pub fn decode_hex_to_text(hex: &str, encoding_label: &str) -> Result<String, String> {
    let trimmed = hex.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if !trimmed
        .chars()
        .all(|character| character.is_ascii_hexdigit() || character.is_ascii_whitespace() || ",;:-".contains(character))
    {
        return Err("HEX 格式无效，请输入完整的十六进制字节".to_string());
    }
    let clean: String = trimmed.chars().filter(|character| character.is_ascii_hexdigit()).collect();
    if clean.len() % 2 != 0 {
        return Err("HEX 格式无效，存在未配对的半字节".to_string());
    }
    let bytes = (0..clean.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(&clean[index..index + 2], 16).map_err(|error| error.to_string()))
        .collect::<Result<Vec<_>, _>>()?;
    let strict_ascii = encoding_label.eq_ignore_ascii_case("ascii")
        || encoding_label.eq_ignore_ascii_case("us-ascii");
    if strict_ascii {
        return Ok(bytes
            .iter()
            .map(|byte| if byte.is_ascii() { char::from(*byte) } else { '\u{FFFD}' })
            .collect());
    }
    let encoding = resolve_encoding(encoding_label)?;
    // 环形缓冲截断半个多字节字符或上电毛刺是串口常态，容错替换以免 HEX 切回/导出整段失效
    let (decoded, _, _) = encoding.decode(&bytes);
    Ok(decoded.into_owned())
}

fn resolve_port_name(
    configured_name: &str,
    device_vid: Option<u16>,
    device_pid: Option<u16>,
    device_serial_number: Option<&str>,
) -> Result<String, String> {
    let Ok(ports) = serialport::available_ports() else {
        return Ok(configured_name.to_string());
    };
    let configured_key = normalize_port_key(configured_name);
    if let Some(port) = ports
        .iter()
        .find(|port| normalize_port_key(&port.port_name) == configured_key)
    {
        return Ok(port.port_name.clone());
    }

    let serial = device_serial_number.map(str::trim).filter(|value| !value.is_empty());
    // 没有 USB 序列号时，VID/PID 只能标识型号，不能标识具体物理设备。
    // 即使当前只插了一只同型号设备也不自动改绑，避免维护现场连错 Console。
    if serial.is_none() {
        return Ok(configured_name.to_string());
    }
    let mut matches = ports.iter().filter(|port| match &port.port_type {
        SerialPortType::UsbPort(usb) => {
            let expected_serial = serial.expect("serial was checked above");
            usb.serial_number.as_deref() == Some(expected_serial)
                && device_vid.map_or(true, |vid| usb.vid == vid)
                && device_pid.map_or(true, |pid| usb.pid == pid)
        }
        _ => false,
    });
    let first = matches.next();
    let second = matches.next();
    match (first, second) {
        (Some(port), None) => Ok(port.port_name.clone()),
        (Some(_), Some(_)) => Err(format!(
            "串口 {} 已不存在，且检测到多个共享同一 USB 序列号的设备（如多通道转换器），无法自动选定",
            configured_name
        )),
        _ => Ok(configured_name.to_string()),
    }
}

fn decode_stream_chunk(decoder: &mut encoding_rs::Decoder, input: &[u8]) -> String {
    let capacity = decoder
        .max_utf8_buffer_length(input.len())
        .unwrap_or(input.len().saturating_mul(4).saturating_add(16));
    let mut output = String::with_capacity(capacity);
    let mut remaining = input;
    loop {
        let (result, read, _) = decoder.decode_to_string(remaining, &mut output, false);
        remaining = &remaining[read..];
        match result {
            CoderResult::InputEmpty => break,
            CoderResult::OutputFull => {
                output.reserve(remaining.len().saturating_mul(4).saturating_add(16));
            }
        }
    }
    output
}

fn emit_serial_failure(app: &AppHandle, session_id: &str, server_id: &str, message: String) {
    let error_payload = serde_json::json!({
        "sessionId": session_id,
        "serverId": server_id,
        "data": message,
        "error": message,
        // 与 shell-closed 一致携带原因标记：前端 shell-error 处理器先于 shell-closed
        // 收到事件，若不带 reason 会先行调度注定失败的重连（设备已不在位）
        "reason": "device_disconnected",
    });
    let _ = app.emit("ssh:shell-error", error_payload);
    let closed_payload = serde_json::json!({
        "sessionId": session_id,
        "serverId": server_id,
        "reason": "device_disconnected",
    });
    let _ = app.emit("ssh:shell-closed", closed_payload);
}

fn remove_session(session_id: &str) {
    if let Ok(mut sessions) = SESSIONS.write() {
        sessions.remove(session_id);
    }
}

/// 解析流控制
pub fn parse_flow_control(flow: &str) -> FlowControl {
    match flow.to_lowercase().as_str() {
        "software" | "xonxoff" | "xon/xoff" => FlowControl::Software,
        "hardware" | "rtscts" | "rts/cts" => FlowControl::Hardware,
        _ => FlowControl::None,
    }
}

/// 创建串口 Shell 会话并启动异步数据流
pub fn create_serial_shell(
    app: AppHandle,
    window_label: String,
    server_id: String,
    port_name: String,
    baud_rate: u32,
    data_bits: u32,
    stop_bits: f64,
    parity: String,
    flow_control: String,
    dtr: Option<bool>,
    rts: Option<bool>,
    encoding: Option<String>,
    device_vid: Option<u16>,
    device_pid: Option<u16>,
    device_serial_number: Option<String>,
) -> Result<String, String> {
    info!(
        "[Serial] 正在打开串口: {} @ {} baud, {}{}{}, flow={}",
        port_name, baud_rate, data_bits, parity, stop_bits, flow_control
    );

    let d_bits = parse_data_bits(data_bits)?;
    let (par, s_bits, win_par, win_stop) =
        parse_extended_line_settings_with_data_bits(Some(data_bits), &parity, stop_bits)?;
    let flow = parse_flow_control(&flow_control);
    let encoding_label = encoding.as_deref().unwrap_or("utf-8");
    let strict_ascii = encoding_label.eq_ignore_ascii_case("ascii")
        || encoding_label.eq_ignore_ascii_case("us-ascii");
    let resolved_enc = resolve_encoding(encoding_label)?;
    let port_name = resolve_port_name(
        port_name.trim(),
        device_vid,
        device_pid,
        device_serial_number.as_deref(),
    )?;

    let normalized_port = normalize_port_key(&port_name);
    let opening_guard = {
        let mut opening = OPENING_PORTS.lock().map_err(|e| e.to_string())?;
        if opening.contains(&normalized_port) {
            return Err(format!("串口 {} 正在建立连接，请勿重复打开", port_name));
        }
        if let Ok(sessions) = SESSIONS.read() {
            if let Some((existing_id, existing)) = sessions.iter().find(|(_, session)| {
                !session.is_closed.load(Ordering::Relaxed)
                    && normalize_port_key(&session.port_name) == normalized_port
            }) {
                return Err(format!(
                    "串口 {} 已被本应用中的会话占用（服务器 {}，会话 {}），请先关闭原工作台",
                    port_name, existing.server_id, existing_id
                ));
            }
        }
        opening.insert(normalized_port.clone());
        PortOpeningGuard(normalized_port)
    };

    // 打开串口硬件并克隆独立读取句柄（Windows 下同步注入 DTR 与 RTS_CONTROL_HANDSHAKE）
    let (mut port, reader_port_opt, write_raw_usize) = open_serial_port_with_line_settings(
        &port_name,
        baud_rate,
        d_bits,
        s_bits,
        par,
        flow,
        Duration::from_millis(8),
        win_par,
        win_stop,
        dtr,
        true,
    )?;
    let port_read = reader_port_opt.ok_or_else(|| "克隆串口读取句柄失败".to_string())?;

    // 非硬件流控时设置初始 RTS 电平
    if !matches!(flow, FlowControl::Hardware) {
        if let Some(r) = rts {
            let _ = port.write_request_to_send(r);
        }
    }

    let session_id = format!("serial-{}", uuid::Uuid::new_v4());
    let (write_tx, mut write_rx) = mpsc::channel::<SerialWriteRequest>(1024);
    let is_closed = Arc::new(AtomicBool::new(false));
    let paused = Arc::new(AtomicBool::new(false));
    let pause_notify = Arc::new((Mutex::new(()), Condvar::new()));
    let rx_bytes = Arc::new(AtomicU64::new(0));
    let tx_bytes = Arc::new(AtomicU64::new(0));
    let history = Arc::new(Mutex::new(VecDeque::with_capacity(4096)));

    let encoding_state = Arc::new(RwLock::new((resolved_enc, strict_ascii, 0u64)));
    let flow_state = Arc::new(RwLock::new(flow));
    let port_handle = Arc::new(Mutex::new(Some(port)));
    let write_raw_handle = AtomicUsize::new(write_raw_usize);
    let read_raw_handle = Arc::new(AtomicUsize::new(write_raw_usize));
    let reader_done = Arc::new((Mutex::new(false), Condvar::new()));
    let iap_rx_tx = Arc::new(Mutex::new(None));
    let iap_capture_rx = Arc::new(AtomicBool::new(true));
    let iap_cancel_flag = Arc::new(AtomicBool::new(false));
    let iap_active = Arc::new(AtomicBool::new(false));
    let capture = Arc::new(Mutex::new(None));
    let zmodem_mode = Arc::new(AtomicBool::new(false));
    let clear_tail_req = Arc::new(AtomicBool::new(false));

    let session = Arc::new(SerialSession {
        app: app.clone(),
        window_label,
        server_id: server_id.clone(),
        port_name: port_name.clone(),
        baud_rate: AtomicU64::new(baud_rate as u64),
        encoding_state: encoding_state.clone(),
        flow_control: flow_state,
        write_tx,
        is_closed: is_closed.clone(),
        paused: paused.clone(),
        pause_notify: pause_notify.clone(),
        rx_bytes: rx_bytes.clone(),
        tx_bytes: tx_bytes.clone(),
        history: history.clone(),
        port_handle: port_handle.clone(),
        write_raw_handle,
        read_raw_handle: read_raw_handle.clone(),
        reader_done: reader_done.clone(),
        iap_rx_tx: iap_rx_tx.clone(),
        iap_capture_rx: iap_capture_rx.clone(),
        iap_cancel_flag: iap_cancel_flag.clone(),
        iap_active: iap_active.clone(),
        capture: capture.clone(),
        zmodem_mode: zmodem_mode.clone(),
        clear_tail_req: clear_tail_req.clone(),
    });

    {
        let mut map = SESSIONS.write().map_err(|e| e.to_string())?;
        map.insert(session_id.clone(), session);
    }
    drop(opening_guard);

    let app_clone = app.clone();
    let sid_clone = session_id.clone();
    let srv_id_clone = server_id.clone();
    let is_closed_reader = is_closed.clone();
    let paused_reader = paused.clone();
    let pause_notify_reader = pause_notify.clone();
    let history_reader = history.clone();
    let encoding_reader = encoding_state.clone();
    let port_handle_reader = port_handle.clone();
    let rx_bytes_reader = rx_bytes.clone();
    let iap_rx_reader = iap_rx_tx.clone();
    let iap_capture_reader = iap_capture_rx.clone();
    let iap_cancel_reader = iap_cancel_flag.clone();
    let capture_reader = capture.clone();
    let zmodem_mode_reader = zmodem_mode.clone();
    let clear_tail_reader = clear_tail_req.clone();
    let read_raw_reader = read_raw_handle.clone();
    let reader_done_signal = reader_done.clone();

    // 1. 串口读取与转码线程（含 4ms/64KB 批处理合包 + 背压暂停保护）
    let reader_spawn = std::thread::Builder::new()
        .name(format!("serial-reader-{}", sid_clone))
        .spawn(move || {
            const RX_BATCH_MAX_BYTES: usize = 64 * 1024;
            const RX_BATCH_MAX_AGE: Duration = Duration::from_millis(4);
            const PAUSE_MAX_DURATION: Duration = Duration::from_secs(3);

            struct ReaderCleanup {
                read_raw: Arc<AtomicUsize>,
                done: Arc<(Mutex<bool>, Condvar)>,
                iap_rx: Arc<Mutex<Option<mpsc::Sender<Vec<u8>>>>>,
                iap_cancel: Arc<AtomicBool>,
                capture: Arc<Mutex<Option<SerialCaptureWriter>>>,
            }
            impl Drop for ReaderCleanup {
                fn drop(&mut self) {
                    self.read_raw.store(0, Ordering::SeqCst);
                    self.iap_cancel.store(true, Ordering::SeqCst);
                    if let Ok(mut guard) = self.iap_rx.lock() {
                        *guard = None;
                    }
                    let cap_opt = {
                        let mut cap_guard = self.capture.lock().unwrap_or_else(|e| e.into_inner());
                        cap_guard.take()
                    };
                    if let Some(cap) = cap_opt {
                        cap.stop();
                    }
                    let (lock, cvar) = &*self.done;
                    let mut finished = lock.lock().unwrap_or_else(|e| e.into_inner());
                    *finished = true;
                    cvar.notify_all();
                }
            }
            let _cleanup_guard = ReaderCleanup {
                read_raw: read_raw_reader,
                done: reader_done_signal,
                iap_rx: iap_rx_reader.clone(),
                iap_cancel: iap_cancel_reader,
                capture: capture_reader.clone(),
            };

            let mut reader = port_read;
            let mut buf = [0u8; 4096];
            let (mut current_enc, mut current_strict_ascii, mut current_gen) = encoding_reader
                .read()
                .map(|g| *g)
                .unwrap_or((encoding_rs::UTF_8, false, 0));
            let mut decoder = current_enc.new_decoder();
            let mut last_rx_at: Option<std::time::Instant> = None;
            let mut zmodem_tail: Vec<u8> = Vec::new();
            let mut zmodem_tail_since: Option<std::time::Instant> = None;
            let mut pending_normal: Vec<u8> = Vec::with_capacity(8192);
            let mut pending_normal_since: Option<std::time::Instant> = None;
            let mut pending_normal_gap_ms: u64 = 0;
            let mut pending_zmodem: Vec<u8> = Vec::with_capacity(8192);
            let mut pending_zmodem_since: Option<std::time::Instant> = None;

            let emit_normal_bytes = |chunk: &[u8], gap_ms: u64, dec: &mut encoding_rs::Decoder, enc_strict_ascii: bool| {
                if chunk.is_empty() {
                    return;
                }
                // 存入环形历史缓冲
                if let Ok(mut hist) = history_reader.lock() {
                    for &b in chunk {
                        if hist.len() >= HISTORY_CAPACITY {
                            hist.pop_front();
                        }
                        hist.push_back(b);
                    }
                }

                // 字符集转码为 UTF-8 字符串推送到前端终端
                let text: String = if enc_strict_ascii {
                    chunk
                        .iter()
                        .map(|byte| if byte.is_ascii() { char::from(*byte) } else { '\u{FFFD}' })
                        .collect()
                } else {
                    decode_stream_chunk(dec, chunk)
                };

                // 将日志帧零阻塞投递给独立写盘线程（队列断开/写盘失败时自动停盘）
                let failed_cap = {
                    if let Ok(mut cap_guard) = capture_reader.lock() {
                        if let Some(ref cap) = *cap_guard {
                            let payload = match cap.mode {
                                SerialCaptureMode::Raw => chunk.to_vec(),
                                SerialCaptureMode::Text => text.as_bytes().to_vec(),
                            };
                            if !cap.enqueue(payload) {
                                warn!("[Serial] 串口实时存盘写入失败，已自动停止采集: {}", cap.file_path);
                                cap_guard.take()
                            } else {
                                None
                            }
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                };
                if let Some(cap) = failed_cap {
                    cap.stop();
                }

                let raw_data = base64::engine::general_purpose::STANDARD.encode(chunk);
                let payload = serde_json::json!({
                    "sessionId": sid_clone,
                    "serverId": srv_id_clone,
                    "data": text,
                    "rawData": raw_data,
                    "gapMs": gap_ms,
                });
                if let Err(e) = app_clone.emit("ssh:shell-output", payload) {
                    warn!("[Serial] 推送输出事件失败: {}", e);
                }
            };

            let flush_normal = |pending: &mut Vec<u8>,
                                since: &mut Option<std::time::Instant>,
                                gap_ms: &mut u64,
                                dec: &mut encoding_rs::Decoder,
                                enc_strict_ascii: bool| {
                if !pending.is_empty() {
                    emit_normal_bytes(pending, *gap_ms, dec, enc_strict_ascii);
                    pending.clear();
                }
                *since = None;
                *gap_ms = 0;
            };

            let flush_zmodem = |pending: &mut Vec<u8>, since: &mut Option<std::time::Instant>| {
                if !pending.is_empty() {
                    let zdata = base64::engine::general_purpose::STANDARD.encode(&*pending);
                    let _ = app_clone.emit(
                        "ssh:shell-zmodem-data",
                        serde_json::json!({
                            "sessionId": sid_clone,
                            "data": zdata,
                        }),
                    );
                    pending.clear();
                }
                *since = None;
            };

            while !is_closed_reader.load(Ordering::Relaxed) {
                if clear_tail_reader.swap(false, Ordering::AcqRel) {
                    zmodem_tail.clear();
                    zmodem_tail_since = None;
                    pending_normal.clear();
                    pending_normal_since = None;
                    pending_normal_gap_ms = 0;
                }
                if !zmodem_mode_reader.load(Ordering::Relaxed) && !pending_zmodem.is_empty() {
                    flush_zmodem(&mut pending_zmodem, &mut pending_zmodem_since);
                }
                if let Ok(enc_guard) = encoding_reader.read() {
                    if enc_guard.2 != current_gen {
                        flush_normal(
                            &mut pending_normal,
                            &mut pending_normal_since,
                            &mut pending_normal_gap_ms,
                            &mut decoder,
                            current_strict_ascii,
                        );
                        current_enc = enc_guard.0;
                        current_strict_ascii = enc_guard.1;
                        current_gen = enc_guard.2;
                        decoder = current_enc.new_decoder();
                    }
                }

                // 背压流控暂停：当 xterm 写入水位过高时短暂挂起读取（最长 3 秒自动恢复防死锁）
                if paused_reader.load(Ordering::Acquire) && !zmodem_mode_reader.load(Ordering::Relaxed)
                {
                    let iap_active_now = iap_rx_reader
                        .lock()
                        .map(|g| g.is_some())
                        .unwrap_or(false);
                    if !iap_active_now {
                        flush_normal(
                            &mut pending_normal,
                            &mut pending_normal_since,
                            &mut pending_normal_gap_ms,
                            &mut decoder,
                            current_strict_ascii,
                        );
                        let (lock, cvar) = &*pause_notify_reader;
                        let wait_start = std::time::Instant::now();
                        let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
                        while paused_reader.load(Ordering::Acquire)
                            && !is_closed_reader.load(Ordering::Relaxed)
                            && !zmodem_mode_reader.load(Ordering::Relaxed)
                        {
                            if wait_start.elapsed() >= PAUSE_MAX_DURATION {
                                paused_reader.store(false, Ordering::Release);
                                break;
                            }
                            let (next_g, _) = cvar
                                .wait_timeout(guard, Duration::from_millis(100))
                                .unwrap_or_else(|e| e.into_inner());
                            guard = next_g;
                        }
                        if is_closed_reader.load(Ordering::Relaxed) {
                            break;
                        }
                    }
                }

                match reader.read(&mut buf) {
                    Ok(n) if n > 0 => {
                        let now_rx = std::time::Instant::now();
                        let gap_ms = last_rx_at
                            .map(|prev| now_rx.duration_since(prev).as_millis() as u64)
                            .unwrap_or(0);
                        last_rx_at = Some(now_rx);
                        let raw_bytes = &buf[..n];
                        rx_bytes_reader.fetch_add(n as u64, Ordering::Relaxed);

                        // 若当前会话挂载了 IAP 传输接收通道，分块有界转发给 IAP 协议引擎
                        let mut iap_owned = false;
                        if let Ok(guard) = iap_rx_reader.lock() {
                            if let Some(ref sender) = *guard {
                                iap_owned = true;
                                if iap_capture_reader.load(Ordering::Relaxed) {
                                    let _ = sender.try_send(raw_bytes.to_vec());
                                }
                            }
                        }

                        if iap_owned {
                            flush_normal(
                                &mut pending_normal,
                                &mut pending_normal_since,
                                &mut pending_normal_gap_ms,
                                &mut decoder,
                                current_strict_ascii,
                            );
                            flush_zmodem(&mut pending_zmodem, &mut pending_zmodem_since);
                            zmodem_tail.clear();
                            zmodem_tail_since = None;
                            continue;
                        }

                        if zmodem_mode_reader.load(Ordering::Relaxed) {
                            if pending_zmodem.is_empty() {
                                pending_zmodem_since = Some(now_rx);
                            }
                            pending_zmodem.extend_from_slice(raw_bytes);
                            if pending_zmodem.len() >= RX_BATCH_MAX_BYTES
                                || pending_zmodem_since
                                    .is_some_and(|t| t.elapsed() >= RX_BATCH_MAX_AGE)
                            {
                                flush_zmodem(&mut pending_zmodem, &mut pending_zmodem_since);
                            }
                            continue;
                        }

                        let combined_storage: Vec<u8>;
                        let scan_slice: &[u8] = if zmodem_tail.is_empty() {
                            raw_bytes
                        } else {
                            combined_storage = [zmodem_tail.as_slice(), raw_bytes].concat();
                            zmodem_tail.clear();
                            zmodem_tail_since = None;
                            &combined_storage
                        };

                        if let Some(pos) = crate::ssh::zmodem::find_zmodem_start(scan_slice) {
                            if pos > 0 {
                                if pending_normal.is_empty() {
                                    pending_normal_since = Some(now_rx);
                                    pending_normal_gap_ms = gap_ms;
                                }
                                pending_normal.extend_from_slice(&scan_slice[..pos]);
                            }
                            flush_normal(
                                &mut pending_normal,
                                &mut pending_normal_since,
                                &mut pending_normal_gap_ms,
                                &mut decoder,
                                current_strict_ascii,
                            );
                            zmodem_mode_reader.store(true, Ordering::SeqCst);
                            let zdata = base64::engine::general_purpose::STANDARD.encode(&scan_slice[pos..]);
                            let _ = app_clone.emit("ssh:shell-zmodem-detected", serde_json::json!({
                                "sessionId": sid_clone,
                                "data": zdata,
                            }));
                            continue;
                        }

                        let keep = crate::ssh::zmodem::zmodem_prefix_keep_len(scan_slice);
                        let flush_end = scan_slice.len().saturating_sub(keep);
                        if keep > 0 {
                            zmodem_tail.extend_from_slice(&scan_slice[flush_end..]);
                            zmodem_tail_since = Some(now_rx);
                        }
                        if flush_end > 0 {
                            if pending_normal.is_empty() {
                                pending_normal_since = Some(now_rx);
                                pending_normal_gap_ms = gap_ms;
                            }
                            pending_normal.extend_from_slice(&scan_slice[..flush_end]);
                        }
                        if !pending_normal.is_empty()
                            && (pending_normal.len() >= RX_BATCH_MAX_BYTES
                                || pending_normal_since
                                    .is_some_and(|t| t.elapsed() >= RX_BATCH_MAX_AGE))
                        {
                            flush_normal(
                                &mut pending_normal,
                                &mut pending_normal_since,
                                &mut pending_normal_gap_ms,
                                &mut decoder,
                                current_strict_ascii,
                            );
                        }
                    }
                    Ok(0) => {
                        flush_normal(
                            &mut pending_normal,
                            &mut pending_normal_since,
                            &mut pending_normal_gap_ms,
                            &mut decoder,
                            current_strict_ascii,
                        );
                        flush_zmodem(&mut pending_zmodem, &mut pending_zmodem_since);
                        if !zmodem_tail.is_empty() {
                            let stale = std::mem::take(&mut zmodem_tail);
                            emit_normal_bytes(&stale, 0, &mut decoder, current_strict_ascii);
                        }
                        // POSIX TTY EOF / 挂断
                        if is_closed_reader
                            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                            .is_ok()
                        {
                            warn!("[Serial] 串口设备流已结束 (EOF): {}", sid_clone);
                            emit_serial_failure(
                                &app_clone,
                                &sid_clone,
                                &srv_id_clone,
                                "串口连接已被远端或驱动关闭 (EOF)".to_string(),
                            );
                            if zmodem_mode_reader.swap(false, Ordering::SeqCst) {
                                let _ = app_clone.emit("ssh:shell-zmodem-end", serde_json::json!({ "sessionId": sid_clone }));
                            }
                            let mut handle = port_handle_reader.lock().unwrap_or_else(|e| e.into_inner());
                            *handle = None;
                            drop(handle);
                            remove_session(&sid_clone);
                        }
                        break;
                    }
                    Ok(_) => unreachable!(),
                    Err(ref e) if e.kind() == std::io::ErrorKind::Interrupted => {
                        continue;
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        flush_normal(
                            &mut pending_normal,
                            &mut pending_normal_since,
                            &mut pending_normal_gap_ms,
                            &mut decoder,
                            current_strict_ascii,
                        );
                        flush_zmodem(&mut pending_zmodem, &mut pending_zmodem_since);
                        std::thread::sleep(Duration::from_millis(2));
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::TimedOut => {
                        flush_normal(
                            &mut pending_normal,
                            &mut pending_normal_since,
                            &mut pending_normal_gap_ms,
                            &mut decoder,
                            current_strict_ascii,
                        );
                        flush_zmodem(&mut pending_zmodem, &mut pending_zmodem_since);
                        // 等待 >= 200ms 再冲刷尾部星号前导字节，兼容 4800 baud 等低速分包
                        if !zmodem_tail.is_empty()
                            && zmodem_tail_since.is_some_and(|t| t.elapsed() >= Duration::from_millis(200))
                        {
                            let stale = std::mem::take(&mut zmodem_tail);
                            zmodem_tail_since = None;
                            emit_normal_bytes(&stale, 0, &mut decoder, current_strict_ascii);
                        }
                    }
                    Err(e) => {
                        flush_normal(
                            &mut pending_normal,
                            &mut pending_normal_since,
                            &mut pending_normal_gap_ms,
                            &mut decoder,
                            current_strict_ascii,
                        );
                        flush_zmodem(&mut pending_zmodem, &mut pending_zmodem_since);
                        if !zmodem_tail.is_empty() {
                            let stale = std::mem::take(&mut zmodem_tail);
                            emit_normal_bytes(&stale, 0, &mut decoder, current_strict_ascii);
                        }
                        if is_closed_reader
                            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                            .is_ok()
                        {
                            warn!("[Serial] 读取串口出错或设备已拔出: {}", e);
                            emit_serial_failure(
                                &app_clone,
                                &sid_clone,
                                &srv_id_clone,
                                format!("串口读取异常或设备已断开: {}", e),
                            );
                            if zmodem_mode_reader.swap(false, Ordering::SeqCst) {
                                let _ = app_clone.emit("ssh:shell-zmodem-end", serde_json::json!({ "sessionId": sid_clone }));
                            }
                            let mut handle = port_handle_reader.lock().unwrap_or_else(|e| e.into_inner());
                            *handle = None;
                            drop(handle);
                            remove_session(&sid_clone);
                        }
                        break;
                    }
                }
            }

            info!("[Serial] 读线程已退出: {}", sid_clone);
        });
    if let Err(e) = reader_spawn {
        remove_session(&session_id);
        let mut handle = port_handle.lock().unwrap_or_else(|err| err.into_inner());
        *handle = None;
        return Err(format!("启动串口读线程失败: {}", e));
    }

    // 2. 串口写入协程（不调用同步 FlushFileBuffers 阻塞读句柄，瞬态写超时分片重试）
    let is_closed_writer = is_closed.clone();
    let port_handle_writer = port_handle.clone();
    let app_writer = app.clone();
    let sid_writer = session_id.clone();
    let srv_writer = server_id.clone();
    let tx_bytes_writer = tx_bytes.clone();
    let capture_writer = capture.clone();
    let zmodem_writer = zmodem_mode.clone();
    tokio::task::spawn_blocking(move || {
        while let Some(request) = write_rx.blocking_recv() {
            let SerialWriteRequest { data, completion } = request;
            if is_closed_writer.load(Ordering::Relaxed) {
                let _ = completion.send(Err("串口已关闭".to_string()));
                break;
            }

            let mut offset = 0usize;
            let write_deadline = std::time::Instant::now() + Duration::from_secs(5);
            let mut fatal_error: Option<String> = None;

            while offset < data.len() {
                if is_closed_writer.load(Ordering::Relaxed) {
                    fatal_error = Some("串口已关闭".to_string());
                    break;
                }
                let mut lock = match port_handle_writer.lock() {
                    Ok(lock) => lock,
                    Err(error) => {
                        fatal_error = Some(format!("串口写入锁异常: {}", error));
                        break;
                    }
                };
                let Some(port) = lock.as_mut() else {
                    fatal_error = Some("串口连接句柄已失效".to_string());
                    break;
                };

                match port.write(&data[offset..]) {
                    Ok(0) => {
                        drop(lock);
                        if std::time::Instant::now() >= write_deadline {
                            fatal_error = Some("串口发送超时（请检查流控 RTS/CTS 或 XOFF 状态）".to_string());
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    Ok(n) => {
                        offset += n;
                    }
                    Err(ref e)
                        if matches!(
                            e.kind(),
                            std::io::ErrorKind::TimedOut
                                | std::io::ErrorKind::Interrupted
                                | std::io::ErrorKind::WouldBlock
                                | std::io::ErrorKind::WriteZero
                        ) =>
                    {
                        drop(lock);
                        if std::time::Instant::now() >= write_deadline {
                            fatal_error = Some(format!("串口发送持续超时: {}", e));
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(5));
                    }
                    Err(error) => {
                        *lock = None;
                        drop(lock);
                        fatal_error = Some(format!("串口写入失败或设备已断开: {}", error));
                        break;
                    }
                }
            }

            if let Some(message) = fatal_error {
                warn!("[Serial] {}", message);
                let _ = completion.send(Err(message.clone()));
                if is_closed_writer
                    .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                    .is_ok()
                {
                    if zmodem_writer.swap(false, Ordering::SeqCst) {
                        let _ = app_writer.emit("ssh:shell-zmodem-end", serde_json::json!({ "sessionId": sid_writer }));
                    }
                    let cap_opt = {
                        let mut cap_guard = capture_writer.lock().unwrap_or_else(|e| e.into_inner());
                        cap_guard.take()
                    };
                    if let Some(cap) = cap_opt {
                        cap.stop();
                    }
                    emit_serial_failure(&app_writer, &sid_writer, &srv_writer, message);
                    remove_session(&sid_writer);
                }
                break;
            }

            tx_bytes_writer.fetch_add(data.len() as u64, Ordering::Relaxed);
            let _ = completion.send(Ok(()));
        }
        info!("[Serial] 写协程已退出");
    });

    info!("[Serial] 串口会话创建成功: {}", session_id);
    Ok(session_id)
}

pub fn get_session(session_id: &str) -> Result<Arc<SerialSession>, String> {
    let map = SESSIONS.read().map_err(|e| e.to_string())?;
    map.get(session_id)
        .cloned()
        .ok_or_else(|| format!("串口会话不存在: {}", session_id))
}

/// 运行时动态切换串口编码
pub fn set_serial_encoding(session_id: &str, encoding_label: &str) -> Result<(), String> {
    let session = get_session(session_id)?;
    let normalized = encoding_label.trim();
    let strict_ascii = normalized.eq_ignore_ascii_case("ascii")
        || normalized.eq_ignore_ascii_case("us-ascii");
    let resolved = resolve_encoding(normalized)?;
    let mut guard = session.encoding_state.write().map_err(|e| e.to_string())?;
    guard.0 = resolved;
    guard.1 = strict_ascii;
    guard.2 = guard.2.wrapping_add(1);
    Ok(())
}

/// 运行时热修改已打开串口的波特率/帧格式/流控参数（保留滚动历史与会话）
#[allow(unused_variables)]
pub fn reconfigure_serial(
    session_id: &str,
    baud_rate: u32,
    data_bits: u32,
    stop_bits: f64,
    parity: &str,
    flow_control: &str,
) -> Result<(), String> {
    let session = get_session(session_id)?;
    if session.is_closed.load(Ordering::Relaxed) {
        return Err("串口已关闭".to_string());
    }
    if session.is_iap_active() {
        return Err("固件升级期间无法修改串口参数".to_string());
    }
    let d_bits = parse_data_bits(data_bits)?;
    let (par, s_bits, win_par, win_stop) =
        parse_extended_line_settings_with_data_bits(Some(data_bits), parity, stop_bits)?;
    let flow = parse_flow_control(flow_control);

    let mut lock = session.port_handle.lock().map_err(|e| e.to_string())?;
    let port = lock.as_mut().ok_or_else(|| "串口句柄不可用".to_string())?;

    port.set_baud_rate(baud_rate)
        .map_err(|e| format!("热更新波特率 {} 失败: {}", baud_rate, e))?;
    port.set_data_bits(d_bits)
        .map_err(|e| format!("热更新数据位失败: {}", e))?;
    port.set_parity(par)
        .map_err(|e| format!("热更新校验位失败: {}", e))?;
    port.set_stop_bits(s_bits)
        .map_err(|e| format!("热更新停止位失败: {}", e))?;
    port.set_flow_control(flow)
        .map_err(|e| format!("热更新流控制失败: {}", e))?;

    #[cfg(target_os = "windows")]
    if win_par.is_some() || win_stop.is_some() || matches!(flow, FlowControl::Hardware) {
        let raw_handle = session.write_raw_handle.load(Ordering::Acquire);
        apply_windows_dcb_overrides(raw_handle, win_par, win_stop, None, flow, &session.port_name)?;
    }

    session.baud_rate.store(baud_rate as u64, Ordering::Relaxed);
    if let Ok(mut f_guard) = session.flow_control.write() {
        *f_guard = flow;
    }
    info!(
        "[Serial] 热修改串口参数完成: {} @ {} baud, {}{}{}, flow={}",
        session.port_name, baud_rate, data_bits, parity, stop_bits, flow_control
    );
    Ok(())
}

/// 清空 OS 硬件收发缓冲及后端历史缓冲（可选清零收发统计计数器）
pub fn clear_serial_buffers(session_id: &str, reset_counters: bool) -> Result<(), String> {
    let session = get_session(session_id)?;
    if let Ok(mut lock) = session.port_handle.lock() {
        if let Some(ref mut port) = *lock {
            let _ = port.clear(ClearBuffer::All);
        }
    }
    if let Ok(mut hist) = session.history.lock() {
        hist.clear();
    }
    session.clear_tail_req.store(true, Ordering::Release);
    if reset_counters {
        session.rx_bytes.store(0, Ordering::Relaxed);
        session.tx_bytes.store(0, Ordering::Relaxed);
    }
    Ok(())
}

/// 向串口写入数据 (UTF-8 文本或转码后字节)
pub async fn write_to_serial(session_id: &str, data: &str) -> Result<(), String> {
    let session = get_session(session_id)?;

    if session.is_closed.load(Ordering::Relaxed) {
        return Err("串口已关闭".to_string());
    }
    if session.is_iap_active() {
        return Err("固件升级期间串口处于独占模式，已阻止普通数据发送".to_string());
    }

    let (encoding, strict_ascii, _) = *session.encoding_state.read().map_err(|e| e.to_string())?;
    if strict_ascii && !data.is_ascii() {
        return Err("内容包含非 ASCII 字符，无法按 ASCII 编码发送".to_string());
    }
    let (encoded, _, had_errors) = encoding.encode(data);
    if had_errors {
        return Err(format!(
            "内容包含无法用 {} 编码发送的字符",
            encoding.name()
        ));
    }

    session.write_raw_bytes(encoded.into_owned()).await
}

/// 向串口写入原始二进制数据
pub async fn write_raw_to_serial(session_id: &str, data: &[u8]) -> Result<(), String> {
    let session = get_session(session_id)?;

    if session.is_closed.load(Ordering::Relaxed) {
        return Err("串口已关闭".to_string());
    }
    if session.is_iap_active() {
        return Err("固件升级期间串口处于独占模式，已阻止原始数据发送".to_string());
    }

    session.write_raw_bytes(data.to_vec()).await
}

/// 向串口回写 Zmodem 协议响应字节（仅在处于 zmodem_mode 时放行，防 ZSINIT 泄漏）
pub async fn write_zmodem_to_serial(session_id: &str, data: &[u8]) -> Result<(), String> {
    let session = get_session(session_id)?;
    if session.is_closed.load(Ordering::Relaxed) || session.is_iap_active() {
        return Ok(());
    }
    if !session.zmodem_mode.load(Ordering::Acquire) {
        return Ok(());
    }
    session.write_raw_bytes(data.to_vec()).await
}

/// 发送 Break 信号（不跨 sleep 持锁，避免冻结读者/控制）
pub fn set_serial_break(session_id: &str, duration_ms: u64) -> Result<(), String> {
    let session = get_session(session_id)?;
    let dur = if duration_ms == 0 { 250 } else { duration_ms };

    {
        let mut lock = session.port_handle.lock().map_err(|e| e.to_string())?;
        let p = lock.as_mut().ok_or_else(|| "串口端口句柄不可用".to_string())?;
        p.set_break()
            .map_err(|e| format!("发送 Break 信号失败: {}", e))?;
    }

    let deadline = std::time::Instant::now() + Duration::from_millis(dur);
    while !session.is_closed.load(Ordering::Relaxed) {
        let now = std::time::Instant::now();
        if now >= deadline {
            break;
        }
        std::thread::sleep((deadline - now).min(Duration::from_millis(50)));
    }

    if !session.is_closed.load(Ordering::Relaxed) {
        let mut lock = session.port_handle.lock().map_err(|e| e.to_string())?;
        if let Some(ref mut p) = *lock {
            p.clear_break()
                .map_err(|e| format!("清除 Break 信号失败: {}", e))?;
        }
    }
    info!("[Serial] 已发送 Break 信号 ({}ms): {}", dur, session_id);
    Ok(())
}

/// 设置 DTR 电平
pub fn set_serial_dtr(session_id: &str, level: bool) -> Result<(), String> {
    let session = get_session(session_id)?;

    let mut lock = session.port_handle.lock().map_err(|e| e.to_string())?;
    if let Some(ref mut p) = *lock {
        p.write_data_terminal_ready(level)
            .map_err(|e| format!("设置 DTR 失败: {}", e))?;
        Ok(())
    } else {
        Err("串口句柄不可用".to_string())
    }
}

/// 设置 RTS 电平（RTS/CTS 硬件流控模式下禁止手动强行覆盖 RTS）
pub fn set_serial_rts(session_id: &str, level: bool) -> Result<(), String> {
    let session = get_session(session_id)?;
    if let Ok(flow) = session.flow_control.read() {
        if matches!(*flow, FlowControl::Hardware) {
            return Err("当前处于 RTS/CTS 硬件流控模式，RTS 引脚由驱动自动托管，无法手动设置".to_string());
        }
    }

    let mut lock = session.port_handle.lock().map_err(|e| e.to_string())?;
    if let Some(ref mut p) = *lock {
        p.write_request_to_send(level)
            .map_err(|e| format!("设置 RTS 失败: {}", e))?;
        Ok(())
    } else {
        Err("串口句柄不可用".to_string())
    }
}

/// 控制串口读线程暂停/恢复推送（用于前端 xterm 流量背压保护）
pub fn set_serial_paused(session_id: &str, paused: bool) -> Result<(), String> {
    let session = get_session(session_id)?;
    session.paused.store(paused, Ordering::Release);
    if !paused {
        let (lock, cvar) = &*session.pause_notify;
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        cvar.notify_all();
    }
    Ok(())
}

/// 获取 CTS, DSR, RI, CD 信号线状态
pub fn get_serial_signals(session_id: &str) -> Result<SerialSignals, String> {
    let session = get_session(session_id)?;

    let mut lock = session.port_handle.lock().map_err(|e| e.to_string())?;
    if let Some(ref mut p) = *lock {
        let cts = p.read_clear_to_send().unwrap_or(false);
        let dsr = p.read_data_set_ready().unwrap_or(false);
        let ri = p.read_ring_indicator().unwrap_or(false);
        let cd = p.read_carrier_detect().unwrap_or(false);
        Ok(SerialSignals { cts, dsr, ri, cd })
    } else {
        Err("串口句柄不可用".to_string())
    }
}

/// 获取串口历史输出数据
pub fn get_serial_history(session_id: &str) -> Result<String, String> {
    let session = get_session(session_id)?;

    let hist = session.history.lock().map_err(|e| e.to_string())?;
    let bytes: Vec<u8> = hist.iter().copied().collect();
    let (encoding, strict_ascii, _) = *session.encoding_state.read().map_err(|e| e.to_string())?;
    if strict_ascii {
        return Ok(bytes
            .iter()
            .map(|byte| if byte.is_ascii() { char::from(*byte) } else { '\u{FFFD}' })
            .collect());
    }
    let (decoded, _, _) = encoding.decode(&bytes);
    Ok(decoded.into_owned())
}

/// 获取串口原始历史字节（Base64），用于真实 HEX 视图与二进制导出。
pub fn get_serial_history_raw(session_id: &str) -> Result<String, String> {
    let session = get_session(session_id)?;
    let hist = session.history.lock().map_err(|e| e.to_string())?;
    let bytes: Vec<u8> = hist.iter().copied().collect();
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// 获取串口会话累计收发字节数。
pub fn get_serial_stats(session_id: &str) -> Result<SerialStats, String> {
    let session = get_session(session_id)?;
    Ok(SerialStats {
        rx_bytes: session.rx_bytes.load(Ordering::Relaxed),
        tx_bytes: session.tx_bytes.load(Ordering::Relaxed),
    })
}

/// 开启串口实时流式落盘（独立后台写线程，不阻塞串口读取）
pub fn start_serial_capture(
    session_id: &str,
    file_path: String,
    mode: SerialCaptureMode,
) -> Result<SerialCaptureStatus, String> {
    let session = get_session(session_id)?;
    let (new_cap, initial_size) = SerialCaptureWriter::start(file_path.clone(), mode)?;
    let old_cap = {
        let mut cap_guard = session.capture.lock().map_err(|e| e.to_string())?;
        let old = cap_guard.take();
        *cap_guard = Some(new_cap);
        old
    };
    if let Some(old) = old_cap {
        old.stop();
    }
    Ok(SerialCaptureStatus {
        active: true,
        file_path: Some(file_path),
        mode: match mode {
            SerialCaptureMode::Raw => "raw".to_string(),
            SerialCaptureMode::Text => "text".to_string(),
        },
        bytes_written: initial_size,
    })
}

/// 停止串口实时流式落盘并刷盘关闭文件
pub fn stop_serial_capture(session_id: &str) -> Result<SerialCaptureStatus, String> {
    let session = get_session(session_id)?;
    let cap_opt = {
        let mut cap_guard = session.capture.lock().map_err(|e| e.to_string())?;
        cap_guard.take()
    };
    if let Some(cap) = cap_opt {
        let file_path = cap.file_path.clone();
        let mode = cap.mode;
        let bytes_written = cap.stop();
        return Ok(SerialCaptureStatus {
            active: false,
            file_path: Some(file_path),
            mode: match mode {
                SerialCaptureMode::Raw => "raw".to_string(),
                SerialCaptureMode::Text => "text".to_string(),
            },
            bytes_written,
        });
    }
    Ok(SerialCaptureStatus {
        active: false,
        file_path: None,
        mode: "text".to_string(),
        bytes_written: 0,
    })
}

/// 查询串口实时流式落盘状态
pub fn get_serial_capture_status(session_id: &str) -> Result<SerialCaptureStatus, String> {
    let session = get_session(session_id)?;
    let cap_guard = session.capture.lock().map_err(|e| e.to_string())?;
    if let Some(ref cap) = *cap_guard {
        Ok(SerialCaptureStatus {
            active: true,
            file_path: Some(cap.file_path.clone()),
            mode: match cap.mode {
                SerialCaptureMode::Raw => "raw".to_string(),
                SerialCaptureMode::Text => "text".to_string(),
            },
            bytes_written: cap.current_bytes(),
        })
    } else {
        Ok(SerialCaptureStatus {
            active: false,
            file_path: None,
            mode: "text".to_string(),
            bytes_written: 0,
        })
    }
}

/// 退出串口 Zmodem 透传模式并通知前端清理状态机
pub fn exit_serial_zmodem(session_id: &str) {
    if let Ok(session) = get_session(session_id) {
        if session.zmodem_mode.swap(false, Ordering::SeqCst) {
            let _ = session
                .app
                .emit("ssh:shell-zmodem-end", serde_json::json!({ "sessionId": session_id }));
        }
    }
}

/// 一键执行 DTR / RTS 硬件复位或 Bootloader 下载组合时序预设（释放锁后休眠，避免阻塞读写）
pub fn pulse_serial_reset_preset(session_id: &str, preset: &str) -> Result<(), String> {
    let session = get_session(session_id)?;
    if session.is_closed.load(Ordering::Relaxed) {
        return Err("串口已关闭".to_string());
    }
    if session.is_iap_active() {
        return Err("固件升级期间串口处于独占模式，已阻止引脚时序控制".to_string());
    }
    let normalized = preset.trim().to_ascii_lowercase();
    let set_pins = |dtr_val: Option<bool>, rts_val: Option<bool>, err_ctx: &str| -> Result<(), String> {
        if session.is_closed.load(Ordering::Relaxed) {
            return Err("串口已关闭".to_string());
        }
        let mut lock = session.port_handle.lock().map_err(|e| e.to_string())?;
        let port = lock.as_mut().ok_or_else(|| "串口句柄不可用".to_string())?;
        if let Some(d) = dtr_val {
            port.write_data_terminal_ready(d)
                .map_err(|e| format!("{}: {}", err_ctx, e))?;
        }
        if let Some(r) = rts_val {
            port.write_request_to_send(r)
                .map_err(|e| format!("{}: {}", err_ctx, e))?;
        }
        Ok(())
    };

    match normalized.as_str() {
        "esp_bootloader" => {
            set_pins(Some(false), Some(true), "ESP 下载时序触发复位失败")?;
            std::thread::sleep(Duration::from_millis(100));
            set_pins(Some(true), Some(false), "ESP 下载时序切换 IO0 失败")?;
            std::thread::sleep(Duration::from_millis(50));
            set_pins(Some(false), None, "ESP 下载时序释放 DTR 失败")?;
            info!("[Serial] 已触发 ESP Bootloader 自动下载时序: {}", session_id);
        }
        "esp_reset" => {
            set_pins(Some(false), Some(true), "触发硬件复位失败")?;
            std::thread::sleep(Duration::from_millis(80));
            set_pins(None, Some(false), "释放硬件复位失败")?;
            info!("[Serial] 已触发硬件复位脉冲: {}", session_id);
        }
        "stm32_isp" => {
            set_pins(Some(true), Some(true), "STM32 ISP 进入 Boot0 失败")?;
            std::thread::sleep(Duration::from_millis(60));
            set_pins(None, Some(false), "STM32 ISP 释放复位失败")?;
            std::thread::sleep(Duration::from_millis(100));
            set_pins(Some(false), None, "STM32 ISP 释放 DTR 失败")?;
            info!("[Serial] 已触发 STM32 ISP 进入时序: {}", session_id);
        }
        other => {
            return Err(format!("不支持的硬件复位预设: {}", other));
        }
    }
    Ok(())
}

/// 关闭串口 Shell（等待读线程退出并释放底层句柄，消除重连占用竞争）
pub fn close_serial_shell(session_id: &str) -> Result<(), String> {
    let removed = {
        let mut map = SESSIONS.write().map_err(|e| e.to_string())?;
        map.remove(session_id)
    };
    if let Some(session) = removed {
        let cap_opt = {
            let mut cap_guard = session.capture.lock().unwrap_or_else(|e| e.into_inner());
            cap_guard.take()
        };
        if let Some(cap) = cap_opt {
            cap.stop();
        }
        if session.zmodem_mode.swap(false, Ordering::SeqCst) {
            let _ = session
                .app
                .emit("ssh:shell-zmodem-end", serde_json::json!({ "sessionId": session_id }));
        }
        session.cancel_iap();
        session.paused.store(false, Ordering::Release);
        {
            let (lock, cvar) = &*session.pause_notify;
            let _g = lock.lock().unwrap_or_else(|e| e.into_inner());
            cvar.notify_all();
        }
        session.is_closed.store(true, Ordering::SeqCst);
        session.write_raw_handle.store(0, Ordering::Release);
        {
            let mut lock = session.port_handle.lock().unwrap_or_else(|e| e.into_inner());
            *lock = None;
        }
        #[cfg(target_os = "windows")]
        {
            let raw_h = session.read_raw_handle.load(Ordering::Acquire);
            if raw_h != 0 {
                unsafe {
                    let _ = windows_sys::Win32::System::IO::CancelIoEx(
                        raw_h as windows_sys::Win32::Foundation::HANDLE,
                        std::ptr::null(),
                    );
                }
            }
        }
        let (lock, cvar) = &*session.reader_done;
        let finished = lock.lock().unwrap_or_else(|e| e.into_inner());
        if !*finished {
            let _ = cvar.wait_timeout(finished, Duration::from_millis(300));
        }
        info!("[Serial] 串口会话已释放: {}", session_id);
    }
    Ok(())
}

/// 关闭指定窗口创建的所有串口会话。
pub fn close_sessions_for_window(window_label: &str) {
    let ids = SESSIONS
        .read()
        .map(|sessions| {
            sessions
                .iter()
                .filter(|&(_id, session)| session.window_label == window_label).map(|(id, _session)| id.clone())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    for id in ids {
        let _ = close_serial_shell(&id);
    }
}

/// 应用退出时释放全部串口，确保 COM/TTY 不被残留句柄占用。
pub fn close_all_sessions() {
    let ids = SESSIONS
        .read()
        .map(|sessions| sessions.keys().cloned().collect::<Vec<_>>())
        .unwrap_or_default();
    for id in ids {
        let _ = close_serial_shell(&id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_settings_handle_windows_mark_space_and_1_5() {
        assert!(parse_stop_bits(3.0).is_err());
        assert!(parse_parity("invalid").is_err());
        #[cfg(target_os = "windows")]
        {
            assert!(parse_extended_line_settings("mark", 1.5).is_ok());
            assert!(parse_extended_line_settings("space", 1.0).is_ok());
        }
        #[cfg(not(target_os = "windows"))]
        {
            assert!(parse_stop_bits(1.5).is_err());
            assert!(parse_parity("mark").is_err());
            assert!(parse_parity("space").is_err());
        }
    }

    #[test]
    fn accepts_supported_line_settings() {
        assert!(matches!(parse_stop_bits(1.0), Ok(StopBits::One)));
        assert!(matches!(parse_stop_bits(2.0), Ok(StopBits::Two)));
        assert!(matches!(parse_parity("odd"), Ok(Parity::Odd)));
        assert!(matches!(parse_parity("even"), Ok(Parity::Even)));
    }

    #[test]
    fn streaming_decoder_keeps_split_multibyte_characters() {
        let mut decoder = encoding_rs::UTF_8.new_decoder();
        assert_eq!(decode_stream_chunk(&mut decoder, &[0xE4, 0xB8]), "");
        assert_eq!(decode_stream_chunk(&mut decoder, &[0xAD]), "中");
    }

    #[test]
    fn serial_text_and_hex_conversion_respects_encoding() {
        assert_eq!(encode_text_to_hex("AT", "utf-8").unwrap(), "41 54");
        assert_eq!(encode_text_to_hex("中", "gbk").unwrap(), "D6 D0");
        assert_eq!(decode_hex_to_text("D6 D0", "gbk").unwrap(), "中");
        assert_eq!(decode_hex_to_text("41 FF 42", "utf-8").unwrap(), "A\u{FFFD}B");
        assert!(encode_text_to_hex("中", "ascii").is_err());
    }

    #[test]
    fn validates_data_bits_frame_combinations_and_com_prefix() {
        assert!(parse_data_bits(9).is_err());
        assert!(parse_extended_line_settings_with_data_bits(Some(8), "none", 1.5).is_err());
        assert!(parse_extended_line_settings_with_data_bits(Some(5), "none", 2.0).is_err());
        #[cfg(target_os = "windows")]
        {
            assert_eq!(normalize_port_key(r"\\.\COM12"), "com12");
            assert_eq!(normalize_port_key(" COM12 "), "com12");
        }
    }

    #[test]
    fn windows_dcb_control_bits_preserve_dtr_and_enable_rts_handshake() {
        let mut bits: u32 = 0b0000_0000_0000_0000_0000_0000_0010_0000; // fDtrControl = 2 initially
        // dtr = None should preserve existing fDtrControl bits; Hardware should set bit 2 and fRtsControl = 2
        apply_dcb_control_bits(&mut bits, None, FlowControl::Hardware);
        assert_eq!((bits >> 4) & 0x3, 2);
        assert_eq!((bits >> 2) & 0x1, 1);
        assert_eq!((bits >> 12) & 0x3, 2);

        // dtr = Some(true) -> 1, Some(false) -> 0
        apply_dcb_control_bits(&mut bits, Some(true), FlowControl::None);
        assert_eq!((bits >> 4) & 0x3, 1);
        apply_dcb_control_bits(&mut bits, Some(false), FlowControl::None);
        assert_eq!((bits >> 4) & 0x3, 0);
    }

    #[test]
    fn capture_writer_persists_async_on_dedicated_thread() {
        let temp_path = std::env::temp_dir().join(format!(
            "qshell_serial_capture_test_{}.log",
            uuid::Uuid::new_v4()
        ));
        let path_str = temp_path.to_string_lossy().to_string();
        let (writer, init_size) =
            SerialCaptureWriter::start(path_str.clone(), SerialCaptureMode::Raw).unwrap();
        assert_eq!(init_size, 0);
        assert!(writer.enqueue(b"hello ".to_vec()));
        assert!(writer.enqueue(b"serial".to_vec()));
        let total = writer.stop();
        assert_eq!(total, 12);
        let content = std::fs::read_to_string(&temp_path).unwrap();
        assert_eq!(content, "hello serial");
        let _ = std::fs::remove_file(&temp_path);
    }

    #[test]
    fn high_throughput_capture_writer_stress_without_stall() {
        let temp_raw = std::env::temp_dir().join(format!(
            "qshell_serial_stress_raw_{}.bin",
            uuid::Uuid::new_v4()
        ));
        let (writer, _) =
            SerialCaptureWriter::start(temp_raw.to_string_lossy().to_string(), SerialCaptureMode::Raw)
                .unwrap();
        // 连续高并发模拟 921600+ baud 突发写入（2000 个 64B 分片，总计 128KB）
        let chunk = vec![0x5Au8; 64];
        for _ in 0..2000 {
            assert!(writer.enqueue(chunk.clone()));
        }
        let dropped = writer.dropped_chunks.load(Ordering::Relaxed);
        let total = writer.stop();
        assert_eq!(total + dropped * 64, 2000 * 64);

        // Text 模式并发突发含多行截断场景
        let temp_txt = std::env::temp_dir().join(format!(
            "qshell_serial_stress_txt_{}.log",
            uuid::Uuid::new_v4()
        ));
        let (txt_writer, _) = SerialCaptureWriter::start(
            temp_txt.to_string_lossy().to_string(),
            SerialCaptureMode::Text,
        )
        .unwrap();
        for i in 0..200 {
            let line = format!("frame #{:04} temp:25.4 volt:3.30\n", i);
            assert!(txt_writer.enqueue(line.into_bytes()));
        }
        let txt_total = txt_writer.stop();
        let txt_content = std::fs::read_to_string(&temp_txt).unwrap();
        assert!(txt_total > 0);
        assert!(txt_content.contains("frame #0199"));
        let _ = std::fs::remove_file(&temp_raw);
        let _ = std::fs::remove_file(&temp_txt);
    }

    #[test]
    fn resolves_fallback_port_name_safely_without_hardware() {
        let resolved = resolve_port_name("COM99", Some(0x10C4), Some(0xEA60), None).unwrap();
        assert_eq!(resolved, "COM99");
        let resolved_with_sn =
            resolve_port_name("COM99", Some(0x10C4), Some(0xEA60), Some("UNIQUE-SN-01")).unwrap();
        assert_eq!(resolved_with_sn, "COM99");
    }
}

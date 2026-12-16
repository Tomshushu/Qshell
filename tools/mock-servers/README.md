# 🛠️ Qshell 多机型全量本地模拟仿真套件 (Mock Server Hub)

本套件为 **Qshell (Tauri Edition)** 打造的高保真本地环境模拟器，可同时模拟 **Linux（标准/信创）、Windows Server、网络交换机/路由器、BMC 带外管理（Redfish）以及 SSH 跳板机** 等多种硬件与系统，用于日常开发、新特性调试、全面回归测试以及无实体机环境下的演示。

---

## 📋 模拟机器与协议清单

| 序号 | 机器分类 | 模拟机型与系统 | 开放协议与端口 | 认证方式与凭据 | 核心功能覆盖 |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **1** | **Linux 服务器 (密码)** | **Ubuntu 22.04 LTS** | SSH: `2222`<br>SFTP: `2222` | `root` / `123456`<br>`ubuntu` / `123456` | 彩色 Bash、`/proc/stat` & `/proc/meminfo` 动态指标、`df` 磁盘、`ps` 进程表、`systemctl` 服务、`ss` 端口、SFTP 文件读写 |
| **2** | **Linux 服务器 (RSA免密)** | **Alibaba Cloud Linux 3** | SSH: `2222` | 用户 `alinux`<br>私钥 `certs/id_rsa_test` (无密码) | 阿里云 ECS 系统识别 (`alinux`)、RSA 2048 位公钥免密登录 |
| **3** | **Linux 服务器 (加密密钥)** | **Debian 12 Bookworm** | SSH: `2222` | 用户 `debian`<br>私钥 `certs/id_rsa_passphrase`<br>Passphrase: `Secret@123` | Debian 12 系统识别 (`debian`)、带密码保护的加密私钥解密认证测试 |
| **4** | **Linux 服务器 (Ed25519)** | **Rocky Linux 9.4** | SSH: `2222` | 用户 `rocky`<br>私钥 `certs/id_ed25519_test` | Rocky Linux 系统识别 (`rocky`)、现代 Ed25519 高性能椭圆曲线签名密钥认证 |
| **5** | **Linux 服务器 (CA证书)** | **CentOS 7.9 Core** | SSH: `2222` | 用户 `centos`<br>证书 `certs/id_ed25519_test-cert.pub` | CentOS 系统识别 (`centos`)、OpenSSH CA 签发用户证书认证 (Certificate) |
| **6** | **Linux 云主机 (密码)** | **TencentOS Server 3.1** | SSH: `2222` | `tencentos` / `123456` | 腾讯云 CVM 系统识别 (`tencentos`)、Bash 终端、系统监控 |
| **7** | **Linux 云主机 (AWS)** | **Amazon Linux 2023** | SSH: `2222` | `ec2-user` / `123456` | AWS EC2 系统识别 (`amzn`)、Bash 终端、系统监控 |
| **8** | **轻量容器宿主 (密码)** | **Alpine Linux 3.20** | SSH: `2222` | `alpine` / `123456` | Alpine 系统识别 (`alpine`)、轻量边缘节点模拟 |
| **9** | **信创 Linux** | **银河麒麟 Kylin V10** | SSH: `2222` | `kylin` / `123456` | 信创系统 release 解析 (`kylin`)、Bash 终端、系统监控 |
| **10** | **Windows 服务器** | **Windows Server 2022** | SSH: `2223`<br>SFTP: `2223` | `Administrator` / `Admin@123`<br>`user` / `User@123` | PowerShell 终端、`Get-Process`、`Get-Service`、`Get-Volume`、`Get-CimInstance`、`C:/` 驱动器 SFTP 虚拟文件系统 |
| **11** | **网络交换机** | **华为 CloudEngine (VRP)** | Telnet: `2323`<br>SSH: `2324`（附加演示端口） | `admin` / `admin@123` | RFC 854 IAC 协商 (NAWS/TTYPE/ECHO)、`<Huawei>` / `[Huawei]` 视图、`display version`、`display interface` |
| **12** | **网络路由器** | **思科 Catalyst (IOS)** | SSH: `2224`<br>Telnet: `2226`（附加演示端口） | `admin` / `admin@123` | Cisco IOS `Router>` / `Router#`、`show version`、`show ip int brief` |
| **13** | **带外 BMC** | **Dell PowerEdge (iDRAC9)** | HTTPS: `8443` | `root` / `calvin` | Redfish RESTful API、一次性开机引导项 (`BootSourceOverrideTarget`)、动态温度/风扇/功耗、SEL 日志智能诊断、定位灯 |
| **14** | **带外 BMC** | **HPE ProLiant (iLO5)** | HTTPS: `8444` | `Administrator` / `Admin@123` | HPE iLO5 概览、电源控制、SEL 日志 |
| **15** | **运维跳板机** | **RHEL 9 Bastion Proxy** | SSH: `2225` | `jumpuser` / `jump123` | RHEL 9 图标识别 (`redhat`)、SSH direct-tcpip 隧道代理穿透 |

---

## 🔑 密钥与证书套件清单 (`tools/mock-servers/certs/`)

套件已内置生成了完整的 SSH 密钥与证书文件，可直接在客户端导入或选用：
- **`id_rsa_test`** / **`id_rsa_test.pub`**: 标准 RSA 2048 无密码私钥与公钥
- **`id_rsa_passphrase`** / **`id_rsa_passphrase.pub`**: AES-128 加密 RSA 私钥（**解密口令 / Passphrase: `Secret@123`**）
- **`id_ed25519_test`** / **`id_ed25519_test.pub`**: 现代 Ed25519 椭圆曲线签名密钥
- **`id_ed25519_test-cert.pub`**: 由 CA 签发的 OpenSSH 用户证书（Principals: `root`, `ubuntu`, `kylin`，有效期 10 年）
- **`id_ecdsa_test`** / **`id_ecdsa_test.pub`**: ECDSA P-256 椭圆曲线密钥
- **`ca_ed25519`** / **`ca_ed25519.pub`**: OpenSSH CA 根密钥
- **`authorized_keys`**: 包含上述所有测试公钥的授权列表（已挂载至虚拟机的 `/root/.ssh/authorized_keys` 与 `/home/ubuntu/.ssh/authorized_keys`）

---

## 🚀 快速启动与使用方法

### 0. 安装依赖（加密备份功能需要）

明文预设导出不需要额外依赖；加密备份（`encrypt_preset.py` 及 `mock_hub.py` 的自动刷新）依赖 `argon2-cffi` 与 `cryptography`：
```bash
pip install -r tools/mock-servers/requirements.txt
```
未安装时模拟服务与明文预设仍可正常使用，仅会跳过加密产物生成并打印警告。

### 1. 启动总控台（一键启动全部模拟机）
在项目根目录下运行：
```bash
python tools/mock-servers/mock_hub.py
```

### 2. 自动化端到端测试与自检
启动并自动测试全部模拟机连接、密码认证、密钥/证书解密认证与协议响应：
```bash
python tools/mock-servers/mock_hub.py --test
```
或者单独运行测试脚本：
```bash
python tools/mock-servers/test_all.py
```

### 3. 一键导入到 Qshell 应用
运行 `python tools/mock-servers/mock_hub.py --export`（或启动总控台）时，会自动在 `tools/mock-servers/` 目录下生成 `mock_servers_preset.json`（15 台预置机型，内置私钥与证书内容，证书路径为仓库相对路径），并同步刷新 `mock_servers_preset.encrypted.json` 加密备份。
1. 打开 Qshell 应用前端界面。
2. 进入 **服务器列表** -> 点击右上角 **导入服务器**。
3. 在「Qshell 备份」中选择 `tools/mock-servers/mock_servers_preset.encrypted.json`，导出密码填 **`Qshell@123`**，即可一键载入全部模拟服务器。

也可单独重新生成加密备份：
```bash
python tools/mock-servers/encrypt_preset.py [--source 明文.json] [--out 输出.json] [--password 口令]
```

> ⚠️ **关于加密口令的说明**：`Qshell@123` 硬编码在 `encrypt_preset.py` 中且已公开，此加密文件**仅用于演示 Qshell 备份的导入格式，并不是保密措施**。私钥内容本身也已包含在同一目录的明文 `mock_servers_preset.json` 中。请勿将这套机制用于保护任何真实凭据。

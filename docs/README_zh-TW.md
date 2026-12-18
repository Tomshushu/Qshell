<div align="center">

<p align="center">
  <img src="../public/logo.png" alt="Qshell Logo" width="108" height="108" />
</p>

# Qshell

### 🚀 現代化極速桌面終端機與多協定伺服器管理工作台

<p align="center">
  <a href="../README.md"><b>English</b></a> |
  <a href="./README_zh-CN.md"><b>简体中文</b></a> |
  <a href="./README_zh-TW.md"><b>繁體中文</b></a> |
  <a href="./README_ja.md"><b>日本語</b></a> |
  <a href="./README_ko.md"><b>한국어</b></a>
</p>

[![官方網站](https://img.shields.io/badge/Website-官方網站-0ea5e9.svg?style=flat-square&logo=googlechrome&logoColor=white)](https://tomshushu.github.io/Qshell/)
[![GitHub Release](https://img.shields.io/badge/GitHub-v1.0.28-blue.svg?style=flat-square&logo=github)](https://github.com/Tomshushu/Qshell/releases)
[![Gitee Release](https://img.shields.io/badge/Gitee-v1.0.28-red.svg?style=flat-square&logo=gitee)](https://gitee.com/Tom-shushu/qshell/releases)
[![License](https://img.shields.io/badge/License-Apache%202.0-green.svg?style=flat-square)](../LICENSE)
![Platform: Windows | macOS | Linux](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg?style=flat-square)

**輕量極速 · 本地馬可夫預測 · 現代極客美學 · 零知識雲漫遊 · 全協定支援 · SSH 通道監控**

[🌐 官方網站](https://tomshushu.github.io/Qshell/) · [📸 產品展示](#-產品介面展示-product-showcase) · [✨ 核心亮點](#-為什麼選擇-qshell-highlights) · [📖 功能特性](#-核心特性與亮點-key-features) · [📦 安裝下載](#-安裝與下載-download--installation) · [💬 意見回饋](#-意見回饋與支援-feedback--support)

</div>

---

## ✨ 為什麼選擇 Qshell？ (Highlights)

Qshell 致力於打造一款**輕巧、敏捷、安全且全能**的新一代伺服器管理工作台，將終端機互動與日常維運場景無縫融合：

- ⚡ **極致輕量 · 原生效能**  
  採用輕量化原生桌面核心驅動，日常執行記憶體僅需 **~60MB**，冷啟動秒開；終端機依託 GPU 硬體加速算繪引擎，支撐 100,000+ 行高頻捲動日誌，杜絕卡頓與掉幀。

- 🧠 **本地馬可夫鏈指令預測與 OSC-7 目錄感知**  
  基於一階馬可夫狀態轉移機率模型與終端機 OSC-7 協定，**0ms 本地計算、0 Token 開銷、100% 數據離線保密**。內建 Git、Docker、Systemd 等 7 大高頻工程連招與動態參數槽位回填（如 `mkdir` 自動推斷 `cd <dir>`），並伴隨個人擊鍵習慣自主在線學習，按 <kbd>Tab</kbd> 極速一鍵採納。

- 🎨 **對標頂級設計的極客工程 (Linear, Raycast & Cursor UI Standards)**  
  全棧重構視覺與微互動體驗：沉浸式 Raycast 觸感 `<Kbd>` 實體按鍵卡片、Linear 級柔和微透狀態徽章（Soft Badges）搭配 `status-dot-pulse` 動態呼吸指示燈、雙層髮絲級微光倒角與浮動 HUD 深度陰影；全局數字防抖（`tabular-nums`），徹底杜絕速率與效能指標的數值晃動。

- 📁 **現代化 SFTP 目錄重構與全格式開箱原生預覽**  
  高整合度 SFTP 檔案管理系統，配備全新 Raycast 風格的微藥丸雙欄路徑導覽（Capsule Breadcrumbs）、純淨無豎線髮絲表格、專屬 `FolderUp` 上級引導行與並發遞迴傳輸池；更首創免外部第三方軟體直接預覽 Word (`.docx`)、Excel (`.xlsx`)、PPT (`.pptx`)、PDF、程式碼語法醒目提示與各類壓縮包歸檔。

- 🖥️ **一站式多協定資產樞紐**  
  原生覆蓋 **SSH、本機 Shell、Telnet、工業級 Serial 序列埠、VNC、FTP / FTPS、Windows 原生 RDP 與頻外管理 BMC Redfish** 協定，支援多級鏈式跳板（ProxyJump）、SSH 通道連接埠轉發、信創國產化作業系統適配與樹狀分組拓撲，滿足從雲端主機到機房硬體的全場景連線。

- 📊 **基於 SSH 的深度系統感知與維運**
  基於安全 SSH 通道，開箱即得 CPU、記憶體細分、磁碟 IO、網路吞吐動態儀表板；並深度整合 **Systemd 系統服務管理**（含 journalctl 即時日誌）、行程資源拓撲與 **Docker 容器生命週期**一鍵管理。

- 🔐 **零知識 E2EE 端到端全量漫遊**  
  依託 Gitee / GitHub 私有儲存庫實現跨裝置即時漫遊。採用 `PBKDF2-HMAC-SHA256 + AES-256-GCM` 軍工級密碼學保障，主密碼與憑證**永不上雲**，安全漫遊主機資產、憑證庫、標籤拓撲乃至個性化終端機動態桌布。

- 🛡️ **自由分屏與無縫互動**  
  支援**無上限任意多路拖曳分屏**、獨立多工作區切換、標籤鎖定與彩色標記、動態影片背景跨端解析；終端機選取複製即刻消失無干擾，兼具生產力效率與賞心悅目的操作體驗。

- 🤖 **AI 維運小助手 · 可擴充 MCP 插件中心**  
  內建 Docker、JVM、Kubernetes、Nginx、Linux 核心 5 大免配置排障插件，直接複用已儲存的 SSH 連線；也可在 **AI 設定 → MCP 插件中心** 接入任意標準 MCP 服務（本機工具或遠端 HTTP / SSE），支援讀寫授權、憑證加密與敏感資訊去識別化稽核。

---

## 📸 產品介面展示 (Product Showcase)

<p align="center">
  <img src="../website/assets/screens/dashboard.png" alt="Qshell 資產儀表板" width="96%" />
  <br />
  <sub><b>分組伺服器儀表板</b> — 支援自訂樹狀分組、標籤篩選與全協定資產一鍵直連</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="../website/assets/screens/ai-assistant.png" alt="AI 維運助手" width="100%" />
      <br />
      <sub><b>AI 維運助手</b> — 按標籤頁隔離的 Agent 智慧診斷，支援唯讀探測審批與結構化證據鏈表格</sub>
    </td>
    <td width="50%" align="center">
      <img src="../website/assets/screens/split-panes.png" alt="遞迴自由分屏" width="100%" />
      <br />
      <sub><b>無上限自由分屏</b> — 拖曳任意標籤頁即可遞迴嵌套分屏，各窗格狀態與主題互不干擾</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="../website/assets/screens/command-broadcast.png" alt="多窗格指令廣播" width="100%" />
      <br />
      <sub><b>多窗格指令廣播</b> — 一鍵開啟廣播模式，跨多台伺服器同步執行維運指令</sub>
    </td>
    <td width="50%" align="center">
      <img src="../website/assets/screens/terminal-themes.png" alt="終端機主題與動態桌布" width="100%" />
      <br />
      <sub><b>50 套終端機主題與自訂桌布</b> — 支援背景透明度調節與沉浸式極客桌面美學</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="../website/assets/screens/monitoring.png" alt="SSH 即時系統監控" width="100%" />
      <br />
      <sub><b>基於 SSH 的系統即時監控</b> — 無須在遠端安裝任何 Agent，即時觀測 CPU、記憶體、磁碟 I/O 與網路吞吐</sub>
    </td>
    <td width="50%" align="center">
      <img src="../website/assets/screens/new-connection.png" alt="全協定新建連線" width="100%" />
      <br />
      <sub><b>全協定統一接入入口</b> — 一站式管理 SSH、Windows 遠端、網路設備、BMC 頻外、序列埠與本機 Shell</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="../website/assets/screens/cloud-backup.png" alt="零知識端到端雲同步" width="100%" />
      <br />
      <sub><b>零知識 E2EE 端到端雲漫遊</b> — 本機 AES-256-GCM 加密後同步至 Gitee / GitHub 私有儲存庫</sub>
    </td>
    <td width="50%" align="center">
      <img src="../website/assets/screens/app-lock.png" alt="手勢與密碼應用鎖" width="100%" />
      <br />
      <sub><b>密碼 / 手勢應用鎖</b> — 支援閒置自動鎖定與離席一鍵鎖屏，全方位防護已儲存憑證</sub>
    </td>
  </tr>
</table>

---

## 📖 專案簡介 (Introduction)

**Qshell** 是一款面向系統管理員、維運工程師與技術團隊打造的**現代化極速桌面伺服器維運與多協定工作台**。

產品以輕量、安全與高可用為核心理念，將主機資產樹、全協定終端機與遠端桌面（SSH / 本機 Shell / Telnet / Serial / VNC / RDP / FTP & FTPS / BMC Redfish）、企業級認證矩陣（PKCS#11 智慧卡與 YubiKey PIV / Kerberos GSSAPI 單一登入 / 2FA 雙因素認證 / OpenSSH CA 憑證）、帶並發斷點續傳的 SFTP 檔案管理、工作階段錄製回放、基於 SSH 通道的系統指標監控、Systemd 服務管理、Docker 容器控制、SSH 通道轉發、全格式檔案即時預覽與**端到端零知識加密（E2EE）全量配置漫遊**深度融合於同一個優雅直觀的工作台中。

---

## 🌟 核心特性與亮點 (Key Features)

### 1. ⚡ 極致效能與現代桌面體驗
- **輕量原生核心**：記憶體佔用較常規終端機降低 **70%+**，冷啟動秒開，極致輕巧。
- **GPU 硬體加速算繪**：支撐 100,000+ 行高頻捲動日誌，杜絕卡頓與掉幀。
- **無限層級自由分屏 (Unlimited Split Panes)**：
  - **無窗格數量上限**：基於二元樹動態佈局，支援將任意標籤頁拖曳到目標窗格的上下左右邊緣進行遞迴嵌套切分；
  - **彈性視口調整**：窗格間支援滑鼠拖曳即時調節比例（帶最小視口保護），適應多螢幕超寬顯示需求；
- **多工作區與標籤保護**：支援多工作區（Workspace）獨立隔離、標籤頁工作階段複製（Duplicate）、標籤重新命名、防誤觸加鎖（Lock）與自訂彩色標記；工作階段廣播與跨視窗拖曳，佈局切換時終端機實例與輸入歷史永不遺失。

### 2. 🧠 本地馬可夫鏈指令預測與 OSC-7 目錄感知 (Markov Command Intelligence & CWD Context)
- **0ms 極速本地推斷 · 零 Token 開銷**：
  - 徹底規避雲端大模型網路往返延遲（RTT）與 Token 配額限制，**100% 運行於端側本地**；
  - 嚴格離線保密，無需配置 API Key，即使在斷網環境或高密級機房依然流暢可用。
- **內建黃金工程連招拓撲 (Built-in Workflow Priors)**：
  - **Git 極速連招**：`git add .` $\xrightarrow{96\%}$ `git commit -m ""` $\xrightarrow{94\%}$ `git push`；`git pull` $\rightarrow$ `npm/pnpm install`；`git checkout -b <branch>` $\rightarrow$ `git push -u origin <branch>`；
  - **Docker & 容器編排**：`docker-compose down` $\xrightarrow{94\%}$ `docker-compose up -d` $\rightarrow$ `docker-compose logs -f`；`docker build` $\rightarrow$ `docker run -d`；
  - **Systemd 系統服務管理**：`systemctl restart <svc>` $\xrightarrow{96\%}$ `systemctl status <svc>` $\rightarrow$ `journalctl -u <svc> -f`；
  - **目錄與自動化歸檔**：`tar -zxvf <pkg>` / `unzip <pkg>` $\rightarrow$ `cd <解壓目錄>`；`df -h` $\rightarrow$ `du -sh * | sort -hr | head -n 10`；`nginx -t` $\rightarrow$ `systemctl reload nginx`。
- **動態參數槽位抽取與回填 (Slot Extraction & Propagation)**：
  - 告別死板指令補全，能夠智慧擷取前序指令中的參數（如路徑、服務名稱、容器名稱、分支名稱）；
  - 例如上一步執行 `mkdir -p /data/app_v2`，下一步鍵入 `c` 自動提取路徑並預測 `cd /data/app_v2`，按 <kbd>Tab</kbd> 一鍵成型。
- **OSC-7 協定驅動的即時工作目錄 (CWD) 感知**：
  - 深度支援終端機 OSC-7（Operating System Command 7）協定，即時毫秒級擷取遠端 Shell 目前工作目錄；
  - 依據目錄環境進行上下文隔離與加權（如 `/var/log` 下優先推薦日誌追蹤指令，程式碼倉庫下優先推薦構建與 Git 連招）。
- **端側自適應強化學習與時效衰減 (Online Self-Learning & Recency Decay)**：
  - 每次在終端機按 Enter 提交指令，本地自動學習並加權連續指令轉移對；
  - 即使是企業專屬私有腳本或自訂構建指令，執行 1~2 次後即可永久沉澱為個人專屬預測；配合時間半衰期自動遺忘陳舊指令，越用越貼合肌肉記憶。

### 3. 🎨 現代設計工程與桌面級微質感 (Modern Design System & Tactile Engineering)
- **實體觸感按鍵系統 (Tactile Keycaps)**：原生級 `<Kbd>` 規範，帶有頂部微倒角高光與暗色浮雕微邊框，在設定面板、快捷鍵說明、AI 互動與目錄導覽中全面統一。
- **Linear 級狀態微徽章 (Soft Badges & Pulse Dots)**：告別高飽和度刺眼色塊，採用柔和微透背景與 `status-dot-pulse` 動態呼吸微光，清晰區分在線、監聽、傳輸中、故障與停止狀態。
- **髮絲級雙層微光層級 (Hairline Glassmorphism)**：全局指令面板 (⌘K)、終端機搜尋 HUD、滑鼠右鍵選單與快顯彈窗注入 `inset 0 1px 0` 頂部髮絲內高光與多層抗鋸齒懸浮軟陰影。
- **Cursor 極光微光氛圍 (Subtle Aurora Glow)**：AI 助手與核心工作區注入深邃暗色極光氛圍，科技感十足且視覺柔和耐看。
- **全局數字防抖 (Tabular Figures)**：SFTP 傳輸速率、行程監控（PID/CPU/MEM/VSZ/RSS）、序列埠收發吞吐與終端機搜尋計數全量注入 `font-mono tabular-nums`，徹底杜絕字元寬度跳變帶來的視覺疲勞。

### 4. 📁 現代化 SFTP 與全格式開箱即用原生預覽
- **微藥丸雙欄路徑導覽 (Capsule Breadcrumbs)**：每一個路徑層級均為圓角懸浮膠囊，目前活躍末級目錄醒目提示並攜帶展開資料夾微圖示 (`FolderOpen`)，支援根路徑與磁碟機代號一鍵選取切換。
- **極簡髮絲排版與專屬上級導覽**：徹底摒棄傳統 Excel 風格的縱向分割豎線，採用純淨水平髮絲排版；配備獨立的 `FolderUp` 上級引導行，避免誤觸重新命名。
- **遞迴目錄高並發傳輸池 (Worker Pool)**：深度優化資料夾遞迴掃描與並發上傳/下載任務並發池，即時傳輸吞吐率高精平滑估算。
- **開箱即用多格式原生預覽**：無須依賴第三方外部軟體，直接在應用程式內快速預覽：
  - 📄 **文書檔案**：Word (`.docx`)、Excel (`.xlsx`)、PowerPoint (`.pptx`)、PDF、Markdown；
  - 🖼️ **圖片與向量圖**：PNG, JPG, WEBP, GIF, SVG, BMP, TIFF, PSD 等；
  - 📦 **主流壓縮包**：Zip / Jar / Apk 互動式樹狀瀏覽，Tar, Gz, 7z, Rar 線上預覽，以及多格式（含 Xz、Bz2）快速解壓縮；
  - 📝 **程式碼與日誌**：支援多種主流程式語言語法醒目提示與輕量級線上快速編輯儲存。

### 5. 🔐 零知識全量端到端雲漫遊 (Zero-Knowledge E2EE Sync)
- **多維度資產無感漫遊**：完整同步伺服器配置與憑證、樹狀分組拓撲、SSH 金鑰對庫、分類標籤、已知主機信任指紋 (`Known Hosts`)、常用指令收藏庫 (`Quick Commands`) 以及日誌關鍵字書籤。
- **多媒體背景與個性化習慣漫遊**：首次支援終端機自訂背景桌布與動態影片同步，透過虛擬協定 `media://` 抹平跨作業系統路徑差異；本地 UI 風格、終端機字型字級、主題配色、快捷連線歷史與指令執行歷史換機一鍵無縫還原。
- **企業級密碼學保障**：
  - **NIST SP 800-132**：採用 `PBKDF2-HMAC-SHA256`（100,000 次高強度反覆運算 + 16 位元組高熵隨機 Salt）衍生金鑰；
  - **NIST SP 800-38D**：`AES-256-GCM` 全包認證加密與 16 位元組完整性標籤防篡改；
  - **零知識原則**：主密碼與明文憑證永不上雲，第三方託管（GitHub / Gitee 私有儲存庫）僅持有高強度密文信封；本地全量端到端加密同步資產與配置，支援 Token 與主密碼一鍵安全複製。

### 6. 🖥️ 全協定資產管理與靈活認證
- **全協定棧覆蓋**：
  - **Linux / Unix / 國產信創系統**：SSH 終端機、本機 Shell (Local Shell)、SFTP / FTP(S) 雙向管理、VNC 遠端桌面，深度適配各類主流與客製化發行版；
  - **網路硬體與序列埠 (Serial / COM)**：完備的工業級序列埠除錯終端機（傳輸速率、資料位元、停止位元、流量控制、HEX/ASCII 雙模、CRC 校驗、DTR/RTS 訊號監測、VID/PID 穩定重連）與 Telnet 工作階段；
  - **Windows 目標**：便捷調用系統原生 RDP 用戶端；
  - **伺服器頻外管理 (BMC)**：Redfish over HTTPS 協定，硬體狀態與電源遠端開關/重開機。
- **SSH 通道與連接埠轉發 (Tunneling)**：
  - 內聯支援本機轉發（Local `-L`）、遠端轉發（Remote `-R`）與動態 SOCKS5 代理轉發（Dynamic `-D`），隨伺服器連線自動建立。
- **企業級多層次安全認證**：支援密碼、加密私密金鑰（Passphrase）、SSH Agent 身分列舉、**OpenSSH CA 憑證認證**、**2FA / OTP 雙因素互動認證 (`keyboard-interactive`)**、**PKCS#11 硬體智慧卡 / YubiKey PIV**、**Kerberos / GSSAPI (`gssapi-with-mic`) 企業單一登入**、全域身分憑證範本，以及 VNC / FTP(S) / 本機 Shell 與終端機工作階段錄製回放（`.jsonl` / `.cast`）。
- **資產安全防誤觸**：內建伺服器資源回收筒（Recycle Bin），支援軟刪除與一鍵找回。

### 7. 📊 基於 SSH 的深度系統感知與維運工具箱
- **SSH 通道監控**：基於安全 SSH 通道即時採集 CPU、記憶體細分、磁碟 IO、網路吞吐與 TCP 重傳率。
- **Systemd 系統服務管理**：圖形化啟停、重啟、重載 Linux 系統服務，管理開機自啟（enabled/disabled），檢視服務即時 CPU/記憶體與 `journalctl` 即時串流日誌。
- **行程與連接埠拓撲**：即時監測遠端行程樹資源佔用、依 CPU/記憶體排序，PID 衝突校驗防誤殺；視覺化探測本地與遠端監聽連接埠與網路連線。
- **Docker 容器生命週期管理**：檢視容器清單、即時狀態、串流日誌輸出、啟動/停止/重啟容器，免去手工輸入繁瑣指令。
- **網路綜合診斷工具**：一鍵執行 DNS 解析、Ping 延遲抖動、TCP 連接埠連通與 HTTP 狀態診斷。

### 8. 🛡️ 企業級安全堡壘與隱私控制
- **全能應用鎖 (Application Lock)**：支援密碼鎖與九點圖形鎖雙模式，閒置自動加鎖，斷開敏感工作階段保障機密安全（快捷鍵 <kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>L</kbd>）。
- **危險操作防禦**：多行程式碼與大文字貼上二次安全確認，有效防範駭客反彈 Shell 等隱蔽腳本攻擊。
- **主機指紋防偽校驗**：嚴格驗證 SSH Host Key，支援一鍵重設與信任指紋管理，阻斷中間人攻擊 (MITM)。
- **流暢無感互動**：終端機選取複製即刻消失關閉，杜絕任何多餘互動延時與視覺噪音。

---

## 📦 安裝與下載 (Download & Installation)

> 🌐 **推薦方式**：造訪 [**Qshell 官方網站**](https://tomshushu.github.io/Qshell/)，頁面自動識別您的作業系統並智慧測速直連下載安裝包。

Qshell 為各大主流作業系統提供了開箱即用的安裝包與綠色便攜版：

| 作業系統 | 架構 | 安裝包格式 | Gitee 鏡像載點 (中國大陸) | 全球發布源 (GitHub) |
| :--- | :--- | :--- | :--- | :--- |
| **Windows** | x86_64 / x64 (相容 ARM64) | `.exe` 安裝包 | [⚡ 下載 exe 安裝包](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.28/Qshell_1.0.28_x64-setup.exe) | [🌐 GitHub Releases](https://github.com/Tomshushu/Qshell/releases/tag/v1.0.28) |
| **Windows** | x86_64 / x64 | `-portable.zip` 便攜版 | [⚡ 下載 zip 便攜包](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.28/Qshell_1.0.28_x64-portable.zip) | [🌐 GitHub Releases](https://github.com/Tomshushu/Qshell/releases/tag/v1.0.28) |
| **macOS** | Universal 通用版 (Apple Silicon + Intel) | `.dmg` | [⚡ 下載通用版 dmg](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.28/Qshell_1.0.28_universal.dmg) | [🌐 GitHub Releases](https://github.com/Tomshushu/Qshell/releases/tag/v1.0.28) |
| **macOS** | Apple Silicon (M1-M4) / Intel | `.dmg` | [⚡ aarch64](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.28/Qshell_1.0.28_aarch64.dmg) · [⚡ x64](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.28/Qshell_1.0.28_x64.dmg) | [🌐 GitHub Releases](https://github.com/Tomshushu/Qshell/releases/tag/v1.0.28) |
| **Linux** | x86_64 / amd64 | `.AppImage` / `.deb` / `.rpm` | [⚡ AppImage](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.28/Qshell_1.0.28_amd64.AppImage) · [⚡ deb](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.28/Qshell_1.0.28_amd64.deb) · [⚡ rpm](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.27/Qshell-1.0.27-1.x86_64.rpm) | [🌐 GitHub Releases](https://github.com/Tomshushu/Qshell/releases/tag/v1.0.28) |

> 🔄 **全自動無感 OTA 線上升級**：已安裝 Qshell 的使用者無須手動重新下載，在【設定】→【檢查更新】中即可一鍵完成安全更新。

---

## ⌨️ 常用快捷鍵與操作技巧 (Productivity Tips)

| 快捷鍵 (Windows/Linux) | 快捷鍵 (macOS) | 操作行為與功能說明 |
| :--- | :--- | :--- |
| <kbd>Ctrl</kbd> + <kbd>K</kbd> | <kbd>Cmd</kbd> + <kbd>K</kbd> | **呼出全局指令調色板** (快速檢索主機、執行操作、切換主題外觀) |
| <kbd>Ctrl</kbd> + <kbd>T</kbd> | <kbd>Cmd</kbd> + <kbd>T</kbd> | 快速在目前活躍主機上**新建終端機標籤頁** |
| <kbd>Ctrl</kbd> + <kbd>W</kbd> | <kbd>Cmd</kbd> + <kbd>W</kbd> | **關閉目前活躍標籤頁** (受保護：支援防誤觸二次確認與不再提示) |
| <kbd>Ctrl</kbd> + <kbd>Tab</kbd> | <kbd>Ctrl</kbd> + <kbd>Tab</kbd> | 循環切換至**下一個標籤頁** |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Tab</kbd> | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Tab</kbd> | 循環切換至**上一個標籤頁** |
| <kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>L</kbd> | <kbd>Cmd</kbd> + <kbd>Option</kbd> + <kbd>L</kbd> | **一鍵鎖定應用** (呼出安全鎖屏或初次設定應用鎖) |
| <kbd>Ctrl</kbd> + <kbd>F</kbd> | <kbd>Cmd</kbd> + <kbd>F</kbd> | 呼出終端機螢幕關鍵字**醒目搜尋框** (Tabular 數字等寬防抖) |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>U</kbd> | <kbd>Cmd</kbd> + <kbd>Shift</kbd> + <kbd>U</kbd> | 開啟 / 收合**多行指令編排列** |
| <kbd>Alt</kbd> + <kbd>C</kbd> | <kbd>Alt</kbd> + <kbd>C</kbd> | 開啟**快捷指令**抽屜面板 |
| <kbd>Ctrl</kbd> + <kbd>=</kbd> / <kbd>-</kbd> / <kbd>0</kbd> | <kbd>Cmd</kbd> + <kbd>=</kbd> / <kbd>-</kbd> / <kbd>0</kbd> | **終端機字型縮放** (放大 / 縮小 / 重設) |
| <kbd>F11</kbd> | <kbd>F11</kbd> | 切換**終端機全螢幕模式** |
| <kbd>F5</kbd> / <kbd>F2</kbd> / <kbd>Delete</kbd> | <kbd>F5</kbd> / <kbd>F2</kbd> / <kbd>Delete</kbd> | **SFTP 檔案常用操作** (重新整理 / 重新命名 / 刪除) |
| <kbd>Esc</kbd> | <kbd>Esc</kbd> | **關閉浮動搜尋欄 / 調色板 / 對話框**，焦點智慧無縫返還終端機 |
| **滑鼠拖曳標籤頁至窗格邊緣** | **滑鼠拖曳標籤頁至窗格邊緣** | **無限多路分屏**：拖曳至窗格上/下/左/右亮點，實現任意無上限嵌套切分 |
| **標籤頁右鍵選單** | **標籤頁右鍵選單** | 工作階段快速複製、重新命名、**防誤關加鎖**、自訂彩色標記分類 |

---

## 💬 意見回饋與支援 (Feedback & Support)

歡迎您在使用過程中隨時向我們回饋建議或回報問題：

- **官方網站**：[https://tomshushu.github.io/Qshell/](https://tomshushu.github.io/Qshell/)
- **問題回饋與需求建議**：歡迎前往 [GitHub Issues](https://github.com/Tomshushu/Qshell/issues) 或 [Gitee Issues](https://gitee.com/Tom-shushu/qshell/issues) 提交回饋。
- **安全回報**：發現潛在安全漏洞請參閱 [**安全策略 (SECURITY.md)**](../SECURITY.md) 私密通知。

---

## 📄 開源許可證 (License)

本專案採用 [Apache License 2.0](../LICENSE) 協議開源。版權歸 Qshell 社群所有。

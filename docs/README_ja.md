<div align="center">

<p align="center">
  <img src="../public/logo.png" alt="Qshell Logo" width="108" height="108" />
</p>

# Qshell

### 🚀 近代的で極めて高速なデスクトップ端末 ＆ マルチプロトコル運用管理ワークベンチ

<p align="center">
  <a href="../README.md"><b>English</b></a> |
  <a href="./README_zh-CN.md"><b>简体中文</b></a> |
  <a href="./README_zh-TW.md"><b>繁體中文</b></a> |
  <a href="./README_ja.md"><b>日本語</b></a> |
  <a href="./README_ko.md"><b>한국어</b></a>
</p>

[![Official Website](https://img.shields.io/badge/Website-公式サイト-0ea5e9.svg?style=flat-square&logo=googlechrome&logoColor=white)](https://tomshushu.github.io/Qshell/)
[![GitHub Release](https://img.shields.io/badge/GitHub-v1.0.28-blue.svg?style=flat-square&logo=github)](https://github.com/Tomshushu/Qshell/releases)
[![Gitee Release](https://img.shields.io/badge/Gitee-v1.0.28-red.svg?style=flat-square&logo=gitee)](https://gitee.com/Tom-shushu/qshell/releases)
[![License](https://img.shields.io/badge/License-Apache%202.0-green.svg?style=flat-square)](../LICENSE)
![Platform: Windows | macOS | Linux](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg?style=flat-square)

**軽量高速 · ローカルマルコフ予測 · 洗練されたギーク美学 · ゼロ知識クラウド同期 · 全プロトコル対応 · SSH 経由の監視**

[🌐 公式サイト](https://tomshushu.github.io/Qshell/) · [📸 製品ギャラリー](#-製品ギャラリー-product-showcase) · [✨ 主な特徴](#-qshell-が選ばれる理由-highlights) · [📖 機能一覧](#-コア機能とハイライト-key-features) · [📦 インストール](#-ダウンロードとインストール-download--installation) · [💬 サポート](#-フィードバックとサポート-feedback--support)

</div>

---

## ✨ Qshell が選ばれる理由 (Highlights)

Qshell は、**軽量・俊敏・高セキュリティ・オールインワン**を追求した次世代サーバー管理ワークベンチであり、ターミナル操作と日常の運用管理をシームレスに統合します：

- ⚡ **圧倒的な軽量性とネイティブパフォーマンス**  
  軽量なネイティブデスクトップコアを採用し、アイドル時メモリ消費量はわずか **約 60MB**、瞬時のコールドスタートを実現。GPU ハードウェアアクセラレーションにより、100,000 行以上のストリーミングログでもコマ落ちなく滑らかに描画します。

- 🧠 **ローカルマルコフ連鎖コマンド予測 ＆ OSC-7 ディレクトリ検知**  
  一次マルコフ遷移確率モデルとターミナル OSC-7 プロトコルに基づき、**0ms ローカル推論・Token 消費ゼロ・100% オフライン機密保持** を実現。Git、Docker、Systemd など 7 大エンジニアリングワークフローと動的引数スロット自動抽出（例：`mkdir` からの `cd <dir>` 推測）を内蔵し、タイピング習慣に応じた継続学習により、<kbd>Tab</kbd> キーで瞬時に採用可能です。

- 🎨 **最高峰デザイン基準（Linear、Raycast、Cursor UI 標準）**  
  UI 全体を最新のデスクトップ水準へ再構築：Raycast 風の触覚フィードバックを備えた `<Kbd>` 実体キーキャップ、Linear 仕様の微細ソフトバッジ（Soft Badges）と `status-dot-pulse` 呼吸インジケータ、ヘアラインガラスモーフィズム、転送レートやプロセス指標でのブレを防ぐ等幅数字（`tabular-nums`）を完備。

- 📁 **モダン SFTP ディレクトリ再構築 ＆ ネイティブドキュメントプレビュー**  
  カプセル型ピル階層パンくずリスト、垂直グリッド線を排除した純粋ヘアラインテーブル、専用の `FolderUp` 上位ディレクトリ誘導行、高並行再帰転送プールを搭載。Word (`.docx`)、Excel (`.xlsx`)、PPT (`.pptx`)、PDF、コードシンタックス強調表示、各種アーカイブを外部アプリ不要で直接プレビュー可能。

- 🖥️ **ワンストップ・マルチプロトコルアセットハブ**  
  **SSH、ローカルシェル、Telnet、産業用シリアル (COM)、VNC、FTP / FTPS、Windows ネイティブ RDP、アウトオブバンド BMC Redfish** プロトコルを標準装備。多段 ProxyJump、SSH トンネルポートフォワーディング、柔軟なツリー構造グループ化に対応します。

- 📊 **SSH 経由のディープシステム監視と運用**
  安全な SSH チャネル経由で、CPU・詳細メモリ・ディスク I/O・ネットワーク帯域をリアルタイム監視。**Systemd サービス管理**（`journalctl` ストリーミング含む）、プロセストポロジ、**Docker コンテナ管理** を直感的に操作できます。

- 🔐 **ゼロ知識 E2EE エンドツーエンド暗号化クラウド同期**  
  GitHub / Gitee プライベートリポジトリを介してクロスデバイス同期を実現。`PBKDF2-HMAC-SHA256 + AES-256-GCM` 軍用規格の暗号化を採用し、マスターパスワードや認証情報は**平文でクラウドに送信されることはありません**。

- 🛡️ **無制限の自由分割スクリーンと快適な操作性**  
  バイナリツリー型無制限マルチペイン分割、独立ワークスペース、タブ保護・カラータグ、動的動画壁紙の同期、ターミナル選択範囲の瞬時コピー（待ち時間なし）など、高い生産性と美しいデザインを両立。

- 🤖 **AI 運用アシスタント · 拡張可能な MCP プラグインハブ**  
  Docker、JVM、Kubernetes、Nginx、Linux カーネルの 5 つのゼロ構成診断プラグインを標準搭載し、保存済み SSH 接続をそのまま再利用。さらに **AI 設定 → MCP プラグインハブ** から任意の標準 MCP Server（ローカルまたはリモート HTTP・SSE）を追加でき、読み取り/書き込み認可・認証情報暗号化・機密情報マスク監査を一貫して適用します。

---

## 📸 製品ギャラリー (Product Showcase)

<p align="center">
  <img src="../website/assets/screens/dashboard.png" alt="Qshell サーバーダッシュボード" width="96%" />
  <br />
  <sub><b>グループ化サーバーダッシュボード</b> — タグフィルタリングとマルチプロトコル資産へのワンクリック接続</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="../website/assets/screens/ai-assistant.png" alt="AI 運用アシスタント" width="100%" />
      <br />
      <sub><b>AI 運用アシスタント</b> — タブ分離型 Agent 診断、読み取り専用プローブ承認 ＆ 構造化エビデンス表</sub>
    </td>
    <td width="50%" align="center">
      <img src="../website/assets/screens/split-panes.png" alt="再帰フリー分割ペイン" width="100%" />
      <br />
      <sub><b>無制限の自由分割ペイン</b> — タブのドラッグ＆ドロップで自在にネスト分割し、独立セッションを維持</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="../website/assets/screens/command-broadcast.png" alt="マルチペイン・コマンドブロードキャスト" width="100%" />
      <br />
      <sub><b>マルチペイン・コマンド一斉送信</b> — ブロードキャストモードで複数ホストへ同時に運用コマンドを実行</sub>
    </td>
    <td width="50%" align="center">
      <img src="../website/assets/screens/terminal-themes.png" alt="端末テーマとカスタム壁紙" width="100%" />
      <br />
      <sub><b>50 種類の端末テーマ ＆ カスタム背景</b> — 背景透過度調整に対応した洗練されたデスクトップ体験</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="../website/assets/screens/monitoring.png" alt="SSH リアルタイム監視" width="100%" />
      <br />
      <sub><b>SSH 経由のリアルタイム監視</b> — エージェント不要で CPU・メモリ・ディスク I/O・帯域を即時可視化</sub>
    </td>
    <td width="50%" align="center">
      <img src="../website/assets/screens/new-connection.png" alt="マルチプロトコル接続ハブ" width="100%" />
      <br />
      <sub><b>統合接続ハブ</b> — SSH、Windows RDP/VNC、ネットワーク機器、BMC、シリアル、ローカルシェルを一元管理</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="../website/assets/screens/cloud-backup.png" alt="ゼロ知識 E2EE クラウド同期" width="100%" />
      <br />
      <sub><b>ゼロ知識 E2EE クラウド同期</b> — 端末側 AES-256-GCM 暗号化後にプライベートリポジトリへ安全同期</sub>
    </td>
    <td width="50%" align="center">
      <img src="../website/assets/screens/app-lock.png" alt="アプリロック" width="100%" />
      <br />
      <sub><b>パスコード / パターンアプリロック</b> — アイドル時自動ロックで離席中も保存済み認証情報を保護</sub>
    </td>
  </tr>
</table>

---

## 📖 製品紹介 (Introduction)

**Qshell** は、システム管理者、SRE、運用エンジニアのために設計された**近代的で極めて高速なデスクトップサーバー運用管理ワークベンチ**です。

軽量・高セキュリティ・実用性を軸に、ホストアセット管理、マルチプロトコル端末・デスクトップ（SSH / ローカルシェル / Telnet / Serial / VNC / RDP / FTP・FTPS / BMC Redfish）、エンタープライズ認証（PKCS#11 スマートカード・YubiKey PIV / Kerberos GSSAPI SSO / 2FA・OTP / OpenSSH CA 証明書）、並行断続転送対応 SFTP、セッション録画・再生、SSH 経由のシステム監視、Systemd 管理、Docker コンテナ操作、SSH トンネル、多様なドキュメントの即時プレビュー、そして**ゼロ知識エンドツーエンド暗号化同期**を 1 つの洗練されたデスクトップ環境に統合しています。

---

## 🌟 コア機能とハイライト (Key Features)

### 1. ⚡ ネイティブパフォーマンスと快適ワークスペース
- **超軽量ネイティブコア**：従来のターミナルクライアントと比較してメモリ消費量を **70% 以上削減**、瞬時のコールドスタート。
- **GPU ハードウェアアクセラレーション**：GPU レンダリングにより、100,000 行以上のログスクロールも負荷なく軽快に描画。
- **無制限マルチペイン分割（バイナリツリー構造）**：
  - タブをペインの上下左右の端にドラッグ＆ドロップすることで、ペイン数の上限なく自由自在に再帰分割可能；
  - 最小表示域を保護しながら、マウスドラッグで縦横比率をリアルタイムに調整。
- **マルチワークスペースとタブ保護**：独立したワークスペースの切り替え、セッション複製、タブ名称変更、誤操作防止ロック、カスタムカラーバッジに対応。

### 2. 🧠 ローカルマルコフ連鎖コマンドインテリジェンス ＆ OSC-7 コンテキスト
- **0ms 高速ローカル推論 · Token コストゼロ**：
  - クラウド LLM のレイテンシやクォータ制限を完全排除し、**100% クライアント端末側で実行**；
  - オフライン環境や機密性の高い閉域網・データセンターでも安全に利用可能。
- **エンジニアリング向けゴールデンフロー内蔵**：
  - **Git 連携**：`git add .` $\xrightarrow{96\%}$ `git commit -m ""` $\xrightarrow{94\%}$ `git push`；`git pull` $\rightarrow$ `npm/pnpm install`；
  - **Docker**：`docker-compose down` $\xrightarrow{94\%}$ `docker-compose up -d` $\rightarrow$ `docker-compose logs -f`；
  - **Systemd**：`systemctl restart <svc>` $\xrightarrow{96\%}$ `systemctl status <svc>` $\rightarrow$ `journalctl -u <svc> -f`；
  - **展開・ディレクトリ移動**：`tar -zxvf <pkg>` $\rightarrow$ `cd <解凍先>`；`df -h` $\rightarrow$ `du -sh * | sort -hr | head -n 10`。
- **動的パラメータスロット抽出と自動補完**：
  - 先行コマンドからパス、サービス名、コンテナ名、ブランチ名を賢く捕捉；
  - 例：`mkdir -p /data/app_v2` の直後に `c` を入力すると、自動的に `cd /data/app_v2` が提示され、<kbd>Tab</kbd> で確定。
- **OSC-7 プロトコルによるリアルタイム作業ディレクトリ（CWD）検知**：
  - ターミナルの OSC-7 シーケンスをリアルタイムに解析し、リモートシェルのカレントディレクトリを把握；
  - `/var/log` 下ではログ監視コマンドを、ソースリポジトリ下ではビルドや Git コマンドを優先重み付け。
- **オンライン強化学習と減衰モデル**：
  - コマンド実行のたびにローカルで自動学習し、利用者の指先のクセに寄り添った予測へと進化します。

### 3. 🎨 モダンデザインシステム ＆ 触覚エンジニアリング
- **触覚キーキャップコンポーネント（`<Kbd>`）**：ベベルと天面ハイライトを備えた Raycast 風の物理キーキャップ。明示的な `xs`、`sm`、`md` サイズ規約を確立。
- **Linear 仕様ソフトバッジと呼吸ドット**：低彩度のソフトバッジ（`soft-success`、`soft-warning` 等）と `status-dot-pulse` 呼吸インジケータにより、接続・リッスン・転送状態を上品に可視化。
- **ヘアラインガラスモーフィズムと浮遊 HUD**：コマンドパレット（⌘K）、検索バー、右クリックメニューに `inset 0 1px 0` の極細インナーシャドウと多層アンチエイリアスドロップシャドウを採用。
- **Cursor 風オーロラグロー**：AI アシスタントヘッダーに深遠なオーロラグローを配置し、視覚的疲労のない美麗な UI を実現。
- **等幅数値（Tabular Figures）の防振**：SFTP 転送速度、プロセス指標、シリアル通信レート、検索一致件数に `font-mono tabular-nums` を適用し、数値変動によるチラつきを徹底排除。

### 4. 📁 モダン SFTP と標準ネイティブプレビュー
- **カプセル型ピルパンくずリスト**：アクティブ末端ディレクトリに `FolderOpen` アイコンを表示し、ルート・ドライブ切り替えもワンクリック。
- **垂直線のないピュアヘアラインテーブル**：Excel 風の縦罫線を排除し、誤リネームを防ぐ専用の `FolderUp` 上位ディレクトリ行を配置。
- **高並行再帰転送プール**：フォルダの再帰走査とマルチタスク転送を最適化し、スループットを滑らかに計測。
- **ゼロ依存ネイティブファイルプレビュー**：
  - 📄 **文書**：Word (`.docx`)、Excel (`.xlsx`)、PowerPoint (`.pptx`)、PDF、Markdown；
  - 🖼️ **画像**：PNG, JPG, WEBP, GIF, SVG, BMP, TIFF, PSD など；
  - 📦 **アーカイブ**：Zip / Jar / Apk のツリー閲覧、Tar, Gz, 7z, Rar のインラインプレビュー、および多形式（Xz, Bz2 含む）展開；
  - 📝 **コード・ログ**：主要言語の構文ハイライトと簡易インプレース編集。

### 5. 🔐 ゼロ知識 E2EE クラウド同期
- **全設定ローミング**：サーバー資産、資格情報、グループ、SSH 鍵、タグ、Known Hosts 指紋、クイックコマンド、ログブックマークを完全暗号化同期。
- **動的壁紙同期**：仮想プロトコル `media://` を通じて、カスタム背景画像やループ動画壁紙を OS の垣根を超えて同期。
- **暗号学仕様**：
  - **NIST SP 800-132**：`PBKDF2-HMAC-SHA256`（100,000 回反復ストレッチ ＋ 16 バイト高エントロピーソルト）；
  - **NIST SP 800-38D**：`AES-256-GCM` 認証付き暗号 ＋ 16 バイト改ざん検証タグ；
  - **ゼロ知識設計**：マスターパスワードおよび平文クレデンシャルが外部へ漏洩することは構造上あり得ません。

### 6. 🖥️ マルチプロトコルアセット管理と認証
- **幅広いプロトコル対応**：
  - **Linux / Unix**：SSH 端末、ローカルシェル、SFTP / FTP(S)、VNC リモートデスクトップ、独自テーマ対応；
  - **シリアル・COM ポート**：産業グレードのシリアルデバッグ端末（ボーレート、データビット、パリティ、フロー制御、HEX/ASCII、CRC、DTR/RTS 信号監視）および Telnet；
  - **Windows**：システムネイティブ RDP クライアントのワンタッチ起動；
  - **BMC リモート管理**：Redfish over HTTPS によるハードウェア状態監視と電源オン・オフ・リブート。
- **SSH トンネル（ポート転送）**：ローカル転送 (`-L`)、リモート転送 (`-R`)、動的 SOCKS5 (`-D`)。
- **エンタープライズ認証 & 拡張プロトコル**：パスワード、パスフレーズ付き秘密鍵、SSH エージェント、**OpenSSH CA 証明書**、**2FA / OTP (`keyboard-interactive`)**、**PKCS#11 ハードウェアトークン (YubiKey PIV / スマートカード)**、**Kerberos / GSSAPI (`gssapi-with-mic`) SSO**、多段 ProxyJump に加え、VNC / FTP(S) / ローカルシェルおよびターミナルセッション録画・再生（`.jsonl` / `.cast`）に対応。
- **サーバーごみ箱機能**：誤削除防止の論理削除とワンクリック復元。

### 7. 📊 SSH 経由の監視と DevOps ツールボックス
- **SSH チャネル監視**：標準 SSH 接続を用いて CPU、詳細メモリ、ディスク I/O、ネットワークスループットを計測。
- **Systemd 管理**：Linux サービスの起動・停止・再起動・リロード、自動起動設定、`journalctl` ストリーミングログの確認。
- **プロセスとポート監視**：プロセスツリーのリソース監視、PID 衝突防止検証、リッスンポートの可視化。
- **Docker ライフサイクル**：コンテナ一覧、稼働状態、リアルタイムログ、起動・停止操作。
- **ネットワーク総合診断**：DNS 名前解決、Ping レイテンシ測定、TCP ポート導通、HTTP ステータス検査。

### 8. 🛡️ エンタープライズセキュリティとプライバシー
- **アプリケーションロック**：パスワードロックおよび 9 箇所のパターンロック、アイドル自動ロック（<kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>L</kbd>）。
- **危険コマンド防御**：複数行スクリプトや大容量テキストの貼り付け確認ダイアログ。
- **ホスト鍵検証**：厳密な SSH ホスト鍵検証と中間者攻撃（MITM）遮断。
- **ノイズのないコピー操作**：選択領域のコピー実行時に余計なポップアップを残さず瞬時に閉じます。

---

## 📦 ダウンロードとインストール (Download & Installation)

> 🌐 **推奨**：[**Qshell 公式サイト**](https://tomshushu.github.io/Qshell/) ではご利用の OS を自動判定し、最適回線からワンクリックで直接ダウンロードできます。

各 OS 向けの公式インストーラおよびポータブル版を提供しています：

| OS | アーキテクチャ | 形式 | 高速ミラー (Gitee) | グローバル (GitHub) |
| :--- | :--- | :--- | :--- | :--- |
| **Windows** | x86_64 / x64 (ARM64 互換) | `.exe` インストーラ | [⚡ exe インストーラ](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.28/Qshell_1.0.28_x64-setup.exe) | [🌐 GitHub Releases](https://github.com/Tomshushu/Qshell/releases/tag/v1.0.28) |
| **Windows** | x86_64 / x64 | `-portable.zip` ポータブル版 | [⚡ zip ポータブル](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.28/Qshell_1.0.28_x64-portable.zip) | [🌐 GitHub Releases](https://github.com/Tomshushu/Qshell/releases/tag/v1.0.28) |
| **macOS** | Universal (Apple Silicon + Intel) | `.dmg` | [⚡ Universal dmg](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.28/Qshell_1.0.28_universal.dmg) | [🌐 GitHub Releases](https://github.com/Tomshushu/Qshell/releases/tag/v1.0.28) |
| **macOS** | Apple Silicon (M1-M4) / Intel | `.dmg` | [⚡ aarch64](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.28/Qshell_1.0.28_aarch64.dmg) · [⚡ x64](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.28/Qshell_1.0.28_x64.dmg) | [🌐 GitHub Releases](https://github.com/Tomshushu/Qshell/releases/tag/v1.0.28) |
| **Linux** | x86_64 / amd64 | `.AppImage` / `.deb` / `.rpm` | [⚡ AppImage](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.28/Qshell_1.0.28_amd64.AppImage) · [⚡ deb](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.28/Qshell_1.0.28_amd64.deb) · [⚡ rpm](https://gitee.com/Tom-shushu/qshell/releases/download/v1.0.27/Qshell-1.0.27-1.x86_64.rpm) | [🌐 GitHub Releases](https://github.com/Tomshushu/Qshell/releases/tag/v1.0.28) |

> 🔄 **全自動 OTA アップデート**：既存環境からは【設定】→【アップデートを確認】より、署名検証付きで安全にワンクリック更新できます。

---

## ⌨️ 主なショートカット一覧 (Productivity Tips)

| ショートカット (Windows/Linux) | ショートカット (macOS) | 機能説明 |
| :--- | :--- | :--- |
| <kbd>Ctrl</kbd> + <kbd>K</kbd> | <kbd>Cmd</kbd> + <kbd>K</kbd> | **グローバルコマンドパレット**（サーバー検索、操作実行、テーマ切替） |
| <kbd>Ctrl</kbd> + <kbd>T</kbd> | <kbd>Cmd</kbd> + <kbd>T</kbd> | 現在のアクティブサーバーで**新規ターミナルタブを開く** |
| <kbd>Ctrl</kbd> + <kbd>W</kbd> | <kbd>Cmd</kbd> + <kbd>W</kbd> | **アクティブタブを閉じる**（確認プロンプトによる誤操作防止対応） |
| <kbd>Ctrl</kbd> + <kbd>Tab</kbd> | <kbd>Ctrl</kbd> + <kbd>Tab</kbd> | **次のタブ** へ切り替え |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Tab</kbd> | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Tab</kbd> | **前のタブ** へ切り替え |
| <kbd>Ctrl</kbd> + <kbd>Alt</kbd> + <kbd>L</kbd> | <kbd>Cmd</kbd> + <kbd>Option</kbd> + <kbd>L</kbd> | **アプリをロック**（ロック画面の起動・初期設定） |
| <kbd>Ctrl</kbd> + <kbd>F</kbd> | <kbd>Cmd</kbd> + <kbd>F</kbd> | **ターミナル内検索バー** の表示（等幅数値防振仕様） |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>U</kbd> | <kbd>Cmd</kbd> + <kbd>Shift</kbd> + <kbd>U</kbd> | **複数行コマンド作成バー (Compose Bar)** の開閉 |
| <kbd>Alt</kbd> + <kbd>C</kbd> | <kbd>Alt</kbd> + <kbd>C</kbd> | **クイックコマンド** ドロワーを開く |
| <kbd>Ctrl</kbd> + <kbd>=</kbd> / <kbd>-</kbd> / <kbd>0</kbd> | <kbd>Cmd</kbd> + <kbd>=</kbd> / <kbd>-</kbd> / <kbd>0</kbd> | **ターミナルフォントサイズ調整**（拡大 / 縮小 / リセット） |
| <kbd>F11</kbd> | <kbd>F11</kbd> | **ターミナル全画面表示**の切り替え |
| <kbd>F5</kbd> / <kbd>F2</kbd> / <kbd>Delete</kbd> | <kbd>F5</kbd> / <kbd>F2</kbd> / <kbd>Delete</kbd> | **SFTP ファイル操作**（更新 / 名前変更 / 削除） |
| <kbd>Esc</kbd> | <kbd>Esc</kbd> | 検索バー・パレット・ダイアログを閉じ、フォーカスをターミナルへ戻す |
| **タブをペイン端へドラッグ** | **タブをペイン端へドラッグ** | **無制限マルチペイン分割**：上下左右のハイライトへ配置 |
| **タブ右クリックメニュー** | **タブ右クリックメニュー** | セッション複製、名称変更、ロック保護、カラータグ分類 |

---

## 💬 フィードバックとサポート (Feedback & Support)

機能のご要望や不具合のご報告はいつでも歓迎します：
- **公式サイト**：[https://tomshushu.github.io/Qshell/](https://tomshushu.github.io/Qshell/)
- **フィードバック**：[GitHub Issues](https://github.com/Tomshushu/Qshell/issues) または [Gitee Issues](https://gitee.com/Tom-shushu/qshell/issues) よりお知らせください。
- **セキュリティ**：脆弱性のご連絡は [**SECURITY.md**](../SECURITY.md) に従い非公開チャネルでお知らせください。

---

## 📄 ライセンス (License)

本プロジェクトは [Apache License 2.0](../LICENSE) のもとでオープンソースとして公開されています。著作権は Qshell コミュニティに帰属します。

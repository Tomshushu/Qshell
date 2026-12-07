# Security Policy / 安全策略

## Supported Versions / 支持版本

| Version | Supported |
| --- | --- |
| `1.0.x` (Latest Release) | ✅ Yes |
| `< 1.0.24` | ❌ Please upgrade to the latest release |

---

## Reporting a Vulnerability / 漏洞报告方式

**请勿通过公开 Issue、Pull Request 或公开讨论区披露未修复的安全漏洞。**  
**Please DO NOT report security vulnerabilities through public GitHub/Gitee Issues or Discussions.**

由于 Qshell 涉及 SSH 密钥管理、凭据存储、端口转发、本地 Shell 与端到端加密云同步等高敏感场景，若你发现了潜在安全问题，请优先通过以下私密渠道提交报告：

1. **GitHub Private Vulnerability Reporting（推荐）**：  
   打开 [GitHub Security Advisories](https://github.com/Tomshushu/Qshell/security/advisories/new) 提交私密安全公告。
2. **报告中建议包含的信息**：
   - 受影响的版本号与操作系统环境；
   - 漏洞复现步骤或最小 PoC；
   - 潜在安全影响范围与建议的修复方向（如已有）。

我们将在收到报告后尽快确认、评估并发布安全更新与致谢说明。

---

## Telemetry & Privacy Notice / 遥测与隐私说明

- Qshell 默认遵循 **Local-First（本地优先）** 原则，服务器列表、私钥、凭据及终端日志默认仅保存在用户本地设备。
- 匿名装机脉冲统计（[`src/services/telemetry.ts`](./src/services/telemetry.ts)）**仅在编译期配置了 `VITE_TELEMETRY_ENDPOINT` 时生效**（开源默认构建未配置端点时不会发送任何网络请求）；即便启用，也仅发送随机生成的匿名设备 UUID、操作系统平台、应用版本号与系统语言，绝不收集 IP、用户名、主机地址、私钥或任何业务配置，且可在应用设置中随时关闭。

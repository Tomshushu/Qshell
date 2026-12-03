/**
 * src/services/ai/docker-diagnoser.ts
 *
 * Docker 容器异常退出即时归因与诊断引擎 (Docker Container Exit Code & OOM Diagnoser)
 *
 * 核心功能：
 * 1. 退出码精确解析：从容器 status 字符串或 inspect 状态中提取 exitCode (如 137, 127, 1, 139 等)；
 * 2. 经典退出码与 OOM 专家规则库：内置 Linux 信号学与容器生命周期知识库；
 * 3. 诊断 Prompt 智能装配：聚合容器基础元数据、内存配额、退出码与最近 30 行终端日志；
 * 4. 离线即时归因生成器：在离线或无 API Key 场景下一秒直出专业归因报告与调优命令。
 */

import { translate } from '@/i18n'

export interface DockerDiagnosisParams {
  serverId: string
  containerId: string
  containerName: string
  image: string
  status: string
  exitCode?: number | null
  oomKilled?: boolean
  memoryLimit?: number
  logsSnippet?: string
}

export interface ExitCodeHeuristic {
  code: number
  signalName: string
  title: string
  rootCause: string
  isOom: boolean
  suggestion: string
  recommendedCommands: string[]
}

/**
 * 从 Docker 容器 status 字符串提取退出码与判定是否异常退出
 * 例如: "Exited (137) 2 minutes ago" -> exitCode: 137, isAbnormal: true
 */
export function parseContainerExitCode(
  status: string,
  state?: string,
): { exitCode: number | null; isAbnormal: boolean } {
  if (!status && !state) {
    return { exitCode: null, isAbnormal: false }
  }

  const match = /Exited\s*\(([0-9]+)\)/i.exec(status || '')
  if (match) {
    const code = parseInt(match[1], 10)
    return {
      exitCode: code,
      isAbnormal: code !== 0,
    }
  }

  const s = (state || '').toLowerCase()
  if (s === 'dead') {
    return { exitCode: null, isAbnormal: true }
  }

  if (s === 'exited' && !status.includes('(0)')) {
    return { exitCode: null, isAbnormal: true }
  }

  return { exitCode: null, isAbnormal: false }
}

/**
 * 格式化字节内存大小为人类可读格式 (MB / GB)
 */
export function formatMemoryLimit(bytes?: number): string {
  if (!bytes || bytes <= 0 || bytes > 1024 * 1024 * 1024 * 1024 * 1024) {
    return translate('ai_svc_docker_mem_unlimited')
  }
  const GB = 1024 * 1024 * 1024
  const MB = 1024 * 1024

  if (bytes >= GB) {
    const val = bytes / GB
    return `${val % 1 === 0 ? val.toFixed(0) : val.toFixed(1)}GB`
  }
  if (bytes >= MB) {
    const val = bytes / MB
    return `${val % 1 === 0 ? val.toFixed(0) : val.toFixed(1)}MB`
  }
  return `${bytes} B`
}

/**
 * 获取退出码的专家规则与归因分析
 */
export function getExitCodeHeuristics(
  exitCode: number | null,
  oomKilled = false,
  memoryLimit?: number,
): ExitCodeHeuristic | null {
  if (exitCode === null) {
    if (oomKilled) {
      return {
        code: 137,
        signalName: 'SIGKILL (9)',
        title: translate('ai_svc_docker_oom_null_title'),
        rootCause: memoryLimit
          ? translate('ai_svc_docker_oom_null_root_limit', { limit: formatMemoryLimit(memoryLimit) })
          : translate('ai_svc_docker_oom_null_root_nolimit'),
        isOom: true,
        suggestion: translate('ai_svc_docker_oom_null_suggestion'),
        recommendedCommands: [
          'dmesg -T | grep -E -i "oom|killed process" | tail -n 20',
          'docker inspect {{CONTAINER_ID}} --format \'{{.State.OOMKilled}}\'',
          `docker update -m 1G {{CONTAINER_ID}}`,
        ],
      }
    }
    return null
  }

  switch (exitCode) {
    case 137:
      return {
        code: 137,
        signalName: 'SIGKILL (9)',
        title: translate('ai_svc_docker_137_title'),
        rootCause: oomKilled
          ? translate('ai_svc_docker_137_root_oom', { limit: formatMemoryLimit(memoryLimit) })
          : translate('ai_svc_docker_137_root_other'),
        isOom: true,
        suggestion: translate('ai_svc_docker_137_suggestion'),
        recommendedCommands: [
          'dmesg -T | grep -E -i "oom|killed process" | tail -n 20',
          'docker inspect {{CONTAINER_ID}} --format \'OOMKilled: {{.State.OOMKilled}}, ExitCode: {{.State.ExitCode}}\'',
          `docker update -m 1G {{CONTAINER_ID}}`,
        ],
      }

    case 127:
      return {
        code: 127,
        signalName: 'Command Not Found',
        title: translate('ai_svc_docker_127_title'),
        rootCause: translate('ai_svc_docker_127_root'),
        isOom: false,
        suggestion: translate('ai_svc_docker_127_suggestion'),
        recommendedCommands: [
          'docker inspect {{CONTAINER_ID}} --format \'Path: {{.Path}}, Args: {{.Args}}\'',
          'docker run --rm -it {{IMAGE}} sh',
        ],
      }

    case 126:
      return {
        code: 126,
        signalName: 'Permission Denied / Exec Format Error',
        title: translate('ai_svc_docker_126_title'),
        rootCause: translate('ai_svc_docker_126_root'),
        isOom: false,
        suggestion: translate('ai_svc_docker_126_suggestion'),
        recommendedCommands: [
          'docker inspect {{CONTAINER_ID}} --format \'Platform: {{.Platform}}, Architecture: {{.Image}}\'',
        ],
      }

    case 1:
      return {
        code: 1,
        signalName: 'Application Error',
        title: translate('ai_svc_docker_1_title'),
        rootCause: translate('ai_svc_docker_1_root'),
        isOom: false,
        suggestion: translate('ai_svc_docker_1_suggestion'),
        recommendedCommands: [
          'docker logs --tail 50 {{CONTAINER_ID}}',
        ],
      }

    case 139:
      return {
        code: 139,
        signalName: 'SIGSEGV (11)',
        title: translate('ai_svc_docker_139_title'),
        rootCause: translate('ai_svc_docker_139_root'),
        isOom: false,
        suggestion: translate('ai_svc_docker_139_suggestion'),
        recommendedCommands: [
          'docker logs --tail 50 {{CONTAINER_ID}}',
        ],
      }

    case 143:
      return {
        code: 143,
        signalName: 'SIGTERM (15)',
        title: translate('ai_svc_docker_143_title'),
        rootCause: translate('ai_svc_docker_143_root'),
        isOom: false,
        suggestion: translate('ai_svc_docker_143_suggestion'),
        recommendedCommands: [
          'docker inspect {{CONTAINER_ID}} --format \'FinishedAt: {{.State.FinishedAt}}\'',
        ],
      }

    case 2:
      return {
        code: 2,
        signalName: 'Misuse of Shell Builtins',
        title: translate('ai_svc_docker_2_title'),
        rootCause: translate('ai_svc_docker_2_root'),
        isOom: false,
        suggestion: translate('ai_svc_docker_2_suggestion'),
        recommendedCommands: [
          'docker inspect {{CONTAINER_ID}} --format \'Args: {{.Args}}\'',
        ],
      }

    default:
      return {
        code: exitCode,
        signalName: `Exit Code ${exitCode}`,
        title: translate('ai_svc_docker_default_title', { code: exitCode }),
        rootCause: translate('ai_svc_docker_default_root', { code: exitCode }),
        isOom: false,
        suggestion: translate('ai_svc_docker_default_suggestion'),
        recommendedCommands: [
          'docker logs --tail 50 {{CONTAINER_ID}}',
        ],
      }
  }
}

/**
 * 组装发送给 AI 小助手的结构化诊断 Prompt
 */
export function buildDockerDiagnosisPrompt(params: DockerDiagnosisParams): string {
  const exitCodeInfo = parseContainerExitCode(params.status)
  const code = params.exitCode ?? exitCodeInfo.exitCode
  const heuristic = getExitCodeHeuristics(code, params.oomKilled, params.memoryLimit)

  let prompt = translate('ai_svc_docker_prompt_intro', { name: params.containerName }) + '\n'
  prompt += translate('ai_svc_docker_prompt_id', { id: params.containerId.slice(0, 12) }) + '\n'
  prompt += translate('ai_svc_docker_prompt_image', { image: params.image }) + '\n'
  prompt += translate('ai_svc_docker_prompt_status', { status: params.status })
  if (code !== null && code !== undefined) {
    prompt += translate('ai_svc_docker_prompt_exit_code', { code })
  }
  prompt += '\n'

  if (params.oomKilled) {
    prompt += translate('ai_svc_docker_prompt_oom') + '\n'
  }
  if (params.memoryLimit && params.memoryLimit > 0) {
    prompt += translate('ai_svc_docker_prompt_mem_limit', { limit: formatMemoryLimit(params.memoryLimit) }) + '\n'
  }

  if (heuristic) {
    prompt += translate('ai_svc_docker_prompt_heuristic', { title: heuristic.title, rootCause: heuristic.rootCause }) + '\n'
  }

  prompt += '\n' + translate('ai_svc_docker_prompt_logs_header') + '\n'
  if (params.logsSnippet && params.logsSnippet.trim()) {
    prompt += '```log\n' + params.logsSnippet.trim() + '\n```\n'
  } else {
    prompt += translate('ai_svc_docker_prompt_no_logs') + '\n'
  }

  prompt += '\n' + translate('ai_svc_docker_prompt_footer')
  return prompt
}

/**
 * 在离线模式下（未配置 API Key）生成高水准的即时归因报告
 */
export function generateOfflineDockerDiagnosis(params: DockerDiagnosisParams): string {
  const exitCodeInfo = parseContainerExitCode(params.status)
  const code = params.exitCode ?? exitCodeInfo.exitCode
  const heuristic = getExitCodeHeuristics(code, params.oomKilled, params.memoryLimit)

  const shortId = params.containerId.slice(0, 12)
  const memStr = formatMemoryLimit(params.memoryLimit)

  if (code === 137 || params.oomKilled) {
    const intro = params.memoryLimit && params.memoryLimit > 0
      ? translate('ai_svc_docker_offline_137_intro_limit', { name: params.containerName, limit: memStr })
      : translate('ai_svc_docker_offline_137_intro_nolimit', { name: params.containerName })
    const trigger = params.oomKilled
      ? translate('ai_svc_docker_offline_137_trigger_oom')
      : translate('ai_svc_docker_offline_137_trigger_cgroup')
    return (
      `${intro}\n\n` +
      `${translate('ai_svc_docker_offline_heading_root')}\n` +
      `${translate('ai_svc_docker_offline_137_exit_code')}\n` +
      `${translate('ai_svc_docker_offline_trigger_line', { trigger })}\n` +
      `${translate('ai_svc_docker_offline_137_mem_cfg', { limit: memStr })}\n\n` +
      `${translate('ai_svc_docker_offline_heading_actions')}\n` +
      `${translate('ai_svc_docker_offline_137_step1')}\n` +
      `\`\`\`bash\n` +
      `dmesg -T | grep -E -i "oom|killed process" | tail -n 20\n` +
      `\`\`\`\n` +
      `${translate('ai_svc_docker_offline_137_step2')}\n` +
      `\`\`\`bash\n` +
      `docker update -m 1G --memory-swap 2G ${params.containerName}\n` +
      `\`\`\`\n` +
      `${translate('ai_svc_docker_offline_137_step3')}\n` +
      `\`\`\`bash\n` +
      `docker start ${params.containerName}\n` +
      `\`\`\``
    )
  }

  if (code === 127) {
    return (
      `${translate('ai_svc_docker_offline_127_intro', { name: params.containerName })}\n\n` +
      `${translate('ai_svc_docker_offline_heading_root')}\n` +
      `- **${translate('ai_svc_docker_offline_exit_code_label')}**：\`127\`；\n` +
      `${translate('ai_svc_docker_offline_127_trigger')}\n\n` +
      `${translate('ai_svc_docker_offline_heading_debug')}\n` +
      `${translate('ai_svc_docker_offline_127_step1')}\n` +
      `\`\`\`bash\n` +
      `docker run --rm -it ${params.image} sh\n` +
      `\`\`\`\n` +
      `${translate('ai_svc_docker_offline_127_step2')}\n` +
      `\`\`\`bash\n` +
      `docker inspect ${shortId} --format 'Entrypoint: {{.Path}}, Args: {{.Args}}'\n` +
      `\`\`\``
    )
  }

  if (code === 126) {
    return (
      `${translate('ai_svc_docker_offline_126_intro', { name: params.containerName })}\n\n` +
      `${translate('ai_svc_docker_offline_heading_root')}\n` +
      `- **${translate('ai_svc_docker_offline_exit_code_label')}**：\`126\`；\n` +
      `${translate('ai_svc_docker_offline_126_trigger')}\n\n` +
      `${translate('ai_svc_docker_offline_heading_advice')}\n` +
      `${translate('ai_svc_docker_offline_126_step1')}\n` +
      `${translate('ai_svc_docker_offline_126_step2')}`
    )
  }

  if (code === 1) {
    return (
      `${translate('ai_svc_docker_offline_1_intro', { name: params.containerName })}\n\n` +
      `${translate('ai_svc_docker_offline_heading_guide')}\n` +
      `${translate('ai_svc_docker_offline_1_body')}\n` +
      `\`\`\`bash\n` +
      `docker logs --tail 100 ${params.containerName}\n` +
      `\`\`\``
    )
  }

  // 通用兜底
  const intro = code !== null
    ? translate('ai_svc_docker_offline_fallback_intro_code', { name: params.containerName, status: params.status, code })
    : translate('ai_svc_docker_offline_fallback_intro_nocode', { name: params.containerName, status: params.status })
  return (
    `${intro}\n\n` +
    `${translate('ai_svc_docker_offline_fallback_tip', { rootCause: heuristic?.rootCause || translate('ai_svc_docker_offline_fallback_default_root') })}\n` +
    `${translate('ai_svc_docker_offline_fallback_advice', { suggestion: heuristic?.suggestion || translate('ai_svc_docker_offline_fallback_default_suggestion') })}\n\n` +
    `${translate('ai_svc_docker_offline_fallback_cmd_label')}\n` +
    `\`\`\`bash\n` +
    `docker logs --tail 50 ${params.containerName}\n` +
    `\`\`\``
  )
}

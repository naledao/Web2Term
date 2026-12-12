import type { AutomationState, InterceptorStatus, SshState, TerminalState } from '@shared/types'

// The interactive SSH pane and the model shell can be in different directories.
// An attached, disconnected host is still the selected target, never the local shell.
function modelTarget(terminal: TerminalState | null, ssh: SshState | null, device: boolean) {
  if (ssh?.attached) {
    const ready = ssh.status === 'connected' && ssh.remoteExec
    return {
      name: ssh.name || ssh.target ? `SSH · ${ssh.name || ssh.target}` : 'SSH',
      detail: [ssh.name && ssh.target, ssh.message].filter(Boolean).join('\n'),
      cwd: ready ? ssh.modelCwd : '',
      status: ready ? '' : ssh.status === 'connecting' ? '连接中' : ssh.status === 'connected' ? '等待远程终端' :
        ssh.status === 'error' ? '连接失败' : '已断开'
    }
  }
  if (device) {
    const link = terminal?.transport
    const ready = link?.status === 'ready' && terminal?.alive
    return {
      name: link ? `设备 · ${link.deviceName || link.deviceId}` : '设备终端',
      detail: [link?.deviceId, link?.message].filter(Boolean).join('\n'), cwd: ready ? terminal.cwd : '',
      status: !link ? '读取中' : link.status === 'ready' ? ready ? '' : '终端未就绪' :
        ({ connecting: '连接中', disconnected: '已断开', closing: '关闭中', error: '连接失败' })[link.status]
    }
  }
  if (!ssh || !terminal) return { name: '执行目标', detail: '', cwd: '', status: '读取中' }
  return { name: terminal.shellLabel ? `本机 · ${terminal.shellLabel}` : '本机', detail: '',
    cwd: terminal.alive ? terminal.cwd : '', status: terminal.alive ? '' : '终端未就绪' }
}

export function executionStatus(terminal: TerminalState | null, ssh: SshState | null, device: boolean,
  automation: AutomationState | null, interceptor: InterceptorStatus | null) {
  const target = modelTarget(terminal, ssh, device)
  const mode = !interceptor ? '读取中' : !interceptor.enabled ? '普通对话' : automation?.paused ? '已暂停' :
    !interceptor.installed ? '等待页面' : !automation ? '读取中' : automation.mode === 'auto' ? '自动执行' : '手动确认'
  const path = target.cwd
  const separator = path.includes('\\') ? '\\' : '/'
  const parts = path.split(separator).filter(Boolean)
  const directory = path.length > 32 && parts.length > 2 ? `…${separator}${parts.slice(-2).join(separator)}` : path
  const title = ['打开执行控制', target.name, target.detail, path, target.status, mode].filter(Boolean).join('\n')
  return { ...target, directory, mode, title }
}

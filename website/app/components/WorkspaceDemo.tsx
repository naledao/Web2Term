'use client'

import { useEffect, useState } from 'react'
import { assetPath } from '../site-config'
import { Icon } from './Icon'
import ProjectDemo from './ProjectDemo'

const examples = [
  { title: '开发项目', icon: 'terminal' },
  {
    title: '构建项目', icon: 'monitor', platform: 'ChatGPT', logo: 'chatgpt',
    machine: '本机 · PowerShell', prompt: 'PS C:\\demo\\web-app>',
    question: '帮我构建项目，看看哪个文件最大。',
    plan: '我先运行生产构建，再对比输出文件的大小。',
    command: 'npm run build',
    output: [
      '> web-app@1.0.0 build',
      '> vite build',
      '',
      '✓ 128 modules transformed.',
      'dist/index.html          0.46 kB',
      'dist/assets/main.css    12.64 kB',
      'dist/assets/main.js    186.31 kB',
      '✓ built in 2.17s',
    ],
    answer: '构建成功。最大的文件是 main.js，大小为 186.31 kB。下一步可以检查哪些依赖适合按需加载。',
  },
  {
    title: '排查磁盘', icon: 'server', platform: 'DeepSeek', logo: 'deepseek',
    machine: 'SSH · staging', prompt: 'dev@staging:~$',
    question: '服务器磁盘快满了，帮我找出占用最大的日志。',
    plan: '我会查看应用日志的大小，按占用空间排序。',
    command: 'du -h logs/*.log | sort -hr | head -5',
    output: [
      '3.2G    logs/access.log',
      '840M    logs/worker.log',
      '172M    logs/api.log',
      ' 16M    logs/error.log',
      '4.0K    logs/startup.log',
    ],
    answer: 'access.log 占用最多，达到 3.2 GB。建议先确认日志保留周期，再配置自动轮转。',
  },
  {
    title: '审查改动', icon: 'branch', platform: 'Claude', logo: 'claude',
    machine: '本机 · zsh', prompt: '~/web-app %',
    question: '帮我看看这次改动会影响请求超时吗？',
    plan: '我先查看工作区里还没暂存的代码差异。',
    command: 'git diff -- src/api.ts',
    output: [
      'diff --git a/src/api.ts b/src/api.ts',
      '--- a/src/api.ts',
      '+++ b/src/api.ts',
      '@@ -1,3 +1,3 @@',
      ' const options = {',
      '-  timeoutMs: 10000,',
      '+  timeoutMs: 3000,',
      ' }',
    ],
    answer: '超时从 10 秒缩短到 3 秒。响应较慢的上传接口可能提前中断，建议给它单独设置超时时间。',
  },
] as const

function CopyCommand({ command }: { command: string }) {
  const [message, setMessage] = useState('')
  useEffect(() => {
    if (!message) return
    const timer = window.setTimeout(() => setMessage(''), 2000)
    return () => window.clearTimeout(timer)
  }, [message])

  async function copy() {
    try {
      await navigator.clipboard.writeText(command)
      setMessage('已复制')
    } catch {
      setMessage('请手动复制')
    }
  }

  return (
    <button type="button" className="copy" onClick={copy} aria-label="复制示例命令" title="复制示例命令">
      <span role="status">{message}</span><Icon name={message === '已复制' ? 'check' : 'copy'} size={15} />
    </button>
  )
}

export default function WorkspaceDemo() {
  const [selected, setSelected] = useState(0)
  const [manual, setManual] = useState(false)
  const [replay, setReplay] = useState(0)
  const item = examples[selected]
  const waiting = manual && replay === 0

  function chooseMode(manual: boolean) {
    setManual(manual)
    setReplay(0)
  }

  return (
    <section className="container demo" id="workflow" aria-label="Web2Term 交互演示" data-manual={manual}>
      <div className="window-bar">
        <span className="window-lights" aria-hidden="true"><i /><i /><i /></span>
        <h2>Web2Term <span>/ 工作区演示</span></h2>
        <button type="button" className="replay" onClick={() => setReplay(manual ? 0 : replay + 1)} disabled={waiting}>
          <Icon name="replay" size={15} />{manual ? '重置演示' : '重播演示'}
        </button>
      </div>
      <div className="demo-grid">
        <div className="demo-sidebar">
          <div className="sessions" role="group" aria-label="切换演示场景">
            <span className="sessions-label"><Icon name="folder" size={17} />示例项目</span>
            {examples.map((example, index) => (
              <button key={example.title} type="button" aria-pressed={index === selected} aria-controls="session"
                onClick={() => { setSelected(index); setReplay(0) }}>
                <Icon name={example.icon} size={16} />{example.title}
              </button>
            ))}
          </div>
          <div className="execution" role="group" aria-label="演示执行方式">
            <button type="button" aria-pressed={manual} onClick={() => chooseMode(true)}>手动执行</button>
            <button type="button" aria-pressed={!manual} onClick={() => chooseMode(false)}>自动执行</button>
          </div>
          <small>仅展示示例数据</small>
        </div>
        {!('command' in item) ? (
          <ProjectDemo key={manual ? 'manual' : replay} manual={manual} replay={replay} onStep={() => setReplay(replay + 1)} />
        ) : (
          <div id="session" className={replay ? 'session playing' : 'session'} key={`${selected}-${manual ? 'manual' : replay}`} aria-live="polite">
            <div className="dialogue">
              <div className="pane-head">
                <img src={assetPath(`/models/${item.logo}.svg`)} className={item.logo} width="21" height="21" alt="" />
                {item.platform}
                <span>专注对话</span>
              </div>
              <div className="messages">
                <p className="question">{item.question}</p>
                <p className="plan">{item.plan}</p>
                <div className="command"><Icon name="terminal" size={16} /><code>{item.command}</code><CopyCommand command={item.command} /></div>
                {waiting
                  ? <button type="button" className="run-example" onClick={() => setReplay(1)}>模拟运行</button>
                  : <p className="answer">{item.answer}</p>}
              </div>
            </div>
            <div className="terminal">
              <div className="pane-head">
                <Icon name="terminal" size={18} />终端
                <span><i className="status-light" />{item.machine}</span>
              </div>
              {waiting ? (
                <p className="pending">等待确认命令。点击「模拟运行」查看示例输出。</p>
              ) : (
                <div className="console">
                  <code className="prompt">{item.prompt} <b>{item.command}</b></code>
                  <div className="output">
                    {item.output.map(line => (
                      <code key={line} className={/^[+✓]/.test(line) ? 'positive' : line.startsWith('-') ? 'negative' : ''}>
                        {line || '\u00a0'}
                      </code>
                    ))}
                  </div>
                  <div className="returned"><Icon name="check" size={16} />结果已回传<span>exit 0</span></div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  )
}

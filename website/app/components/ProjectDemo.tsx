import { useEffect, useState } from 'react'
import { assetPath } from '../site-config'
import { Icon } from './Icon'

const steps = [
  { action: '模拟读取', title: '读取任务列表组件', detail: 'src/TaskList.tsx' },
  { action: '模拟修改', title: '加入筛选开关', detail: '隐藏已完成的任务，保留原始数据' },
  { action: '模拟构建', title: '运行项目构建', detail: 'npm run build' },
] as const
const tasks = [
  { title: '设计登录页', done: true },
  { title: '接入搜索接口', done: false },
  { title: '补充使用说明', done: true },
  { title: '发布新版本', done: false },
]

function TaskPreview() {
  const [unfinishedOnly, setUnfinishedOnly] = useState(false)
  const visibleTasks = unfinishedOnly ? tasks.filter(task => !task.done) : tasks

  return (
    <div className="task-preview">
      <div>
        <strong>任务清单 · {visibleTasks.length}</strong>
        <button type="button" role="switch" aria-checked={unfinishedOnly}
          onClick={() => setUnfinishedOnly(value => !value)}>只看未完成<i /></button>
      </div>
      <ul>
        {visibleTasks.map(task => (
          <li key={task.title}>
            {task.done ? <><Icon name="check" size={16} /><s>{task.title}</s></> : <><i />{task.title}</>}
          </li>
        ))}
      </ul>
    </div>
  )
}

export default function ProjectDemo({ manual, replay, onStep }: { manual: boolean; replay: number; onStep: () => void }) {
  const [autoStep, setAutoStep] = useState(replay ? 0 : steps.length)
  const step = manual ? replay : autoStep
  const next = steps[step]

  useEffect(() => {
    if (manual || !next) return
    const timer = window.setTimeout(() => setAutoStep(step + 1), 1600)
    return () => window.clearTimeout(timer)
  }, [manual, next, step])

  return (
    <div id="session" className="session project-demo">
      <div className="dialogue">
        <div className="pane-head">
          <img src={assetPath('/models/chatgpt.svg')} className="chatgpt" width="21" height="21" alt="" />
          ChatGPT <span>本机 · todo-app</span>
        </div>
        <div className="messages">
          <p className="question">给任务列表加一个「只看未完成」开关，默认显示全部。改完跑一下构建。</p>
          <ol className="project-steps">
            {steps.map(({ title, detail }, index) => (
              <li key={title} aria-current={step === index ? 'step' : undefined}>
                {step > index ? <Icon name="check" size={17} /> : <span>{index + 1}</span>}
                <div>{title}<small>{detail}</small></div>
              </li>
            ))}
          </ol>
          {next && manual
            ? <button className="run-example" type="button" onClick={onStep}>{next.action}</button>
            : <p role="status">{next ? next.title + '…' : '构建通过。试试新开关，关闭后可以看到全部任务。'}</p>}
        </div>
      </div>
      <div className="terminal">
        <div className="pane-head">
          <Icon name={next ? 'terminal' : 'monitor'} size={18} />
          {next ? '开发过程' : '效果预览'}<span>模拟演示</span>
        </div>
        <div className="console" aria-live="polite">
          {step === 0 && <p>{manual ? '点击「模拟读取」查看组件代码。' : '正在定位任务列表组件…'}</p>}
          {step === 1 && <>
            <code className="prompt">src/TaskList.tsx</code>
            <code>const visible = tasks</code>
            <p>列表目前显示所有任务。可以用任务的 done 字段判断是否完成。</p>
          </>}
          {step === 2 && <>
            <code className="prompt">src/TaskList.tsx · 筛选逻辑</code>
            <div className="output">
              <code className="negative">- const visible = tasks</code>
              <code className="positive">+ const visible = unfinishedOnly</code>
              <code className="positive">+   ? tasks.filter(task =&gt; !task.done)</code>
              <code className="positive">+   : tasks</code>
            </div>
            <code className="prompt">$ npm run build</code>
          </>}
          {!next && <>
            <code className="prompt">$ npm run build</code>
            <div className="returned"><Icon name="check" size={16} />构建通过，结果已回传<span>exit 0</span></div>
            <TaskPreview />
          </>}
        </div>
      </div>
    </div>
  )
}

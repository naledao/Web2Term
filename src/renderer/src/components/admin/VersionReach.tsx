import { useState } from 'react'
import type { AdminStats } from '../../../../shared/admin'
import { RELEASE_NOTE_PLATFORM_LABELS } from '../../../../shared/release-notes'
import type { AdminJump } from './AdminOverview'
import WorkspaceIcon from '../WorkspaceIcon'

const dayFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
export const beijingDay = (timestamp: number): string => dayFormatter.format(timestamp)

const percent = (count: number, total: number): string => total ? `${Math.round(count / total * 1000) / 10}%` : '—'

function ReadMatrix({ count, total }: { count: number; total: number }) {
  // Keep the number of marks bounded even when the audience grows beyond the inspector.
  const cells = Math.min(total, 100)
  const filled = count / total * cells
  return <>
    <div className="admin-version__matrix" aria-hidden="true">
      {Array.from({ length: cells }, (_, index) => <span key={index}>
        <i style={{ width: `${Math.max(0, Math.min(1, filled - index)) * 100}%` }} />
      </span>)}
    </div>
    <small>{total <= 100 ? '每格代表 1 台机器' : '每格代表 1% 的机器'}</small>
  </>
}

export default function VersionReach({ machines, onJump }: { machines: AdminStats['machines']; onJump(jump: AdminJump): void }) {
  const [byReads, setByReads] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const { noteReach, total } = machines
  const notes = byReads ? [...noteReach].sort((a, b) => b.readCount - a.readCount) : noteReach
  const selected = notes.find(note => note.id === selectedId) ?? notes[0]
  const max = Math.max(1, ...notes.map(note => note.readCount))
  const step = 10 ** Math.floor(Math.log10(max))
  const ceiling = Math.ceil(max / step) * step

  return <section className="admin-versions" aria-label="近期版本阅读覆盖">
    <div className="admin-report-heading">
      <h2>{notes.length ? `最近 ${notes.length} 条更新说明的阅读覆盖` : '近期版本阅读覆盖'}</h2>
      {notes.length > 1 && <div className="admin-tabs" role="group" aria-label="版本排序">
        <button type="button" className={!byReads ? 'is-selected' : ''} aria-pressed={!byReads} onClick={() => setByReads(false)}>按发布</button>
        <button type="button" className={byReads ? 'is-selected' : ''} aria-pressed={byReads} onClick={() => setByReads(true)}>按已读</button>
      </div>}
    </div>
    {!selected ? <p className="admin-empty">还没有已发布的更新说明</p> : <div className="admin-versions__body">
      <div className="admin-version-list" role="group" aria-label={`最近 ${notes.length} 条更新说明`}>
        <div className="admin-version-head">
          <span>版本和平台</span><span>发布日期</span><span className="admin-version__scale"><span>0</span><span>{ceiling.toLocaleString('zh-CN')} 台</span></span>
          <span>已读</span><span>覆盖率</span>
        </div>
        {notes.map(note => <button key={note.id} type="button" className="admin-version-row" title={note.title}
          aria-pressed={selected.id === note.id} onClick={() => setSelectedId(note.id)}>
          <strong>v{note.version}<small>{RELEASE_NOTE_PLATFORM_LABELS[note.platform]}</small></strong><time>{beijingDay(note.publishedAt)}</time>
          <span className="admin-version__track" aria-hidden="true"><i style={{ width: `${note.readCount / ceiling * 100}%` }} /></span>
          <span>{note.readCount.toLocaleString('zh-CN')} 台</span><span>{percent(note.readCount, total)}</span>
        </button>)}
      </div>
      <aside className="admin-version__inspector" aria-label="版本阅读详情" aria-live="polite">
        <div>
          <h3>v{selected.version} · {RELEASE_NOTE_PLATFORM_LABELS[selected.platform]}</h3>
          <p className="admin-version__title" title={selected.title}>{selected.title}</p>
          <strong className="admin-version__rate">{percent(selected.readCount, total)}</strong>
          <p>{selected.readCount.toLocaleString('zh-CN')} / {total.toLocaleString('zh-CN')} 台读过本版说明</p>
        </div>
        {total > 0 && <div><ReadMatrix count={selected.readCount} total={total} /></div>}
        <div>
          <p>发布日期　{beijingDay(selected.publishedAt)}</p>
          {total > 0 && <p>未读本版　{(total - selected.readCount).toLocaleString('zh-CN')} 台</p>}
          <p>统计范围：读过任一版说明的机器</p>
          <button type="button" className="admin-btn" onClick={() => onJump({ section: 'release-notes', status: 1, noteId: selected.id })}>
            <WorkspaceIcon name="SquarePen" size={14} />编辑更新说明
          </button>
        </div>
      </aside>
    </div>}
  </section>
}

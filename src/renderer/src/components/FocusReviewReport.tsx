import { useId, useState } from 'react'
import type { JSX } from 'react'
import type { FocusOwner } from '@shared/focus-chat'
import type { ReviewFinding, ReviewReport, ReviewSourceLine } from '@shared/focus-review'
import './FocusReviewReport.css'

function ReviewComment({ finding, readSource }: {
  finding: ReviewFinding
  readSource(id: string): Promise<ReviewSourceLine[] | null>
}): JSX.Element {
  const sourceId = useId()
  const [expanded, setExpanded] = useState(false)
  const [source, setSource] = useState<ReviewSourceLine[] | 'loading' | 'unavailable' | null>(null)
  const { location } = finding
  const fileLine = location ? location.path + ':' + location.from + (location.to > location.from ? '–' + location.to : '') : ''
  const toggleSource = (): void => {
    setExpanded(!expanded)
    if (expanded || source === 'loading' || Array.isArray(source)) return
    setSource('loading')
    void readSource(finding.id).then(lines => setSource(lines?.length ? lines : 'unavailable'), () => setSource('unavailable'))
  }

  return <li className="focus-review__finding">
    <div className="focus-review__heading">
      <span className="focus-review__priority" data-priority={finding.priority}>{finding.priority}</span>
      <h3>{finding.title}</h3>
    </div>
    {location ? <button type="button" className="focus-review__location" aria-expanded={expanded}
      aria-controls={sourceId} title={fileLine} onClick={toggleSource}>
      {location.comparison} · {fileLine}{location.side === 'old' ? '（旧侧）' : ''}
    </button> : null}
    <div className="focus-review__comment">
      <header>
        <span>审查评论 <code>{finding.id}</code></span>
        {finding.evidenceGap ? <strong className="focus-review__pending">待核实</strong> :
          finding.resolved ? <strong>后续提交已解决</strong> : null}
      </header>
      {finding.trigger || finding.impact || finding.suggestion ? <dl>
        {finding.trigger ? <div><dt>触发条件</dt><dd>{finding.trigger}</dd></div> : null}
        {finding.impact ? <div><dt>影响</dt><dd>{finding.impact}</dd></div> : null}
        {finding.suggestion ? <div><dt>修复建议</dt><dd>{finding.suggestion}</dd></div> : null}
      </dl> : null}
      {finding.evidenceGap ? <p className="focus-review__gap">{finding.evidenceGap}</p> : null}
    </div>
    {location ? <div className="focus-review__source" id={sourceId} hidden={!expanded}>
      {source === 'loading' ? <p role="status">正在读取提交中的代码…</p> :
        source === 'unavailable' ? <p role="status">当前本机仓库中无法读取这处提交位置。</p> :
          source?.map(row => <div className="focus-review__line" key={row.line}
            data-selected={row.line >= location.from && row.line <= location.to}>
            <span>{row.line}</span><code>{row.text}</code>
          </div>)}
    </div> : null}
  </li>
}

export default function FocusReviewReport({ report, owner, turnId, cycle }: {
  report: ReviewReport
  owner: FocusOwner
  turnId: string
  cycle: number
}): JSX.Element {
  const headingId = useId()
  const comparisons = report.comparisons ?? []
  return <section className="focus-review" aria-labelledby={headingId}>
    <header className="focus-review__header">
      <h2 id={headingId}>审查发现</h2>
      <div className="focus-review__commits">
        {comparisons.map(compare => <code key={compare.id} title={compare.head}>
          {comparisons.length > 1 ? compare.id + ' · ' : ''}{compare.head.slice(0, 8)}
        </code>)}
      </div>
    </header>
    {report.summary ? <p className="focus-review__summary">{report.summary}</p> : null}
    {report.findings.length ? <ul className="focus-review__findings">
      {report.findings.map(finding => <ReviewComment key={finding.id} finding={finding}
        readSource={findingId => window.api.readFocusReviewSource({ ...owner, turnId, cycle, findingId })} />)}
    </ul> : <p className="focus-review__summary">
      {report.complete ? '已审范围内没有 P 级发现。' : '本轮未列出具体发现。'}
    </p>}
    {report.notes.length ? <ul className="focus-review__notes">
      {report.notes.map((note, index) => <li key={index}>{note}</li>)}
    </ul> : null}
  </section>
}

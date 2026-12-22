import { Dialog } from '@base-ui/react/dialog'
import MDEditor from '@uiw/react-md-editor'
import type { ReactElement } from 'react'
import type { AppTheme, PendingQuestion } from '@shared/types'

export const PRIMARY_SHORTCUT_MODIFIER = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)
  ? '⌘' : 'Ctrl'

export interface QuestionModalAgent {
  name: string
  color: string
}

export interface QuestionModalQueueItem {
  key: string
  agentName: string
  agentColor: string
  count: number
  active: boolean
  onSelect(): void
}

export interface QuestionShortcut {
  label: string
  ariaLabel: string
  title: string
  onOpen(): void
}

export function resolveQuestionAnswer(
  pendingQuestion: PendingQuestion | null,
  drafts: readonly string[],
  choices: readonly number[],
  index: number
): string {
  const text = (drafts[index] ?? '').trim()
  const option = pendingQuestion?.questions[index]?.options[choices[index] ?? -1] ?? ''
  return option && text ? `${option}；补充：${text}` : option || text
}

export function buildQuestionSubmission(
  pendingQuestion: PendingQuestion,
  drafts: readonly string[],
  choices: readonly number[]
): { ok: true; answer: string } | { ok: false; missingIndex?: number; error: string } {
  const answers = pendingQuestion.questions.map((_, index) => resolveQuestionAnswer(pendingQuestion, drafts, choices, index))
  const missingIndex = answers.findIndex(answer => answer === '')
  if (missingIndex >= 0) {
    return { ok: false, missingIndex, error: '请先回答当前问题。' }
  }
  const answer = answers.length === 1
    ? answers[0]
    : answers.map((value, index) => `第${index + 1}题：${value}`).join('\n')
  if (answer.length > 20000) {
    return { ok: false, error: '回答内容过长，请压缩后再发送（最多 20000 个字符）。' }
  }
  return { ok: true, answer }
}

export function QuestionShortcutButton({ shortcut }: { shortcut: QuestionShortcut }): ReactElement {
  return (
    <button
      type="button"
      className="statusbar__question"
      title={shortcut.title}
      aria-label={shortcut.ariaLabel}
      onClick={shortcut.onOpen}
    >
      <span className="question-modal__icon" aria-hidden="true">?</span>
      <span>{shortcut.label}</span>
    </button>
  )
}

export function QuestionModal({
  container,
  theme,
  pendingQuestion,
  questionPage,
  drafts,
  choices,
  error,
  answering,
  canceling,
  agent,
  queue,
  onOpenAgentView,
  onMinimize,
  onDraftChange,
  onChoiceToggle,
  onPrevious,
  onNext,
  onSubmit,
  onCancel
}: {
  container: HTMLElement
  theme: AppTheme
  pendingQuestion: PendingQuestion
  questionPage: number
  drafts: readonly string[]
  choices: readonly number[]
  error: string
  answering: boolean
  canceling: boolean
  agent?: QuestionModalAgent
  queue?: readonly QuestionModalQueueItem[]
  onOpenAgentView?(): void
  onMinimize(): void
  onDraftChange(value: string): void
  onChoiceToggle(optionIndex: number): void
  onPrevious(): void
  onNext(): void
  onSubmit(): void
  onCancel(): void
}): ReactElement | null {
  const questionCount = pendingQuestion.questions.length
  const currentQuestion = pendingQuestion.questions[questionPage] ?? null
  if (!currentQuestion) return null
  const questionBusy = answering || canceling
  const currentQuestionDraft = drafts[questionPage] ?? ''
  const currentQuestionChoice = choices[questionPage] ?? -1
  const currentQuestionAnswered = resolveQuestionAnswer(pendingQuestion, drafts, choices, questionPage) !== ''

  return (
    <Dialog.Root open modal disablePointerDismissal onOpenChange={(open, details) => {
      if (open) return
      if (questionBusy) { details.cancel(); return }
      onMinimize()
    }}>
      <Dialog.Portal container={container}>
        <Dialog.Popup
          className="modal modal--question"
          aria-label="需要你的回答"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !questionBusy) onMinimize()
          }}
        >
          <div className="question-modal">
            <div className="question-modal__head">
              <span className="question-modal__icon" aria-hidden="true">?</span>
              <div className="question-modal__heading">
                <h2 className="question-modal__title">模型需要你的回答</h2>
                <p className="question-modal__subtitle">
                  {agent ? (
                    <>
                      <span className="question-modal__agent">
                        <span className="group-agent-dot" style={{ backgroundColor: agent.color }} aria-hidden="true" />
                        <strong>{agent.name}</strong>
                      </span>
                      {' · 回答完全部问题后会发送回该成员对话，并继续执行任务。'}
                    </>
                  ) : '回答完全部问题后会发送回当前对话，并继续执行任务。'}
                </p>
              </div>
              <div className="question-modal__head-actions">
                {onOpenAgentView ? (
                  <button
                    type="button"
                    className="question-modal__minimize"
                    disabled={questionBusy}
                    title="切换到该成员的原始视图"
                    onClick={onOpenAgentView}
                  >
                    原会话
                  </button>
                ) : null}
                <button
                  type="button"
                  className="question-modal__minimize"
                  title="收起问题弹框，继续操作主页面"
                  aria-label="收起问题弹框，继续操作主页面"
                  onClick={onMinimize}
                >
                  收起
                </button>
              </div>
            </div>
            {queue && queue.length > 1 ? (
              <div className="question-modal__queue" role="group" aria-label="等待回答的群成员">
                {queue.map(item => (
                  <button
                    key={item.key}
                    type="button"
                    className={item.active ? 'question-modal__queue-item question-modal__queue-item--active' : 'question-modal__queue-item'}
                    aria-pressed={item.active}
                    disabled={questionBusy && !item.active}
                    onClick={item.onSelect}
                  >
                    <span className="group-agent-dot" style={{ backgroundColor: item.agentColor }} aria-hidden="true" />
                    <span>{item.agentName}</span>
                    <span className="question-modal__queue-count">{item.count} 题</span>
                  </button>
                ))}
              </div>
            ) : null}
            <div className="question-modal__body">
              <div className="question-modal__progress">第 {questionPage + 1} / {questionCount} 题</div>
              <div className="question-modal__question">
                <MDEditor.Markdown source={currentQuestion.question} wrapperElement={{ 'data-color-mode': theme }} />
              </div>
              {currentQuestion.options.length > 0 ? (
                <div className="question-modal__options" role="radiogroup" aria-label="可选答案">
                  {currentQuestion.options.map((option, optionIndex) => (
                    <button
                      key={optionIndex}
                      type="button"
                      role="radio"
                      aria-checked={currentQuestionChoice === optionIndex}
                      className={currentQuestionChoice === optionIndex ? 'question-modal__option question-modal__option--on' : 'question-modal__option'}
                      disabled={questionBusy}
                      onClick={() => onChoiceToggle(optionIndex)}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              ) : null}
              <textarea
                key={`${pendingQuestion.messageId}:${questionPage}`}
                className="question-modal__input"
                value={currentQuestionDraft}
                placeholder={currentQuestion.placeholder || (currentQuestion.options.length > 0 ? '或输入自定义答案…' : '输入你的回答…')}
                aria-label="回答模型的问题"
                disabled={questionBusy}
                onChange={(event) => onDraftChange(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault()
                    if (questionPage + 1 < questionCount) onNext()
                    else onSubmit()
                  }
                }}
              />
              {error ? <p className="question-modal__error" role="alert">{error}</p> : null}
            </div>
            <div className="question-modal__foot">
              <button type="button" className="question-modal__cancel" disabled={questionBusy} onClick={onCancel}>取消</button>
              <span className="panel__spacer" />
              <button type="button" className="question-modal__back" disabled={questionBusy || questionPage === 0} onClick={onPrevious}>上一题</button>
              <span className="question-modal__hint">{PRIMARY_SHORTCUT_MODIFIER} + Enter {questionPage + 1 < questionCount ? '下一题' : '发送'}</span>
              <button
                type="button"
                className="question-modal__confirm"
                disabled={questionBusy || !currentQuestionAnswered}
                onClick={() => {
                  if (questionPage + 1 < questionCount) onNext()
                  else onSubmit()
                }}
              >
                {answering ? '发送中…' : questionPage + 1 < questionCount ? '下一题' : '确认并发送'}
              </button>
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

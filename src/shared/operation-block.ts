export type OperationBlockReason =
  | 'question' | 'editing' | 'sending' | 'stopping'
  | 'compaction' | 'queue' | 'paused' | 'task' | 'answering'

export interface OperationBlock {
  reason: OperationBlockReason
  message: string
  action: 'question' | 'control' | null
}

export const MODEL_PROXY_TASK_MESSAGE = '有任务正在运行。任务结束后再保存，以免中断。'
export const COOKIE_IMPORT_TASK_MESSAGE = '有任务正在运行。任务结束后再导入，以免中断。'

export function operationBlock(
  active: Partial<Record<OperationBlockReason, boolean>>,
  operation: string
): OperationBlock | null {
  const reasons = {
    question: '模型正在等你回答问题。回答并等任务结束后',
    editing: '正在编辑消息。发送或取消编辑后',
    sending: '消息正在发送。发送完成后，如果没有任务在运行',
    stopping: '正在停止生成。停止后',
    compaction: '正在压缩会话或生成交接文档。完成或取消后',
    queue: '发送队列中还有消息。处理完后',
    paused: '任务已暂停，但尚未结束。恢复并等它完成，或结束任务后',
    task: '任务正在运行。等它完成或结束任务后',
    answering: '模型正在回答。回答结束后'
  }
  const reason = (Object.keys(reasons) as OperationBlockReason[]).find(key => active[key])
  if (!reason) return null
  const task = reason === 'task' || reason === 'paused'
  const alternative = task && operation === '新建对话' ? '也可以在左侧新建聊天。' : ''
  return {
    reason,
    message: `${reasons[reason]}，可${operation}。${alternative}`,
    action: reason === 'question' ? 'question' : task ? 'control' : null
  }
}

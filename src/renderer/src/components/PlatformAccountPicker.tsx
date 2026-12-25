import { useState } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { ACCOUNT_PLATFORMS, accountHasQuota, canRemovePlatformAccount, DEFAULT_PLATFORM_ACCOUNT_ID, fallbackPlatformAccountId } from '@shared/platform-accounts'
import type { AccountPlatformId, PlatformAccount } from '@shared/platform-accounts'
import type { OperationBlock } from '@shared/operation-block'

interface Props {
  platformId: AccountPlatformId
  accounts: PlatformAccount[]
  accountId: string
  block: OperationBlock | null
  container: HTMLElement
  temporaryConversation?: boolean
  onSelect(id: string): Promise<void>
  onAdd(label: string): Promise<void>
  onRemove(id: string): Promise<void>
  onSetQuota(id: string, hasQuota: boolean): Promise<void>
}

export default function PlatformAccountPicker({ platformId, accounts, accountId, block, container, temporaryConversation, onSelect, onAdd, onRemove, onSetQuota }: Props) {
  const { label: platformLabel, sampleLabel } = ACCOUNT_PLATFORMS[platformId]
  const [open, setOpen] = useState(false)
  const [label, setLabel] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const current = accounts.find(account => account.id === accountId)
  const currentExhausted = current ? !accountHasQuota(current) : false
  const confirmAccount = accounts.find(account => account.id === confirmDeleteId && canRemovePlatformAccount(accounts, account.id)) ?? null
  const fallbackAccount = confirmAccount && confirmAccount.id === accountId
    ? accounts.find(account => account.id === fallbackPlatformAccountId(accounts, confirmAccount.id)) ?? null
    : null
  const updateOpen = (next: boolean): void => {
    if (pending) return
    setOpen(next)
    setError('')
    setConfirmDeleteId(null)
  }
  const run = async (action: () => Promise<void>, options: { close?: boolean; clearLabel?: boolean } = {}): Promise<void> => {
    setPending(true)
    setError('')
    try {
      await action()
      setConfirmDeleteId(null)
      if (options.clearLabel) setLabel('')
      if (options.close) setOpen(false)
    } catch (failure) {
      setError(failure instanceof Error
        ? failure.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : `${platformLabel} 账号操作失败。`)
    } finally { setPending(false) }
  }

  return (
    <Dialog.Root open={open} onOpenChange={updateOpen}>
      <Dialog.Trigger className={'focus-chat__account' + (currentExhausted ? ' is-exhausted' : '')} disabled={pending}
        aria-label={`管理 ${platformLabel} 账号，当前为${current?.label ?? platformLabel}${currentExhausted ? '（无额度）' : ''}`}
        title={block?.message ?? `管理或切换 ${platformLabel} 账号`}>
        <span>{current?.label ?? `${platformLabel} 账号`}</span>
        {currentExhausted ? <span className="focus-chat__account-badge is-exhausted">无额度</span> : null}
        <span aria-hidden="true">▾</span>
      </Dialog.Trigger>
      <Dialog.Portal container={container}>
        <Dialog.Popup className="modal" onMouseDown={event => {
          if (!pending && event.target === event.currentTarget && event.button === 0) updateOpen(false)
        }}>
          <div className="modal__box focus-compaction__picker">
            <Dialog.Title className="modal__head">{platformLabel} 账号管理</Dialog.Title>
            <div className="modal__body focus-chat__accounts">
              <div className={block ? 'focus-chat__notice' : undefined} role="status">
                {block ? block.message + ' 可以查看账号和标记额度。' : null}
              </div>
              {temporaryConversation ? <Dialog.Description>切换账号会关闭当前临时对话。以后可在本地记录中查看这段对话。</Dialog.Description> : null}
              <ul>
                {accounts.map(account => {
                  const isCurrent = account.id === accountId
                  const hasQuota = accountHasQuota(account)
                  const removable = canRemovePlatformAccount(accounts, account.id)
                  const confirming = confirmAccount?.id === account.id
                  const removeTitle = removable ? `删除账号 ${account.label}` : '至少保留一个可用账号，请先添加其他账号后再删除。'
                  return (
                    <li key={account.id}>
                      <button type="button" className="focus-chat__account-select" aria-current={isCurrent ? 'true' : undefined}
                        disabled={!!block || pending || isCurrent || account.cleanupPending}
                        onClick={() => void run(() => onSelect(account.id), { close: true, clearLabel: true })}>
                        <span>{account.label}{account.cleanupPending ? '（清理未完成）' : ''}</span>
                        {isCurrent ? <span className="focus-chat__account-current">当前账号</span> : null}
                      </button>
                      <button type="button" className={'focus-chat__account-quota-btn' + (hasQuota ? ' is-available' : ' is-exhausted')}
                        aria-pressed={hasQuota} disabled={pending || account.cleanupPending}
                        title={hasQuota ? `点击将「${account.label}」标为无额度` : `点击将「${account.label}」标为有额度`}
                        aria-label={hasQuota ? `将账号 ${account.label} 标为无额度` : `将账号 ${account.label} 标为有额度`}
                        onClick={() => void run(() => onSetQuota(account.id, !hasQuota))}>
                        {hasQuota ? '有额度' : '无额度'}
                      </button>
                      <button type="button" className="focus-chat__account-delete"
                        aria-label={`删除账号 ${account.label}`} aria-expanded={confirming}
                        title={removeTitle} disabled={!!block || pending || !removable}
                        onClick={() => { setError(''); setConfirmDeleteId(id => id === account.id ? null : account.id) }}>
                        {account.cleanupPending ? '重试删除' : '删除'}
                      </button>
                    </li>
                  )
                })}
              </ul>
              {confirmAccount ? (
                <div className="focus-chat__account-confirm" role="region" aria-label={`确认删除 ${platformLabel} 账号`}>
                  <p>
                    确定删除账号“{confirmAccount.label}”？将清除该账号的本地登录状态
                    {fallbackAccount ? (fallbackAccount.id === DEFAULT_PLATFORM_ACCOUNT_ID ? '，并切回默认账号' : `，并切至“${fallbackAccount.label}”`) : ''}。
                  </p>
                  <div className="focus-chat__account-confirm-actions">
                    <button type="button" disabled={pending} onClick={() => { setConfirmDeleteId(null); setError('') }}>取消</button>
                    <button type="button" className="focus-chat__account-confirm-danger" disabled={!!block || pending}
                      onClick={() => void run(() => onRemove(confirmAccount.id), { close: confirmAccount.id === accountId })}>
                      {pending ? '删除中…' : '确认删除'}
                    </button>
                  </div>
                </div>
              ) : null}
              <form onSubmit={event => {
                event.preventDefault()
                if (!pending && !block && label.trim()) void run(() => onAdd(label), { close: true, clearLabel: true })
              }}>
                <label>新账号备注<input value={label} maxLength={40} disabled={!!block || pending}
                  onChange={event => setLabel(event.target.value)} placeholder={sampleLabel} /></label>
                <button type="submit" disabled={!!block || pending || !label.trim()}>添加并登录</button>
              </form>
              {error ? <p className="focus-chat__error" role="alert">{error}</p> : null}
            </div>
            <div className="modal__foot"><Dialog.Close type="button" disabled={pending}>取消</Dialog.Close></div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

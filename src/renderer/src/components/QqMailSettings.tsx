import { useEffect, useRef, useState } from 'react'
import type { FormEvent, JSX } from 'react'
import type { QqMailResult, QqMailSettings as Settings } from '@shared/qq-mail'
import { SettingsGroup, useSettingsActivity } from './settings/SettingsRow'
import type { SectionProps } from './settings/SettingsRow'
import './QqMailSettings.css'

interface Props {
  report: SectionProps['report']
}

type Operation = 'save' | 'verify' | 'clear' | 'saveRecipient' | 'clearRecipient'

export default function QqMailSettings({ report }: Props): JSX.Element {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [recipientEmail, setRecipientEmail] = useState('')
  const [recipientFeedback, setRecipientFeedback] = useState<QqMailResult | null>(null)
  const [senderEmail, setSenderEmail] = useState('')
  const [authorizationCode, setAuthorizationCode] = useState('')
  const [showCode, setShowCode] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const [operation, setOperation] = useState<Operation | null>(null)
  const [feedback, setFeedback] = useState<QqMailResult | null>(null)
  const [confirm, setConfirm] = useState<'clear' | 'clearRecipient' | null>(null)
  const busyRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadFailed(false)
    setFeedback(null)
    setRecipientFeedback(null)
    void window.api.getQqMailSettings().then(value => {
      if (cancelled) return
      setSettings(value)
      setRecipientEmail(value.recipientEmail)
      setSenderEmail(value.senderEmail)
      setAuthorizationCode('')
      setShowCode(false)
    }).catch(() => {
      if (cancelled) return
      setLoadFailed(true)
      setFeedback({ ok: false, message: '读取 QQ 邮箱配置失败，请重试。' })
    }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [reload])

  const reusableCode = Boolean(settings?.hasAuthorizationCode && !settings.credentialError
    && senderEmail.trim().toLowerCase() === settings.senderEmail)
  const configured = Boolean(settings?.senderEmail && settings.hasAuthorizationCode && !settings.credentialError)
  const recipientConfigured = Boolean(settings?.recipientEmail && !settings.recipientError)
  const disabled = loading || loadFailed || operation !== null
  const ready = Boolean(senderEmail.trim() && (authorizationCode.trim() || reusableCode))
  const recipientDirty = !!settings && recipientEmail !== settings.recipientEmail
  const senderDirty = !!settings && (senderEmail !== settings.senderEmail || authorizationCode.length > 0)
  const missing = [!recipientConfigured && '收件邮箱', !configured && '发件邮箱与授权码'].filter(Boolean).join('、')
  useSettingsActivity(report, recipientDirty || senderDirty, operation !== null)

  const perform = async (action: Operation): Promise<void> => {
    if (busyRef.current || loading || loadFailed) return
    const isRecipientAction = action === 'saveRecipient' || action === 'clearRecipient'
    const report = isRecipientAction ? setRecipientFeedback : setFeedback
    busyRef.current = true
    setOperation(action)
    setConfirm(null)
    report(null)
    try {
      const draft = { senderEmail, authorizationCode }
      const result = action === 'saveRecipient' ? await window.api.saveQqMailRecipient(recipientEmail)
        : action === 'clearRecipient' ? await window.api.clearQqMailRecipient()
        : action === 'clear' ? await window.api.clearQqMailSettings()
        : action === 'verify' ? await window.api.verifyQqMailSettings(draft)
          : await window.api.saveQqMailSettings(draft)
      report(result)
      if (result.ok && result.settings) {
        setSettings(result.settings)
        if (isRecipientAction) {
          setRecipientEmail(result.settings.recipientEmail)
        } else {
          setSenderEmail(result.settings.senderEmail)
          setAuthorizationCode('')
          setShowCode(false)
        }
      }
    } catch {
      report({ ok: false, message: '操作未完成，请重新读取配置，确认保存状态后重试。' })
    } finally {
      busyRef.current = false
      setOperation(null)
    }
  }

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (ready && senderDirty) void perform('save')
  }

  const clearConfirmation = confirm ? <div className="preferences-warning">
    <p>{confirm === 'clear' ? '清除发件邮箱和授权码？' : '清除收件邮箱？'}</p>
    <div className="preferences-actions">
      <button type="button" onClick={() => setConfirm(null)}>取消</button>
      <button type="button" className="preferences-danger" onClick={() => void perform(confirm)}>确认清除</button>
    </div>
  </div> : null

  return <div className="qq-mail-settings" aria-busy={loading || operation !== null}>
    <p className="preferences-description" role="status">{loading ? '正在读取邮件配置…' : loadFailed ? '读取配置失败。'
      : missing ? `还差：${missing}` : '可以发送'}</p>
    <SettingsGroup title="收件邮箱">
      <section className="qq-mail-settings__recipient preferences-form" aria-labelledby="qq-mail-recipient-label" data-settings-target="recipient" tabIndex={-1}>
        <form className="qq-mail-settings__form" onSubmit={event => {
          event.preventDefault()
            if (recipientEmail.trim() && recipientDirty) void perform('saveRecipient')
        }}>
          <div className="preferences-field">
            <div className="qq-mail-settings__section-heading">
              <label id="qq-mail-recipient-label" htmlFor="qq-mail-recipient">收件地址</label>
              <span className={`qq-mail-settings__status ${recipientConfigured ? 'qq-mail-settings__status--ready' : ''}`}>
                <i aria-hidden="true" />{loading ? '正在读取…' : loadFailed ? '读取失败' : settings?.recipientError ? '需要重新配置' : recipientConfigured ? '已配置' : '未配置'}
              </span>
            </div>
            <input id="qq-mail-recipient" type="email" required maxLength={71}
              placeholder="例如：123456789@qq.com" autoComplete="off" spellCheck={false} autoCapitalize="none"
              disabled={disabled}
              value={recipientEmail} onChange={event => { setRecipientEmail(event.target.value); setRecipientFeedback(null) }} />
          </div>
          {settings?.recipientError ? <p className="preferences-error" role="alert">{settings.recipientError}</p> : null}
          <div className="qq-mail-settings__actions">
            <button type="submit" className="preferences-primary" disabled={disabled || !recipientDirty || !recipientEmail.trim()}>
              {operation === 'saveRecipient' ? '保存中…' : '保存收件邮箱'}
            </button>
            <button type="button" disabled={disabled || !recipientDirty} onClick={() => {
              setRecipientEmail(settings?.recipientEmail ?? ''); setRecipientFeedback(null)
            }}>还原</button>
          </div>
          {recipientFeedback ? <p className={recipientFeedback.ok ? 'qq-mail-settings__success' : 'preferences-error'}
            role={recipientFeedback.ok ? 'status' : 'alert'}>{recipientFeedback.message}</p> : null}
        </form>
        <button type="button" className="preferences-danger"
          disabled={disabled || !(settings?.recipientEmail || settings?.recipientError)} onClick={() => setConfirm('clearRecipient')}>
          {operation === 'clearRecipient' ? '清除中…' : '清除收件邮箱'}
        </button>
        {confirm === 'clearRecipient' ? clearConfirmation : null}
      </section>
    </SettingsGroup>
    <SettingsGroup title="发件邮箱">
      <div className="preferences-form" data-settings-target="smtp" tabIndex={-1}>
        <div className={`qq-mail-settings__status ${configured ? 'qq-mail-settings__status--ready' : ''}`}>
          <i aria-hidden="true" />{loading ? '正在读取配置…' : loadFailed ? '配置读取失败' : configured ? '已保存发信配置' : settings?.credentialError ? '配置需要修复' : '尚未配置发件邮箱'}
      </div>
      <form className="qq-mail-settings__form" onSubmit={submit}>
        <div className="preferences-field">
          <label htmlFor="qq-mail-sender">QQ 邮箱</label>
          <input id="qq-mail-sender" type="email" required maxLength={71}
            placeholder="QQ邮箱" autoComplete="off" spellCheck={false} disabled={disabled}
            value={senderEmail} onChange={event => { setSenderEmail(event.target.value); setFeedback(null) }} />
        </div>
        <div className="preferences-field">
          <label htmlFor="qq-mail-code">SMTP 授权码</label>
          <div className="qq-mail-settings__secret">
            <input id="qq-mail-code" type={showCode ? 'text' : 'password'}
              placeholder={reusableCode ? '授权码已保存，留空保留；输入新授权码可替换' : '填写 16 位 SMTP 授权码'}
              autoComplete="new-password" spellCheck={false} autoCapitalize="none" maxLength={64} disabled={disabled}
              value={authorizationCode}
              onChange={event => { setAuthorizationCode(event.target.value); setFeedback(null) }} />
            <button type="button" disabled={disabled || !authorizationCode}
              aria-label={showCode ? '隐藏新输入的授权码' : '显示新输入的授权码'} aria-pressed={showCode}
              onClick={() => setShowCode(value => !value)}>{showCode ? '隐藏' : '显示'}</button>
          </div>
          <details className="qq-mail-settings__help">
            <summary>如何获取 SMTP 授权码</summary>
            <ol>
              <li>登录 QQ 邮箱网页版，进入“设置 → 账号与安全 → 安全设置”。</li>
              <li>开启 POP3/IMAP/SMTP 服务，再选择“生成授权码”。</li>
              <li>完成身份验证，将生成的 16 位授权码填入上方。</li>
            </ol>
            <a href="https://help.mail.qq.com/detail/106/985" target="_blank" rel="noopener noreferrer">查看 QQ 邮箱官方说明 ↗</a>
          </details>
        </div>
        {settings?.credentialError ? <p className="preferences-error" role="alert">{settings.credentialError}</p> : null}
        {settings && !settings.encryptionAvailable ? <p className="preferences-error" role="alert">系统安全存储不可用，暂时无法保存授权码。请解锁系统密钥存储后重新打开设置。</p> : null}
        <div className="qq-mail-settings__actions">
          <button type="submit" className="preferences-primary" disabled={disabled || !senderDirty || !ready || !settings?.encryptionAvailable}>
            {operation === 'save' ? '保存中…' : '保存发件配置'}
          </button>
          <button type="button" disabled={disabled || !senderDirty} onClick={() => {
            setSenderEmail(settings?.senderEmail ?? ''); setAuthorizationCode(''); setShowCode(false); setFeedback(null)
          }}>还原</button>
          <button type="button" disabled={disabled || !ready}
            aria-describedby="qq-mail-test-hint" onClick={() => void perform('verify')}>
            {operation === 'verify' ? <><span className="btn-spinner" aria-hidden="true" />检查中…</> : '测试连接'}
          </button>
        </div>
        <p id="qq-mail-test-hint" className="preferences-description">只检查邮箱和授权码能否连接，不发送邮件。</p>
        {feedback ? <p className={feedback.ok ? 'qq-mail-settings__success' : 'preferences-error'} role={feedback.ok ? 'status' : 'alert'}>{feedback.message}</p> : null}
        {loadFailed ? <button type="button" onClick={() => setReload(value => value + 1)}>重新读取配置</button> : null}
      </form>
      <div><button type="button" className="preferences-danger"
        disabled={disabled || !(settings?.hasAuthorizationCode || settings?.credentialError)} onClick={() => setConfirm('clear')}>
        {operation === 'clear' ? '清除中…' : '清除发信配置'}
      </button></div>
      {confirm === 'clear' ? clearConfirmation : null}
      </div>
    </SettingsGroup>
  </div>
}

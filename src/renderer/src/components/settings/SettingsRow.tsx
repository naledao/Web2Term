import { useEffect } from 'react'
import type { JSX, ReactNode } from 'react'
import type { AppSettings, AppSettingsPatch } from '@shared/types'

export type SettingsSection = 'account' | 'general' | 'archived' | 'devices' | 'proxy' | 'loginImport' | 'mail' | 'updates'
export type SettingsSave = (patch: AppSettingsPatch) => Promise<AppSettings>
export interface SettingsActivity { dirty: boolean; busy: boolean }
export interface SectionProps {
  settings: AppSettings
  save: SettingsSave
  report(activity: SettingsActivity): void
}

export function useSettingsActivity(report: SectionProps['report'], dirty: boolean, busy: boolean): void {
  useEffect(() => report({ dirty, busy }), [report, dirty, busy])
  useEffect(() => () => report({ dirty: false, busy: false }), [report])
}

export function settingsError(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : fallback
}

export function SettingsGroup({ title, action, notice, children }: {
  title: string
  action?: ReactNode
  notice?: ReactNode
  children: ReactNode
}): JSX.Element {
  return <section className="preferences-group">
    <div className="preferences-heading-row"><h3>{title}</h3>{action}</div>
    {notice}
    <div className="preferences-rows">{children}</div>
  </section>
}

export default function SettingsRow({ title, htmlFor, description, target, status, children }: {
  title: string
  htmlFor?: string
  description?: ReactNode
  target?: string
  status?: ReactNode
  children?: ReactNode
}): JSX.Element {
  return <div className="preferences-row" data-settings-target={target} tabIndex={target ? -1 : undefined}>
    <div className="preferences-row__label">
      {htmlFor ? <label htmlFor={htmlFor}>{title}</label> : <strong>{title}</strong>}
      {description ? <div className="preferences-description">{description}</div> : null}
      {status}
    </div>
    {children ? <div className="preferences-row__controls">{children}</div> : null}
  </div>
}

import type { AppDialogApi, DialogAppearance } from '@shared/app-dialog'

declare global {
  interface Window { appDialog: AppDialogApi }
}

// The dialog is local, sandboxed and has no access to the normal workspace API.
// Project names, SSH destinations and rule excerpts are always plain text.
const { choose } = window.appDialog
const applyAppearance = ({ theme, palette, largeText }: DialogAppearance): void => {
  const root = document.documentElement
  root.dataset.theme = theme
  root.dataset.palette = palette
  root.toggleAttribute('data-large-text', largeText)
  const height = ['header', 'section', 'footer'].reduce((total, tag) => {
    const element = document.querySelector(tag)!
    return total + Math.max(element.scrollHeight, element.getBoundingClientRect().height)
  }, 2)
  window.appDialog.fit(height)
}

window.appDialog.onShow((options, appearance) => {
  document.querySelector('main')!.dataset.tone = options.tone ?? 'question'
  document.getElementById('message')!.textContent = options.message
  document.getElementById('detail')!.textContent = options.detail
  document.getElementById('close')!.addEventListener('click', () => choose(0))
  if (options.fingerprints) {
    const list = document.getElementById('keys')!
    list.hidden = false
    const add = (name: string, value: string): void => {
      const label = document.createElement('dt')
      const key = document.createElement('dd')
      label.textContent = name
      key.textContent = value
      list.append(label, key)
    }
    if (options.fingerprints.previous) add('原指纹', options.fingerprints.previous)
    add('当前指纹', options.fingerprints.current)
  }
  const footer = document.querySelector('footer')!
  for (const index of [2, 0, 1]) {
    const text = options.buttons[index]
    if (!text) continue
    const button = document.createElement('button')
    button.type = 'button'
    button.className = ['cancel', 'accept', 'alternate'][index]
    button.textContent = text
    button.addEventListener('click', () => choose(index))
    footer.append(button)
  }
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') choose(0)
  })
  applyAppearance(appearance)
  footer.querySelector<HTMLButtonElement>('.cancel')!.focus()
  window.appDialog.onAppearance(applyAppearance)
})

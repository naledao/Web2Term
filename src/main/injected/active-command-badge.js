/*
 * Floating terminal indicator injected into the embedded chat page's isolated world.
 * Uses a closed shadow root + manual popover (when supported) and pure DOM creation
 * so it stays isolated from third-party CSS, JS, virtual DOM reconciliation, and CSP
 * Trusted Types restrictions.
 */
;(() => {
  const STATE_KEY = '__cmdTerminalActiveCommandBadge'
  if (window[STATE_KEY]) return

  let host = null
  let shadow = null
  let stylesheet = null
  let list = null
  let config = {
    theme: 'light',
    css: '',
    reportTag: '',
    items: [],
    extraCount: 0
  }

  const createEl = (tag, attrs = {}, text) => {
    const el = document.createElement(tag)
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null && v !== '') el.setAttribute(k, String(v))
    }
    if (text !== undefined) el.textContent = String(text)
    return el
  }

  const hide = () => {
    if (!host) return
    try {
      if (typeof host.matches === 'function' && host.matches(':popover-open') && typeof host.hidePopover === 'function') {
        host.hidePopover()
      }
    } catch (_) { /* Popover may not be supported or already closed. */ }
    host.hidden = true
  }

  const ensureUI = () => {
    if (host?.isConnected) return
    if (!document.body) return
    host = document.createElement('div')
    host.setAttribute('popover', 'manual')
    host.setAttribute('data-web2term-role', 'active-command-badge')
    host.hidden = true
    host.dataset.theme = config.theme
    shadow = host.attachShadow({ mode: 'closed' })
    stylesheet = document.createElement('style')
    stylesheet.textContent = config.css
    list = createEl('div', { class: 'acb-list', role: 'status', 'aria-live': 'polite' })
    shadow.append(stylesheet, list)
    document.body.append(host)
  }

  const render = () => {
    const items = Array.isArray(config.items) ? config.items : []
    if (items.length === 0) {
      if (list) list.replaceChildren()
      hide()
      return
    }
    ensureUI()
    if (!host || !list) return
    host.dataset.theme = config.theme
    if (stylesheet && stylesheet.textContent !== config.css) stylesheet.textContent = config.css

    const nodes = []
    for (const item of items) {
      if (!item || typeof item.terminalId !== 'string' || !/^t[1-9]\d{0,2}$/.test(item.terminalId)) continue
      const label = typeof item.label === 'string' ? item.label : item.terminalId
      const status = typeof item.status === 'string' ? item.status : '执行中'
      const tone = item.tone === 'running' ? 'running' : 'waiting'
      const description = typeof item.description === 'string' ? item.description : ''
      const titleParts = [`${status} · ${label}`]
      if (description) titleParts.push(description)
      titleParts.push('点击切换到对应终端')

      const btn = createEl('button', {
        type: 'button',
        class: 'acb-pill',
        'data-tone': tone,
        title: titleParts.join('\n'),
        'aria-label': `${status}：${label}，点击切换到对应终端`
      })
      btn.append(
        createEl('span', { class: 'acb-dot', 'aria-hidden': 'true' }),
        createEl('span', { class: 'acb-status' }, status),
        createEl('span', { class: 'acb-sep', 'aria-hidden': 'true' }, '·'),
        createEl('span', { class: 'acb-label' }, label)
      )
      const targetId = item.terminalId
      btn.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (!config.reportTag) return
        try {
          console.log(config.reportTag + JSON.stringify({ event: 'focus-terminal', terminalId: targetId }))
        } catch (_) { /* Reporting is best-effort. */ }
      })
      nodes.push(btn)
    }

    if (nodes.length === 0) {
      list.replaceChildren()
      hide()
      return
    }

    const extraCount = typeof config.extraCount === 'number' && Number.isFinite(config.extraCount) && config.extraCount > 0
      ? Math.floor(config.extraCount)
      : 0
    if (extraCount > 0) {
      nodes.push(createEl('span', { class: 'acb-extra' }, `另有 ${extraCount} 个终端活动`))
    }

    list.replaceChildren(...nodes)
    host.hidden = false
    try {
      if (typeof host.showPopover === 'function' && (typeof host.matches !== 'function' || !host.matches(':popover-open'))) {
        host.showPopover()
      }
    } catch (_) { /* Fall back to fixed positioning when Popover API is unavailable. */ }
  }

  window[STATE_KEY] = {
    configure(next) {
      if (!next || typeof next !== 'object') return
      config = {
        theme: next.theme === 'dark' ? 'dark' : 'light',
        css: typeof next.css === 'string' ? next.css : config.css,
        reportTag: typeof next.reportTag === 'string' ? next.reportTag : config.reportTag,
        items: Array.isArray(next.items) ? next.items : [],
        extraCount: typeof next.extraCount === 'number' ? next.extraCount : 0
      }
      render()
    },
    dismiss: hide
  }
})()

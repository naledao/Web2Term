const AISTUDIO_ORIGIN = 'https://aistudio.google.com'

/** Preserve AI Studio's multi-account `/u/<n>/` prefix when navigating back to new_chat. */
export function aiStudioHomeUrlFor(currentUrl: string, fallback: string): string {
  try {
    const parsed = new URL(currentUrl)
    const match = /^\/u\/(\d+)(?:\/|$)/.exec(parsed.pathname)
    if (parsed.origin === AISTUDIO_ORIGIN && match) {
      return `${AISTUDIO_ORIGIN}/u/${match[1]}/prompts/new_chat`
    }
  } catch { /* fall back to the platform's default homeUrl */ }
  return fallback
}

/** Click AI Studio's left-sidebar Playground entry without reloading the page. */
export function aiStudioPlaygroundClickSource(): string {
  return `(() => {
    const sidebarSelector = 'nav, aside, [role="navigation"], ms-navbar, ms-sidenav, mat-sidenav'
    const excludedSelector = 'ms-chat-turn, ms-prompt-box, ms-right-side-panel, .cdk-overlay-pane, [role="dialog"]'
    const iconSkipSelector = 'mat-icon, svg, [aria-hidden="true"], [hidden], .material-icons, .material-symbols-outlined, .material-symbols-rounded, .google-symbols'
    const account = new URL(location.href).pathname.match(/^\\/u\\/\\d+(?=\\/|$)/)?.[0] ?? ''
    const newChatPath = account + '/prompts/new_chat'
    const collapse = value => String(value ?? '').replace(/\\s+/g, ' ').trim().toLowerCase()
    const isVisible = el => {
      if (!el?.isConnected || el.disabled || el.getAttribute?.('aria-disabled') === 'true') return false
      if (el.closest?.('[hidden], [inert], [aria-hidden="true"]')) return false
      if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) return false
      const style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null
      return !style || (style.visibility !== 'hidden' && style.visibility !== 'collapse' && style.display !== 'none')
    }
    const visibleLabel = el => {
      if (!el) return ''
      const parts = []
      if (typeof document.createTreeWalker === 'function' && typeof NodeFilter !== 'undefined') {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
          acceptNode: node => node.nodeType === 1 && node.matches?.(iconSkipSelector)
            ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
        })
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.nodeType === 3) {
            const text = collapse(node.nodeValue)
            if (text) parts.push(text)
          }
        }
      } else {
        const text = collapse(el.textContent)
        if (text) parts.push(text)
      }
      return collapse(parts.join(' '))
    }
    const isPlaygroundLabel = el => [visibleLabel(el), collapse(el.getAttribute?.('aria-label')), collapse(el.getAttribute?.('title'))]
      .some(label => label === 'playground')
    const isNewChatHref = el => {
      const href = el.getAttribute?.('href')
      if (!href) return false
      try {
        const resolved = new URL(href, location.href)
        return resolved.origin === location.origin && (resolved.pathname === newChatPath || resolved.pathname === newChatPath + '/')
      } catch { return false }
    }
    const collect = (roots, selector, predicate) => {
      const found = []
      const seen = new Set()
      for (const root of roots) {
        for (const el of root.querySelectorAll(selector)) {
          if (seen.has(el) || !isVisible(el) || el.closest?.(excludedSelector) || !predicate(el)) continue
          seen.add(el)
          found.push(el)
        }
      }
      return found
    }
    const sidebars = [...document.querySelectorAll(sidebarSelector)]
    // A matching label alone must not follow an external or different-account link.
    const labelOnly = el => el.getAttribute?.('href') == null && isPlaygroundLabel(el)
    const tiers = [
      () => collect(sidebars, 'a[href]', el => isNewChatHref(el) && isPlaygroundLabel(el)),
      () => collect(sidebars, 'a[href]', isNewChatHref),
      () => collect(sidebars, 'a, button, [role="link"], [role="button"]', labelOnly),
      () => collect([document], 'a[href]', el => isNewChatHref(el) && isPlaygroundLabel(el)),
      () => collect([document], 'a, button, [role="link"], [role="button"]', labelOnly)
    ]
    for (const run of tiers) {
      const matches = run()
      if (matches.length > 1) return { clicked: false }
      if (matches.length === 1) {
        matches[0].click()
        return { clicked: true }
      }
    }
    return { clicked: false }
  })()`
}

import type { ChatPlatform } from '../shared/platforms'

/** Read the page's temporary-chat marker without opening menus or changing the composer. */
export function ephemeralChatScanSource(rules: NonNullable<ChatPlatform['ephemeralChat']>): string {
  return `(() => {
    const markers = ${JSON.stringify(rules.markerTexts)}
    const skip = 'ms-chat-turn, textarea, script, style, [contenteditable="true"]'
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: node => node.nodeType === 1 && node.matches(skip) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    })
    for (let node = walker.nextNode(), budget = 20000; node && budget > 0; node = walker.nextNode(), budget -= 1) {
      if (node.nodeType === 3 && markers.includes(node.nodeValue.trim())) {
        return { marked: true, firstTurnId: document.querySelector(${JSON.stringify(rules.firstTurnSelector)})?.id ?? '' }
      }
    }
    return { marked: false, firstTurnId: '' }
  })()`
}

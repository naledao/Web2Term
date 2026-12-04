const schemes = /^[a-z][a-z0-9+.-]*:\/\//iu
const chromiumRoute = /^(?:http|https|ftp|socks)=/iu

/** Validate the address before a settings patch changes any stored value. */
export function normalizeConnectionProxy(raw: string, transport: 'chromium' | 'ssh'): string {
  const value = raw.trim()
  if (!value) return ''
  const chromium = transport === 'chromium'
  const parseAddress = (part: string): string => {
    const address = schemes.test(part) ? part : `http://${part}`
    if (chromium && address === 'direct://') return address
    let parsed: URL
    try { parsed = new URL(address) }
    catch { throw new Error('代理地址格式无效，请填写代理主机和端口。') }
    const allowed = chromium ? ['http:', 'https:', 'socks:', 'socks4:', 'socks5:', 'quic:'] : ['http:', 'https:']
    if (!allowed.includes(parsed.protocol)) {
      throw new Error(chromium ? '代理协议无效，请检查代理地址。' : 'SSH 代理仅支持 HTTP 或 HTTPS。')
    }
    if (!parsed.hostname || parsed.port === '0' || /[\s\u0000-\u001f\u007f\\]/u.test(part)) {
      throw new Error('代理地址格式无效，请填写代理主机和端口。')
    }
    return address
  }
  if (chromium && (chromiumRoute.test(value) || /[;,]/u.test(value))) {
    for (const entry of value.split(/[;,]/u)) {
      const part = entry.trim()
      if (part) parseAddress(part.replace(chromiumRoute, ''))
    }
    return schemes.test(value) || chromiumRoute.test(value) ? value : `http://${value}`
  }
  return parseAddress(value)
}

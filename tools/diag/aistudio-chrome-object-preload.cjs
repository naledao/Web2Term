/**
 * aistudio-focus-probe.cjs 在 PROBE_CHROME_OBJECT=1 时注册的独立对照用 preload。
 * 默认采集模式和 Web2Term 均不加载此文件，只在探针的顶层页面运行。
 *
 * Electron 的页面里 window.chrome 是空对象，真 Chrome 里有 loadTimes / csi / app 三个成员。
 * maestrly-app#315 在 Electron 44 上测到：在页面自己的脚本运行之前补上这三个成员，
 * Google 登录页的「此浏览器可能不安全」就放行了。这里用同样的办法验证它对 AI Studio 的
 * GenerateContent 403 有没有用。
 *
 * 沙盒 preload 只能用 electron 自带的少数模块，所以是纯 CommonJS、不 require 别的文件。
 * 只作用于 google.com 的页面；不读页面内容，只把注入时的时机报给探针主进程。
 */
const { contextBridge, ipcRenderer } = require('electron')

/** 在页面主世界里执行：只补缺的成员，已有的不动。 */
function installChromeObject() {
  const host = location.hostname
  if (!(host === 'google.com' || host.endsWith('.google.com'))) return { skipped: host }
  const existing = window.chrome && typeof window.chrome === 'object' ? Object.keys(window.chrome) : null
  if (!window.chrome || typeof window.chrome !== 'object') {
    Object.defineProperty(window, 'chrome', { value: {}, writable: true, configurable: true, enumerable: true })
  }
  const chrome = window.chrome
  const timing = () => performance.timing
  const seconds = ms => (ms || 0) / 1000

  if (!('loadTimes' in chrome)) {
    chrome.loadTimes = function loadTimes() {
      const t = timing()
      const nav = performance.getEntriesByType('navigation')[0]
      const protocol = nav && nav.nextHopProtocol ? nav.nextHopProtocol : 'h2'
      const paint = performance.getEntriesByType('paint').find(entry => entry.name === 'first-paint')
      return {
        requestTime: seconds(t.navigationStart),
        startLoadTime: seconds(t.navigationStart),
        commitLoadTime: seconds(t.responseStart),
        finishDocumentLoadTime: seconds(t.domContentLoadedEventEnd),
        finishLoadTime: seconds(t.loadEventEnd),
        firstPaintTime: paint ? seconds(t.navigationStart + paint.startTime) : 0,
        firstPaintAfterLoadTime: 0,
        navigationType: 'Other',
        wasFetchedViaSpdy: protocol === 'h2' || protocol === 'h3',
        wasNpnNegotiated: protocol === 'h2' || protocol === 'h3',
        npnNegotiatedProtocol: protocol === 'h2' || protocol === 'h3' ? protocol : 'unknown',
        wasAlternateProtocolAvailable: false,
        connectionInfo: protocol
      }
    }
  }
  if (!('csi' in chrome)) {
    chrome.csi = function csi() {
      const t = timing()
      return { onloadT: t.domContentLoadedEventEnd, startE: t.navigationStart, pageT: performance.now(), tran: 15 }
    }
  }
  if (!('app' in chrome)) {
    chrome.app = {
      isInstalled: false,
      InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
      RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
      getDetails: function getDetails() { return null },
      getIsInstalled: function getIsInstalled() { return false },
      runningState: function runningState() { return 'cannot_run' }
    }
  }
  return { host, existing, now: Object.keys(chrome), readyState: document.readyState, scriptsBefore: document.scripts.length }
}

if (process.isMainFrame) {
  let result
  try {
    result = contextBridge.executeInMainWorld({ func: installChromeObject })
  } catch (error) {
    result = { error: String((error && error.message) || error).slice(0, 160) }
  }
  // 只报主机名、注入前后的成员名和时机；探针主进程写日志。
  try { ipcRenderer.send('aistudio-probe:chrome-object', result) } catch { /* Recording can fail while a window closes. */ }
}

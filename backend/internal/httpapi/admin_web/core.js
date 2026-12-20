const TOKEN_KEY = 'web2term_admin_token';
const THEME_KEY = 'web2term_admin_theme';
const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_TIMESTAMP_MS = 8_640_000_000_000_000;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/u;

const SECTIONS = [
  { id: 'overview', label: '概览', icon: 'LayoutTemplate' },
  { id: 'feedback', label: '反馈管理', icon: 'MessageSquare' },
  { id: 'release-notes', label: '更新说明', icon: 'FileText' },
  { id: 'users', label: '用户', icon: 'UserRound' },
  { id: 'machines', label: '机器', icon: 'Monitor' },
  { id: 'online-machines', label: '在线统计', icon: 'Activity' },
  { id: 'deepseek-model', label: '模型配置', icon: 'Settings2' }
];
const SECTION_IDS = new Set(SECTIONS.map(item => item.id));

const FEEDBACK_CATEGORIES = ['bug', 'feature', 'improvement', 'other'];
const FEEDBACK_CATEGORY_LABELS = {
  bug: 'Bug / 问题',
  feature: '新功能建议',
  improvement: '体验优化',
  other: '其他'
};
const FEEDBACK_STATUSES = [0, 1, 2, 3];
const FEEDBACK_STATUS_LABELS = { 0: '待处理', 1: '处理中', 2: '已解决', 3: '已关闭' };
const ADMIN_NOTE_MAX_CHARS = 2000;
const ADMIN_QUERY_MAX_CHARS = 100;

const RELEASE_NOTE_PLATFORMS = ['windows', 'macos', 'all'];
const RELEASE_NOTE_PLATFORM_LABELS = { windows: 'Windows', macos: 'macOS', all: '全平台' };
const RELEASE_NOTE_STATUSES = [0, 1, 2];
const RELEASE_NOTE_STATUS_LABELS = { 0: '草稿', 1: '已发布', 2: '已下线' };
const RELEASE_NOTE_TITLE_MAX_CHARS = 200;
const RELEASE_NOTE_VERSION_MAX_CHARS = 32;
const RELEASE_NOTE_HTML_MAX_BYTES = 1024 * 1024;
const RELEASE_NOTE_VERSION_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const DEEPSEEK_MODEL_NAME_MAX_CHARS = 120;
const DEEPSEEK_THINKING_EFFORT_MAX_CHARS = 64;

const ONLINE_MACHINE_DEVICE_QUERY_MAX_CHARS = 36;
const ONLINE_MACHINE_DEVICE_QUERY_PATTERN = /^[0-9a-fA-F-]*$/;

const ICON_PATHS = {
  LayoutTemplate: '<rect width="18" height="7" x="3" y="3" rx="1"/><rect width="9" height="7" x="3" y="14" rx="1"/><rect width="5" height="7" x="16" y="14" rx="1"/>',
  MessageSquare: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  FileText: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v6h6M8 13h8M8 17h6"/>',
  UserRound: '<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>',
  Monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
  Activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  Settings2: '<path d="M14 17H5"/><path d="M19 7h-9"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
  RefreshCw: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  ChevronRight: '<path d="m9 18 6-6-6-6"/>',
  SquarePen: '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"/>',
  Plus: '<path d="M5 12h14"/><path d="M12 5v14"/>'
};

const BASE_PATH = window.location.pathname.replace(/\/admin(?:\/(?:overview|feedback|release-notes|users|machines|online-machines|deepseek-model))?\/?$/, '');
const apiUrl = path => `${BASE_PATH}${path}`;

function sectionFromPath(pathname) {
  const match = String(pathname || '').match(/\/admin\/([a-z-]+)\/?$/);
  if (match && SECTION_IDS.has(match[1])) return match[1];
  return 'overview';
}

function sectionPath(id) {
  return `${BASE_PATH}/admin/${id}`;
}

const byId = id => document.getElementById(id);

function appendChild(parent, child) {
  if (child === null || child === undefined || child === false) return;
  if (Array.isArray(child)) {
    for (const item of child) appendChild(parent, item);
    return;
  }
  parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
}

function setChildren(parent, ...children) {
  if (!parent) return parent;
  parent.replaceChildren();
  for (const child of children) appendChild(parent, child);
  return parent;
}

function addChildren(parent, ...children) {
  if (!parent) return parent;
  for (const child of children) appendChild(parent, child);
  return parent;
}

function h(tag, attrs, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'className') node.className = String(value);
      else if (key === 'textContent') node.textContent = String(value);
      else if (key === 'htmlFor') node.setAttribute('for', String(value));
      else if (key === 'dataset' && typeof value === 'object') {
        for (const [dk, dv] of Object.entries(value)) {
          if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
        }
      } else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === 'style' && typeof value === 'object') {
        Object.assign(node.style, value);
      } else if (value === true) {
        if (key === 'disabled' || key === 'hidden' || key === 'checked' || key === 'required' || key === 'open' || key === 'selected' || key === 'draggable') {
          node[key] = true;
          if (key === 'draggable') node.setAttribute('draggable', 'true');
        } else {
          node.setAttribute(key, '');
        }
      } else if (key === 'value' || key === 'checked' || key === 'selected') {
        node[key] = value;
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }
  for (const child of children) appendChild(node, child);
  return node;
}

function svgEl(tag, attrs, ...children) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }
  for (const child of children) appendChild(node, child);
  return node;
}

function makeIcon(name, size) {
  const svg = svgEl('svg', {
    'aria-hidden': 'true',
    width: size || 16,
    height: size || 16,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.75',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round'
  });
  svg.innerHTML = ICON_PATHS[name] || '';
  return svg;
}

function makeRefreshButton(onClick) {
  const btn = h('button', {
    type: 'button',
    className: 'admin-btn admin-refresh',
    title: '刷新',
    'aria-label': '刷新',
    onClick
  }, makeIcon('RefreshCw', 16), h('span', null, '刷新'));
  btn.setLoading = loading => {
    const label = loading ? '加载中…' : '刷新';
    btn.disabled = Boolean(loading);
    btn.title = label;
    btn.setAttribute('aria-label', label);
    const span = btn.querySelector('span');
    if (span) span.textContent = label;
  };
  return btn;
}

function makeBlockedView(title, message, hint, onRetry) {
  return h('section', { className: 'admin-page admin-page--blocked', role: 'alert' },
    h('h1', null, title),
    h('p', null, message),
    hint ? h('p', { className: 'admin-muted' }, hint) : null,
    h('button', { type: 'button', className: 'admin-btn', onClick: onRetry }, '重试')
  );
}

const pad2 = n => String(n).padStart(2, '0');
const codePointLen = value => [...String(value)].length;
const textBytes = value => new TextEncoder().encode(String(value)).length;
const formatNum = value => Number(value).toLocaleString('zh-CN');

function fmtLocalDateTime(value) {
  if (value === null || value === undefined) return '—';
  return new Date(value).toLocaleString('zh-CN', {
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function toLocalDatetimeInput(value) {
  if (value === null || value === undefined) return '';
  const date = new Date(value);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function fromLocalDatetimeInput(value) {
  if (!value) return null;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

const beijingDayFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});
const beijingDay = ms => beijingDayFormatter.format(ms);

function beijingParts(ms) {
  const shifted = new Date(ms + 8 * HOUR_MS);
  return {
    y: shifted.getUTCFullYear(),
    m: pad2(shifted.getUTCMonth() + 1),
    d: pad2(shifted.getUTCDate()),
    hh: pad2(shifted.getUTCHours()),
    mm: pad2(shifted.getUTCMinutes()),
    ss: pad2(shifted.getUTCSeconds())
  };
}

function fmtBeijingDateTime(ms) {
  const p = beijingParts(ms);
  return `${p.y}-${p.m}-${p.d} ${p.hh}:${p.mm}:${p.ss}`;
}

function fmtBeijingShortDateTime(ms) {
  const p = beijingParts(ms);
  return `${p.m}-${p.d} ${p.hh}:${p.mm}`;
}

function fmtBeijingTime(ms) {
  const p = beijingParts(ms);
  return `${p.hh}:${p.mm}:${p.ss}`;
}

function fmtBeijingInput(ms) {
  const p = beijingParts(ms);
  return `${p.y}-${p.m}-${p.d}T${p.hh}:${p.mm}`;
}

function parseBeijingInput(value) {
  const trimmed = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(trimmed)) return null;
  const normalized = trimmed.length === 16 ? `${trimmed}:00+08:00` : `${trimmed}+08:00`;
  const parsed = Date.parse(normalized);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= MAX_TIMESTAMP_MS ? parsed : null;
}

function releaseNoteInputProblem(input) {
  if (!RELEASE_NOTE_PLATFORMS.includes(input.platform)) return '请选择发布平台。';
  const version = String(input.version || '').trim().replace(/^v/, '');
  if (!version || version.length > RELEASE_NOTE_VERSION_MAX_CHARS || !RELEASE_NOTE_VERSION_PATTERN.test(version)) {
    return '版本号格式应类似 0.1.189，最长 32 个字符。';
  }
  const titleLen = codePointLen(String(input.title || '').trim());
  if (titleLen < 1 || titleLen > RELEASE_NOTE_TITLE_MAX_CHARS) return '标题需为 1～200 个字符。';
  if (textBytes(input.contentHtml || '') > RELEASE_NOTE_HTML_MAX_BYTES) return 'HTML 正文不能超过 1 MiB。';
  if (!RELEASE_NOTE_STATUSES.includes(input.status)) return '请选择状态。';
  if (input.status === 1 && !String(input.contentHtml || '').trim()) return '发布时 HTML 正文不能为空。';
  if (input.publishedAt !== null && (!Number.isSafeInteger(input.publishedAt) || input.publishedAt < 0)) return '发布时间无效。';
  return '';
}

function deepSeekModelInputProblem(input) {
  const modelName = typeof input?.modelName === 'string' ? input.modelName.trim() : '';
  if (!modelName || codePointLen(modelName) > DEEPSEEK_MODEL_NAME_MAX_CHARS || CONTROL_CHAR_RE.test(modelName)) {
    return `模型名称需为 1～${DEEPSEEK_MODEL_NAME_MAX_CHARS} 个字符的单行文本。`;
  }
  const thinkingEffort = typeof input?.thinkingEffort === 'string' ? input.thinkingEffort.trim() : '';
  if (codePointLen(thinkingEffort) > DEEPSEEK_THINKING_EFFORT_MAX_CHARS || CONTROL_CHAR_RE.test(thinkingEffort)) {
    return `思考强度需为 ${DEEPSEEK_THINKING_EFFORT_MAX_CHARS} 个字符以内的单行文本。`;
  }
  return '';
}

const RELEASE_NOTE_ALLOWED_TAGS = new Set(
  'html body main article section header footer aside figure figcaption div span p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd strong b em i u s del ins small sub sup mark kbd samp var abbr time address details summary blockquote pre code br hr table thead tbody tfoot tr th td caption a img'.split(' ')
);

function releaseNotesDocument(html, theme) {
  const isDark = theme === 'dark';
  const paletteCss = isDark
    ? '--bg:#10171c;--bg-elevated:#19232b;--border:#2b3941;--text:#ecf2f4;--text-muted:#a1b2bf;--accent:#66e6d2;'
    : '--bg:#fff;--bg-elevated:#f7f8fa;--border:#dfe3e9;--text:#202836;--text-muted:#58677d;--accent:#1463db;';
  const template = document.createElement('template');
  template.innerHTML = String(html || '');
  for (const element of template.content.querySelectorAll('*')) {
    if (!RELEASE_NOTE_ALLOWED_TAGS.has(element.localName)) {
      element.remove();
      continue;
    }
    const image = element.localName === 'img' ? element.getAttribute('src') : null;
    for (const attribute of [...element.attributes]) {
      const name = attribute.name;
      if (name === 'title' || name === 'alt') continue;
      if ((name === 'colspan' || name === 'rowspan') && /^(?:[1-9]|1[0-9]|20)$/.test(attribute.value)) continue;
      element.removeAttribute(name);
    }
    if (image && /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i.test(image)) {
      element.setAttribute('src', image);
    }
  }
  const body = template.innerHTML;
  const scheme = isDark ? 'dark' : 'light';
  return `<!doctype html><html lang="zh-CN" data-theme="${scheme}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><meta name="color-scheme" content="${scheme}"><style>:root{${paletteCss}}*{box-sizing:border-box}html{color-scheme:${scheme};background:var(--bg);scrollbar-color:var(--text-muted) var(--bg)}body{margin:0;padding:20px 24px;color:var(--text);font:14px/1.8 system-ui,"Segoe UI",sans-serif;overflow-wrap:anywhere}h1,h2,h3,h4{line-height:1.45;margin:1.2em 0 .6em}body>:first-child{margin-top:0}p,ul,ol,pre,blockquote{margin:.7em 0}li+li{margin-top:.25em}pre,code{font-family:Consolas,monospace;background:var(--bg-elevated);border-radius:5px}code{padding:2px 5px}pre{padding:12px;overflow:auto;white-space:pre-wrap}pre code{padding:0}blockquote{margin-left:0;padding-left:14px;border-left:3px solid var(--accent)}table{border-collapse:collapse;max-width:100%}td,th{border:1px solid var(--border);padding:7px 10px}img{max-width:100%;height:auto}a{color:var(--accent)}hr{border:0;border-top:1px solid var(--border)}</style></head><body>${body || '<p>此版本暂未提供正文。</p>'}</body></html>`;
}

function encodeCsv(rows) {
  return '\uFEFF' + rows
    .map(row => row.map(value => `"${String(value).replace(/"/g, '""')}"`).join(','))
    .join('\r\n');
}

function downloadCsvFile(filename, csvContent) {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  if (!ok) throw new Error('copy failed');
}

function bindCopyButton(btn, getText, originalLabel, onError) {
  let timer = null;
  btn.addEventListener('click', async () => {
    const value = getText();
    if (!value) return;
    try {
      await copyText(value);
      btn.textContent = '已复制';
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        btn.textContent = originalLabel;
        timer = null;
      }, 1400);
    } catch (_) {
      if (onError) onError('复制失败，请手动选中复制。');
    }
  });
}

function extractApiError(body, status) {
  const message = body && typeof body === 'object'
    ? (typeof body.message === 'string' ? body.message : (body.error && typeof body.error.message === 'string' ? body.error.message : ''))
    : '';
  if (status === 401) return message || '登录已失效，请重新登录。';
  if (status === 403) return message || '当前账号没有管理员权限。';
  if (status === 409) return message || '数据冲突，请刷新后重试。';
  if (status === 404) return message || '内容不存在，或后端尚未提供该管理接口。';
  if (status === 405) return '后端尚未提供该管理接口，请更新后端服务。';
  if (status === 413) return '内容过大，请精简后重试。';
  if (status === 400) return message || '请求参数不正确。';
  if (status === 429) return message || '操作过于频繁，请稍后再试。';
  return message || `后端服务暂时不可用（HTTP ${status}）。`;
}

// Confirmation modal state
let confirmResolver = null;
let confirmPrevFocus = null;

function confirmAction(message, confirmLabel, opts) {
  const modal = byId('confirm-modal');
  const titleEl = byId('confirm-modal-title');
  const msgEl = byId('confirm-modal-message');
  const okBtn = byId('confirm-ok-btn');
  const cancelBtn = byId('confirm-cancel-btn');

  if (confirmResolver) {
    confirmResolver(false);
    confirmResolver = null;
  }
  confirmPrevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  titleEl.textContent = (opts && opts.title) || '请确认操作';
  msgEl.textContent = message;
  okBtn.textContent = confirmLabel || '确认';
  okBtn.className = (opts && opts.danger) ? 'admin-btn admin-btn--danger-outline' : 'admin-btn admin-btn--primary';
  modal.hidden = false;
  cancelBtn.focus();

  return new Promise(resolve => {
    confirmResolver = resolve;
  });
}

function closeConfirmModal(accepted) {
  const modal = byId('confirm-modal');
  if (modal.hidden) return;
  modal.hidden = true;
  const resolve = confirmResolver;
  confirmResolver = null;
  if (confirmPrevFocus && confirmPrevFocus.isConnected) confirmPrevFocus.focus();
  confirmPrevFocus = null;
  if (resolve) resolve(Boolean(accepted));
}

const Admin = {
  SECTIONS,
  SECTION_IDS,
  HOUR_MS,
  DAY_MS,
  MAX_TIMESTAMP_MS,
  FEEDBACK_CATEGORIES,
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_STATUSES,
  FEEDBACK_STATUS_LABELS,
  ADMIN_NOTE_MAX_CHARS,
  ADMIN_QUERY_MAX_CHARS,
  RELEASE_NOTE_PLATFORMS,
  RELEASE_NOTE_PLATFORM_LABELS,
  RELEASE_NOTE_STATUSES,
  RELEASE_NOTE_STATUS_LABELS,
  RELEASE_NOTE_TITLE_MAX_CHARS,
  RELEASE_NOTE_VERSION_MAX_CHARS,
  RELEASE_NOTE_HTML_MAX_BYTES,
  DEEPSEEK_MODEL_NAME_MAX_CHARS,
  DEEPSEEK_THINKING_EFFORT_MAX_CHARS,
  ONLINE_MACHINE_DEVICE_QUERY_MAX_CHARS,
  ONLINE_MACHINE_DEVICE_QUERY_PATTERN,
  TOKEN_KEY,
  THEME_KEY,
  BASE_PATH,
  state: {
    token: localStorage.getItem(TOKEN_KEY) || '',
    email: '',
    theme: 'light',
    section: sectionFromPath(window.location.pathname),
    loggedIn: false,
    presetNonce: 0
  },
  sections: {},
  byId,
  setChildren,
  addChildren,
  h,
  svgEl,
  makeIcon,
  makeRefreshButton,
  makeBlockedView,
  pad2,
  codePointLen,
  textBytes,
  formatNum,
  fmtLocalDateTime,
  toLocalDatetimeInput,
  fromLocalDatetimeInput,
  beijingDay,
  fmtBeijingDateTime,
  fmtBeijingShortDateTime,
  fmtBeijingTime,
  fmtBeijingInput,
  parseBeijingInput,
  releaseNoteInputProblem,
  deepSeekModelInputProblem,
  releaseNotesDocument,
  encodeCsv,
  downloadCsvFile,
  copyText,
  bindCopyButton,
  confirmAction,
  closeConfirmModal,
  sectionFromPath,
  sectionPath,
  async apiFetch(path, options) {
    const opts = options || {};
    const headers = Object.assign({ Accept: 'application/json' }, opts.headers || {});
    if (Admin.state.token && !opts.anonymous) {
      headers['Authorization'] = `Bearer ${Admin.state.token}`;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), opts.timeoutMs || 30_000);
    try {
      const response = await fetch(apiUrl(path), {
        method: opts.method || 'GET',
        headers,
        body: opts.body,
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'manual',
        signal: controller.signal
      });
      let body = null;
      const ct = response.headers.get('content-type') || '';
      if (response.status !== 204 && ct.includes('application/json')) {
        try { body = await response.json(); } catch (_) { body = null; }
      }
      if (!response.ok) {
        if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
          return { ok: false, status: response.status, body, message: '后端返回了重定向，请确认访问地址。', loginRequired: false, forbidden: false, conflict: false };
        }
        return {
          ok: false,
          status: response.status,
          body,
          message: extractApiError(body, response.status),
          loginRequired: response.status === 401,
          forbidden: response.status === 403,
          conflict: response.status === 409
        };
      }
      return { ok: true, status: response.status, body };
    } catch (_) {
      return { ok: false, status: 0, body: null, message: '无法连接后端或请求超时，请稍后重试。', loginRequired: false, forbidden: false, conflict: false };
    } finally {
      window.clearTimeout(timer);
    }
  },
  applyTheme(theme) {
    const next = theme === 'dark' ? 'dark' : 'light';
    const palette = next === 'dark' ? 'orbit' : 'mist';
    Admin.state.theme = next;
    document.documentElement.setAttribute('data-theme', next);
    document.documentElement.setAttribute('data-palette', palette);
    const shell = byId('admin-shell');
    if (shell) {
      shell.setAttribute('data-theme', next);
      shell.setAttribute('data-palette', palette);
    }
    const label = next === 'dark' ? '浅色模式' : '深色模式';
    const loginBtn = byId('login-theme-btn');
    const appBtn = byId('theme-btn');
    if (loginBtn) loginBtn.textContent = label;
    if (appBtn) appBtn.textContent = label;
    for (const mod of Object.values(Admin.sections)) {
      if (mod && typeof mod.onThemeChange === 'function') mod.onThemeChange(next);
    }
  },
  toggleTheme() {
    const next = Admin.state.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem(THEME_KEY, next);
    Admin.applyTheme(next);
  },
  handleAuthFailure(result) {
    if (result.loginRequired) {
      Admin.clearAuth(result.message || '登录已失效，请重新登录。');
      return true;
    }
    return false;
  },
  registerSection(id, module) {
    Admin.sections[id] = module;
  },
  jump(target) {
    if (!target || !SECTION_IDS.has(target.section)) return;
    const nonce = ++Admin.state.presetNonce;
    const mod = Admin.sections[target.section];
    if (mod && typeof mod.onPreset === 'function') {
      mod.onPreset(Object.assign({}, target, { nonce }));
    }
    Admin.setSection(target.section, true);
  },
  setSection(id, pushHistory) {
    if (!SECTION_IDS.has(id)) id = 'overview';
    Admin.state.section = id;
    for (const item of SECTIONS) {
      const container = byId(`section-${item.id}`);
      if (container) container.hidden = item.id !== id;
    }
    const navButtons = byId('admin-nav-links').querySelectorAll('button[data-section]');
    navButtons.forEach(btn => {
      const selected = btn.dataset.section === id;
      btn.classList.toggle('is-selected', selected);
      if (selected) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    const meta = SECTIONS.find(item => item.id === id);
    document.title = `Web2Term · ${meta ? meta.label : '管理后台'}`;
    if (pushHistory) {
      const nextUrl = sectionPath(id);
      if (window.location.pathname !== nextUrl) {
        window.history.pushState({ section: id }, '', nextUrl);
      }
    }
    if (window.innerWidth <= 780 && Admin.closeMobileNav) {
      Admin.closeMobileNav();
    }
    if (Admin.state.loggedIn) {
      const mod = Admin.sections[id];
      if (mod && typeof mod.onShow === 'function') mod.onShow();
    }
    if (id !== 'online-machines') {
      const cmp = byId('compare-window');
      if (cmp && !cmp.hidden) {
        // Keep compare floating panel visible only when inside online statistics.
        cmp.dataset.hiddenByRoute = '1';
        cmp.hidden = true;
      }
    } else {
      const cmp = byId('compare-window');
      if (cmp && cmp.dataset.hiddenByRoute === '1') {
        delete cmp.dataset.hiddenByRoute;
        cmp.hidden = false;
      }
    }
  }
};

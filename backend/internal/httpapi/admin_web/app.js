const loginView = Admin.byId('login-view');
const adminShell = Admin.byId('admin-shell');
const loginForm = Admin.byId('login-form');
const loginEmail = Admin.byId('login-email');
const loginCode = Admin.byId('login-code');
const sendCodeBtn = Admin.byId('send-code-btn');
const loginSubmitBtn = Admin.byId('login-submit-btn');
const loginNotice = Admin.byId('login-notice');
const adminNav = Admin.byId('admin-nav');
const navBackdrop = Admin.byId('nav-backdrop');
const navToggleBtn = Admin.byId('nav-toggle-btn');
const navLinks = Admin.byId('admin-nav-links');
const accountEl = Admin.byId('admin-account');

let cooldownUntil = 0;
let navCollapsed = false;
let mobileNavOpen = false;

function showLoginNotice(type, text) {
  if (!text) {
    loginNotice.hidden = true;
    loginNotice.textContent = '';
    loginNotice.className = 'login-notice';
    return;
  }
  loginNotice.hidden = false;
  loginNotice.textContent = text;
  loginNotice.className = `login-notice is-${type}`;
}

function updateAccountDisplay() {
  accountEl.replaceChildren();
  const email = Admin.state.email;
  const origin = window.location.origin;
  if (!email) {
    accountEl.appendChild(Admin.h('span', { className: 'admin-muted' }, '正在读取账号…'));
    return;
  }
  accountEl.append(
    Admin.h('span', { className: 'admin__avatar', 'aria-hidden': 'true', title: `${email}\n${origin}` }, email.slice(0, 1).toUpperCase()),
    Admin.h('span', { className: 'admin__account-email', title: email }, email),
    Admin.h('span', { className: 'admin__account-server', title: origin }, origin)
  );
}

function syncNavChrome() {
  const isMobile = window.innerWidth <= 780;
  if (isMobile) {
    adminShell.removeAttribute('data-collapsed');
    adminNav.hidden = !mobileNavOpen;
    navBackdrop.hidden = !mobileNavOpen;
    navToggleBtn.setAttribute('aria-expanded', String(mobileNavOpen));
    const label = mobileNavOpen ? '隐藏侧边栏' : '显示侧边栏';
    navToggleBtn.title = label;
    navToggleBtn.setAttribute('aria-label', label);
  } else {
    mobileNavOpen = false;
    navBackdrop.hidden = true;
    adminNav.hidden = navCollapsed;
    if (navCollapsed) adminShell.setAttribute('data-collapsed', '');
    else adminShell.removeAttribute('data-collapsed');
    navToggleBtn.setAttribute('aria-expanded', String(!navCollapsed));
    const label = navCollapsed ? '显示侧边栏' : '隐藏侧边栏';
    navToggleBtn.title = label;
    navToggleBtn.setAttribute('aria-label', label);
  }
}

Admin.closeMobileNav = () => {
  mobileNavOpen = false;
  syncNavChrome();
};

function buildSidebarNav() {
  navLinks.replaceChildren();
  for (const item of Admin.SECTIONS) {
    navLinks.appendChild(
      Admin.h('button', {
        type: 'button',
        dataset: { section: item.id },
        title: item.label,
        'aria-label': item.label,
        onClick: () => Admin.setSection(item.id, true)
      }, Admin.makeIcon(item.icon, 17), Admin.h('span', null, item.label))
    );
  }
}

function showView(loggedIn) {
  Admin.state.loggedIn = loggedIn;
  loginView.hidden = loggedIn;
  adminShell.hidden = !loggedIn;
  if (!loggedIn) {
    const cmp = Admin.byId('compare-window');
    if (cmp) {
      cmp.hidden = true;
      delete cmp.dataset.hiddenByRoute;
    }
    const modal = Admin.byId('devices-modal');
    if (modal) modal.hidden = true;
  }
}

Admin.clearAuth = message => {
  Admin.state.token = '';
  Admin.state.email = '';
  localStorage.removeItem(Admin.TOKEN_KEY);
  for (const mod of Object.values(Admin.sections)) {
    if (mod && typeof mod.onReset === 'function') mod.onReset();
  }
  Admin.closeConfirmModal(false);
  updateAccountDisplay();
  showView(false);
  if (message) showLoginNotice('error', message);
  else showLoginNotice('', '');
};

function updateSendCodeCooldown() {
  const remaining = Math.ceil((cooldownUntil - Date.now()) / 1000);
  if (remaining > 0) {
    sendCodeBtn.disabled = true;
    sendCodeBtn.textContent = `${remaining}s 后重发`;
  } else {
    sendCodeBtn.disabled = false;
    sendCodeBtn.textContent = '发送验证码';
  }
}

async function enterDashboard() {
  showView(true);
  updateAccountDisplay();
  const me = await Admin.apiFetch('/api/user/me');
  if (!me.ok) {
    if (me.loginRequired || me.forbidden) {
      Admin.clearAuth(me.message || '登录凭据已失效，请重新登录。');
      return;
    }
    // If /api/user/me is transiently unavailable, let the active view surface errors cleanly.
  } else if (me.body && me.body.email) {
    if (me.body.role !== 'ADMIN') {
      Admin.clearAuth(`当前账号 ${me.body.email} 不是管理员（需要 role = ADMIN）。`);
      return;
    }
    Admin.state.email = me.body.email;
    updateAccountDisplay();
  }
  Admin.setSection(Admin.state.section, false);
}

// Mount all 7 sections once so unsaved edits persist across tab switches.
function init() {
  const savedTheme = localStorage.getItem(Admin.THEME_KEY);
  const initialTheme = savedTheme === 'dark' || savedTheme === 'light'
    ? savedTheme
    : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  Admin.applyTheme(initialTheme);

  buildSidebarNav();
  for (const item of Admin.SECTIONS) {
    const container = Admin.byId(`section-${item.id}`);
    const mod = Admin.sections[item.id];
    if (container && mod && typeof mod.mount === 'function') {
      mod.mount(container);
    }
  }
  syncNavChrome();

  // Theme & logout & nav toggles
  Admin.byId('login-theme-btn').addEventListener('click', Admin.toggleTheme);
  Admin.byId('theme-btn').addEventListener('click', Admin.toggleTheme);
  Admin.byId('logout-btn').addEventListener('click', () => Admin.clearAuth(''));
  navToggleBtn.addEventListener('click', () => {
    if (window.innerWidth <= 780) mobileNavOpen = !mobileNavOpen;
    else navCollapsed = !navCollapsed;
    syncNavChrome();
  });
  navBackdrop.addEventListener('click', Admin.closeMobileNav);
  window.addEventListener('resize', syncNavChrome);

  // Confirm modal bindings
  Admin.byId('confirm-cancel-btn').addEventListener('click', () => Admin.closeConfirmModal(false));
  Admin.byId('confirm-ok-btn').addEventListener('click', () => Admin.closeConfirmModal(true));
  Admin.byId('confirm-modal').addEventListener('click', event => {
    if (event.target === event.currentTarget) Admin.closeConfirmModal(false);
  });

  // Global keyboard shortcuts
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      const confirmModal = Admin.byId('confirm-modal');
      if (!confirmModal.hidden) {
        Admin.closeConfirmModal(false);
        return;
      }
      const devicesModal = Admin.byId('devices-modal');
      if (!devicesModal.hidden) {
        devicesModal.hidden = true;
        return;
      }
      if (mobileNavOpen) {
        Admin.closeMobileNav();
      }
    }
  });

  // List arrow-key navigation matching AdminApp.tsx
  Admin.byId('admin-main').addEventListener('keydown', event => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const row = event.target;
    if (!(row instanceof HTMLButtonElement) || !row.matches('.admin-feedback__list li > button, .admin-version-row')) return;
    const list = row.closest('ul, .admin-version-list');
    if (!list) return;
    const rows = Array.from(list.querySelectorAll('li > button, .admin-version-row'));
    const index = rows.indexOf(row);
    const next = event.key === 'ArrowUp' ? index - 1
      : event.key === 'ArrowDown' ? index + 1
      : event.key === 'Home' ? 0
      : event.key === 'End' ? rows.length - 1
      : null;
    if (next === null) return;
    event.preventDefault();
    const target = rows[next];
    if (!target || target.disabled || target === row) return;
    target.click();
    window.requestAnimationFrame(() => {
      if (!target.matches('[aria-current="true"], [aria-pressed="true"]') || document.activeElement !== row) return;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  });

  // Warn before leaving when any section has unsaved edits.
  window.addEventListener('beforeunload', event => {
    if (!Admin.state.loggedIn) return;
    const dirty = Object.values(Admin.sections).some(mod => mod && typeof mod.hasDirty === 'function' && mod.hasDirty());
    if (dirty) {
      event.preventDefault();
      event.returnValue = '';
    }
  });

  // Browser back/forward navigation across admin sections.
  window.addEventListener('popstate', () => {
    if (!Admin.state.loggedIn) return;
    Admin.setSection(Admin.sectionFromPath(window.location.pathname), false);
  });

  // Login: send verification code
  sendCodeBtn.addEventListener('click', async () => {
    const email = loginEmail.value.trim();
    if (!email) {
      showLoginNotice('error', '请先输入管理员邮箱。');
      loginEmail.focus();
      return;
    }
    showLoginNotice('', '');
    sendCodeBtn.disabled = true;
    sendCodeBtn.textContent = '发送中…';
    const res = await Admin.apiFetch('/api/user/login/code', {
      method: 'POST',
      anonymous: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email })
    });
    if (!res.ok) {
      sendCodeBtn.disabled = false;
      sendCodeBtn.textContent = '发送验证码';
      showLoginNotice('error', res.message || `发送验证码失败（HTTP ${res.status}）`);
      return;
    }
    cooldownUntil = Date.now() + 60_000;
    updateSendCodeCooldown();
    showLoginNotice('ok', '验证码已发送至邮箱，10 分钟内有效。');
    loginCode.focus();
  });

  // Login: submit code
  loginForm.addEventListener('submit', async event => {
    event.preventDefault();
    const email = loginEmail.value.trim();
    const code = loginCode.value.trim();
    if (!email) {
      showLoginNotice('error', '请输入管理员邮箱。');
      loginEmail.focus();
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      showLoginNotice('error', '请输入 6 位数字验证码。');
      loginCode.focus();
      return;
    }
    showLoginNotice('', '');
    loginSubmitBtn.disabled = true;
    loginSubmitBtn.textContent = '登录中…';
    try {
      const res = await Admin.apiFetch('/api/user/login', {
        method: 'POST',
        anonymous: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code })
      });
      if (!res.ok || !res.body || !res.body.accessToken || !res.body.user) {
        showLoginNotice('error', res.message || `登录失败（HTTP ${res.status}）`);
        return;
      }
      if (res.body.user.role !== 'ADMIN') {
        showLoginNotice('error', `账号 ${res.body.user.email || email} 不是管理员（需要 role = ADMIN）。`);
        return;
      }
      Admin.state.token = res.body.accessToken;
      Admin.state.email = res.body.user.email || email;
      localStorage.setItem(Admin.TOKEN_KEY, Admin.state.token);
      loginCode.value = '';
      showLoginNotice('', '');
      await enterDashboard();
    } finally {
      loginSubmitBtn.disabled = false;
      loginSubmitBtn.textContent = '登录并进入';
    }
  });

  window.setInterval(updateSendCodeCooldown, 1000);

  if (Admin.state.token) {
    void enterDashboard();
  } else {
    showView(false);
  }
}

init();

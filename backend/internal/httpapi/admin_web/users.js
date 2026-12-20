(() => {
  const {
    h, setChildren, addChildren, makeRefreshButton, makeBlockedView, fmtLocalDateTime, confirmAction,
    FEEDBACK_CATEGORY_LABELS, FEEDBACK_STATUS_LABELS, ADMIN_QUERY_MAX_CHARS
  } = Admin;

  const PAGE_SIZE = 20;
  const ACTION_LABELS = {
    'user.update': '修改账号',
    'user.revoke_sessions': '强制退出所有设备'
  };

  function auditText(action, detail) {
    if (action !== 'user.update') return ACTION_LABELS[action] || action;
    try {
      const data = typeof detail === 'string' ? JSON.parse(detail) : (detail || {});
      const parts = [];
      if (data.enabled) parts.push(data.enabled.to ? '启用账号' : '禁用账号');
      if (data.role) parts.push(data.role.to === 'ADMIN' ? '设为管理员' : '取消管理员');
      return parts.join('，') || ACTION_LABELS[action];
    } catch (_) {
      return ACTION_LABELS[action];
    }
  }

  let pageSection = null;
  let blockedWrap = null;
  let refreshBtn = null;
  let tabsEl = null;
  let roleSelect = null;
  let searchInput = null;
  let listPane = null;
  let detailPane = null;

  let listSeq = 0;
  let detailSeq = 0;
  let searchTimer = null;
  let query = '';
  let roleFilter = '';
  let enabledFilter = null;
  let offset = 0;
  let page = { items: [], total: 0, offset: 0 };
  let loading = false;
  let listError = '';
  let selectedId = null;
  let detail = null;
  let onlineDeviceIds = new Set();
  let detailLoading = false;
  let busy = false;
  let actionError = '';
  let notice = '';
  let mountedOnce = false;

  function showBlocked(message) {
    blockedWrap.replaceChildren(makeBlockedView('无法管理用户', message, '', () => {
      blockedWrap.hidden = true;
      pageSection.hidden = false;
      void load();
    }));
    pageSection.hidden = true;
    blockedWrap.hidden = false;
  }

  function renderTabs() {
    const items = [[null, '全部'], [true, '已启用'], [false, '已禁用']];
    setChildren(tabsEl, items.map(([value, label]) =>
      h('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(enabledFilter === value),
        className: enabledFilter === value ? 'is-selected' : '',
        onClick: () => {
          enabledFilter = value;
          offset = 0;
          renderTabs();
          void load();
        }
      }, label)
    ));
  }

  function renderList() {
    listPane.setAttribute('aria-busy', String(loading));
    listPane.replaceChildren();
    if (listError) {
      listPane.appendChild(h('div', { className: 'admin-error', role: 'alert' },
        listError,
        h('button', { type: 'button', className: 'admin-btn admin-btn--small', onClick: () => void load() }, '重试')
      ));
    }
    if (!page.items.length && !listError) {
      listPane.appendChild(h('p', { className: 'admin-empty', role: 'status' }, loading ? '正在加载…' : '没有符合条件的用户'));
    }

    const ul = h('ul', null, page.items.map(user => {
      const selected = user.publicId === selectedId;
      const lastOnline = user.lastOnlineAt === null || user.lastOnlineAt === undefined
        ? '未记录上线时间'
        : `最近上线 ${fmtLocalDateTime(user.lastOnlineAt)}`;
      return h('li', null,
        h('button', {
          type: 'button',
          disabled: busy,
          className: selected ? 'is-selected' : '',
          'aria-current': selected ? 'true' : undefined,
          onClick: () => {
            selectedId = user.publicId;
            notice = '';
            actionError = '';
            renderList();
            void loadDetail(user.publicId);
          }
        },
          h('span', { className: 'admin-row__meta' },
            user.role === 'ADMIN' ? h('span', { className: 'admin-tag' }, '管理员') : null,
            !user.enabled ? h('span', { className: 'admin-user-disabled' }, '已禁用') : null,
            h('time', null, lastOnline)
          ),
          h('span', { className: 'admin-row__content' }, user.email),
          h('span', { className: 'admin-row__user' }, `${user.deviceCount} 台设备 · ${user.feedbackCount} 条反馈 · 注册于 ${fmtLocalDateTime(user.createdAt)}`)
        )
      );
    }));
    listPane.appendChild(ul);

    const from = page.total ? page.offset + 1 : 0;
    const to = page.offset + page.items.length;
    if (page.total > PAGE_SIZE) {
      listPane.appendChild(h('div', { className: 'admin-pager' },
        h('span', null, `第 ${from}–${to} 条，共 ${page.total} 条`),
        h('button', {
          type: 'button',
          className: 'admin-btn admin-btn--small',
          disabled: loading || page.offset === 0,
          onClick: () => { offset = Math.max(0, page.offset - PAGE_SIZE); void load(); }
        }, '上一页'),
        h('button', {
          type: 'button',
          className: 'admin-btn admin-btn--small',
          disabled: loading || to >= page.total,
          onClick: () => { offset = page.offset + PAGE_SIZE; void load(); }
        }, '下一页')
      ));
    } else if (page.total) {
      listPane.appendChild(h('div', { className: 'admin-pager' }, h('span', null, `共 ${page.total} 个用户`)));
    }
  }

  function renderDetail() {
    detailPane.setAttribute('aria-busy', String(detailLoading));
    detailPane.replaceChildren();
    if (!selectedId) {
      detailPane.classList.add('is-empty-state');
      detailPane.appendChild(h('p', { className: 'admin-empty' }, '在左侧选择一个用户'));
      return;
    }
    if (!detail || detail.publicId !== selectedId) {
      detailPane.classList.add('is-empty-state');
      detailPane.appendChild(
        actionError
          ? h('p', { className: 'admin-error', role: 'alert' }, actionError)
          : h('p', { className: 'admin-empty' }, '正在读取…')
      );
      return;
    }

    detailPane.classList.remove('is-empty-state');
    const selfEmail = Admin.state.email || '';
    const isSelf = selfEmail && detail.email.toLowerCase() === selfEmail.toLowerCase();
    const devices = Array.isArray(detail.devices) ? detail.devices : [];
    const recentFeedback = Array.isArray(detail.recentFeedback) ? detail.recentFeedback : [];
    const auditEntries = Array.isArray(detail.audit) ? detail.audit : [];

    addChildren(detailPane,
      h('div', { className: 'admin-detail__head' },
        detail.role === 'ADMIN' ? h('span', { className: 'admin-tag' }, '管理员') : h('span', { className: 'admin-status' }, '普通用户'),
        detail.enabled ? h('span', { className: 'admin-status admin-status--2' }, '已启用') : h('span', { className: 'admin-user-disabled' }, '已禁用'),
        isSelf ? h('span', { className: 'admin-muted' }, '（你自己）') : null
      ),
      h('h2', { className: 'admin-user__email' }, detail.email),
      h('dl', { className: 'admin-detail__meta' },
        h('dt', null, '昵称'), h('dd', null, detail.nickname || '—'),
        h('dt', null, '用户 ID'), h('dd', { className: 'admin-mono' }, detail.publicId),
        h('dt', null, '注册时间'), h('dd', null, fmtLocalDateTime(detail.createdAt)),
        h('dt', null, '最近上线时间'), h('dd', null, fmtLocalDateTime(detail.lastOnlineAt)),
        h('dt', null, '最后修改'), h('dd', null, fmtLocalDateTime(detail.updatedAt))
      ),
      h('div', { className: 'admin-user__actions' },
        detail.enabled
          ? h('button', {
            type: 'button',
            className: 'admin-btn',
            disabled: busy || isSelf,
            title: isSelf ? '不能禁用自己' : undefined,
            onClick: () => void changeUser(
              { enabled: false },
              `确定要禁用 ${detail.email} 吗？\n\n该账号会立即无法使用，所有登录失效，已连接的设备会断开。重新启用后也需要重新登录。`,
              '已禁用',
              true
            )
          }, '禁用账号')
          : h('button', {
            type: 'button',
            className: 'admin-btn',
            disabled: busy,
            onClick: () => void changeUser({ enabled: true }, `确定要重新启用 ${detail.email} 吗？`, '已启用', false)
          }, '启用账号'),
        detail.role === 'ADMIN'
          ? h('button', {
            type: 'button',
            className: 'admin-btn',
            disabled: busy || isSelf,
            title: isSelf ? '不能取消自己的管理员身份' : undefined,
            onClick: () => void changeUser({ role: 'USER' }, `确定要取消 ${detail.email} 的管理员身份吗？`, '已取消管理员', true)
          }, '取消管理员')
          : h('button', {
            type: 'button',
            className: 'admin-btn',
            disabled: busy || !detail.enabled,
            onClick: () => void changeUser(
              { role: 'ADMIN' },
              `确定要把 ${detail.email} 设为管理员吗？\n\n管理员可以处理反馈、发布更新说明、管理所有用户。`,
              '已设为管理员',
              false
            )
          }, '设为管理员'),
        h('button', {
          type: 'button',
          className: 'admin-btn admin-btn--danger-outline',
          disabled: busy,
          onClick: () => void revokeSessions(isSelf)
        }, '强制退出所有设备')
      ),
      actionError ? h('p', { className: 'admin-error', role: 'alert' }, actionError) : null,
      notice ? h('p', { className: 'admin-saved', role: 'status' }, notice) : null,

      h('h3', { className: 'admin-user__section' }, `设备（${devices.length}）`),
      devices.length
        ? h('table', { className: 'admin-mini-table' },
          h('thead', null, h('tr', null, h('th', null, '名称'), h('th', null, '状态'), h('th', null, '最后连接'))),
          h('tbody', null, devices.map(device =>
            h('tr', null,
              h('td', { title: device.deviceId }, device.deviceName, !device.enabled ? h('span', { className: 'admin-muted' }, '（已停用）') : null),
              h('td', null, onlineDeviceIds.has(device.deviceId)
                ? h('span', { className: 'admin-status admin-status--2' }, '在线')
                : h('span', { className: 'admin-status' }, '离线')),
              h('td', null, fmtLocalDateTime(device.lastConnectedAt))
            )
          ))
        )
        : h('p', { className: 'admin-muted' }, '没有设备'),

      h('h3', { className: 'admin-user__section' },
        `最近的反馈（共 ${detail.feedbackCount} 条）`,
        detail.feedbackCount
          ? h('button', {
            type: 'button',
            className: 'admin-btn admin-btn--small',
            onClick: () => Admin.jump({ section: 'feedback', status: null, q: detail.email })
          }, '在反馈管理中查看')
          : null
      ),
      recentFeedback.length
        ? h('ul', { className: 'admin-user__feedback' }, recentFeedback.map(item =>
          h('li', null,
            h('span', { className: 'admin-row__meta' },
              h('span', { className: 'admin-tag' }, FEEDBACK_CATEGORY_LABELS[item.category] || item.category),
              h('span', { className: `admin-status admin-status--${item.status}` }, FEEDBACK_STATUS_LABELS[item.status] || '未知'),
              h('time', null, fmtLocalDateTime(item.createdAt))
            ),
            h('span', { className: 'admin-row__content' }, item.content)
          )
        ))
        : h('p', { className: 'admin-muted' }, '没有反馈'),

      h('h3', { className: 'admin-user__section' }, '操作记录'),
      auditEntries.length
        ? h('ul', { className: 'admin-user__audit' }, auditEntries.map(entry =>
          h('li', null,
            h('time', null, fmtLocalDateTime(entry.createdAt)),
            h('span', null, entry.actorEmail || '未知管理员'),
            h('strong', null, auditText(entry.action, entry.detail))
          )
        ))
        : h('p', { className: 'admin-muted' }, '没有操作记录')
    );
  }

  function applyUserUpdate(user) {
    page = Object.assign({}, page, {
      items: page.items.map(item => item.publicId === user.publicId ? Object.assign({}, item, user) : item)
    });
    if (detail && detail.publicId === user.publicId) {
      detail = Object.assign({}, detail, user);
    }
  }

  async function changeUser(patch, confirmMsg, doneMsg, isDanger) {
    if (!detail || busy) return;
    if (!await confirmAction(confirmMsg, '确认更改', { danger: isDanger })) return;
    busy = true;
    actionError = '';
    notice = '';
    renderList();
    renderDetail();

    const targetId = detail.publicId;
    const res = await Admin.apiFetch(`/api/v1/admin/users/${targetId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch)
    });
    busy = false;
    if (!res.ok || !res.body) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) {
        showBlocked(res.message);
        return;
      }
      actionError = res.message || '操作失败，请重试。';
      renderList();
      renderDetail();
      return;
    }
    applyUserUpdate(res.body);
    notice = doneMsg;
    renderList();
    renderDetail();
    void loadDetail(targetId);
  }

  async function revokeSessions(isSelf) {
    if (!detail || busy) return;
    const msg = isSelf
      ? '确定要让你自己的所有登录失效吗？\n\n包括当前浏览器会话，管理后台会立即退出登录，需要重新登录。'
      : `确定要让 ${detail.email} 的所有登录失效吗？\n\n该账号在所有电脑上都需要重新登录，已连接的设备会立即断开。`;
    if (!await confirmAction(msg, '让所有登录失效', { danger: true })) return;

    busy = true;
    actionError = '';
    notice = '';
    renderList();
    renderDetail();

    const targetId = detail.publicId;
    const res = await Admin.apiFetch(`/api/v1/admin/users/${targetId}/revoke-sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    busy = false;
    if (!res.ok || !res.body) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) {
        showBlocked(res.message);
        return;
      }
      actionError = res.message || '操作失败，请重试。';
      renderList();
      renderDetail();
      return;
    }
    if (res.body.self) {
      Admin.clearAuth('你已让自己所有登录失效，请重新登录。');
      return;
    }
    if (res.body.user) applyUserUpdate(res.body.user);
    const disconnected = Number(res.body.disconnectedConnections) || 0;
    notice = `已让所有登录失效${disconnected ? `，断开了 ${disconnected} 个连接` : ''}`;
    renderList();
    renderDetail();
    void loadDetail(targetId);
  }

  async function load() {
    const rev = ++listSeq;
    loading = true;
    listError = '';
    refreshBtn.setLoading(true);
    renderList();

    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
    if (query) params.set('q', query);
    if (roleFilter) params.set('role', roleFilter);
    if (typeof enabledFilter === 'boolean') params.set('enabled', enabledFilter ? '1' : '0');

    const res = await Admin.apiFetch(`/api/v1/admin/users?${params.toString()}`);
    if (rev !== listSeq) return;
    loading = false;
    refreshBtn.setLoading(false);

    if (!res.ok || !res.body) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) {
        showBlocked(res.message);
        return;
      }
      listError = res.message || '读取用户列表失败，请重试。';
      renderList();
      return;
    }

    blockedWrap.hidden = true;
    pageSection.hidden = false;
    const items = Array.isArray(res.body.items) ? res.body.items : [];
    page = {
      items,
      total: Number.isInteger(res.body.total) ? res.body.total : 0,
      offset: Number.isInteger(res.body.offset) ? res.body.offset : 0
    };
    if (selectedId && !items.some(item => item.publicId === selectedId)) {
      selectedId = null;
      detail = null;
    }
    renderList();
    renderDetail();
  }

  async function loadDetail(publicId) {
    const rev = ++detailSeq;
    detailLoading = true;
    actionError = '';
    renderDetail();

    const res = await Admin.apiFetch(`/api/v1/admin/users/${publicId}`);
    if (rev !== detailSeq) return;
    detailLoading = false;

    if (!res.ok || !res.body || !res.body.user) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) {
        showBlocked(res.message);
        return;
      }
      actionError = res.message || '读取用户详情失败，请重试。';
      detail = null;
      renderDetail();
      return;
    }
    detail = res.body.user;
    onlineDeviceIds = new Set(Array.isArray(res.body.onlineDeviceIds) ? res.body.onlineDeviceIds : []);
    renderDetail();
  }

  function mount(root) {
    refreshBtn = makeRefreshButton(() => {
      void load();
      if (selectedId) void loadDetail(selectedId);
    });
    tabsEl = h('div', { className: 'admin-tabs', role: 'tablist', 'aria-label': '按状态筛选' });
    roleSelect = h('select', {
      'aria-label': '按角色筛选',
      onChange: event => {
        roleFilter = event.target.value;
        offset = 0;
        void load();
      }
    },
      h('option', { value: '' }, '全部角色'),
      h('option', { value: 'ADMIN' }, '管理员'),
      h('option', { value: 'USER' }, '普通用户')
    );
    searchInput = h('input', {
      type: 'search',
      'aria-label': '搜索用户',
      placeholder: '搜索邮箱或昵称',
      maxLength: String(ADMIN_QUERY_MAX_CHARS),
      onInput: () => {
        if (searchTimer !== null) window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(() => {
          const next = searchInput.value.trim();
          if (next !== query) {
            query = next;
            offset = 0;
            void load();
          }
        }, 350);
      }
    });
    listPane = h('div', { className: 'admin-feedback__list' });
    detailPane = h('article', { className: 'admin-feedback__detail', 'aria-label': '用户详情' });
    blockedWrap = h('div', { style: { flex: '1', display: 'flex' }, hidden: true });

    pageSection = h('section', { className: 'admin-page admin-users' },
      h('header', { className: 'admin-page__header' },
        h('div', null, h('h1', null, '用户'), h('p', { className: 'admin-muted' }, '查看账号，启用或禁用、设置管理员，或让某个账号的所有登录失效。')),
        refreshBtn
      ),
      h('div', { className: 'admin-toolbar' },
        tabsEl,
        h('div', { className: 'admin-filters' }, roleSelect, searchInput)
      ),
      h('div', { className: 'admin-feedback__body' }, listPane, detailPane)
    );

    root.replaceChildren(pageSection, blockedWrap);
    renderTabs();
    renderList();
    renderDetail();
  }

  Admin.registerSection('users', {
    mount,
    onShow() {
      if (!mountedOnce) {
        mountedOnce = true;
        void load();
      }
    },
    onPreset(preset) {
      if (preset.enabled !== undefined) enabledFilter = preset.enabled;
      if (preset.q !== undefined) {
        query = preset.q;
        if (searchInput) searchInput.value = preset.q;
      }
      roleFilter = '';
      if (roleSelect) roleSelect.value = '';
      offset = 0;
      mountedOnce = true;
      renderTabs();
      void load();
    },
    onReset() {
      listSeq++;
      detailSeq++;
      if (searchTimer !== null) {
        window.clearTimeout(searchTimer);
        searchTimer = null;
      }
      mountedOnce = false;
      query = '';
      roleFilter = '';
      enabledFilter = null;
      offset = 0;
      selectedId = null;
      detail = null;
      onlineDeviceIds = new Set();
      busy = false;
      listError = '';
      actionError = '';
      notice = '';
      page = { items: [], total: 0, offset: 0 };
      if (searchInput) searchInput.value = '';
      if (roleSelect) roleSelect.value = '';
      if (blockedWrap) blockedWrap.hidden = true;
      if (pageSection) pageSection.hidden = false;
      renderTabs();
      renderList();
      renderDetail();
    }
  });
})();

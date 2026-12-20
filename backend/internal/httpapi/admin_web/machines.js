(() => {
  const { h, setChildren, addChildren, makeRefreshButton, makeBlockedView, fmtLocalDateTime, formatNum, ONLINE_MACHINE_DEVICE_QUERY_PATTERN } = Admin;

  const PAGE_SIZE = 50;

  let pageSection = null;
  let blockedWrap = null;
  let refreshBtn = null;
  let totalEl = null;
  let searchInput = null;
  let invalidEl = null;
  let errorWrap = null;
  let listPane = null;
  let detailPane = null;
  let pagerWrap = null;

  let requestSeq = 0;
  let searchTimer = null;
  let query = '';
  let offset = 0;
  let items = [];
  let total = 0;
  let selectedId = null;
  let loading = false;
  let listError = '';
  let mountedOnce = false;

  function showBlocked(message) {
    blockedWrap.replaceChildren(makeBlockedView('无法读取机器', message, '', () => {
      blockedWrap.hidden = true;
      pageSection.hidden = false;
      void load();
    }));
    pageSection.hidden = true;
    blockedWrap.hidden = false;
  }

  function render() {
    totalEl.textContent = `共 ${formatNum(total)} 台`;
    setChildren(errorWrap,
      listError
        ? h('div', { className: 'admin-error', role: 'alert' },
          listError,
          h('button', { type: 'button', className: 'admin-btn admin-btn--small', onClick: () => void load() }, '重试')
        )
        : null
    );

    const selected = items.find(item => item.machineId === selectedId) || items[0] || null;
    listPane.replaceChildren();
    if (!items.length && !listError) {
      listPane.appendChild(h('p', { className: 'admin-empty', role: 'status' }, loading ? '正在加载…' : '没有机器记录'));
    } else {
      listPane.appendChild(h('ul', null, items.map(item =>
        h('li', null,
          h('button', {
            type: 'button',
            className: item === selected ? 'is-selected' : '',
            'aria-current': item === selected ? 'true' : undefined,
            onClick: () => {
              selectedId = item.machineId;
              render();
            }
          },
            h('span', { className: 'admin-mono' }, item.machineId),
            h('span', { className: 'admin-row__meta' },
              `已读 ${item.readCount} 版`,
              h('time', null, fmtLocalDateTime(item.lastReadAt))
            )
          )
        )
      )));
    }

    detailPane.replaceChildren();
    detailPane.classList.toggle('is-empty-state', !selected);
    if (selected) {
      addChildren(detailPane,
        h('h2', null, '机器详情'),
        h('p', { className: 'admin-mono' }, selected.machineId),
        h('dl', { className: 'admin-detail__meta' },
          h('dt', null, '首次阅读'), h('dd', null, fmtLocalDateTime(selected.firstReadAt)),
          h('dt', null, '最近阅读'), h('dd', null, fmtLocalDateTime(selected.lastReadAt)),
          h('dt', null, '已读版本'), h('dd', null, `${formatNum(selected.readCount)} 版`),
          h('dt', null, '反馈'), h('dd', null, `${formatNum(selected.feedbackCount)} 条`)
        ),
        h('p', { className: 'admin-muted' }, '仅统计打开过更新说明的客户端，机器 ID 不关联用户账号。')
      );
    }

    const to = offset + items.length;
    setChildren(pagerWrap,
      total > PAGE_SIZE
        ? h('div', { className: 'admin-pager admin-pager--flat' },
          h('span', null, `第 ${total ? offset + 1 : 0}–${to} 条，共 ${total} 条`),
          h('button', {
            type: 'button',
            className: 'admin-btn admin-btn--small',
            disabled: loading || offset === 0,
            onClick: () => { offset = Math.max(0, offset - PAGE_SIZE); void load(); }
          }, '上一页'),
          h('button', {
            type: 'button',
            className: 'admin-btn admin-btn--small',
            disabled: loading || to >= total,
            onClick: () => { offset = offset + PAGE_SIZE; void load(); }
          }, '下一页')
        )
        : null
    );
  }

  async function load() {
    const rev = ++requestSeq;
    loading = true;
    listError = '';
    refreshBtn.setLoading(true);
    bodyWrap.setAttribute('aria-busy', 'true');
    render();

    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
    if (query) params.set('q', query);

    const res = await Admin.apiFetch(`/api/v1/admin/machines?${params.toString()}`);
    if (rev !== requestSeq) return;
    loading = false;
    refreshBtn.setLoading(false);
    bodyWrap.setAttribute('aria-busy', 'false');

    if (!res.ok || !res.body) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) {
        showBlocked(res.message);
        return;
      }
      listError = res.message || '读取机器列表失败，请重试。';
      render();
      return;
    }

    blockedWrap.hidden = true;
    pageSection.hidden = false;
    items = Array.isArray(res.body.items) ? res.body.items : [];
    total = Number.isInteger(res.body.total) ? res.body.total : 0;
    render();
  }

  let bodyWrap = null;

  function mount(root) {
    refreshBtn = makeRefreshButton(() => void load());
    totalEl = h('span', { className: 'admin-muted' }, '共 0 台');
    invalidEl = h('p', { className: 'admin-error', role: 'alert', hidden: true }, '机器 ID 只包含十六进制字符和连字符。');
    searchInput = h('input', {
      type: 'search',
      'aria-label': '搜索机器 ID',
      placeholder: '搜索机器 ID',
      maxLength: '36',
      onInput: () => {
        const raw = searchInput.value.trim();
        const invalid = !ONLINE_MACHINE_DEVICE_QUERY_PATTERN.test(raw);
        invalidEl.hidden = !invalid;
        if (invalid) searchInput.setAttribute('aria-invalid', 'true');
        else searchInput.removeAttribute('aria-invalid');
        if (searchTimer !== null) window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(() => {
          const next = searchInput.value.trim().toLowerCase();
          if (ONLINE_MACHINE_DEVICE_QUERY_PATTERN.test(next) && next !== query) {
            query = next;
            offset = 0;
            void load();
          }
        }, 350);
      }
    });
    errorWrap = h('div');
    listPane = h('div', { className: 'admin-feedback__list' });
    detailPane = h('article', { className: 'admin-feedback__detail', 'aria-label': '机器详情' });
    bodyWrap = h('div', { className: 'admin-feedback__body admin-machines__body' }, listPane, detailPane);
    pagerWrap = h('div');
    blockedWrap = h('div', { style: { flex: '1', display: 'flex' }, hidden: true });

    pageSection = h('section', { className: 'admin-page admin-machines' },
      h('header', { className: 'admin-page__header' },
        h('div', null, h('h1', null, '机器'), h('p', { className: 'admin-muted' }, '来自更新说明的已读记录：只包含打开过“版本更新说明”的客户端，机器 ID 是客户端本地生成的随机标识，不关联账号。')),
        refreshBtn
      ),
      h('div', { className: 'admin-toolbar' },
        totalEl,
        h('div', { className: 'admin-filters' }, searchInput)
      ),
      invalidEl,
      errorWrap,
      bodyWrap,
      pagerWrap
    );

    root.replaceChildren(pageSection, blockedWrap);
    render();
  }

  Admin.registerSection('machines', {
    mount,
    onShow() {
      if (!mountedOnce) {
        mountedOnce = true;
        void load();
      }
    },
    onReset() {
      requestSeq++;
      if (searchTimer !== null) {
        window.clearTimeout(searchTimer);
        searchTimer = null;
      }
      mountedOnce = false;
      query = '';
      offset = 0;
      items = [];
      total = 0;
      selectedId = null;
      listError = '';
      if (searchInput) {
        searchInput.value = '';
        searchInput.removeAttribute('aria-invalid');
      }
      if (invalidEl) invalidEl.hidden = true;
      if (blockedWrap) blockedWrap.hidden = true;
      if (pageSection) pageSection.hidden = false;
      render();
    }
  });
})();

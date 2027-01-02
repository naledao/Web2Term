(() => {
  const {
    h, setChildren, addChildren, makeRefreshButton, makeBlockedView, fmtLocalDateTime, codePointLen, confirmAction,
    FEEDBACK_CATEGORIES, FEEDBACK_CATEGORY_LABELS, FEEDBACK_STATUSES, FEEDBACK_STATUS_LABELS,
    ADMIN_NOTE_MAX_CHARS, ADMIN_QUERY_MAX_CHARS
  } = Admin;

  const PAGE_SIZE = 20;

  let pageSection = null;
  let blockedWrap = null;
  let refreshBtn = null;
  let tabsEl = null;
  let categorySelect = null;
  let searchInput = null;
  let listPane = null;
  let detailPane = null;

  let listSeq = 0;
  let searchTimer = null;
  let statusFilter = 0;
  let categoryFilter = '';
  let query = '';
  let offset = 0;
  let page = { items: [], total: 0, offset: 0, statusCounts: { 0: 0, 1: 0, 2: 0, 3: 0 } };
  let loading = false;
  let listError = '';
  let listNotice = '';
  let selectedId = null;
  let statusDraft = 0;
  let noteDraft = '';
  let saving = false;
  let saveError = '';
  let saveNotice = '';
  let mountedOnce = false;

  const selectedItem = () => page.items.find(item => String(item.id) === String(selectedId)) || null;
  const isDirty = () => {
    const sel = selectedItem();
    return sel !== null && (statusDraft !== sel.status || noteDraft.trim() !== (sel.adminNote || ''));
  };

  const confirmDiscard = async () => !isDirty() || confirmAction('当前反馈有未保存的修改，确定要放弃吗？', '放弃修改');

  function showBlocked(title, message, hint) {
    blockedWrap.replaceChildren(makeBlockedView(title, message, hint, () => {
      blockedWrap.hidden = true;
      pageSection.hidden = false;
      void load();
    }));
    pageSection.hidden = true;
    blockedWrap.hidden = false;
  }

  function renderTabs() {
    const allCount = FEEDBACK_STATUSES.reduce((sum, val) => sum + (page.statusCounts[val] || 0), 0);
    setChildren(tabsEl,
      h('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(statusFilter === null),
        className: statusFilter === null ? 'is-selected' : '',
        onClick: () => void changeFilter(() => { statusFilter = null; })
      }, '全部', h('span', null, String(allCount))),
      FEEDBACK_STATUSES.map(value => h('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(statusFilter === value),
        className: statusFilter === value ? 'is-selected' : '',
        onClick: () => void changeFilter(() => { statusFilter = value; })
      }, FEEDBACK_STATUS_LABELS[value], h('span', null, String(page.statusCounts[value] || 0))))
    );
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
    if (listNotice) {
      listPane.appendChild(h('p', { className: 'admin-notice', role: 'status' }, listNotice));
    }
    if (!page.items.length && !listError) {
      listPane.appendChild(h('p', { className: 'admin-empty', role: 'status' }, loading ? '正在加载…' : '没有符合条件的反馈'));
    }

    const ul = h('ul', null, page.items.map(item => {
      const idStr = String(item.id);
      const selected = idStr === String(selectedId);
      return h('li', null,
        h('button', {
          type: 'button',
          disabled: saving,
          className: selected ? 'is-selected' : '',
          'aria-current': selected ? 'true' : undefined,
          onClick: async () => {
            if (idStr !== String(selectedId) && await confirmDiscard()) {
              selectItem(idStr);
            }
          }
        },
          h('span', { className: 'admin-row__meta' },
            h('span', { className: 'admin-tag' }, FEEDBACK_CATEGORY_LABELS[item.category] || item.category),
            h('span', { className: `admin-status admin-status--${item.status}` }, FEEDBACK_STATUS_LABELS[item.status] || '未知'),
            item.attachments?.length ? h('span', { className: 'admin-row__noted' }, `${item.attachments.length} 个附件`) : null,
            item.adminNote ? h('span', { className: 'admin-row__noted', title: '有内部备注' }, '备注') : null,
            h('time', { dateTime: new Date(item.createdAt).toISOString() }, fmtLocalDateTime(item.createdAt))
          ),
          h('span', { className: 'admin-row__content' }, item.content),
          h('span', { className: 'admin-row__user' }, item.user ? item.user.email : item.email)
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
          onClick: async () => {
            if (await confirmDiscard()) {
              selectedId = null;
              offset = Math.max(0, page.offset - PAGE_SIZE);
              void load();
            }
          }
        }, '上一页'),
        h('button', {
          type: 'button',
          className: 'admin-btn admin-btn--small',
          disabled: loading || to >= page.total,
          onClick: async () => {
            if (await confirmDiscard()) {
              selectedId = null;
              offset = page.offset + PAGE_SIZE;
              void load();
            }
          }
        }, '下一页')
      ));
    } else if (page.total) {
      listPane.appendChild(h('div', { className: 'admin-pager' }, h('span', null, `共 ${page.total} 条`)));
    }
  }

  function attachmentLinks(files) {
    if (!Array.isArray(files) || !files.length) return null;
    return h('div', { className: 'admin-feedback__attachments' }, files.map(file => {
      try {
        const url = new URL(file.url);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
        const size = file.size < 1024 ? `${file.size} B` : file.size < 1048576
          ? `${(file.size / 1024).toFixed(1)} KB` : `${(file.size / 1048576).toFixed(1)} MB`;
        return h('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer' }, `${file.name}（${size}）`);
      } catch { return null; }
    }));
  }

  function renderDetail() {
    const sel = selectedItem();
    detailPane.replaceChildren();
    detailPane.classList.toggle('is-empty-state', !sel);
    if (!sel) {
      detailPane.appendChild(h('p', { className: 'admin-empty' }, '在左侧选择一条反馈查看详情'));
      return;
    }

    const noteCounter = h('small');
    const noteTextarea = h('textarea', {
      rows: 5,
      disabled: saving,
      value: noteDraft,
      placeholder: '例如：已在 0.1.243 修复；需要更多复现信息……',
      onInput: event => {
        noteDraft = event.target.value;
        saveNotice = '';
        updateEditorControls();
      },
      onKeydown: event => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          void save();
        }
      }
    });
    noteTextarea.value = noteDraft;

    const savedSpan = h('span', { className: 'admin-saved', role: 'status', hidden: !saveNotice }, saveNotice);
    const revertBtn = h('button', {
      type: 'button',
      className: 'admin-btn',
      onClick: () => {
        statusDraft = sel.status;
        noteDraft = sel.adminNote || '';
        saveError = '';
        saveNotice = '';
        renderDetail();
      }
    }, '撤销修改');
    const saveBtn = h('button', {
      type: 'submit',
      className: 'admin-btn admin-btn--primary',
      title: 'Ctrl + Enter 保存'
    }, saving ? '保存中…' : '保存');

    const statusLabels = [];
    const fieldset = h('fieldset', { disabled: saving },
      h('legend', null, '处理状态'),
      h('div', { className: 'admin-segment' },
        FEEDBACK_STATUSES.map(value => {
          const input = h('input', {
            type: 'radio',
            name: 'admin-feedback-status',
            value: String(value),
            checked: statusDraft === value,
            onChange: () => {
              statusDraft = value;
              saveNotice = '';
              updateEditorControls();
            }
          });
          const label = h('label', { className: statusDraft === value ? 'is-selected' : '' }, input, FEEDBACK_STATUS_LABELS[value]);
          statusLabels.push({ value, label, input });
          return label;
        })
      )
    );

    const updateEditorControls = () => {
      const len = codePointLen(noteDraft.trim());
      const over = len > ADMIN_NOTE_MAX_CHARS;
      const dirty = isDirty();
      noteCounter.textContent = `${len} / ${ADMIN_NOTE_MAX_CHARS}`;
      noteCounter.className = over ? 'is-over' : '';
      if (over) noteTextarea.setAttribute('aria-invalid', 'true');
      else noteTextarea.removeAttribute('aria-invalid');
      revertBtn.disabled = !dirty || saving;
      saveBtn.disabled = !dirty || saving || over;
      savedSpan.hidden = !saveNotice;
      savedSpan.textContent = saveNotice;
      statusLabels.forEach(entry => {
        entry.label.classList.toggle('is-selected', statusDraft === entry.value);
        entry.input.checked = statusDraft === entry.value;
      });
    };
    updateEditorControls();

    const submitter = sel.user
      ? `${sel.user.email}${sel.user.nickname && sel.user.nickname !== sel.user.email ? `（${sel.user.nickname}）` : ''}`
      : sel.email;

    addChildren(detailPane,
      h('div', { className: 'admin-detail__head' },
        h('span', { className: 'admin-tag' }, FEEDBACK_CATEGORY_LABELS[sel.category] || sel.category),
        h('span', { className: 'admin-muted' }, `#${sel.id}`),
        h('time', { className: 'admin-muted', dateTime: new Date(sel.createdAt).toISOString() }, fmtLocalDateTime(sel.createdAt))
      ),
      h('p', { className: 'admin-detail__content' }, sel.content),
      attachmentLinks(sel.attachments),
      h('dl', { className: 'admin-detail__meta' },
        h('dt', null, '提交账号'), h('dd', null, submitter),
        h('dt', null, '联系邮箱'), h('dd', null, sel.email),
        h('dt', null, '客户端版本'), h('dd', null, sel.appVersion ? `v${String(sel.appVersion).replace(/^v/, '')}` : '—'),
        h('dt', null, '系统'), h('dd', null, sel.platform || '—'),
        h('dt', null, '本机标识'), h('dd', { className: 'admin-mono' }, sel.machineId || '—'),
        h('dt', null, '最后更新'), h('dd', null, fmtLocalDateTime(sel.updatedAt))
      ),
      h('form', {
        className: 'admin-detail__editor',
        onSubmit: event => {
          event.preventDefault();
          void save();
        }
      },
        fieldset,
        h('label', { className: 'admin-detail__note' },
          h('span', null, '内部备注', h('small', null, '（用户看不到）')),
          noteTextarea,
          noteCounter
        ),
        saveError ? h('p', { className: 'admin-error', role: 'alert' }, saveError) : null,
        h('div', { className: 'admin-detail__actions' }, savedSpan, revertBtn, saveBtn)
      )
    );
  }

  function selectItem(id) {
    selectedId = id;
    const sel = selectedItem();
    statusDraft = sel ? sel.status : 0;
    noteDraft = sel ? (sel.adminNote || '') : '';
    saveError = '';
    saveNotice = '';
    renderList();
    renderDetail();
  }

  async function changeFilter(apply) {
    if (!await confirmDiscard()) return;
    apply();
    offset = 0;
    selectedId = null;
    listNotice = '';
    saveError = '';
    saveNotice = '';
    renderTabs();
    renderDetail();
    void load();
  }

  async function load() {
    const rev = ++listSeq;
    loading = true;
    listError = '';
    refreshBtn.setLoading(true);
    renderList();

    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
    if (statusFilter !== null) params.set('status', String(statusFilter));
    if (categoryFilter) params.set('category', categoryFilter);
    if (query) params.set('q', query);

    const res = await Admin.apiFetch(`/api/v1/admin/feedback?${params.toString()}`);
    if (rev !== listSeq) return;
    loading = false;
    refreshBtn.setLoading(false);

    if (!res.ok || !res.body) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) {
        showBlocked('没有管理员权限', res.message, '请确认当前登录的账号已被设置为管理员（user_account.role = ADMIN）。');
        return;
      }
      listError = res.message || '读取反馈列表失败，请重试。';
      renderList();
      return;
    }

    blockedWrap.hidden = true;
    pageSection.hidden = false;
    const counts = { 0: 0, 1: 0, 2: 0, 3: 0 };
    if (res.body.statusCounts && typeof res.body.statusCounts === 'object') {
      for (const s of FEEDBACK_STATUSES) {
        const val = res.body.statusCounts[String(s)];
        counts[s] = Number.isInteger(val) && val >= 0 ? val : 0;
      }
    }
    page = {
      items: Array.isArray(res.body.items) ? res.body.items : [],
      total: Number.isInteger(res.body.total) ? res.body.total : 0,
      offset: Number.isInteger(res.body.offset) ? res.body.offset : 0,
      statusCounts: counts
    };
    const sel = selectedItem();
    if (sel) {
      statusDraft = sel.status;
      noteDraft = sel.adminNote || '';
    }
    renderTabs();
    renderList();
    renderDetail();
  }

  async function save() {
    const sel = selectedItem();
    if (!sel || !isDirty() || saving) return;
    if (codePointLen(noteDraft.trim()) > ADMIN_NOTE_MAX_CHARS) return;

    saving = true;
    saveError = '';
    saveNotice = '';
    renderList();
    renderDetail();

    const patch = {};
    if (statusDraft !== sel.status) patch.status = statusDraft;
    if (noteDraft.trim() !== (sel.adminNote || '')) patch.adminNote = noteDraft.replace(/\r\n?/g, '\n').trim();

    const res = await Admin.apiFetch(`/api/v1/admin/feedback/${sel.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch)
    });
    saving = false;
    if (!res.ok || !res.body) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) {
        showBlocked('没有管理员权限', res.message, '');
        return;
      }
      saveError = res.message || '保存失败，请重试。';
      renderList();
      renderDetail();
      return;
    }

    const updated = res.body;
    const nextCounts = Object.assign({}, page.statusCounts);
    if (updated.status !== sel.status) {
      nextCounts[sel.status] = Math.max(0, (nextCounts[sel.status] || 0) - 1);
      nextCounts[updated.status] = (nextCounts[updated.status] || 0) + 1;
    }
    if (statusFilter !== null && updated.status !== statusFilter) {
      page = {
        ...page,
        statusCounts: nextCounts,
        total: Math.max(0, page.total - 1),
        items: page.items.filter(item => String(item.id) !== String(updated.id))
      };
      selectedId = null;
      listNotice = `#${updated.id} 已保存为“${FEEDBACK_STATUS_LABELS[updated.status] || '未知'}”，已移出当前列表`;
    } else {
      page = {
        ...page,
        statusCounts: nextCounts,
        items: page.items.map(item => String(item.id) === String(updated.id) ? updated : item)
      };
      statusDraft = updated.status;
      noteDraft = updated.adminNote || '';
      saveNotice = '已保存';
    }
    renderTabs();
    renderList();
    renderDetail();
  }

  function mount(root) {
    refreshBtn = makeRefreshButton(() => void load());
    tabsEl = h('div', { className: 'admin-tabs', role: 'tablist', 'aria-label': '按状态筛选' });
    categorySelect = h('select', {
      'aria-label': '按类型筛选',
      onChange: event => {
        const next = event.target.value;
        void changeFilter(() => { categoryFilter = next; }).then(() => {
          categorySelect.value = categoryFilter;
        });
      }
    },
      h('option', { value: '' }, '全部类型'),
      FEEDBACK_CATEGORIES.map(item => h('option', { value: item }, FEEDBACK_CATEGORY_LABELS[item]))
    );
    searchInput = h('input', {
      type: 'search',
      'aria-label': '搜索反馈',
      placeholder: '搜索内容或邮箱',
      maxLength: String(ADMIN_QUERY_MAX_CHARS),
      onInput: () => {
        if (searchTimer !== null) window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(() => {
          const next = searchInput.value.trim();
          if (next !== query) {
            query = next;
            offset = 0;
            selectedId = null;
            listNotice = '';
            renderDetail();
            void load();
          }
        }, 350);
      }
    });
    listPane = h('div', { className: 'admin-feedback__list' });
    detailPane = h('article', { className: 'admin-feedback__detail', 'aria-label': '反馈详情' });
    blockedWrap = h('div', { style: { flex: '1', display: 'flex' }, hidden: true });

    pageSection = h('section', { className: 'admin-page admin-feedback' },
      h('header', { className: 'admin-page__header' },
        h('div', null, h('h1', null, '反馈管理'), h('p', { className: 'admin-muted' }, '查看用户提交的反馈，更新处理状态并记录内部备注。备注仅管理员可见。')),
        refreshBtn
      ),
      h('div', { className: 'admin-toolbar' },
        tabsEl,
        h('div', { className: 'admin-filters' }, categorySelect, searchInput)
      ),
      h('div', { className: 'admin-feedback__body' }, listPane, detailPane)
    );

    root.replaceChildren(pageSection, blockedWrap);
    renderTabs();
    renderList();
    renderDetail();
  }

  Admin.registerSection('feedback', {
    mount,
    onShow() {
      if (!mountedOnce) {
        mountedOnce = true;
        void load();
      }
    },
    onPreset(preset) {
      if (saving) return;
      const applyPreset = () => {
        if (preset.status !== undefined) statusFilter = preset.status;
        const nextQ = preset.q !== undefined ? preset.q : '';
        query = nextQ;
        if (searchInput) searchInput.value = nextQ;
        categoryFilter = '';
        if (categorySelect) categorySelect.value = '';
        offset = 0;
        selectedId = null;
        listNotice = '';
        mountedOnce = true;
        renderTabs();
        renderDetail();
        void load();
      };
      if (!isDirty()) {
        applyPreset();
        return;
      }
      void confirmDiscard().then(accepted => {
        if (accepted) applyPreset();
      });
    },
    hasDirty: isDirty,
    onReset() {
      listSeq++;
      if (searchTimer !== null) {
        window.clearTimeout(searchTimer);
        searchTimer = null;
      }
      mountedOnce = false;
      statusFilter = 0;
      categoryFilter = '';
      query = '';
      offset = 0;
      selectedId = null;
      statusDraft = 0;
      noteDraft = '';
      saving = false;
      listError = '';
      listNotice = '';
      saveError = '';
      saveNotice = '';
      page = { items: [], total: 0, offset: 0, statusCounts: { 0: 0, 1: 0, 2: 0, 3: 0 } };
      if (searchInput) searchInput.value = '';
      if (categorySelect) categorySelect.value = '';
      if (blockedWrap) blockedWrap.hidden = true;
      if (pageSection) pageSection.hidden = false;
      renderTabs();
      renderList();
      renderDetail();
    }
  });
})();

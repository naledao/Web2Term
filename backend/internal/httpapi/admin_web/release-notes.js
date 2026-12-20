(() => {
  const {
    h, setChildren, makeIcon, makeRefreshButton, makeBlockedView, fmtLocalDateTime,
    toLocalDatetimeInput, fromLocalDatetimeInput, textBytes, formatNum,
    releaseNoteInputProblem, releaseNotesDocument, confirmAction,
    RELEASE_NOTE_PLATFORMS, RELEASE_NOTE_PLATFORM_LABELS, RELEASE_NOTE_STATUSES,
    RELEASE_NOTE_STATUS_LABELS, RELEASE_NOTE_TITLE_MAX_CHARS, RELEASE_NOTE_VERSION_MAX_CHARS,
    RELEASE_NOTE_HTML_MAX_BYTES
  } = Admin;

  const PAGE_SIZE = 20;
  const TEMPLATE = `<article>
  <h3>新增</h3>
  <ul>
    <li></li>
  </ul>
  <h3>修复</h3>
  <ul>
    <li></li>
  </ul>
  <h3>优化</h3>
  <ul>
    <li></li>
  </ul>
</article>
`;

  const isScheduled = note => note.status === 1 && note.publishedAt !== null && note.publishedAt > Date.now();
  const noteStatusLabel = note => isScheduled(note) ? '预约中' : (RELEASE_NOTE_STATUS_LABELS[note.status] || '未知');
  const noteStatusClass = note => isScheduled(note) ? 'is-scheduled' : `is-${note.status}`;
  const draftOf = note => ({
    platform: note.platform || 'all',
    version: note.version || '',
    title: note.title || '',
    status: note.status,
    publishedAt: toLocalDatetimeInput(note.publishedAt),
    contentHtml: note.contentHtml || ''
  });
  const sameDraft = (a, b) =>
    a.platform === b.platform &&
    a.version.trim() === b.version.trim() &&
    a.title.trim() === b.title.trim() &&
    a.status === b.status &&
    a.publishedAt === b.publishedAt &&
    a.contentHtml === b.contentHtml;

  let pageSection = null;
  let blockedWrap = null;
  let refreshBtn = null;
  let newBtn = null;
  let tabsEl = null;
  let platformSelect = null;
  let listPane = null;
  let editorPane = null;
  let previewIframe = null;
  let previewTimer = null;

  let listSeq = 0;
  let detailSeq = 0;
  let platformFilter = '';
  let statusFilter = null;
  let offset = 0;
  let page = { items: [], total: 0, offset: 0, machineCount: 0 };
  let loading = false;
  let listError = '';
  let listNotice = '';
  let editing = null; // null | { mode: 'new' } | { mode: 'edit', note }
  let baseline = null;
  let draft = null;
  let openingId = null;
  let detailLoading = false;
  let busy = null; // null | 'save' | 'delete' | 'quick'
  let formError = '';
  let versionError = '';
  let notice = '';
  let mountedOnce = false;

  const isDirty = () => draft !== null && baseline !== null && !sameDraft(draft, baseline);
  const confirmDiscard = async () => !isDirty() || confirmAction('当前更新说明有未保存的修改，确定要放弃吗？', '放弃修改');

  function showBlocked(title, message, hint) {
    blockedWrap.replaceChildren(makeBlockedView(title, message, hint, () => {
      blockedWrap.hidden = true;
      pageSection.hidden = false;
      void load();
    }));
    pageSection.hidden = true;
    blockedWrap.hidden = false;
  }

  function schedulePreviewUpdate(immediate) {
    if (previewTimer !== null) {
      window.clearTimeout(previewTimer);
      previewTimer = null;
    }
    const update = () => {
      if (!previewIframe || !draft) return;
      previewIframe.srcdoc = releaseNotesDocument(draft.contentHtml, Admin.state.theme);
    };
    if (immediate) update();
    else previewTimer = window.setTimeout(update, 250);
  }

  function renderTabs() {
    setChildren(tabsEl,
      h('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(statusFilter === null),
        className: statusFilter === null ? 'is-selected' : '',
        onClick: () => {
          statusFilter = null;
          offset = 0;
          listNotice = '';
          page = { items: [], total: 0, offset: 0, machineCount: 0 };
          renderTabs();
          void load();
        }
      }, '全部'),
      RELEASE_NOTE_STATUSES.map(value => h('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': String(statusFilter === value),
        className: statusFilter === value ? 'is-selected' : '',
        onClick: () => {
          statusFilter = value;
          offset = 0;
          listNotice = '';
          page = { items: [], total: 0, offset: 0, machineCount: 0 };
          renderTabs();
          void load();
        }
      }, RELEASE_NOTE_STATUS_LABELS[value]))
    );
  }

  function renderList() {
    const selectedId = editing && editing.mode === 'edit' ? String(editing.note.id) : openingId;
    const locked = busy !== null || detailLoading;
    listPane.setAttribute('aria-busy', String(loading));
    listPane.replaceChildren();
    newBtn.disabled = busy !== null;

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
      listPane.appendChild(h('p', { className: 'admin-empty', role: 'status' }, loading ? '正在加载…' : '没有更新说明'));
    }

    const ul = h('ul', null, page.items.map(note => {
      const idStr = String(note.id);
      const selected = idStr === String(selectedId);
      const platformKey = note.platform || 'all';
      return h('li', { className: 'admin-note-row' },
        h('button', {
          type: 'button',
          className: selected ? 'is-selected' : '',
          'aria-current': selected ? 'true' : undefined,
          disabled: busy !== null,
          onClick: () => void selectNote(idStr)
        },
          h('span', { className: 'admin-row__meta' },
            h('span', null, RELEASE_NOTE_PLATFORM_LABELS[platformKey] || platformKey),
            h('strong', { className: 'admin-note-row__version' }, `v${note.version}`),
            h('span', { className: `admin-note-status ${noteStatusClass(note)}` }, noteStatusLabel(note)),
            h('time', null, note.publishedAt !== null ? fmtLocalDateTime(note.publishedAt) : `创建于 ${fmtLocalDateTime(note.createdAt)}`)
          ),
          h('span', { className: 'admin-row__content' }, note.title),
          note.status === 1 && note.readCount !== undefined
            ? h('span', { className: 'admin-row__user' },
              `已读 ${formatNum(note.readCount)} 台${page.machineCount ? `（占全部机器 ${Math.round((note.readCount / page.machineCount) * 1000) / 10}%）` : ''}`)
            : null
        ),
        h('span', { className: 'admin-note-row__actions' },
          note.status !== 1
            ? h('button', { type: 'button', className: 'admin-btn admin-btn--small', disabled: locked, onClick: () => void quickStatus(note, 1) }, '发布')
            : h('button', { type: 'button', className: 'admin-btn admin-btn--small', disabled: locked, onClick: () => void quickStatus(note, 2) }, '下线')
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
      listPane.appendChild(h('div', { className: 'admin-pager' }, h('span', null, `共 ${page.total} 条`)));
    }
  }

  function renderEditor() {
    const locked = busy !== null || detailLoading;
    editorPane.setAttribute('aria-busy', String(detailLoading));
    editorPane.replaceChildren();
    previewIframe = null;

    if (!editing && !openingId) {
      editorPane.classList.add('is-empty-state');
      editorPane.appendChild(h('p', { className: 'admin-empty' }, '在左侧选择一条更新说明，或点击“新建”。'));
      return;
    }
    if (detailLoading || !draft || !editing) {
      editorPane.classList.add('is-empty-state');
      if (formError) {
        editorPane.appendChild(h('p', { className: 'admin-error', role: 'alert' },
          formError,
          openingId ? h('button', { type: 'button', className: 'admin-btn admin-btn--small', disabled: locked, onClick: () => void openNote(openingId) }, '重试') : null
        ));
      } else {
        editorPane.appendChild(h('p', { className: 'admin-empty' }, '正在读取…'));
      }
      return;
    }

    editorPane.classList.remove('is-empty-state');

    const versionErrEl = h('small', { className: 'admin-field__error', role: 'alert', hidden: !versionError }, versionError);
    const versionInput = h('input', {
      value: draft.version,
      disabled: locked,
      maxLength: String(RELEASE_NOTE_VERSION_MAX_CHARS + 1),
      spellcheck: 'false',
      placeholder: '0.1.243',
      'aria-invalid': versionError ? 'true' : undefined,
      onInput: event => {
        draft.version = event.target.value;
        versionError = '';
        notice = '';
        versionErrEl.hidden = true;
        versionInput.removeAttribute('aria-invalid');
        syncActions();
      }
    });

    const titleInput = h('input', {
      value: draft.title,
      disabled: locked,
      maxLength: String(RELEASE_NOTE_TITLE_MAX_CHARS),
      onInput: event => {
        draft.title = event.target.value;
        notice = '';
        syncActions();
      }
    });

    const publishedHint = h('small', { className: 'admin-muted' });
    const clearPubBtn = h('button', {
      type: 'button',
      className: 'admin-btn admin-btn--small',
      disabled: locked,
      hidden: !draft.publishedAt,
      onClick: () => {
        draft.publishedAt = '';
        publishedInput.value = '';
        notice = '';
        syncPublishedHint();
        syncActions();
      }
    }, '清空');
    const publishedInput = h('input', {
      type: 'datetime-local',
      value: draft.publishedAt,
      disabled: locked,
      onInput: event => {
        draft.publishedAt = event.target.value;
        notice = '';
        syncPublishedHint();
        syncActions();
      }
    });
    const syncPublishedHint = () => {
      clearPubBtn.hidden = !draft.publishedAt;
      if (draft.publishedAt) {
        const parsed = fromLocalDatetimeInput(draft.publishedAt);
        publishedHint.textContent = parsed !== null && parsed > Date.now()
          ? '将来的时间：发布后到点才会展示（预约）。'
          : '按此时间展示和排序。';
      } else {
        publishedHint.textContent = editing.mode === 'new'
          ? '留空：发布时使用当前时间。'
          : '留空：保留原发布时间；从未发布过则使用当前时间。';
      }
    };
    syncPublishedHint();

    const statusLabels = [];
    const statusFieldset = h('fieldset', { className: 'admin-field', disabled: locked },
      h('legend', null, '状态'),
      h('div', { className: 'admin-segment' },
        RELEASE_NOTE_STATUSES.map(val => {
          const input = h('input', {
            type: 'radio',
            name: 'admin-note-status',
            value: String(val),
            checked: draft.status === val,
            onChange: () => {
              draft.status = val;
              notice = '';
              statusLabels.forEach(item => {
                item.label.classList.toggle('is-selected', draft.status === item.val);
                item.input.checked = draft.status === item.val;
              });
              syncActions();
            }
          });
          const label = h('label', { className: draft.status === val ? 'is-selected' : '' }, input, RELEASE_NOTE_STATUS_LABELS[val]);
          statusLabels.push({ val, label, input });
          return label;
        })
      )
    );

    const bytesCounter = h('small');
    const syncBytes = () => {
      const bytes = textBytes(draft.contentHtml);
      bytesCounter.textContent = `${(bytes / 1024).toFixed(1)} KB / 1024 KB`;
      bytesCounter.className = bytes > RELEASE_NOTE_HTML_MAX_BYTES ? 'is-over' : '';
    };
    syncBytes();

    const htmlTextarea = h('textarea', {
      disabled: locked,
      spellcheck: 'false',
      wrap: 'off',
      onInput: event => {
        draft.contentHtml = event.target.value;
        notice = '';
        syncBytes();
        syncActions();
        schedulePreviewUpdate(false);
      },
      onKeydown: event => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          void save();
        } else if (event.key === 'Tab' && !event.shiftKey) {
          event.preventDefault();
          const target = event.currentTarget;
          const start = target.selectionStart;
          const end = target.selectionEnd;
          const nextVal = target.value.slice(0, start) + '  ' + target.value.slice(end);
          target.value = nextVal;
          draft.contentHtml = nextVal;
          notice = '';
          window.requestAnimationFrame(() => {
            target.selectionStart = target.selectionEnd = start + 2;
          });
          syncBytes();
          syncActions();
          schedulePreviewUpdate(false);
        }
      }
    });
    htmlTextarea.value = draft.contentHtml;

    previewIframe = h('iframe', {
      title: '更新说明预览',
      sandbox: '',
      referrerpolicy: 'no-referrer'
    });
    schedulePreviewUpdate(true);

    const noticeSpan = h('span', { className: 'admin-saved', role: 'status', hidden: !notice }, notice);
    const revertBtn = h('button', {
      type: 'button',
      className: 'admin-btn',
      onClick: () => {
        if (!baseline) return;
        draft = Object.assign({}, baseline);
        formError = '';
        versionError = '';
        notice = '';
        renderEditor();
      }
    }, '撤销修改');
    const saveBtn = h('button', {
      type: 'submit',
      className: 'admin-btn admin-btn--primary',
      title: 'Ctrl + Enter 保存'
    }, busy === 'save' ? '保存中…' : (editing.mode === 'new' ? '创建' : '保存'));

    const syncActions = () => {
      const dirty = isDirty();
      revertBtn.disabled = !dirty || busy !== null;
      saveBtn.disabled = busy !== null || (editing.mode === 'edit' && !dirty);
      noticeSpan.hidden = !notice;
      noticeSpan.textContent = notice;
    };
    syncActions();

    const platformSelectEdit = h('select', {
      disabled: locked,
      onChange: event => {
        draft.platform = event.target.value;
        versionError = '';
        notice = '';
        versionErrEl.hidden = true;
        versionInput.removeAttribute('aria-invalid');
        syncActions();
      }
    }, RELEASE_NOTE_PLATFORMS.map(val => h('option', { value: val, selected: draft.platform === val }, RELEASE_NOTE_PLATFORM_LABELS[val])));
    platformSelectEdit.value = draft.platform;

    const noteTitle = editing.mode === 'new'
      ? '新建更新说明'
      : `编辑 ${RELEASE_NOTE_PLATFORM_LABELS[editing.note.platform || 'all']} v${editing.note.version}`;

    editorPane.appendChild(h('form', {
      className: 'admin-notes__form',
      onSubmit: event => {
        event.preventDefault();
        void save();
      }
    },
      h('div', { className: 'admin-notes__title-row' },
        h('h2', null, noteTitle),
        editing.mode === 'edit'
          ? h('span', { className: 'admin-muted' }, `创建于 ${fmtLocalDateTime(editing.note.createdAt)} · 更新于 ${fmtLocalDateTime(editing.note.updatedAt)}`)
          : null
      ),
      h('div', { className: 'admin-notes__fields' },
        h('label', { className: 'admin-field' }, h('span', null, '发布平台'), platformSelectEdit),
        h('label', { className: 'admin-field' }, h('span', null, '版本号'), versionInput, versionErrEl),
        h('label', { className: 'admin-field admin-field--grow' }, h('span', null, '标题'), titleInput)
      ),
      h('div', { className: 'admin-notes__fields' },
        statusFieldset,
        h('label', { className: 'admin-field' },
          h('span', null, '发布时间'),
          h('span', { className: 'admin-field__inline' }, publishedInput, clearPubBtn),
          publishedHint
        )
      ),
      h('div', { className: 'admin-notes__split' },
        h('label', { className: 'admin-notes__source' },
          h('span', null, 'HTML 正文', bytesCounter),
          htmlTextarea
        ),
        h('div', { className: 'admin-notes__preview' },
          h('span', null, '预览', h('small', null, '与客户端展示一致；脚本、样式属性和外部图片会被移除')),
          previewIframe
        )
      ),
      formError ? h('p', { className: 'admin-error', role: 'alert' }, formError) : null,
      h('div', { className: 'admin-detail__actions' },
        noticeSpan,
        editing.mode === 'edit' ? h('button', {
          type: 'button',
          className: 'admin-btn admin-btn--danger',
          disabled: busy !== null,
          onClick: () => void remove()
        }, busy === 'delete' ? '删除中…' : '删除') : null,
        revertBtn,
        saveBtn
      )
    ));
  }

  async function load() {
    const rev = ++listSeq;
    loading = true;
    listError = '';
    refreshBtn.setLoading(true);
    renderList();

    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
    if (statusFilter !== null) params.set('status', String(statusFilter));
    if (platformFilter) params.set('platform', platformFilter);

    const res = await Admin.apiFetch(`/api/v1/admin/release-notes?${params.toString()}`);
    if (rev !== listSeq) return;
    loading = false;
    refreshBtn.setLoading(false);

    if (!res.ok || !res.body) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) {
        showBlocked('没有管理员权限', res.message, '请确认当前登录的账号已被设置为管理员（user_account.role = ADMIN），且后端已更新到支持账号管理更新说明的版本。');
        return;
      }
      listError = res.message || '读取更新说明列表失败，请重试。';
      renderList();
      return;
    }

    blockedWrap.hidden = true;
    pageSection.hidden = false;
    const total = Number.isInteger(res.body.total) ? res.body.total : 0;
    if (offset > 0 && offset >= total) {
      offset = Math.max(0, offset - PAGE_SIZE);
      void load();
      return;
    }
    page = {
      items: Array.isArray(res.body.items) ? res.body.items : [],
      total,
      offset: Number.isInteger(res.body.offset) ? res.body.offset : 0,
      machineCount: Number.isInteger(res.body.machineCount) ? res.body.machineCount : 0
    };
    renderList();
  }

  async function openNote(id) {
    const rev = ++detailSeq;
    openingId = id;
    editing = null;
    draft = null;
    baseline = null;
    formError = '';
    versionError = '';
    notice = '';
    detailLoading = true;
    renderList();
    renderEditor();

    const res = await Admin.apiFetch(`/api/v1/admin/release-notes/${id}`);
    if (rev !== detailSeq) return;
    detailLoading = false;

    if (!res.ok || !res.body) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) {
        showBlocked('没有管理员权限', res.message, '');
        return;
      }
      formError = res.message || '读取更新说明失败，请重试。';
      renderList();
      renderEditor();
      return;
    }

    openingId = null;
    editing = { mode: 'edit', note: res.body };
    const loaded = draftOf(res.body);
    draft = Object.assign({}, loaded);
    baseline = Object.assign({}, loaded);
    renderList();
    renderEditor();
  }

  async function selectNote(id) {
    if (busy) return false;
    if ((editing && editing.mode === 'edit' && String(editing.note.id) === String(id)) || (detailLoading && String(openingId) === String(id))) {
      return true;
    }
    if (!await confirmDiscard()) return false;
    void openNote(id);
    return true;
  }

  async function openNew() {
    if (busy) return;
    if (!await confirmDiscard()) return;
    detailSeq++;
    openingId = null;
    detailLoading = false;
    const targetPlatform = platformFilter || 'windows';
    const fresh = { platform: targetPlatform, version: '', title: '', status: 0, publishedAt: '', contentHtml: TEMPLATE };
    editing = { mode: 'new' };
    draft = Object.assign({}, fresh);
    baseline = Object.assign({}, fresh);
    formError = '';
    versionError = '';
    notice = '';
    renderList();
    renderEditor();
  }

  async function save() {
    if (!draft || !editing || busy) return;
    formError = '';
    versionError = '';
    notice = '';
    const payload = {
      platform: draft.platform,
      version: draft.version.trim(),
      title: draft.title.trim(),
      contentHtml: draft.contentHtml,
      status: draft.status,
      publishedAt: fromLocalDatetimeInput(draft.publishedAt)
    };
    const problem = releaseNoteInputProblem(payload);
    if (problem) {
      formError = problem;
      renderEditor();
      return;
    }

    busy = 'save';
    renderList();
    renderEditor();

    const isCreate = editing.mode === 'new';
    const res = await Admin.apiFetch(
      isCreate ? '/api/v1/admin/release-notes' : `/api/v1/admin/release-notes/${editing.note.id}`,
      {
        method: isCreate ? 'POST' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    );
    busy = null;

    if (!res.ok || !res.body) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) {
        showBlocked('没有管理员权限', res.message, '');
        return;
      }
      if (res.conflict) versionError = res.message || '该平台已存在相同版本的更新说明。';
      else formError = res.message || '保存失败，请重试。';
      renderList();
      renderEditor();
      return;
    }

    editing = { mode: 'edit', note: res.body };
    const saved = draftOf(res.body);
    draft = Object.assign({}, saved);
    baseline = Object.assign({}, saved);
    if (isCreate) offset = 0;
    const hidden = (platformFilter && platformFilter !== (res.body.platform || 'all')) || (statusFilter !== null && statusFilter !== res.body.status);
    notice = (isCreate ? '已创建' : '已保存') + (hidden ? '，当前筛选条件下不可见' : '');
    renderEditor();
    void load();
  }

  async function quickStatus(note, nextStatus) {
    if (busy) return;
    const editingThis = editing && editing.mode === 'edit' && String(editing.note.id) === String(note.id);
    if (editingThis && isDirty()) {
      listNotice = '请先保存或撤销编辑器中的修改。';
      renderList();
      return;
    }
    busy = 'quick';
    listNotice = '';
    listError = '';
    renderList();
    renderEditor();

    const detailRes = await Admin.apiFetch(`/api/v1/admin/release-notes/${note.id}`);
    if (!detailRes.ok || !detailRes.body) {
      busy = null;
      if (Admin.handleAuthFailure(detailRes)) return;
      if (detailRes.forbidden) {
        showBlocked('没有管理员权限', detailRes.message, '');
        return;
      }
      listError = detailRes.message || '读取更新说明失败，请重试。';
      renderList();
      renderEditor();
      return;
    }
    const full = detailRes.body;
    if ((full.platform || 'all') !== (note.platform || 'all') || full.version !== note.version || full.status !== note.status) {
      busy = null;
      listNotice = '平台、版本或状态已变更，请核对刷新后的记录。';
      renderEditor();
      void load();
      return;
    }
    const updateRes = await Admin.apiFetch(`/api/v1/admin/release-notes/${full.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform: full.platform || 'all',
        version: full.version,
        title: full.title,
        contentHtml: full.contentHtml || '',
        status: nextStatus,
        publishedAt: full.publishedAt
      })
    });
    busy = null;
    if (!updateRes.ok || !updateRes.body) {
      if (Admin.handleAuthFailure(updateRes)) return;
      if (updateRes.forbidden) {
        showBlocked('没有管理员权限', updateRes.message, '');
        return;
      }
      listError = updateRes.message || '操作失败，请重试。';
      renderList();
      renderEditor();
      return;
    }
    if (editingThis) {
      editing = { mode: 'edit', note: updateRes.body };
      const loaded = draftOf(updateRes.body);
      draft = Object.assign({}, loaded);
      baseline = Object.assign({}, loaded);
    }
    const pLabel = RELEASE_NOTE_PLATFORM_LABELS[full.platform || 'all'] || full.platform;
    listNotice = `${pLabel} v${full.version} 已${nextStatus === 1 ? '发布' : '下线'}`;
    renderEditor();
    void load();
  }

  async function remove() {
    if (!editing || editing.mode !== 'edit' || busy) return;
    const note = editing.note;
    const pLabel = RELEASE_NOTE_PLATFORM_LABELS[note.platform || 'all'] || note.platform;
    const ok = await confirmAction(
      `确定要永久删除 ${pLabel} v${note.version}「${note.title}」吗？\n\n删除后无法恢复，所有用户的已读记录也会一起删除。\n如果只是不想再展示，建议改为“已下线”。`,
      '永久删除',
      { danger: true }
    );
    if (!ok) return;

    busy = 'delete';
    formError = '';
    versionError = '';
    notice = '';
    renderList();
    renderEditor();

    const res = await Admin.apiFetch(`/api/v1/admin/release-notes/${note.id}`, { method: 'DELETE' });
    busy = null;
    if (!res.ok) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) {
        showBlocked('没有管理员权限', res.message, '');
        return;
      }
      formError = res.message || '删除失败，请重试。';
      renderList();
      renderEditor();
      return;
    }
    editing = null;
    draft = null;
    baseline = null;
    listNotice = `${pLabel} v${note.version} 已删除`;
    renderEditor();
    void load();
  }

  function mount(root) {
    refreshBtn = makeRefreshButton(() => void load());
    newBtn = h('button', { type: 'button', className: 'admin-btn admin-btn--primary', onClick: () => void openNew() },
      makeIcon('Plus', 15), '新建');
    tabsEl = h('div', { className: 'admin-tabs', role: 'tablist', 'aria-label': '按状态筛选' });
    platformSelect = h('select', {
      'aria-label': '按发布平台筛选',
      onChange: event => {
        platformFilter = event.target.value;
        offset = 0;
        listNotice = '';
        page = { items: [], total: 0, offset: 0, machineCount: 0 };
        void load();
      }
    },
      h('option', { value: '' }, '不限平台'),
      RELEASE_NOTE_PLATFORMS.map(val => h('option', { value: val }, RELEASE_NOTE_PLATFORM_LABELS[val]))
    );
    listPane = h('div', { className: 'admin-feedback__list' });
    editorPane = h('article', { className: 'admin-notes__editor', 'aria-label': '更新说明编辑器' });
    blockedWrap = h('div', { style: { flex: '1', display: 'flex' }, hidden: true });

    pageSection = h('section', { className: 'admin-page admin-notes' },
      h('header', { className: 'admin-page__header' },
        h('div', null, h('h1', null, '更新说明'), h('p', { className: 'admin-muted' }, '按平台发布更新说明。全平台说明会同时显示在 Windows 和 macOS 客户端。')),
        refreshBtn,
        newBtn
      ),
      h('div', { className: 'admin-toolbar' },
        tabsEl,
        h('label', { className: 'admin-filters' }, platformSelect)
      ),
      h('div', { className: 'admin-notes__body' }, listPane, editorPane)
    );

    root.replaceChildren(pageSection, blockedWrap);
    renderTabs();
    renderList();
    renderEditor();
  }

  Admin.registerSection('release-notes', {
    mount,
    onShow() {
      if (!mountedOnce) {
        mountedOnce = true;
        void load();
      }
    },
    onPreset(preset) {
      if (preset.status === undefined) return;
      if (preset.noteId && busy) {
        listNotice = '正在保存更改，请稍后再打开其他版本。';
        renderList();
        return;
      }
      const applyPreset = () => {
        statusFilter = preset.status;
        platformFilter = '';
        if (platformSelect) platformSelect.value = '';
        offset = 0;
        listNotice = '';
        mountedOnce = true;
        renderTabs();
        void load();
      };
      if (!preset.noteId) {
        applyPreset();
        return;
      }
      if (!isDirty()) {
        if (!(editing && editing.mode === 'edit' && String(editing.note.id) === String(preset.noteId)) && !(detailLoading && String(openingId) === String(preset.noteId))) {
          void openNote(preset.noteId);
        }
        applyPreset();
        return;
      }
      void (async () => {
        if (!await selectNote(preset.noteId)) return;
        applyPreset();
      })();
    },
    onThemeChange() {
      schedulePreviewUpdate(true);
    },
    hasDirty: isDirty,
    onReset() {
      listSeq++;
      detailSeq++;
      if (previewTimer !== null) {
        window.clearTimeout(previewTimer);
        previewTimer = null;
      }
      mountedOnce = false;
      platformFilter = '';
      statusFilter = null;
      offset = 0;
      page = { items: [], total: 0, offset: 0, machineCount: 0 };
      editing = null;
      baseline = null;
      draft = null;
      openingId = null;
      detailLoading = false;
      busy = null;
      listError = '';
      listNotice = '';
      formError = '';
      versionError = '';
      notice = '';
      if (platformSelect) platformSelect.value = '';
      if (blockedWrap) blockedWrap.hidden = true;
      if (pageSection) pageSection.hidden = false;
      renderTabs();
      renderList();
      renderEditor();
    }
  });
})();

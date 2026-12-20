(() => {
  const {
    h, setChildren, makeRefreshButton, makeBlockedView, fmtLocalDateTime, codePointLen, confirmAction,
    deepSeekModelInputProblem, DEEPSEEK_MODEL_NAME_MAX_CHARS, DEEPSEEK_THINKING_EFFORT_MAX_CHARS
  } = Admin;

  const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/u;

  let pageSection = null;
  let blockedWrap = null;
  let refreshBtn = null;
  let errorWrap = null;
  let scrollWrap = null;

  let requestSeq = 0;
  let saved = null;
  let draft = { modelName: '', thinkingEffort: '' };
  let loading = false;
  let saving = false;
  let loadError = '';
  let saveError = '';
  let notice = '';
  let mountedOnce = false;

  const trimmedDraft = () => ({
    modelName: draft.modelName.trim(),
    thinkingEffort: draft.thinkingEffort.trim()
  });

  const isDirty = () => {
    if (!saved) return false;
    const t = trimmedDraft();
    return t.modelName !== saved.modelName || t.thinkingEffort !== saved.thinkingEffort;
  };

  function showBlocked(message) {
    blockedWrap.replaceChildren(makeBlockedView('无法管理模型配置', message, '', () => {
      blockedWrap.hidden = true;
      pageSection.hidden = false;
      void load();
    }));
    pageSection.hidden = true;
    blockedWrap.hidden = false;
  }

  function render() {
    scrollWrap.setAttribute('aria-busy', String(loading || saving));
    setChildren(errorWrap,
      loadError
        ? h('div', { className: 'admin-error', role: 'alert' },
          loadError,
          h('button', { type: 'button', className: 'admin-btn admin-btn--small', onClick: () => void load() }, '重试')
        )
        : null
    );

    scrollWrap.replaceChildren();
    if (!saved) {
      if (!loadError) {
        scrollWrap.appendChild(h('p', { className: 'admin-empty', role: 'status' }, loading ? '正在加载…' : '暂无配置'));
      }
      return;
    }

    const nameHint = h('small');
    const effortHint = h('small');
    const previewDd = h('dd');
    const problemEl = h('p', { className: 'admin-error', role: 'alert', hidden: true });
    const noticeEl = h('span', { className: 'admin-saved', role: 'status', hidden: !notice }, notice);
    const restoreBtn = h('button', {
      type: 'button',
      className: 'admin-btn',
      onClick: () => {
        if (!saved || saving) return;
        draft = { modelName: saved.modelName, thinkingEffort: saved.thinkingEffort };
        saveError = '';
        notice = '';
        render();
      }
    }, '还原');
    const saveBtn = h('button', {
      type: 'submit',
      className: 'admin-btn admin-btn--primary'
    }, saving ? '保存中…' : '保存配置');

    const nameInput = h('input', {
      type: 'text',
      required: true,
      maxLength: String(DEEPSEEK_MODEL_NAME_MAX_CHARS),
      disabled: saving,
      placeholder: '例如 DeepSeek-V4.1-Flash-1017',
      onInput: event => {
        draft.modelName = event.target.value;
        saveError = '';
        notice = '';
        syncLiveState();
      }
    });
    nameInput.value = draft.modelName;

    const effortInput = h('input', {
      type: 'text',
      maxLength: String(DEEPSEEK_THINKING_EFFORT_MAX_CHARS),
      disabled: saving,
      placeholder: '例如 high（留空则不显示思考强度）',
      onInput: event => {
        draft.thinkingEffort = event.target.value;
        saveError = '';
        notice = '';
        syncLiveState();
      }
    });
    effortInput.value = draft.thinkingEffort;

    const syncLiveState = () => {
      const t = trimmedDraft();
      const dirty = isDirty();
      const problem = deepSeekModelInputProblem(t);
      const nameLen = codePointLen(t.modelName);
      const effortLen = codePointLen(t.thinkingEffort);
      const nameInvalid = !nameLen || nameLen > DEEPSEEK_MODEL_NAME_MAX_CHARS || CONTROL_CHAR_RE.test(t.modelName);
      const effortInvalid = effortLen > DEEPSEEK_THINKING_EFFORT_MAX_CHARS || CONTROL_CHAR_RE.test(t.thinkingEffort);

      nameHint.className = nameInvalid ? 'admin-field__error' : 'admin-muted';
      nameHint.textContent = `${nameLen} / ${DEEPSEEK_MODEL_NAME_MAX_CHARS} 字符（必填，单行文本）`;
      if (nameInvalid) nameInput.setAttribute('aria-invalid', 'true');
      else nameInput.removeAttribute('aria-invalid');

      effortHint.className = effortInvalid ? 'admin-field__error' : 'admin-muted';
      effortHint.textContent = `${effortLen} / ${DEEPSEEK_THINKING_EFFORT_MAX_CHARS} 字符（选填，留空则隐藏该项）`;
      if (effortInvalid) effortInput.setAttribute('aria-invalid', 'true');
      else effortInput.removeAttribute('aria-invalid');

      previewDd.replaceChildren(
        h('strong', null, t.modelName || '—'),
        t.thinkingEffort ? ` · 思考强度 ${t.thinkingEffort}` : '（不显示思考强度）'
      );

      problemEl.hidden = !(problem && dirty);
      problemEl.textContent = problem;
      noticeEl.hidden = !notice;
      noticeEl.textContent = notice;
      restoreBtn.disabled = !dirty || saving;
      saveBtn.disabled = !dirty || saving || Boolean(problem);
    };
    syncLiveState();

    scrollWrap.appendChild(h('form', {
      className: 'admin-model__card',
      onSubmit: event => {
        event.preventDefault();
        void save();
      }
    },
      h('div', { className: 'admin-model__intro' },
        h('h2', null, 'DeepSeek 对话页模型显示'),
        h('p', { className: 'admin-muted' }, 'DeepSeek 网页端不提供模型与思考强度切换，客户端会从后端获取并展示此处配置。')
      ),
      h('label', { className: 'admin-field' }, h('span', null, '模型名称'), nameInput, nameHint),
      h('label', { className: 'admin-field' }, h('span', null, '思考强度'), effortInput, effortHint),
      h('dl', { className: 'admin-detail__meta admin-model__preview', 'aria-label': '客户端显示预览' },
        h('dt', null, '显示预览'), previewDd,
        h('dt', null, '上次修改'), h('dd', null, saved.updatedAt > 0 ? fmtLocalDateTime(saved.updatedAt) : '默认配置（尚未修改）')
      ),
      problemEl,
      saveError ? h('p', { className: 'admin-error', role: 'alert' }, saveError) : null,
      h('div', { className: 'admin-detail__actions' }, noticeEl, restoreBtn, saveBtn)
    ));
  }

  async function load() {
    const rev = ++requestSeq;
    loading = true;
    loadError = '';
    saveError = '';
    notice = '';
    refreshBtn.setLoading(true);
    render();

    const res = await Admin.apiFetch('/api/v1/admin/deepseek-model');
    if (rev !== requestSeq) return;
    loading = false;
    refreshBtn.setLoading(false);

    if (!res.ok || !res.body) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) {
        showBlocked(res.message);
        return;
      }
      loadError = res.message || '读取模型配置失败，请重试。';
      render();
      return;
    }

    blockedWrap.hidden = true;
    pageSection.hidden = false;
    saved = res.body;
    draft = { modelName: saved.modelName || '', thinkingEffort: saved.thinkingEffort || '' };
    render();
  }

  async function save() {
    if (!saved || !isDirty() || saving) return;
    const t = trimmedDraft();
    const problem = deepSeekModelInputProblem(t);
    if (problem) return;

    saving = true;
    saveError = '';
    notice = '';
    render();

    const res = await Admin.apiFetch('/api/v1/admin/deepseek-model', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(t)
    });
    saving = false;
    if (!res.ok || !res.body) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) {
        showBlocked(res.message);
        return;
      }
      saveError = res.message || '保存模型配置失败，请重试。';
      render();
      return;
    }
    saved = res.body;
    draft = { modelName: saved.modelName || '', thinkingEffort: saved.thinkingEffort || '' };
    notice = '已保存，客户端将自动同步更新';
    render();
  }

  function mount(root) {
    refreshBtn = makeRefreshButton(async () => {
      if (saving) return;
      if (isDirty() && !await confirmAction('当前模型配置有未保存的修改，确定要放弃吗？', '放弃修改')) return;
      void load();
    });
    errorWrap = h('div');
    scrollWrap = h('div', { className: 'admin-model__scroll' });
    blockedWrap = h('div', { style: { flex: '1', display: 'flex' }, hidden: true });

    pageSection = h('section', { className: 'admin-page admin-model' },
      h('header', { className: 'admin-page__header' },
        h('div', null, h('h1', null, '模型配置'), h('p', { className: 'admin-muted' }, '管理 DeepSeek 对话页顶部显示的模型名称和思考强度，保存后立即生效。')),
        refreshBtn
      ),
      errorWrap,
      scrollWrap
    );

    root.replaceChildren(pageSection, blockedWrap);
    render();
  }

  Admin.registerSection('deepseek-model', {
    mount,
    onShow() {
      if (!mountedOnce) {
        mountedOnce = true;
        void load();
      }
    },
    hasDirty: isDirty,
    onReset() {
      requestSeq++;
      mountedOnce = false;
      saved = null;
      draft = { modelName: '', thinkingEffort: '' };
      loading = false;
      saving = false;
      loadError = '';
      saveError = '';
      notice = '';
      if (blockedWrap) blockedWrap.hidden = true;
      if (pageSection) pageSection.hidden = false;
      render();
    }
  });
})();

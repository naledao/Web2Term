(() => {
  const {
    byId, h, setChildren, svgEl, makeRefreshButton, makeBlockedView, formatNum,
    fmtBeijingDateTime, fmtBeijingShortDateTime, fmtBeijingTime, fmtBeijingInput, parseBeijingInput,
    encodeCsv, downloadCsvFile, copyText, confirmAction,
    HOUR_MS, DAY_MS, ONLINE_MACHINE_DEVICE_QUERY_MAX_CHARS, ONLINE_MACHINE_DEVICE_QUERY_PATTERN
  } = Admin;

  const PAGE_SIZE = 50;
  const SERIES_LIMIT = 5000;
  const EXPORT_CHUNK_SIZE = 500;
  const EXPORT_MAX_ROWS = 5000;
  const RANGE_OPTIONS = [
    { key: '24h', label: '近 24 小时' },
    { key: '7d', label: '近 7 天' },
    { key: '30d', label: '近 30 天' },
    { key: 'all', label: '全部' },
    { key: 'custom', label: '自定义' }
  ];

  const deviceOsValue = (deviceOs, id) => {
    const raw = deviceOs && (deviceOs[id] !== undefined ? deviceOs[id] : deviceOs[String(id).toLowerCase()]);
    return raw === 'windows' || raw === 'macos' ? raw : 'unknown';
  };
  const osShortLabel = os => os === 'windows' ? 'Win' : (os === 'macos' ? 'Mac' : '未知');
  const osFullLabel = os => os === 'windows' ? 'Windows' : (os === 'macos' ? 'macOS' : '未知系统');
  const sourceLabel = source => source === 'manual' ? '手动采集' : '定时采集';

  function makeOsTag(os, count) {
    return h('span', {
      className: `admin-online__os-tag is-${os}`,
      title: osFullLabel(os)
    }, count !== undefined ? `${osShortLabel(os)} ${formatNum(count)}` : osShortLabel(os));
  }

  function resolveOsCounts(deviceIds, deviceOs, osCounts) {
    if (osCounts && typeof osCounts === 'object') {
      return {
        windows: Number(osCounts.windows) || 0,
        macos: Number(osCounts.macos) || 0,
        unknown: Number(osCounts.unknown) || 0
      };
    }
    const counts = { windows: 0, macos: 0, unknown: 0 };
    if (!Array.isArray(deviceIds) || deviceIds.length === 0) return counts;
    for (const id of deviceIds) {
      counts[deviceOsValue(deviceOs, id)]++;
    }
    return counts;
  }

  function formatOsCountsSummary(counts, sep) {
    const parts = [`Win ${formatNum(counts.windows)}`, `Mac ${formatNum(counts.macos)}`];
    if (counts.unknown > 0) parts.push(`未知 ${formatNum(counts.unknown)}`);
    return parts.join(sep || ' · ');
  }

  function mergeCompareDeviceOs(slotA, slotB) {
    const merged = {};
    for (const src of [slotA && slotA.deviceOs, slotB && slotB.deviceOs]) {
      if (!src || typeof src !== 'object') continue;
      for (const [rawId, os] of Object.entries(src)) {
        const key = rawId.toLowerCase();
        if (os === 'windows' || os === 'macos') merged[key] = os;
        else if (!(key in merged)) merged[key] = 'unknown';
      }
    }
    return merged;
  }

  function formatCountdown(nextSampleAt, nowMs) {
    const diffSec = Math.max(0, Math.ceil((nextSampleAt - nowMs) / 1000));
    const mm = String(Math.floor(diffSec / 60)).padStart(2, '0');
    const ss = String(diffSec % 60).padStart(2, '0');
    return diffSec === 0 ? '即将自动统计 · 每 30 分钟一次' : `剩余 ${mm} 分 ${ss} 秒 · 每 30 分钟保存`;
  }

  function computeSnapshotDiff(idsA, idsB) {
    const setA = new Set(idsA);
    const setB = new Set(idsB);
    const same = [];
    const onlyA = [];
    const onlyB = [];
    const seenA = new Set();
    for (const id of idsA) {
      if (seenA.has(id)) continue;
      seenA.add(id);
      if (setB.has(id)) same.push(id);
      else onlyA.push(id);
    }
    const seenB = new Set();
    for (const id of idsB) {
      if (seenB.has(id)) continue;
      seenB.add(id);
      if (!setA.has(id)) onlyB.push(id);
    }
    return { same, onlyA, onlyB };
  }

  // State
  let pageSection = null;
  let blockedWrap = null;
  let refreshBtn = null;
  let livePill = null;
  let livePillText = null;
  let kpiCurrentVal = null;
  let kpiLiveBtn = null;
  let kpiOsRow = null;
  let kpiCurrentSub = null;
  let kpiPeakVal = null;
  let kpiPeakSub = null;
  let kpiAvgVal = null;
  let kpiAvgSub = null;
  let kpiNextVal = null;
  let kpiNextSub = null;
  let uniqueStartInput = null;
  let uniqueEndInput = null;
  let uniqueBtn = null;
  let uniqueOutput = null;
  let rangeButtons = [];
  let sourceSelect = null;
  let queryInput = null;
  let compareToggleBtn = null;
  let snapshotBtn = null;
  let exportBtn = null;
  let customRangeBar = null;
  let customFromInput = null;
  let customToInput = null;
  let noticeEl = null;
  let chartReadout = null;
  let chartDevicesBtn = null;
  let chartCompareBtn = null;
  let chartLegend = null;
  let chartBox = null;
  let tableMeta = null;
  let tableBody = null;
  let pagerInfo = null;
  let prevPageBtn = null;
  let nextPageBtn = null;

  // Shared modal & compare panel elements
  const devicesModal = byId('devices-modal');
  const devicesModalTitle = byId('devices-modal-title');
  const devicesModalSub = byId('devices-modal-sub');
  const devicesModalClose = byId('devices-modal-close');
  const devicesModalOsTabs = byId('devices-modal-os-tabs');
  const devicesModalFilter = byId('devices-modal-filter');
  const devicesModalCopyAll = byId('devices-modal-copy-all');
  const devicesModalBody = byId('devices-modal-body');

  const compareWindow = byId('compare-window');
  const compareSlotAEl = byId('compare-slot-a');
  const compareSlotBEl = byId('compare-slot-b');
  const compareSwapBtn = byId('compare-swap-btn');
  const compareClearBtn = byId('compare-clear-btn');
  const compareCloseBtn = byId('compare-close-btn');
  const compareWarningEl = byId('compare-warning');
  const compareControlsEl = byId('compare-controls');
  const compareTabDiffBtn = byId('compare-tab-diff');
  const compareTabSameBtn = byId('compare-tab-same');
  const compareDiffSubfilters = byId('compare-diff-subfilters');
  const compareSubAllBtn = byId('compare-sub-all');
  const compareSubOnlyABtn = byId('compare-sub-only-a');
  const compareSubOnlyBBtn = byId('compare-sub-only-b');
  const compareFilterInput = byId('compare-filter-input');
  const compareCopyBtn = byId('compare-copy-btn');
  const compareExportBtn = byId('compare-export-btn');
  const compareBodyEl = byId('compare-body');

  let loadSeq = 0;
  let tableSeq = 0;
  let uniqueSeq = 0;
  let uniqueDefaultsApplied = false;
  let slotSeq = { a: 0, b: 0 };
  let clockOffsetMs = 0;
  let lastLoadedAt = 0;
  let loading = false;
  let snapshotting = false;
  let exporting = false;
  let deletingId = null;
  let chartLoadingId = null;
  let range = '24h';
  let source = 'all';
  let query = '';
  let customFrom = null;
  let customTo = null;
  let page = 1;
  let seriesData = null;
  let tableData = null;
  let points = [];
  let activeIndex = null;
  let chartSize = { width: 800, height: 256 };
  let chartObserver = null;
  let countdownTimer = null;
  let autoRefreshTimer = null;
  let blockedMessage = '';

  let modalState = null; // { title, subtitle, ids, deviceOs, emptyText }
  let modalOsFilter = 'all';

  let compareOpen = false;
  let compareAutoOpen = false;
  let draggingSnapshot = null;
  let draggingRowId = null;
  let slotA = null; // { snapshot, loading }
  let slotB = null;
  let compareTab = 'diff';
  let compareDiffScope = 'all';

  let noticeState = null;
  let copyTimers = new WeakMap();

  function setNotice(tone, text) {
    noticeState = text ? { tone, text } : null;
    if (!noticeEl) return;
    if (!noticeState) {
      noticeEl.hidden = true;
      noticeEl.textContent = '';
      noticeEl.className = 'admin-online__notice';
      return;
    }
    noticeEl.hidden = false;
    noticeEl.className = `admin-online__notice is-${noticeState.tone}`;
    noticeEl.setAttribute('role', noticeState.tone === 'error' ? 'alert' : 'status');
    noticeEl.textContent = noticeState.text;
  }

  async function flashCopy(text, btn, originalLabel) {
    try {
      await copyText(text);
      if (btn) {
        btn.textContent = '已复制';
        const prev = copyTimers.get(btn);
        if (prev) window.clearTimeout(prev);
        copyTimers.set(btn, window.setTimeout(() => {
          btn.textContent = originalLabel;
          copyTimers.delete(btn);
        }, 1400));
      }
    } catch (_) {
      setNotice('error', '复制失败，请手动选中复制。');
    }
  }

  function showBlocked(message) {
    blockedMessage = message;
    devicesModal.hidden = true;
    compareOpen = false;
    compareAutoOpen = false;
    compareWindow.hidden = true;
    blockedWrap.replaceChildren(makeBlockedView('无法读取在线统计', message, '', () => {
      blockedMessage = '';
      blockedWrap.hidden = true;
      pageSection.hidden = false;
      void loadData(false);
    }));
    pageSection.hidden = true;
    blockedWrap.hidden = false;
  }

  function resolveTimeRange(override) {
    const nowMs = Date.now() + clockOffsetMs;
    const r = (override && override.range) || range;
    const cf = override && override.customFrom !== undefined ? override.customFrom : customFrom;
    const ct = override && override.customTo !== undefined ? override.customTo : customTo;
    if (r === '24h') return { from: Math.max(0, Math.floor(nowMs - DAY_MS)), to: null };
    if (r === '7d') return { from: Math.max(0, Math.floor(nowMs - 7 * DAY_MS)), to: null };
    if (r === '30d') return { from: Math.max(0, Math.floor(nowMs - 30 * DAY_MS)), to: null };
    if (r === 'custom') return { from: cf, to: ct };
    return { from: null, to: null };
  }

  function buildQueryParams(limit, offset, includeDeviceIds, override) {
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
      includeDeviceIds: includeDeviceIds ? '1' : '0'
    });
    const targetSource = (override && override.source) || source;
    const targetQuery = override && override.query !== undefined ? override.query : query;
    if (targetSource !== 'all') params.set('source', targetSource);
    if (targetQuery) params.set('q', targetQuery);
    const { from, to } = resolveTimeRange(override);
    if (from !== null) params.set('from', String(from));
    if (to !== null) params.set('to', String(to));
    return params;
  }

  function findCachedSnapshot(id) {
    const idStr = String(id);
    const tableItems = tableData && Array.isArray(tableData.items) ? tableData.items : [];
    const tableHit = tableItems.find(item => String(item.id) === idStr && Array.isArray(item.deviceIds));
    if (tableHit) return tableHit;
    const seriesItems = seriesData && Array.isArray(seriesData.items) ? seriesData.items : [];
    return seriesItems.find(item => String(item.id) === idStr) || null;
  }

  function getActivePoint() {
    if (!points.length) return null;
    const idx = Math.max(0, Math.min(points.length - 1, activeIndex !== null ? activeIndex : points.length - 1));
    return { point: points[idx], idx };
  }

  // Device IDs modal
  function renderDevicesModal() {
    if (!modalState) return;
    const counts = resolveOsCounts(modalState.ids, modalState.deviceOs);
    const osTabDefs = [
      ['all', `全部 (${modalState.ids.length})`],
      ['windows', `Win (${counts.windows})`],
      ['macos', `Mac (${counts.macos})`]
    ];
    if (counts.unknown > 0 || modalOsFilter === 'unknown') {
      osTabDefs.push(['unknown', `未知 (${counts.unknown})`]);
    }
    setChildren(devicesModalOsTabs, osTabDefs.map(([key, label]) =>
      h('button', {
        type: 'button',
        'aria-pressed': String(modalOsFilter === key),
        className: modalOsFilter === key ? 'is-selected' : '',
        onClick: () => {
          modalOsFilter = key;
          renderDevicesModal();
        }
      }, label)
    ));

    const needle = devicesModalFilter.value.trim().toLowerCase();
    const filtered = modalState.ids.filter(id => {
      if (modalOsFilter !== 'all' && deviceOsValue(modalState.deviceOs, id) !== modalOsFilter) return false;
      return !needle || id.toLowerCase().includes(needle);
    });

    devicesModalCopyAll.disabled = filtered.length === 0;
    devicesModalCopyAll.textContent = filtered.length > 0 ? `复制全部 ID (${filtered.length})` : '复制全部 ID';
    devicesModalBody.replaceChildren();
    if (filtered.length === 0) {
      devicesModalBody.appendChild(h('div', { className: 'admin-online-empty-box' },
        modalState.ids.length === 0 ? modalState.emptyText : '没有匹配的设备 ID'));
      return;
    }
    filtered.forEach(id => {
      const copyBtn = h('button', { type: 'button', className: 'admin-btn admin-btn--small' }, '复制');
      copyBtn.addEventListener('click', () => void flashCopy(id, copyBtn, '复制'));
      devicesModalBody.appendChild(h('div', { className: 'admin-online-device-row' },
        h('div', { className: 'admin-online-device-row__left' },
          makeOsTag(deviceOsValue(modalState.deviceOs, id)),
          h('span', { className: 'admin-online-device-row__id admin-mono' }, id)
        ),
        copyBtn
      ));
    });
  }

  function openDevicesModal(title, subtitle, ids, deviceOs, emptyText) {
    modalState = {
      title,
      subtitle,
      ids: Array.isArray(ids) ? ids.slice() : [],
      deviceOs: deviceOs || undefined,
      emptyText: emptyText || '暂无设备 ID'
    };
    modalOsFilter = 'all';
    devicesModalTitle.textContent = title;
    devicesModalSub.textContent = subtitle;
    devicesModalFilter.value = '';
    renderDevicesModal();
    devicesModal.hidden = false;
    devicesModalFilter.focus();
  }

  function openSnapshotModal(snapshot) {
    const ids = Array.isArray(snapshot.deviceIds) ? snapshot.deviceIds : [];
    const counts = resolveOsCounts(ids, snapshot.deviceOs, snapshot.osCounts);
    const osText = ids.length > 0 ? ` · ${formatOsCountsSummary(counts, ' / ')}` : '';
    const emptyText = snapshot.onlineCount > 0
      ? '该快照保存于设备 ID 采集上线之前，未包含设备 ID 明细。'
      : '该时刻在线设备数为 0。';
    openDevicesModal(
      `快照 #${snapshot.id} 在线设备 ID`,
      `${fmtBeijingDateTime(snapshot.sampledAt)} · ${formatNum(snapshot.onlineCount)} 台${osText} · ${sourceLabel(snapshot.source)}`,
      ids,
      snapshot.deviceOs,
      emptyText
    );
  }

  function openLiveDevicesModal() {
    const data = seriesData || tableData;
    if (!data) return;
    const ids = Array.isArray(data.currentDeviceIds) ? data.currentDeviceIds : [];
    const counts = resolveOsCounts(ids, data.currentDeviceOs, data.currentOsCounts);
    const online = data.currentOnline !== undefined ? data.currentOnline : ids.length;
    const osText = online > 0 ? `（${formatOsCountsSummary(counts, ' / ')}）` : '';
    openDevicesModal(
      '当前实时在线设备 ID',
      `共 ${formatNum(online)} 台${osText} · 桌面端 /ws/client-presence 实时连接`,
      ids,
      data.currentDeviceOs,
      '当前没有在线桌面设备'
    );
  }

  async function openChartDevicesModal() {
    const active = getActivePoint();
    if (!active) return;
    const pt = active.point;
    const cached = findCachedSnapshot(pt.id);
    if (cached && Array.isArray(cached.deviceIds)) {
      openSnapshotModal(cached);
      return;
    }
    chartLoadingId = String(pt.id);
    renderChartReadout();
    const res = await Admin.apiFetch(`/api/v1/admin/online-machines/${pt.id}`);
    chartLoadingId = null;
    renderChartReadout();
    if (!res.ok || !res.body) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) { showBlocked(res.message); return; }
      setNotice('error', res.message || '读取快照设备 ID 失败，请检查网络连接。');
      return;
    }
    openSnapshotModal(res.body);
  }

  // Two-snapshot comparison logic
  function updateCompareToggleLabel() {
    const filled = (slotA ? 1 : 0) + (slotB ? 1 : 0);
    compareToggleBtn.textContent = `快照对比 (${filled}/2)`;
    compareToggleBtn.classList.toggle('admin-btn--primary', compareOpen || filled > 0);
  }

  function setCompareOpen(open) {
    compareOpen = open;
    compareAutoOpen = false;
    const visible = open && Admin.state.section === 'online-machines';
    compareWindow.hidden = !visible;
    if (open && !visible) compareWindow.dataset.hiddenByRoute = '1';
    else delete compareWindow.dataset.hiddenByRoute;
    updateCompareToggleLabel();
    if (open) renderComparison();
  }

  async function assignCompareSlot(slotKey, snapshot) {
    if (!snapshot) return;
    const cached = findCachedSnapshot(snapshot.id);
    const initial = cached || snapshot;
    const seq = ++slotSeq[slotKey];
    const setSlot = val => {
      if (slotKey === 'a') slotA = val;
      else slotB = val;
    };

    setCompareOpen(true);
    if (Array.isArray(initial.deviceIds)) {
      setSlot({ snapshot: initial, loading: false });
      renderComparison();
      return;
    }
    setSlot({ snapshot: initial, loading: true });
    renderComparison();

    const res = await Admin.apiFetch(`/api/v1/admin/online-machines/${snapshot.id}`);
    if (slotSeq[slotKey] !== seq) return;
    if (!res.ok || !res.body) {
      setSlot(null);
      renderComparison();
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) { showBlocked(res.message); return; }
      setNotice('error', res.message || '读取快照明细失败，请检查网络连接。');
      return;
    }
    setSlot({ snapshot: res.body, loading: false });
    renderComparison();
  }

  function addSnapshotToCompare(snapshot) {
    if (!snapshot) return;
    if (!slotA) void assignCompareSlot('a', snapshot);
    else void assignCompareSlot('b', snapshot);
  }

  function startSnapshotDrag(event, snapshot, trEl) {
    draggingSnapshot = snapshot;
    draggingRowId = String(snapshot.id);
    if (trEl) trEl.classList.add('is-dragging');
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'copy';
      event.dataTransfer.setData('text/plain', String(snapshot.id));
    }
    if (!compareOpen && Admin.state.section === 'online-machines') {
      compareAutoOpen = true;
      compareWindow.hidden = false;
      renderComparison();
    }
    compareWindow.classList.add('is-drop-ready');
  }

  function endSnapshotDrag(trEl) {
    draggingSnapshot = null;
    draggingRowId = null;
    if (trEl) trEl.classList.remove('is-dragging');
    compareWindow.classList.remove('is-drop-ready');
    compareSlotAEl.classList.remove('is-drag-over');
    compareSlotBEl.classList.remove('is-drag-over');
    if (compareAutoOpen && !compareOpen) {
      compareAutoOpen = false;
      compareWindow.hidden = true;
    }
  }

  function renderCompareSlot(slotEl, slotKey, slotState) {
    const label = slotKey === 'a' ? '时间点 A' : '时间点 B';
    slotEl.replaceChildren();
    slotEl.classList.toggle('is-filled', Boolean(slotState));

    const top = h('div', { className: 'admin-online-compare__slot-top' },
      h('span', { className: 'admin-online-compare__slot-label' }, label),
      slotState ? h('button', {
        type: 'button',
        className: 'admin-btn admin-btn--small',
        onClick: () => {
          slotSeq[slotKey]++;
          if (slotKey === 'a') slotA = null;
          else slotB = null;
          updateCompareToggleLabel();
          renderComparison();
        }
      }, '移除') : null
    );
    slotEl.appendChild(top);

    if (slotState) {
      const snap = slotState.snapshot;
      const ids = Array.isArray(snap.deviceIds) ? snap.deviceIds : [];
      const metaText = slotState.loading
        ? `#${snap.id} · 正在加载设备 ID…`
        : `#${snap.id} · ${formatNum(snap.onlineCount)} 台（${ids.length} 个 ID${ids.length > 0 ? ` · ${formatOsCountsSummary(resolveOsCounts(ids, snap.deviceOs, snap.osCounts), ' / ')}` : ''}）`;
      slotEl.append(
        h('div', { className: 'admin-online-compare__slot-time admin-mono' }, fmtBeijingDateTime(snap.sampledAt)),
        h('div', { className: 'admin-online-compare__slot-meta' }, metaText)
      );
    } else {
      slotEl.appendChild(h('div', { className: 'admin-online-compare__slot-placeholder' }, '将快照时间点拖入此处'));
    }
  }

  function getVisibleCompareEntries(diff) {
    if (!diff) return [];
    const entries = [];
    if (compareTab === 'same') {
      diff.same.forEach(id => entries.push({ id, kind: 'same' }));
    } else {
      if (compareDiffScope === 'all' || compareDiffScope === 'onlyA') {
        diff.onlyA.forEach(id => entries.push({ id, kind: 'onlyA' }));
      }
      if (compareDiffScope === 'all' || compareDiffScope === 'onlyB') {
        diff.onlyB.forEach(id => entries.push({ id, kind: 'onlyB' }));
      }
    }
    const needle = compareFilterInput.value.trim().toLowerCase();
    return needle ? entries.filter(item => item.id.toLowerCase().includes(needle)) : entries;
  }

  function currentCompareDiff() {
    if (!slotA || !slotB || slotA.loading || slotB.loading) return null;
    return computeSnapshotDiff(slotA.snapshot.deviceIds || [], slotB.snapshot.deviceIds || []);
  }

  function renderComparison() {
    updateCompareToggleLabel();
    renderCompareSlot(compareSlotAEl, 'a', slotA);
    renderCompareSlot(compareSlotBEl, 'b', slotB);

    const warnings = [];
    if (slotA && !slotA.loading && slotA.snapshot.onlineCount > 0 && !(slotA.snapshot.deviceIds && slotA.snapshot.deviceIds.length)) {
      warnings.push(`时间点 A（#${slotA.snapshot.id}）为升级前历史记录，不含设备 ID`);
    }
    if (slotB && !slotB.loading && slotB.snapshot.onlineCount > 0 && !(slotB.snapshot.deviceIds && slotB.snapshot.deviceIds.length)) {
      warnings.push(`时间点 B（#${slotB.snapshot.id}）为升级前历史记录，不含设备 ID`);
    }
    if (slotA && slotB && String(slotA.snapshot.id) === String(slotB.snapshot.id)) {
      warnings.push('当前两个槽位为同一条快照');
    }
    if (warnings.length) {
      compareWarningEl.hidden = false;
      compareWarningEl.textContent = `提示：${warnings.join('；')}。`;
    } else {
      compareWarningEl.hidden = true;
      compareWarningEl.textContent = '';
    }

    compareSwapBtn.disabled = !slotA && !slotB;
    compareClearBtn.disabled = !slotA && !slotB;
    compareBodyEl.replaceChildren();

    if (!slotA || !slotB) {
      compareControlsEl.hidden = true;
      compareBodyEl.appendChild(h('div', { className: 'admin-online-empty-box' },
        '请拖入两个快照时间点（也可点击表格或图表上的“对比”），即可统计相同与不同的设备 ID。'));
      return;
    }
    if (slotA.loading || slotB.loading) {
      compareControlsEl.hidden = true;
      compareBodyEl.appendChild(h('div', { className: 'admin-online-empty-box' }, '正在加载快照设备明细…'));
      return;
    }

    const diff = currentCompareDiff();
    const diffTotal = diff.onlyA.length + diff.onlyB.length;
    compareControlsEl.hidden = false;
    compareTabDiffBtn.textContent = `不同 ID (${diffTotal})`;
    compareTabSameBtn.textContent = `相同 ID (${diff.same.length})`;
    compareTabDiffBtn.classList.toggle('is-selected', compareTab === 'diff');
    compareTabSameBtn.classList.toggle('is-selected', compareTab === 'same');
    compareTabDiffBtn.setAttribute('aria-selected', String(compareTab === 'diff'));
    compareTabSameBtn.setAttribute('aria-selected', String(compareTab === 'same'));
    compareDiffSubfilters.hidden = compareTab !== 'diff';
    compareSubAllBtn.textContent = `全部 (${diffTotal})`;
    compareSubOnlyABtn.textContent = `仅时间点 A (${diff.onlyA.length})`;
    compareSubOnlyBBtn.textContent = `仅时间点 B (${diff.onlyB.length})`;
    compareSubAllBtn.classList.toggle('is-active', compareDiffScope === 'all');
    compareSubOnlyABtn.classList.toggle('is-active', compareDiffScope === 'onlyA');
    compareSubOnlyBBtn.classList.toggle('is-active', compareDiffScope === 'onlyB');

    const entries = getVisibleCompareEntries(diff);
    compareCopyBtn.disabled = entries.length === 0;
    compareExportBtn.disabled = false;

    if (!entries.length) {
      compareBodyEl.appendChild(h('div', { className: 'admin-online-empty-box' },
        compareFilterInput.value.trim()
          ? '没有匹配的设备 ID'
          : (compareTab === 'same' ? '这两个时间点没有同时在线的相同设备 ID' : '这两个时间点的在线设备 ID 完全一致，没有差异')
      ));
      return;
    }

    const mergedOs = mergeCompareDeviceOs(slotA.snapshot, slotB.snapshot);
    entries.forEach(entry => {
      const copyBtn = h('button', { type: 'button', className: 'admin-btn admin-btn--small' }, '复制');
      copyBtn.addEventListener('click', () => void flashCopy(entry.id, copyBtn, '复制'));
      compareBodyEl.appendChild(h('div', { className: 'admin-online-device-row' },
        h('div', { className: 'admin-online-device-row__left' },
          makeOsTag(deviceOsValue(mergedOs, entry.id)),
          h('span', { className: 'admin-online-device-row__id admin-mono' }, entry.id),
          h('span', {
            className: `admin-online-compare__diff-badge ${entry.kind === 'same' ? 'is-same' : (entry.kind === 'onlyA' ? 'is-only-a' : 'is-only-b')}`
          }, entry.kind === 'same' ? 'A & B 相同' : (entry.kind === 'onlyA' ? '仅在时间点 A' : '仅在时间点 B'))
        ),
        copyBtn
      ));
    });
  }

  // Rendering helpers
  function renderHeaderAndKpis() {
    const currentOnline = seriesData ? seriesData.currentOnline : 0;
    const currentCounts = resolveOsCounts(
      seriesData && seriesData.currentDeviceIds,
      seriesData && seriesData.currentDeviceOs,
      seriesData && seriesData.currentOsCounts
    );
    livePill.disabled = !seriesData && !tableData;
    livePill.classList.toggle('is-online', currentOnline > 0);
    livePillText.textContent = seriesData
      ? `当前在线 ${formatNum(currentOnline)} 台${currentOnline > 0 && (currentCounts.windows > 0 || currentCounts.macos > 0) ? ` · ${formatOsCountsSummary(currentCounts, ' / ')}` : ''}`
      : '当前在线 — 台';

    kpiCurrentVal.textContent = seriesData ? formatNum(currentOnline) : '—';
    kpiLiveBtn.disabled = !seriesData && !tableData;
    kpiLiveBtn.textContent = seriesData ? `查看设备 ID (${formatNum(currentOnline)})` : '查看设备 ID';
    kpiOsRow.replaceChildren();
    if (seriesData) {
      kpiOsRow.hidden = false;
      kpiOsRow.append(makeOsTag('windows', currentCounts.windows), makeOsTag('macos', currentCounts.macos));
      if (currentCounts.unknown > 0) kpiOsRow.appendChild(makeOsTag('unknown', currentCounts.unknown));
    } else {
      kpiOsRow.hidden = true;
    }
    kpiCurrentSub.textContent = lastLoadedAt
      ? `更新于 ${fmtBeijingTime(lastLoadedAt)} · 每 30 秒自动刷新`
      : '桌面端 /ws/client-presence 连接';

    const summary = (seriesData && seriesData.summary) || { count: 0, peak: 0, peakAt: null, min: 0, avg: 0 };
    kpiPeakVal.textContent = summary.count > 0 ? formatNum(summary.peak) : '—';
    kpiPeakSub.textContent = summary.count > 0
      ? (summary.peakAt !== null ? `发生于 ${fmtBeijingDateTime(summary.peakAt)}` : '—')
      : (seriesData ? '当前筛选区间暂无记录' : '暂无峰值记录');

    kpiAvgVal.textContent = summary.count > 0 ? Number(summary.avg).toFixed(1) : '—';
    kpiAvgSub.textContent = summary.count > 0
      ? `最低 ${formatNum(summary.min)} 台 · 共 ${formatNum(summary.count)} 条记录`
      : '共 0 条记录';

    renderCountdown();
  }

  function renderCountdown() {
    if (!seriesData) {
      kpiNextVal.textContent = '—';
      kpiNextSub.textContent = '每 30 分钟整点/半点保存';
      return;
    }
    kpiNextVal.textContent = fmtBeijingTime(seriesData.nextSampleAt);
    kpiNextSub.textContent = formatCountdown(seriesData.nextSampleAt, Date.now() + clockOffsetMs);
  }

  function renderChartReadout() {
    const active = getActivePoint();
    if (!active) {
      chartReadout.replaceChildren(seriesData ? '暂无数据' : '等待数据加载…');
      chartDevicesBtn.hidden = true;
      chartCompareBtn.hidden = true;
      return;
    }
    const pt = active.point;
    const osCounts = resolveOsCounts(pt.deviceIds, pt.deviceOs, pt.osCounts);
    const osTotal = osCounts.windows + osCounts.macos + osCounts.unknown;
    setChildren(chartReadout,
      h('span', null, `${fmtBeijingDateTime(pt.sampledAt)} · `),
      h('strong', null, `${formatNum(pt.onlineCount)} 台在线`),
      osTotal > 0 ? h('span', null, `（${formatOsCountsSummary(osCounts, ' / ')}）`) : null,
      h('span', null, ` · ${sourceLabel(pt.source)}`)
    );
    chartDevicesBtn.hidden = false;
    chartDevicesBtn.disabled = chartLoadingId === String(pt.id);
    chartDevicesBtn.textContent = chartLoadingId === String(pt.id) ? '读取中…' : '查看该时刻设备 ID';
    chartCompareBtn.hidden = false;
  }

  function renderChart() {
    const hasKnownOsSeries = points.some(p => ((p.osCounts && p.osCounts.windows) || 0) > 0 || ((p.osCounts && p.osCounts.macos) || 0) > 0);
    chartLegend.hidden = !(hasKnownOsSeries && points.length > 0);
    renderChartReadout();

    if (!points.length) {
      const msg = !seriesData
        ? (loading ? '正在加载趋势数据…' : '等待数据加载…')
        : (query
          ? `没有包含设备 ID “${query}” 的快照记录。`
          : '当前时间范围内暂无采样数据。系统会在每个整点与半点自动记录在线机器数与设备 ID，也可点击「立即采集快照」立即写入一条测试记录。');
      chartBox.replaceChildren(h('div', { className: 'admin-online__chart-empty' }, msg));
      return;
    }

    const chartWidth = Math.max(320, chartSize.width);
    const chartHeight = Math.max(220, chartSize.height);
    const maxVal = Math.max(1, ...points.map(p => p.onlineCount));
    const yStep = Math.max(1, Math.ceil(maxVal / 4));
    const yMax = Math.ceil(maxVal / yStep) * yStep;
    const yTicks = [];
    for (let v = 0; v <= yMax; v += yStep) yTicks.push(v);

    const padLeft = Math.max(36, String(yMax).length * 8 + 14);
    const padRight = 18;
    const padTop = 16;
    const padBottom = 32;
    const plotW = Math.max(40, chartWidth - padLeft - padRight);
    const plotH = Math.max(40, chartHeight - padTop - padBottom);
    const minT = points[0].sampledAt;
    const maxT = points[points.length - 1].sampledAt;
    const spanT = maxT - minT;
    const xOf = idx => points.length <= 1 || spanT === 0
      ? padLeft + plotW / 2
      : padLeft + ((points[idx].sampledAt - minT) / spanT) * plotW;
    const yOf = val => padTop + plotH - (val / yMax) * plotH;

    const coords = points.map((p, idx) => `${xOf(idx).toFixed(1)},${yOf(p.onlineCount).toFixed(1)}`);
    const baselineY = (padTop + plotH).toFixed(1);
    const active = getActivePoint();
    const effIdx = active ? active.idx : null;

    const svg = svgEl('svg', {
      viewBox: `0 0 ${chartWidth} ${chartHeight}`,
      role: 'img',
      'aria-label': '在线机器数量趋势图',
      tabindex: 0,
      onKeydown: event => {
        if (effIdx === null) return;
        if (event.key === 'ArrowLeft') { event.preventDefault(); activeIndex = Math.max(0, effIdx - 1); renderChart(); }
        else if (event.key === 'ArrowRight') { event.preventDefault(); activeIndex = Math.min(points.length - 1, effIdx + 1); renderChart(); }
        else if (event.key === 'Home') { event.preventDefault(); activeIndex = 0; renderChart(); }
        else if (event.key === 'End') { event.preventDefault(); activeIndex = points.length - 1; renderChart(); }
      }
    });

    svg.appendChild(svgEl('defs', null,
      svgEl('linearGradient', { id: 'adminOnlineAreaGrad', x1: '0', y1: '0', x2: '0', y2: '1' },
        svgEl('stop', { offset: '0%', 'stop-color': 'var(--accent)', 'stop-opacity': '0.26' }),
        svgEl('stop', { offset: '100%', 'stop-color': 'var(--accent)', 'stop-opacity': '0.02' })
      )
    ));

    yTicks.forEach(v => {
      const y = yOf(v);
      svg.appendChild(svgEl('g', null,
        svgEl('line', {
          x1: padLeft, x2: chartWidth - padRight, y1: y, y2: y,
          stroke: 'var(--line)', 'stroke-width': v === 0 ? 1.2 : 1,
          'stroke-dasharray': v === 0 ? undefined : '3 3'
        }),
        svgEl('text', {
          x: padLeft - 8, y, dy: '0.35em', 'text-anchor': 'end', fill: 'var(--muted)', 'font-size': 11
        }, String(v))
      ));
    });

    const xLabelIndices = [];
    const xLabelCount = Math.min(points.length, 5);
    for (let i = 0; i < xLabelCount; i++) {
      const idx = xLabelCount === 1 ? 0 : Math.round((i * (points.length - 1)) / (xLabelCount - 1));
      if (!xLabelIndices.includes(idx)) xLabelIndices.push(idx);
    }
    xLabelIndices.forEach(idx => {
      const label = spanT > 36 * HOUR_MS
        ? fmtBeijingShortDateTime(points[idx].sampledAt)
        : fmtBeijingTime(points[idx].sampledAt).slice(0, 5);
      svg.appendChild(svgEl('text', {
        x: xOf(idx), y: chartHeight - 10,
        'text-anchor': idx === 0 && points.length > 1 ? 'start' : (idx === points.length - 1 && points.length > 1 ? 'end' : 'middle'),
        fill: 'var(--muted)', 'font-size': 11
      }, label));
    });

    if (points.length > 1) {
      const areaPath = `M${xOf(0).toFixed(1)},${baselineY} L${coords.join(' L')} L${xOf(points.length - 1).toFixed(1)},${baselineY} Z`;
      svg.append(
        svgEl('path', { d: areaPath, fill: 'url(#adminOnlineAreaGrad)' }),
        svgEl('polyline', {
          points: coords.join(' '), fill: 'none', stroke: 'var(--accent)',
          'stroke-width': 2.2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round'
        })
      );
      if (hasKnownOsSeries) {
        const winCoords = points.map((p, idx) => `${xOf(idx).toFixed(1)},${yOf((p.osCounts && p.osCounts.windows) || 0).toFixed(1)}`);
        const macCoords = points.map((p, idx) => `${xOf(idx).toFixed(1)},${yOf((p.osCounts && p.osCounts.macos) || 0).toFixed(1)}`);
        svg.append(
          svgEl('polyline', {
            points: winCoords.join(' '), fill: 'none', stroke: 'var(--ok)',
            'stroke-width': 1.6, 'stroke-dasharray': '4 3', 'stroke-linejoin': 'round', 'stroke-linecap': 'round'
          }),
          svgEl('polyline', {
            points: macCoords.join(' '), fill: 'none', stroke: 'var(--workbench-secondary)',
            'stroke-width': 1.6, 'stroke-linejoin': 'round', 'stroke-linecap': 'round'
          })
        );
      }
    }

    if (effIdx !== null) {
      svg.appendChild(svgEl('line', {
        x1: xOf(effIdx), x2: xOf(effIdx), y1: padTop, y2: padTop + plotH,
        stroke: 'var(--muted)', 'stroke-width': 1, 'stroke-dasharray': '3 3'
      }));
    }
    if (points.length <= 160) {
      points.forEach((p, idx) => {
        svg.appendChild(svgEl('circle', {
          cx: xOf(idx), cy: yOf(p.onlineCount), r: points.length <= 48 ? 3.2 : 2.2,
          fill: p.source === 'manual' ? 'var(--busy)' : 'var(--accent)',
          stroke: 'var(--panel)', 'stroke-width': 1.2
        }));
      });
    }
    if (active && effIdx !== null) {
      const pt = active.point;
      svg.appendChild(svgEl('circle', {
        cx: xOf(effIdx), cy: yOf(pt.onlineCount), r: 5.2,
        fill: pt.source === 'manual' ? 'var(--busy)' : 'var(--accent)',
        stroke: 'var(--panel)', 'stroke-width': 2
      }));
      if (hasKnownOsSeries) {
        svg.append(
          svgEl('circle', {
            cx: xOf(effIdx), cy: yOf((pt.osCounts && pt.osCounts.windows) || 0), r: 3.8,
            fill: 'var(--ok)', stroke: 'var(--panel)', 'stroke-width': 1.5
          }),
          svgEl('circle', {
            cx: xOf(effIdx), cy: yOf((pt.osCounts && pt.osCounts.macos) || 0), r: 3.8,
            fill: 'var(--workbench-secondary)', stroke: 'var(--panel)', 'stroke-width': 1.5
          })
        );
      }
    }

    const pickNearest = clientX => {
      const rect = svg.getBoundingClientRect();
      const svgX = ((clientX - rect.left) / Math.max(1, rect.width)) * chartWidth;
      let best = 0;
      let bestDist = Infinity;
      for (let i = 0; i < points.length; i++) {
        const d = Math.abs(xOf(i) - svgX);
        if (d < bestDist) { bestDist = d; best = i; }
      }
      if (best !== activeIndex) {
        activeIndex = best;
        renderChart();
      }
    };

    svg.appendChild(svgEl('rect', {
      x: padLeft, y: padTop, width: plotW, height: plotH,
      fill: 'transparent', style: 'cursor:crosshair',
      onPointermove: event => pickNearest(event.clientX),
      onClick: event => pickNearest(event.clientX)
    }));

    chartBox.replaceChildren(svg);
  }

  function renderTable() {
    const items = (tableData && Array.isArray(tableData.items)) ? tableData.items : [];
    const total = tableData ? (tableData.total || 0) : 0;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const safePage = Math.min(page, totalPages);
    const peakForBar = Math.max(1, (tableData && tableData.summary && tableData.summary.peak) || 1);

    tableMeta.textContent = `共 ${formatNum(total)} 条记录`;
    tableBody.replaceChildren();

    if (!items.length) {
      tableBody.appendChild(h('tr', null,
        h('td', { colSpan: '7', className: 'admin-online__table-empty' }, loading ? '正在加载…' : '暂无符合条件的记录')
      ));
    } else {
      items.forEach(row => {
        const devIds = Array.isArray(row.deviceIds) ? row.deviceIds : [];
        const rowOsCounts = resolveOsCounts(devIds, row.deviceOs, row.osCounts);
        const rowOsTotal = rowOsCounts.windows + rowOsCounts.macos + rowOsCounts.unknown;
        const pct = row.onlineCount === 0 ? 0 : Math.max(4, Math.min(100, Math.round((row.onlineCount / peakForBar) * 100)));

        const osRowNodes = [];
        if (rowOsTotal > 0) {
          if (rowOsCounts.windows > 0) osRowNodes.push(makeOsTag('windows', rowOsCounts.windows));
          if (rowOsCounts.macos > 0) osRowNodes.push(makeOsTag('macos', rowOsCounts.macos));
          if (rowOsCounts.unknown > 0) osRowNodes.push(makeOsTag('unknown', rowOsCounts.unknown));
        }

        let devCellChild;
        if (devIds.length > 0) {
          devCellChild = h('div', { className: 'admin-online__devices-cell' },
            devIds.slice(0, 2).map(did => {
              const os = deviceOsValue(row.deviceOs, did);
              return h('span', { className: 'admin-online__device-chip', title: `${did} · ${osFullLabel(os)}` },
                makeOsTag(os),
                h('span', { className: 'admin-online__device-chip-id admin-mono' }, did)
              );
            }),
            h('button', {
              type: 'button',
              className: 'admin-btn admin-btn--small',
              onClick: () => openSnapshotModal(row)
            }, devIds.length > 2 ? `查看全部 (${devIds.length})` : '详情')
          );
        } else if (row.onlineCount > 0) {
          devCellChild = h('span', { className: 'admin-muted' }, '未记录（升级前数据）');
        } else {
          devCellChild = h('span', { className: 'admin-muted' }, '—');
        }

        const tr = h('tr', {
          draggable: true,
          className: draggingRowId === String(row.id) ? 'is-dragging' : ''
        },
          h('td', { className: 'admin-mono' }, `#${row.id}`),
          h('td', { className: 'admin-mono' },
            h('span', { className: 'admin-online__grip', title: '拖拽此时间点到右侧对比窗口', 'aria-hidden': 'true' }, '⋮⋮'),
            h('span', null, fmtBeijingDateTime(row.sampledAt))
          ),
          h('td', null,
            h('div', { className: 'admin-online__count-wrap' },
              h('span', { className: 'admin-online__count-cell' },
                h('strong', null, `${formatNum(row.onlineCount)} 台`),
                h('span', { className: 'admin-online__bar-track', 'aria-hidden': 'true' },
                  h('span', { className: 'admin-online__bar-fill', style: { width: `${pct}%` } })
                )
              ),
              osRowNodes.length ? h('div', { className: 'admin-online__os-row' }, osRowNodes) : null
            )
          ),
          h('td', null, devCellChild),
          h('td', null, h('span', { className: `admin-online__source-tag ${row.source === 'manual' ? 'is-manual' : 'is-auto'}` }, sourceLabel(row.source))),
          h('td', { className: 'admin-mono admin-muted' }, fmtBeijingDateTime(row.createdAt)),
          h('td', null,
            h('span', { className: 'admin-online__row-actions' },
              h('button', { type: 'button', className: 'admin-online__ghost-accent', onClick: () => addSnapshotToCompare(row) }, '对比'),
              h('button', {
                type: 'button',
                className: 'admin-online__ghost-danger',
                disabled: deletingId === String(row.id),
                onClick: () => void handleDeleteRow(row)
              }, '删除')
            )
          )
        );
        tr.addEventListener('dragstart', event => startSnapshotDrag(event, row, tr));
        tr.addEventListener('dragend', () => endSnapshotDrag(tr));
        tableBody.appendChild(tr);
      });
    }

    pagerInfo.textContent = `第 ${safePage} / ${totalPages} 页`;
    prevPageBtn.disabled = safePage <= 1;
    nextPageBtn.disabled = safePage >= totalPages;
  }

  // Data loading & actions
  async function loadTablePage(targetPage) {
    const rev = ++tableSeq;
    const params = buildQueryParams(PAGE_SIZE, (targetPage - 1) * PAGE_SIZE, true);
    const res = await Admin.apiFetch(`/api/v1/admin/online-machines?${params.toString()}`);
    if (rev !== tableSeq) return;
    if (!res.ok || !res.body) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) { showBlocked(res.message); return; }
      setNotice('error', res.message || '读取列表失败，请检查网络连接。');
      return;
    }
    tableData = res.body;
    renderTable();
  }

  async function loadData(silent, override) {
    const rev = ++loadSeq;
    const targetPage = (override && override.page) || page;
    if (!silent) {
      loading = true;
      refreshBtn.setLoading(true);
    }
    const seriesParams = buildQueryParams(SERIES_LIMIT, 0, false, override);
    const tableParams = buildQueryParams(PAGE_SIZE, (targetPage - 1) * PAGE_SIZE, true, override);
    const [seriesRes, tableRes] = await Promise.all([
      Admin.apiFetch(`/api/v1/admin/online-machines?${seriesParams.toString()}`),
      Admin.apiFetch(`/api/v1/admin/online-machines?${tableParams.toString()}`)
    ]);
    if (rev !== loadSeq) return;
    if (!silent) {
      loading = false;
      refreshBtn.setLoading(false);
    }
    for (const item of [seriesRes, tableRes]) {
      if (!item.ok) {
        if (Admin.handleAuthFailure(item)) return;
        if (item.forbidden) { showBlocked(item.message); return; }
        if (!silent) setNotice('error', item.message || '无法连接到后端接口，请检查网络或服务状态。');
        return;
      }
    }
    blockedMessage = '';
    blockedWrap.hidden = true;
    pageSection.hidden = false;
    seriesData = seriesRes.body;
    tableData = tableRes.body;
    clockOffsetMs = seriesData.serverNow - Date.now();
    lastLoadedAt = Date.now();
    points = (Array.isArray(seriesData.items) ? seriesData.items.slice() : []).sort((a, b) => a.sampledAt - b.sampledAt);
    activeIndex = null;
    if (!uniqueDefaultsApplied) {
      uniqueDefaultsApplied = true;
      if (!uniqueStartInput.value) uniqueStartInput.value = fmtBeijingInput(Math.max(0, seriesData.serverNow - DAY_MS));
      if (!uniqueEndInput.value) uniqueEndInput.value = fmtBeijingInput(seriesData.serverNow);
    }
    if (!silent) setNotice('', '');

    renderHeaderAndKpis();
    renderChart();
    renderTable();

    if ((!tableData.items || tableData.items.length === 0) && tableData.total > 0 && targetPage > 1) {
      page = Math.max(1, Math.ceil(tableData.total / PAGE_SIZE));
      void loadTablePage(page);
    }
  }

  async function handleUniqueQuery(event) {
    event.preventDefault();
    const rawStart = uniqueStartInput.value.trim();
    const from = rawStart ? parseBeijingInput(rawStart) : null;
    if (rawStart && from === null) {
      uniqueOutput.className = 'is-error';
      uniqueOutput.textContent = '请选择有效的开始时间。';
      return;
    }
    const to = parseBeijingInput(uniqueEndInput.value);
    if (to === null) {
      uniqueOutput.className = 'is-error';
      uniqueOutput.textContent = '请选择有效的结束时间。';
      return;
    }
    if (from !== null && from > to) {
      uniqueOutput.className = 'is-error';
      uniqueOutput.textContent = '开始时间不能晚于结束时间。';
      return;
    }
    const params = new URLSearchParams({ to: String(to) });
    if (from !== null) params.set('from', String(from));
    const rev = ++uniqueSeq;
    uniqueBtn.disabled = true;
    uniqueBtn.textContent = '统计中…';
    uniqueOutput.className = '';
    uniqueOutput.textContent = '正在统计…';
    const res = await Admin.apiFetch(`/api/v1/admin/online-machines/unique-devices?${params.toString()}`);
    if (rev !== uniqueSeq) return;
    uniqueBtn.disabled = false;
    uniqueBtn.textContent = '查询';
    if (!res.ok || !res.body || !Number.isInteger(res.body.uniqueDeviceCount)) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) { showBlocked(res.message); return; }
      uniqueOutput.className = 'is-error';
      uniqueOutput.textContent = res.message || '读取累计上线设备数失败。';
      return;
    }
    if (res.body.to !== to || (from !== null && res.body.from !== from)) {
      uniqueOutput.className = 'is-error';
      uniqueOutput.textContent = from !== null && (res.body.from === undefined || res.body.from === null)
        ? '当前后端版本暂不支持开始时间筛选，请先升级后端。'
        : '统计响应异常，请重试。';
      return;
    }
    const count = res.body.uniqueDeviceCount;
    const osSuffix = res.body.osCounts && count > 0 ? `（${formatOsCountsSummary(resolveOsCounts(null, null, res.body.osCounts))}）` : '';
    const rangeLabel = from !== null
      ? `${fmtBeijingDateTime(from)} 至 ${fmtBeijingDateTime(to)}`
      : `截至 ${fmtBeijingDateTime(to)}`;
    uniqueOutput.className = '';
    uniqueOutput.textContent = `${rangeLabel}，共记录到 ${formatNum(count)} 台设备${osSuffix}。`;
  }

  async function handleCreateSnapshot() {
    if (snapshotting) return;
    snapshotting = true;
    snapshotBtn.disabled = true;
    snapshotBtn.textContent = '采集中…';
    const res = await Admin.apiFetch('/api/v1/admin/online-machines/snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    snapshotting = false;
    snapshotBtn.disabled = false;
    snapshotBtn.textContent = '立即采集快照';
    if (!res.ok || !res.body) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) { showBlocked(res.message); return; }
      setNotice('error', res.message || '采集失败，请检查网络连接。');
      return;
    }
    page = 1;
    await loadData(true, { page: 1 });
    setNotice('ok', `已保存快照：${fmtBeijingDateTime(res.body.sampledAt)} · ${formatNum(res.body.onlineCount)} 台在线。`);
  }

  async function handleDeleteRow(row) {
    if (deletingId) return;
    const ok = await confirmAction(
      `确定删除 ${fmtBeijingDateTime(row.sampledAt)}（${formatNum(row.onlineCount)} 台）这条记录吗？`,
      '删除记录',
      { danger: true }
    );
    if (!ok) return;
    deletingId = String(row.id);
    renderTable();
    const res = await Admin.apiFetch(`/api/v1/admin/online-machines/${row.id}`, { method: 'DELETE' });
    deletingId = null;
    if (!res.ok) {
      renderTable();
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) { showBlocked(res.message); return; }
      setNotice('error', res.message || '删除失败，请检查网络连接。');
      return;
    }
    if (slotA && String(slotA.snapshot.id) === String(row.id)) { slotSeq.a++; slotA = null; }
    if (slotB && String(slotB.snapshot.id) === String(row.id)) { slotSeq.b++; slotB = null; }
    renderComparison();
    await loadData(true);
    setNotice('ok', `已删除记录 #${row.id}。`);
  }

  async function handleExportCsv() {
    if (exporting) return;
    exporting = true;
    exportBtn.disabled = true;
    exportBtn.textContent = '导出中…';
    try {
      const collected = [];
      let off = 0;
      let total = Infinity;
      while (off < total && off < EXPORT_MAX_ROWS) {
        const limit = Math.min(EXPORT_CHUNK_SIZE, EXPORT_MAX_ROWS - off);
        const params = buildQueryParams(limit, off, true);
        const res = await Admin.apiFetch(`/api/v1/admin/online-machines?${params.toString()}`);
        if (!res.ok || !res.body) {
          if (Admin.handleAuthFailure(res)) return;
          if (res.forbidden) { showBlocked(res.message); return; }
          setNotice('error', res.message || '导出失败，请检查网络连接。');
          return;
        }
        total = Number(res.body.total) || 0;
        const batch = Array.isArray(res.body.items) ? res.body.items : [];
        if (!batch.length) break;
        collected.push(...batch);
        off += batch.length;
      }
      if (!collected.length) {
        setNotice('info', '当前筛选结果为空，无需导出。');
        return;
      }
      const rows = [['ID', '统计时间(北京时间)', '在线机器数', 'Windows数', 'macOS数', '未知系统数', '在线设备ID', '设备系统', '采集方式', '写入时间(北京时间)']];
      for (const item of collected) {
        const devIds = Array.isArray(item.deviceIds) ? item.deviceIds : [];
        const counts = resolveOsCounts(devIds, item.deviceOs, item.osCounts);
        const osPairs = devIds.map(id => `${id}:${osFullLabel(deviceOsValue(item.deviceOs, id))}`).join('; ');
        rows.push([
          String(item.id),
          fmtBeijingDateTime(item.sampledAt),
          String(item.onlineCount),
          String(counts.windows),
          String(counts.macos),
          String(counts.unknown),
          devIds.join('; '),
          osPairs,
          sourceLabel(item.source),
          fmtBeijingDateTime(item.createdAt)
        ]);
      }
      const stamp = fmtBeijingDateTime(Date.now() + clockOffsetMs).replace(/[-: ]/g, '').slice(0, 14);
      downloadCsvFile(`web2term-online-machines-${stamp}.csv`, encodeCsv(rows));
      if (total > EXPORT_MAX_ROWS) {
        setNotice('info', `当前筛选共 ${formatNum(total)} 条记录，已导出前 ${formatNum(EXPORT_MAX_ROWS)} 条。`);
      }
    } finally {
      exporting = false;
      exportBtn.disabled = false;
      exportBtn.textContent = '导出 CSV';
    }
  }

  function applyDeviceQuery() {
    const trimmed = queryInput.value.trim();
    if (trimmed && (trimmed.length > ONLINE_MACHINE_DEVICE_QUERY_MAX_CHARS || !ONLINE_MACHINE_DEVICE_QUERY_PATTERN.test(trimmed))) {
      setNotice('error', '设备 ID 只能包含十六进制字符和连字符（最多 36 位）。');
      return;
    }
    query = trimmed;
    page = 1;
    void loadData(false, { query: trimmed, page: 1 });
  }

  function bindGlobalModalsOnce() {
    devicesModalClose.addEventListener('click', () => { devicesModal.hidden = true; });
    devicesModal.addEventListener('click', event => {
      if (event.target === devicesModal) devicesModal.hidden = true;
    });
    devicesModalFilter.addEventListener('input', renderDevicesModal);
    devicesModalCopyAll.addEventListener('click', () => {
      if (!modalState) return;
      const needle = devicesModalFilter.value.trim().toLowerCase();
      const filtered = modalState.ids.filter(id => {
        if (modalOsFilter !== 'all' && deviceOsValue(modalState.deviceOs, id) !== modalOsFilter) return false;
        return !needle || id.toLowerCase().includes(needle);
      });
      if (filtered.length) void flashCopy(filtered.join('\n'), devicesModalCopyAll, `复制全部 ID (${filtered.length})`);
    });

    compareSwapBtn.addEventListener('click', () => {
      slotSeq.a++; slotSeq.b++;
      const prevA = slotA;
      slotA = slotB;
      slotB = prevA;
      renderComparison();
    });
    compareClearBtn.addEventListener('click', () => {
      slotSeq.a++; slotSeq.b++;
      slotA = null;
      slotB = null;
      renderComparison();
    });
    compareCloseBtn.addEventListener('click', () => setCompareOpen(false));
    compareTabDiffBtn.addEventListener('click', () => { compareTab = 'diff'; renderComparison(); });
    compareTabSameBtn.addEventListener('click', () => { compareTab = 'same'; renderComparison(); });
    compareSubAllBtn.addEventListener('click', () => { compareDiffScope = 'all'; renderComparison(); });
    compareSubOnlyABtn.addEventListener('click', () => { compareDiffScope = 'onlyA'; renderComparison(); });
    compareSubOnlyBBtn.addEventListener('click', () => { compareDiffScope = 'onlyB'; renderComparison(); });
    compareFilterInput.addEventListener('input', renderComparison);
    compareCopyBtn.addEventListener('click', () => {
      const entries = getVisibleCompareEntries(currentCompareDiff());
      if (entries.length) void flashCopy(entries.map(e => e.id).join('\n'), compareCopyBtn, '复制结果');
    });
    compareExportBtn.addEventListener('click', () => {
      const diff = currentCompareDiff();
      if (!diff || !slotA || !slotB) return;
      const mergedOs = mergeCompareDeviceOs(slotA.snapshot, slotB.snapshot);
      const timeA = fmtBeijingDateTime(slotA.snapshot.sampledAt);
      const timeB = fmtBeijingDateTime(slotB.snapshot.sampledAt);
      const rows = [['设备ID', '系统', '对比结论', `时间点A(${timeA})`, `时间点B(${timeB})`]];
      const pushRow = (id, verdict, stA, stB) => rows.push([id, osFullLabel(deviceOsValue(mergedOs, id)), verdict, stA, stB]);
      diff.same.forEach(id => pushRow(id, '相同（A与B均在线）', '在线', '在线'));
      diff.onlyA.forEach(id => pushRow(id, '不同（仅时间点A在线）', '在线', '离线'));
      diff.onlyB.forEach(id => pushRow(id, '不同（仅时间点B在线）', '离线', '在线'));
      downloadCsvFile(`web2term-compare-${slotA.snapshot.id}-vs-${slotB.snapshot.id}.csv`, encodeCsv(rows));
    });

    [compareSlotAEl, compareSlotBEl].forEach(slotEl => {
      const slotKey = slotEl.dataset.slot;
      slotEl.addEventListener('dragenter', event => { event.preventDefault(); slotEl.classList.add('is-drag-over'); });
      slotEl.addEventListener('dragover', event => {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        slotEl.classList.add('is-drag-over');
      });
      slotEl.addEventListener('dragleave', event => {
        if (!slotEl.contains(event.relatedTarget)) slotEl.classList.remove('is-drag-over');
      });
      slotEl.addEventListener('drop', event => {
        event.preventDefault();
        slotEl.classList.remove('is-drag-over');
        compareAutoOpen = false;
        let snap = draggingSnapshot;
        if (!snap && event.dataTransfer) {
          const rawId = event.dataTransfer.getData('text/plain').trim();
          if (/^[1-9]\d{0,18}$/.test(rawId)) {
            snap = findCachedSnapshot(rawId) || { id: Number(rawId), sampledAt: 0, onlineCount: 0, source: 'auto', createdAt: 0 };
          }
        }
        if (snap) void assignCompareSlot(slotKey, snap);
      });
    });
  }

  function startTimers() {
    if (countdownTimer !== null) return;
    countdownTimer = window.setInterval(() => {
      if (Admin.state.loggedIn && Admin.state.section === 'online-machines' && !blockedMessage) {
        renderCountdown();
      }
    }, 1000);
    autoRefreshTimer = window.setInterval(() => {
      if (Admin.state.loggedIn && Admin.state.section === 'online-machines' && !blockedMessage && document.visibilityState === 'visible') {
        void loadData(true);
      }
    }, 30_000);
  }

  function stopTimers() {
    if (countdownTimer !== null) {
      window.clearInterval(countdownTimer);
      countdownTimer = null;
    }
    if (autoRefreshTimer !== null) {
      window.clearInterval(autoRefreshTimer);
      autoRefreshTimer = null;
    }
  }

  function mount(root) {
    refreshBtn = makeRefreshButton(() => void loadData(false));
    livePillText = h('span', null, '当前在线 — 台');
    livePill = h('button', {
      type: 'button',
      className: 'admin-online__live-pill',
      title: '点击查看当前在线设备 ID',
      disabled: true,
      onClick: openLiveDevicesModal
    }, h('span', { className: 'admin-online__live-dot', 'aria-hidden': 'true' }), livePillText);

    kpiCurrentVal = h('strong', { className: 'admin-online__kpi-value' }, '—');
    kpiLiveBtn = h('button', { type: 'button', className: 'admin-online__link', disabled: true, onClick: openLiveDevicesModal }, '查看设备 ID');
    kpiOsRow = h('div', { className: 'admin-online__os-row', hidden: true });
    kpiCurrentSub = h('span', { className: 'admin-online__kpi-sub' }, '桌面端 /ws/client-presence 连接');
    kpiPeakVal = h('strong', { className: 'admin-online__kpi-value' }, '—');
    kpiPeakSub = h('span', { className: 'admin-online__kpi-sub' }, '暂无峰值记录');
    kpiAvgVal = h('strong', { className: 'admin-online__kpi-value' }, '—');
    kpiAvgSub = h('span', { className: 'admin-online__kpi-sub' }, '共 0 条记录');
    kpiNextVal = h('strong', { className: 'admin-online__kpi-value' }, '—');
    kpiNextSub = h('span', { className: 'admin-online__kpi-sub' }, '每 30 分钟整点/半点保存');

    uniqueStartInput = h('input', { id: 'device-count-start', type: 'datetime-local', 'aria-label': '开始时间（北京时间）' });
    uniqueEndInput = h('input', { id: 'device-count-end', type: 'datetime-local', 'aria-label': '结束时间（北京时间）', required: true });
    uniqueBtn = h('button', { type: 'submit', className: 'admin-btn' }, '查询');
    uniqueOutput = h('output', { htmlFor: 'device-count-start device-count-end', role: 'status' }, '— 台');

    rangeButtons = RANGE_OPTIONS.map(opt => h('button', {
      type: 'button',
      'aria-pressed': String(range === opt.key),
      className: range === opt.key ? 'is-selected' : '',
      onClick: () => {
        range = opt.key;
        page = 1;
        rangeButtons.forEach((b, i) => {
          const active = RANGE_OPTIONS[i].key === range;
          b.classList.toggle('is-selected', active);
          b.setAttribute('aria-pressed', String(active));
        });
        if (range === 'custom') {
          customRangeBar.hidden = false;
          const nowMs = Date.now() + clockOffsetMs;
          if (!customFromInput.value) customFromInput.value = fmtBeijingInput(nowMs - DAY_MS);
          if (!customToInput.value) customToInput.value = fmtBeijingInput(nowMs);
          customFrom = parseBeijingInput(customFromInput.value);
          customTo = parseBeijingInput(customToInput.value);
        } else {
          customRangeBar.hidden = true;
          void loadData(false, { range, page: 1 });
        }
      }
    }, opt.label));

    sourceSelect = h('select', {
      'aria-label': '采集来源筛选',
      onChange: event => {
        source = event.target.value;
        page = 1;
        void loadData(false, { source, page: 1 });
      }
    },
      h('option', { value: 'all' }, '全部来源'),
      h('option', { value: 'auto' }, '仅定时（30分钟）'),
      h('option', { value: 'manual' }, '仅手动采集')
    );

    queryInput = h('input', {
      type: 'search',
      className: 'admin-mono',
      maxLength: String(ONLINE_MACHINE_DEVICE_QUERY_MAX_CHARS),
      placeholder: '按设备 ID 片段筛选…',
      'aria-label': '按设备 ID 片段筛选',
      onInput: () => {
        if (queryInput.value.trim() === '' && query !== '') {
          query = '';
          page = 1;
          void loadData(false, { query: '', page: 1 });
        }
      },
      onKeydown: event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          applyDeviceQuery();
        }
      }
    });

    compareToggleBtn = h('button', {
      type: 'button',
      className: 'admin-btn',
      onClick: () => setCompareOpen(!compareOpen)
    }, '快照对比 (0/2)');
    snapshotBtn = h('button', {
      type: 'button',
      className: 'admin-btn admin-btn--primary',
      onClick: () => void handleCreateSnapshot()
    }, '立即采集快照');
    exportBtn = h('button', {
      type: 'button',
      className: 'admin-btn',
      onClick: () => void handleExportCsv()
    }, '导出 CSV');

    customFromInput = h('input', { type: 'datetime-local', 'aria-label': '开始时间' });
    customToInput = h('input', { type: 'datetime-local', 'aria-label': '结束时间' });
    customRangeBar = h('div', { className: 'admin-online__custom-range', hidden: true },
      h('span', null, '北京时间区间：'),
      customFromInput,
      h('span', null, '至'),
      customToInput,
      h('button', {
        type: 'button',
        className: 'admin-btn',
        onClick: () => {
          const from = customFromInput.value ? parseBeijingInput(customFromInput.value) : null;
          const to = customToInput.value ? parseBeijingInput(customToInput.value) : null;
          if ((customFromInput.value && from === null) || (customToInput.value && to === null)) {
            setNotice('error', '请输入有效的北京时间区间。');
            return;
          }
          if (from !== null && to !== null && from > to) {
            setNotice('error', '开始时间不能晚于结束时间。');
            return;
          }
          customFrom = from;
          customTo = to;
          page = 1;
          void loadData(false, { range: 'custom', customFrom: from, customTo: to, page: 1 });
        }
      }, '应用筛选')
    );

    noticeEl = h('p', { className: 'admin-online__notice', hidden: true });
    chartReadout = h('div', { className: 'admin-online__readout' }, '等待数据加载…');
    chartDevicesBtn = h('button', {
      type: 'button',
      className: 'admin-btn admin-btn--small',
      hidden: true,
      onClick: () => void openChartDevicesModal()
    }, '查看该时刻设备 ID');
    chartCompareBtn = h('button', {
      type: 'button',
      className: 'admin-btn admin-btn--small admin-online__drag-btn',
      draggable: true,
      title: '点击加入或按住拖拽到对比窗口',
      hidden: true,
      onClick: () => {
        const active = getActivePoint();
        if (active) addSnapshotToCompare(active.point);
      }
    }, '拖入/加入对比');
    chartCompareBtn.addEventListener('dragstart', event => {
      const active = getActivePoint();
      if (active) startSnapshotDrag(event, active.point, null);
    });
    chartCompareBtn.addEventListener('dragend', () => endSnapshotDrag(null));

    chartLegend = h('div', { className: 'admin-online__chart-legend', 'aria-label': '趋势图图例', hidden: true },
      h('span', null, h('i', { className: 'is-total', 'aria-hidden': 'true' }), '总计'),
      h('span', null, h('i', { className: 'is-windows', 'aria-hidden': 'true' }), 'Windows'),
      h('span', null, h('i', { className: 'is-macos', 'aria-hidden': 'true' }), 'macOS')
    );
    chartBox = h('div', { className: 'admin-online__chart-box' },
      h('div', { className: 'admin-online__chart-empty' }, '等待数据加载…')
    );

    tableMeta = h('span', { className: 'admin-online__table-meta' }, '共 0 条记录');
    tableBody = h('tbody');
    pagerInfo = h('span', null, '第 1 / 1 页');
    prevPageBtn = h('button', {
      type: 'button',
      className: 'admin-btn admin-btn--small',
      disabled: true,
      onClick: () => {
        if (page > 1) { page--; void loadTablePage(page); }
      }
    }, '上一页');
    nextPageBtn = h('button', {
      type: 'button',
      className: 'admin-btn admin-btn--small',
      disabled: true,
      onClick: () => {
        const total = tableData ? (tableData.total || 0) : 0;
        const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
        if (page < totalPages) { page++; void loadTablePage(page); }
      }
    }, '下一页');

    blockedWrap = h('div', { style: { flex: '1', display: 'flex' }, hidden: true });
    pageSection = h('section', { className: 'admin-page admin-online' },
      h('header', { className: 'admin-page__header' },
        h('div', null, h('h1', null, '在线机器统计'), livePill),
        refreshBtn
      ),
      h('div', { className: 'admin-online__scroll' },
        h('section', { className: 'admin-online__kpis', 'aria-label': '关键指标' },
          h('article', { className: 'admin-online__kpi' },
            h('span', { className: 'admin-online__kpi-label' }, '当前在线机器（实时）'),
            h('div', { className: 'admin-online__kpi-row' }, kpiCurrentVal, kpiLiveBtn),
            kpiOsRow,
            kpiCurrentSub
          ),
          h('article', { className: 'admin-online__kpi' },
            h('span', { className: 'admin-online__kpi-label' }, '统计区间峰值'),
            kpiPeakVal,
            kpiPeakSub
          ),
          h('article', { className: 'admin-online__kpi' },
            h('span', { className: 'admin-online__kpi-label' }, '统计区间均值'),
            kpiAvgVal,
            kpiAvgSub
          ),
          h('article', { className: 'admin-online__kpi' },
            h('span', { className: 'admin-online__kpi-label' }, '下次自动统计'),
            kpiNextVal,
            kpiNextSub
          )
        ),
        h('section', { className: 'admin-online__panel', 'aria-labelledby': 'online-unique-heading' },
          h('div', { className: 'admin-online__panel-head' },
            h('h2', { id: 'online-unique-heading' }, '累计上线设备'),
            h('form', {
              id: 'device-count-form',
              className: 'admin-online__unique-form',
              onSubmit: event => void handleUniqueQuery(event)
            },
              h('label', { htmlFor: 'device-count-start' }, '开始时间'),
              uniqueStartInput,
              h('label', { htmlFor: 'device-count-end' }, '结束时间'),
              uniqueEndInput,
              h('span', null, '（北京时间）'),
              uniqueBtn
            )
          ),
          h('div', { className: 'admin-online__unique-readout' },
            uniqueOutput,
            h('span', { className: 'admin-online__kpi-sub' }, '统计所选时间区间（北京时间，含起止时刻）内的自动和手动快照；留空开始时间则统计截止时间及之前的全部记录。同一设备 ID 只计一次。')
          )
        ),
        h('section', { className: 'admin-online__panel', 'aria-label': '筛选与趋势' },
          h('div', { className: 'admin-online__toolbar' },
            h('div', { className: 'admin-online__toolbar-group' },
              h('div', { className: 'admin-tabs', role: 'group', 'aria-label': '时间范围' }, rangeButtons),
              sourceSelect,
              h('div', { className: 'admin-online__search' },
                queryInput,
                h('button', { type: 'button', className: 'admin-btn', onClick: applyDeviceQuery }, '筛选')
              )
            ),
            h('div', { className: 'admin-online__toolbar-group' }, compareToggleBtn, snapshotBtn, exportBtn)
          ),
          customRangeBar,
          noticeEl,
          h('div', { className: 'admin-online__panel-head' },
            h('h2', null, '在线机器数量变化趋势'),
            h('div', { className: 'admin-online__readout-wrap' }, chartReadout, chartDevicesBtn, chartCompareBtn)
          ),
          chartLegend,
          chartBox
        ),
        h('section', { className: 'admin-online__panel', 'aria-label': '历史采样明细' },
          h('div', { className: 'admin-online__panel-head' },
            h('h2', null, '历史采样记录'),
            tableMeta
          ),
          h('div', { className: 'admin-online__table-wrap' },
            h('table', { className: 'admin-online__table' },
              h('thead', null,
                h('tr', null,
                  h('th', null, 'ID'),
                  h('th', null, '统计时间（北京时间）'),
                  h('th', null, '在线机器数'),
                  h('th', null, '在线设备 ID'),
                  h('th', null, '采集方式'),
                  h('th', null, '记录写入时间'),
                  h('th', null, '操作')
                )
              ),
              tableBody
            )
          ),
          h('div', { className: 'admin-online__pager' },
            pagerInfo,
            h('div', { className: 'admin-online__pager-buttons' }, prevPageBtn, nextPageBtn)
          )
        )
      )
    );

    root.replaceChildren(pageSection, blockedWrap);
    bindGlobalModalsOnce();
    if (window.ResizeObserver) {
      chartObserver = new ResizeObserver(entries => {
        const entry = entries[0];
        if (!entry) return;
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0 && (Math.abs(width - chartSize.width) > 1 || Math.abs(height - chartSize.height) > 1)) {
          chartSize = { width: Math.round(width), height: Math.round(height) };
          if (seriesData) renderChart();
        }
      });
      chartObserver.observe(chartBox);
    }
    renderTable();
  }

  Admin.registerSection('online-machines', {
    mount,
    onShow() {
      startTimers();
      if (!blockedMessage && Date.now() - lastLoadedAt > 30_000) {
        void loadData(lastLoadedAt > 0);
      }
    },
    onReset() {
      stopTimers();
      loadSeq++;
      tableSeq++;
      uniqueSeq++;
      slotSeq.a++;
      slotSeq.b++;
      blockedMessage = '';
      seriesData = null;
      tableData = null;
      points = [];
      activeIndex = null;
      lastLoadedAt = 0;
      modalState = null;
      compareOpen = false;
      compareAutoOpen = false;
      slotA = null;
      slotB = null;
      devicesModal.hidden = true;
      compareWindow.hidden = true;
      delete compareWindow.dataset.hiddenByRoute;
      uniqueDefaultsApplied = false;
      if (uniqueOutput) { uniqueOutput.className = ''; uniqueOutput.textContent = '— 台'; }
      if (uniqueStartInput) uniqueStartInput.value = '';
      if (uniqueEndInput) uniqueEndInput.value = '';
      if (blockedWrap) blockedWrap.hidden = true;
      if (pageSection) pageSection.hidden = false;
      setNotice('', '');
      updateCompareToggleLabel();
      renderHeaderAndKpis();
      renderChart();
      renderTable();
    }
  });
})();

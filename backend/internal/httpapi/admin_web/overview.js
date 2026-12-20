(() => {
  const { h, setChildren, addChildren, svgEl, makeIcon, makeRefreshButton, makeBlockedView, formatNum, beijingDay, RELEASE_NOTE_PLATFORM_LABELS } = Admin;

  let container = null;
  let refreshBtn = null;
  let onlineBtn = null;
  let subtitleEl = null;
  let errorWrap = null;
  let bodyWrap = null;
  let blockedWrap = null;

  let requestSeq = 0;
  let stats = null;
  let loading = false;
  let loadedAt = 0;
  let period = 30;
  let sortByReads = false;
  let selectedVersionId = null;
  let hoverIdx = null;
  let focusIdx = null;
  let plotObserver = null;
  let plotSize = { width: 720, height: 200 };
  let activeChartUpdate = null;

  const percent = (count, total) => total ? `${Math.round((count / total) * 1000) / 10}%` : '—';

  function buildTileGroup(title, iconName, tiles) {
    return h('section', { className: 'admin-overview__group', 'aria-label': title },
      h('h2', null, iconName ? makeIcon(iconName, 16) : null, title),
      h('div', { className: 'admin-overview__tiles' },
        tiles.map(tile => {
          const content = [
            h('span', { className: 'admin-tile__label' }, tile.label),
            h('strong', { className: 'admin-tile__value' }, tile.value === null || tile.value === undefined ? '—' : formatNum(tile.value)),
            tile.hint ? h('span', { className: `admin-tile__hint${tile.value === null || tile.value === undefined ? ' is-unavailable' : ''}` }, tile.hint) : null,
            iconName && tile.jump ? makeIcon('ChevronRight', 13) : null
          ];
          if (tile.jump) {
            return h('button', {
              type: 'button',
              className: `admin-tile is-link${tile.tone === 'attention' && (tile.value || 0) > 0 ? ' is-attention' : ''}`,
              onClick: () => Admin.jump(tile.jump)
            }, content);
          }
          return h('div', { className: 'admin-tile', title: tile.hint || undefined }, content);
        })
      )
    );
  }

  function renderDailyBars(days, releases) {
    const releaseDays = new Map();
    for (const note of releases) {
      const day = beijingDay(note.publishedAt);
      const list = releaseDays.get(day) || [];
      list.push(`${RELEASE_NOTE_PLATFORM_LABELS[note.platform] || note.platform} v${note.version}`);
      releaseDays.set(day, list);
    }

    const plotEl = h('div', { className: 'admin-chart__plot' });
    const readoutEl = h('div', { className: 'admin-trend__readout' });
    const hasReleaseMarker = days.some(day => releaseDays.has(day.date));

    const drawSvg = () => {
      const width = Math.max(300, plotSize.width);
      const height = Math.max(170, plotSize.height);
      const maxVal = Math.max(1, ...days.map(item => item.count));
      const step = Math.ceil(maxVal / 3);
      const scaleMax = Math.ceil(maxVal / step) * step;
      const ticks = [];
      for (let v = 0; v <= scaleMax; v += step) ticks.push(v);

      const left = Math.max(28, String(scaleMax).length * 8 + 10);
      const right = 18;
      const top = 12;
      const bottom = 39;
      const plotW = Math.max(40, width - left - right);
      const plotH = Math.max(40, height - top - bottom);
      const slot = plotW / Math.max(1, days.length);
      const barW = Math.min(days.length <= 7 ? 44 : 28, slot * 0.66);
      const yOf = val => top + plotH - (val / scaleMax) * plotH;
      const centerOf = idx => left + (idx + 0.5) * slot;
      const cursor = hoverIdx !== null ? hoverIdx : (focusIdx !== null ? focusIdx : days.length - 1);

      const dateLabels = new Set();
      for (let i = 0; i < 5; i++) {
        dateLabels.add(Math.round((i * (days.length - 1)) / 4));
      }

      const svg = svgEl('svg', {
        viewBox: `0 0 ${width} ${height}`,
        role: 'group',
        'aria-label': `近 ${days.length} 天每日首次阅读的机器数`,
        onMouseleave: () => {
          hoverIdx = null;
          if (activeChartUpdate) activeChartUpdate();
        }
      });

      for (const value of ticks) {
        const y = yOf(value);
        svg.append(
          svgEl('line', {
            x1: left, x2: width - right, y1: y, y2: y,
            class: value === 0 ? 'admin-chart__baseline' : 'admin-chart__grid'
          }),
          svgEl('text', {
            x: left - 6, y, dy: '0.32em', 'text-anchor': 'end', class: 'admin-chart__tick'
          }, String(value))
        );
      }

      days.forEach((item, idx) => {
        const hVal = Math.max(0, (item.count / scaleMax) * plotH);
        if (hVal > 0) {
          const x = left + idx * slot + (slot - barW) / 2;
          const r = Math.min(4, barW / 2, hVal);
          const base = top + plotH;
          const d = `M${x},${base}V${base - hVal + r}Q${x},${base - hVal} ${x + r},${base - hVal}H${x + barW - r}Q${x + barW},${base - hVal} ${x + barW},${base - hVal + r}V${base}Z`;
          svg.appendChild(svgEl('path', {
            d,
            class: `admin-chart__bar${cursor === idx ? ' is-active' : ''}`
          }));
        }
        if (releaseDays.has(item.date)) {
          svg.appendChild(svgEl('circle', {
            cx: centerOf(idx), cy: height - bottom + 10, r: 3, fill: 'var(--ok)'
          }));
        }
      });

      days.forEach((item, idx) => {
        if (dateLabels.has(idx)) {
          svg.appendChild(svgEl('text', {
            x: centerOf(idx), y: height - 8, 'text-anchor': 'middle', class: 'admin-chart__tick'
          }, item.date.slice(5)));
        }
      });

      const hitNodes = [];
      days.forEach((item, idx) => {
        const rect = svgEl('rect', {
          x: left + idx * slot,
          y: top,
          width: slot,
          height: plotH + 16,
          fill: 'transparent',
          tabindex: idx === (focusIdx !== null ? focusIdx : days.length - 1) ? 0 : -1,
          'aria-label': `${item.date}：首次阅读 ${item.count} 台 ${(releaseDays.get(item.date) || []).join('、')}`,
          onMouseenter: () => {
            hoverIdx = idx;
            updateVisuals();
          },
          onFocus: () => {
            hoverIdx = null;
            focusIdx = idx;
            updateVisuals();
          },
          onBlur: () => {
            focusIdx = null;
            updateVisuals();
          },
          onKeydown: event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const nextIdx = event.key === 'ArrowLeft' ? idx - 1 : idx + 1;
            if (nextIdx >= 0 && nextIdx < hitNodes.length) {
              hitNodes[nextIdx].focus();
            }
          }
        });
        hitNodes.push(rect);
        svg.appendChild(rect);
      });

      plotEl.replaceChildren(svg);

      const active = days[cursor];
      readoutEl.replaceChildren();
      if (active) {
        addChildren(readoutEl,
          h('span', null, `${active.date.slice(5)}　首次阅读 `, h('strong', null, `${formatNum(active.count)} 台`)),
          hasReleaseMarker ? h('span', { className: 'admin-trend__marker' },
            releaseDays.has(active.date) ? `发布 ${releaseDays.get(active.date).join('、')}` : `最近 ${releases.length} 条说明的发布日`
          ) : null
        );
      }
    };

    const updateVisuals = () => {
      const cursor = hoverIdx !== null ? hoverIdx : (focusIdx !== null ? focusIdx : days.length - 1);
      const bars = plotEl.querySelectorAll('.admin-chart__bar');
      // Only re-toggle active classes cheaply if bars map 1:1; otherwise redraw.
      if (bars.length === days.filter(d => d.count > 0).length) {
        let bIdx = 0;
        days.forEach((item, idx) => {
          if (item.count > 0) {
            bars[bIdx].classList.toggle('is-active', idx === cursor);
            bIdx++;
          }
        });
      }
      const active = days[cursor];
      readoutEl.replaceChildren();
      if (active) {
        addChildren(readoutEl,
          h('span', null, `${active.date.slice(5)}　首次阅读 `, h('strong', null, `${formatNum(active.count)} 台`)),
          hasReleaseMarker ? h('span', { className: 'admin-trend__marker' },
            releaseDays.has(active.date) ? `发布 ${releaseDays.get(active.date).join('、')}` : `最近 ${releases.length} 条说明的发布日`
          ) : null
        );
      }
    };

    activeChartUpdate = updateVisuals;
    drawSvg();

    if (plotObserver) {
      plotObserver.disconnect();
      plotObserver = null;
    }
    if (window.ResizeObserver) {
      plotObserver = new ResizeObserver(entries => {
        const entry = entries[0];
        if (!entry) return;
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0 && (Math.abs(width - plotSize.width) > 1 || Math.abs(height - plotSize.height) > 1)) {
          plotSize = { width, height };
          drawSvg();
        }
      });
      plotObserver.observe(plotEl);
    }

    const tableRows = days.map(item =>
      h('tr', null,
        h('td', null, item.date),
        h('td', null, (releaseDays.get(item.date) || []).join('、')),
        h('td', null, String(item.count))
      )
    );

    return h('figure', { className: 'admin-chart' },
      plotEl,
      readoutEl,
      h('details', { className: 'admin-chart__table' },
        h('summary', null, '查看数据表'),
        h('table', null,
          h('thead', null, h('tr', null, h('th', null, '日期'), h('th', null, '近期发布'), h('th', null, '首次阅读（台）'))),
          h('tbody', null, tableRows)
        )
      )
    );
  }

  function renderVersionReach(machines) {
    const { noteReach, total } = machines;
    const notes = sortByReads ? [...noteReach].sort((a, b) => b.readCount - a.readCount) : noteReach;
    const selected = notes.find(item => String(item.id) === String(selectedVersionId)) || notes[0] || null;
    const maxVal = Math.max(1, ...notes.map(item => item.readCount));
    const step = 10 ** Math.floor(Math.log10(maxVal));
    const ceiling = Math.ceil(maxVal / step) * step;

    const section = h('section', { className: 'admin-versions', 'aria-label': '近期版本阅读覆盖' },
      h('div', { className: 'admin-report-heading' },
        h('h2', null, notes.length ? `最近 ${notes.length} 条更新说明的阅读覆盖` : '近期版本阅读覆盖'),
        notes.length > 1 ? h('div', { className: 'admin-tabs', role: 'group', 'aria-label': '版本排序' },
          h('button', {
            type: 'button',
            className: !sortByReads ? 'is-selected' : '',
            'aria-pressed': String(!sortByReads),
            onClick: () => { sortByReads = false; renderStats(); }
          }, '按发布'),
          h('button', {
            type: 'button',
            className: sortByReads ? 'is-selected' : '',
            'aria-pressed': String(sortByReads),
            onClick: () => { sortByReads = true; renderStats(); }
          }, '按已读')
        ) : null
      )
    );

    if (!selected) {
      section.appendChild(h('p', { className: 'admin-empty' }, '还没有已发布的更新说明'));
      return section;
    }

    const listEl = h('div', { className: 'admin-version-list', role: 'group', 'aria-label': `最近 ${notes.length} 条更新说明` },
      h('div', { className: 'admin-version-head' },
        h('span', null, '版本和平台'),
        h('span', null, '发布日期'),
        h('span', { className: 'admin-version__scale' }, h('span', null, '0'), h('span', null, `${formatNum(ceiling)} 台`)),
        h('span', null, '已读'),
        h('span', null, '覆盖率')
      ),
      notes.map(note => {
        const isSelected = String(note.id) === String(selected.id);
        return h('button', {
          type: 'button',
          className: 'admin-version-row',
          title: note.title,
          'aria-pressed': String(isSelected),
          onClick: () => { selectedVersionId = String(note.id); renderStats(); }
        },
          h('strong', null, `v${note.version}`, h('small', null, RELEASE_NOTE_PLATFORM_LABELS[note.platform] || note.platform)),
          h('time', null, beijingDay(note.publishedAt)),
          h('span', { className: 'admin-version__track', 'aria-hidden': 'true' },
            h('i', { style: { width: `${(note.readCount / ceiling) * 100}%` } })
          ),
          h('span', null, `${formatNum(note.readCount)} 台`),
          h('span', null, percent(note.readCount, total))
        );
      })
    );

    let matrixBlock = null;
    if (total > 0) {
      const cells = Math.min(total, 100);
      const filled = (selected.readCount / total) * cells;
      const cellNodes = [];
      for (let i = 0; i < cells; i++) {
        cellNodes.push(h('span', null, h('i', { style: { width: `${Math.max(0, Math.min(1, filled - i)) * 100}%` } })));
      }
      matrixBlock = h('div', null,
        h('div', { className: 'admin-version__matrix', 'aria-hidden': 'true' }, cellNodes),
        h('small', null, total <= 100 ? '每格代表 1 台机器' : '每格代表 1% 的机器')
      );
    }

    const inspector = h('aside', { className: 'admin-version__inspector', 'aria-label': '版本阅读详情', 'aria-live': 'polite' },
      h('div', null,
        h('h3', null, `v${selected.version} · ${RELEASE_NOTE_PLATFORM_LABELS[selected.platform] || selected.platform}`),
        h('p', { className: 'admin-version__title', title: selected.title }, selected.title),
        h('strong', { className: 'admin-version__rate' }, percent(selected.readCount, total)),
        h('p', null, `${formatNum(selected.readCount)} / ${formatNum(total)} 台读过本版说明`)
      ),
      matrixBlock,
      h('div', null,
        h('p', null, `发布日期　${beijingDay(selected.publishedAt)}`),
        total > 0 ? h('p', null, `未读本版　${formatNum(total - selected.readCount)} 台`) : null,
        h('p', null, '统计范围：读过任一版说明的机器'),
        h('button', {
          type: 'button',
          className: 'admin-btn',
          onClick: () => Admin.jump({ section: 'release-notes', status: 1, noteId: String(selected.id) })
        }, makeIcon('SquarePen', 14), '编辑更新说明')
      )
    );

    section.appendChild(h('div', { className: 'admin-versions__body' }, listEl, inspector));
    return section;
  }

  function renderStats() {
    if (!stats) {
      setChildren(bodyWrap, loading ? h('p', { className: 'admin-empty', role: 'status' }, '正在加载…') : null);
      onlineBtn.hidden = true;
      return;
    }

    onlineBtn.hidden = false;
    const onlineCount = stats.onlineDesktopDevices === undefined ? null : stats.onlineDesktopDevices;
    if (onlineCount !== null && onlineCount > 0) onlineBtn.dataset.online = '';
    else delete onlineBtn.dataset.online;
    onlineBtn.title = onlineCount === null ? '当前后端版本不支持此统计' : '查看在线机器统计';
    onlineBtn.textContent = onlineCount === null ? '在线设备 —' : `${formatNum(onlineCount)} 台在线`;

    subtitleEl.textContent = loadedAt
      ? `更新于 ${new Date(loadedAt).toLocaleTimeString('zh-CN', { hour12: false })}`
      : '后端运行情况一览';

    const { machines, users, releaseNotes, feedback } = stats;
    const days = (machines.dailyNew || []).slice(-period);
    const totalNew = days.reduce((sum, item) => sum + item.count, 0);

    const trendMain = h('section', { className: 'admin-trend__main' },
      h('div', { className: 'admin-report-heading' },
        h('h2', null, '首次阅读更新说明的机器'),
        h('div', { className: 'admin-tabs', role: 'group', 'aria-label': '首读统计周期' },
          [7, 30].map(val => h('button', {
            type: 'button',
            'aria-pressed': String(period === val),
            className: period === val ? 'is-selected' : '',
            onClick: () => {
              period = val;
              hoverIdx = null;
              focusIdx = null;
              renderStats();
            }
          }, `${val} 天`))
        )
      ),
      days.length ? [
        h('div', { className: 'admin-trend__total' },
          h('strong', null, formatNum(totalNew)), ' 台',
          h('span', null, `${days[0].date.slice(5)} 至 ${days[days.length - 1].date.slice(5)} · 北京时间`)
        ),
        renderDailyBars(days, machines.noteReach || [])
      ] : h('p', { className: 'admin-empty' }, '暂无每日首读数据')
    );

    const online7d = users.online7d !== undefined ? users.online7d : (users.active7d || 0);
    const trendSummary = h('aside', { className: 'admin-trend__summary', 'aria-label': '运营摘要' },
      h('button', { type: 'button', onClick: () => Admin.jump({ section: 'machines' }) },
        h('span', null, '读过更新说明', makeIcon('ChevronRight', 15)),
        h('strong', null, `${formatNum(machines.total)} 台`),
        h('span', null, `近 7 天 ${machines.read7d} 台 · 近 30 天 ${machines.read30d} 台`)
      ),
      h('button', { type: 'button', onClick: () => Admin.jump({ section: 'users', enabled: null }) },
        h('span', null, '用户总数', makeIcon('ChevronRight', 15)),
        h('strong', null, formatNum(users.total)),
        h('span', null, `近 7 天新增 ${users.new7d} 人 · 上线 ${online7d} 人`)
      ),
      h('button', { type: 'button', onClick: () => Admin.jump({ section: 'release-notes', status: 1 }) },
        h('span', null, '已发布更新说明', makeIcon('ChevronRight', 15)),
        h('strong', null, `${formatNum(releaseNotes.published)} 条`),
        h('span', null, `预约 ${releaseNotes.scheduled} 份 · 草稿 ${releaseNotes.drafts} 份`)
      )
    );

    const queueItems = [];
    if (feedback.pending > 0) {
      queueItems.push(h('button', { type: 'button', onClick: () => Admin.jump({ section: 'feedback', status: 0 }) },
        makeIcon('MessageSquare', 14), `待处理反馈 ${feedback.pending} 条`));
    }
    if (feedback.inProgress > 0) {
      queueItems.push(h('button', { type: 'button', onClick: () => Admin.jump({ section: 'feedback', status: 1 }) },
        makeIcon('MessageSquare', 14), `处理中 ${feedback.inProgress} 条`));
    }
    if (releaseNotes.drafts > 0) {
      queueItems.push(h('button', { type: 'button', onClick: () => Admin.jump({ section: 'release-notes', status: 0 }) },
        makeIcon('SquarePen', 14), `更新说明草稿 ${releaseNotes.drafts} 份`));
    }

    const metricsGrid = h('div', { className: 'admin-overview__metrics' },
      buildTileGroup('反馈', 'MessageSquare', [
        { label: '待处理', value: feedback.pending, jump: { section: 'feedback', status: 0 }, tone: 'attention' },
        { label: '处理中', value: feedback.inProgress, jump: { section: 'feedback', status: 1 } },
        { label: '近 7 天新增', value: feedback.new7d, jump: { section: 'feedback', status: null } },
        { label: '累计', value: feedback.total, jump: { section: 'feedback', status: null } }
      ]),
      buildTileGroup('用户', 'UserRound', [
        { label: '用户总数', value: users.total, jump: { section: 'users', enabled: null } },
        { label: '近 7 天新增', value: users.new7d },
        { label: '近 7 天上线', value: online7d, hint: '按最近上线时间统计' },
        { label: '已禁用', value: users.disabled, jump: { section: 'users', enabled: false } }
      ]),
      buildTileGroup('更新说明', 'FileText', [
        { label: '已发布', value: releaseNotes.published, jump: { section: 'release-notes', status: 1 } },
        { label: '预约中', value: releaseNotes.scheduled, jump: { section: 'release-notes', status: 1 } },
        { label: '草稿', value: releaseNotes.drafts, jump: { section: 'release-notes', status: 0 } },
        { label: '已下线', value: releaseNotes.offline, jump: { section: 'release-notes', status: 2 } }
      ]),
      buildTileGroup('客户端', 'Monitor', [
        { label: '已读机器总数', value: machines.total, jump: { section: 'machines' } },
        { label: '近 7 天看过', value: machines.read7d, jump: { section: 'machines' } },
        { label: '近 30 天看过', value: machines.read30d, jump: { section: 'machines' } },
        {
          label: '在线桌面设备',
          value: onlineCount,
          jump: { section: 'online-machines' },
          hint: onlineCount === null ? '当前后端版本不支持此统计' : '正在运行并连接到后端的 Web2Term 桌面设备'
        }
      ])
    );

    setChildren(bodyWrap,
      h('div', { className: 'admin-trend' }, trendMain, trendSummary),
      queueItems.length ? h('div', { className: 'admin-trend__queue' }, queueItems) : null,
      renderVersionReach(machines),
      h('details', { className: 'admin-overview__more' },
        h('summary', null, '全部统计'),
        metricsGrid
      )
    );
  }

  function showBlocked(message) {
    blockedWrap.replaceChildren(makeBlockedView('无法读取概览', message, '', () => {
      blockedWrap.hidden = true;
      pageSection.hidden = false;
      void load();
    }));
    pageSection.hidden = true;
    blockedWrap.hidden = false;
  }

  async function load() {
    const rev = ++requestSeq;
    loading = true;
    refreshBtn.setLoading(true);
    errorWrap.replaceChildren();
    if (!stats) renderStats();
    const res = await Admin.apiFetch('/api/v1/admin/stats');
    if (rev !== requestSeq) return;
    loading = false;
    refreshBtn.setLoading(false);
    if (!res.ok) {
      if (Admin.handleAuthFailure(res)) return;
      if (res.forbidden) {
        showBlocked(res.message);
        return;
      }
      errorWrap.replaceChildren(
        h('div', { className: 'admin-error', role: 'alert' },
          res.message,
          h('button', { type: 'button', className: 'admin-btn admin-btn--small', onClick: () => void load() }, '重试')
        )
      );
      if (!stats) bodyWrap.replaceChildren();
      return;
    }
    blockedWrap.hidden = true;
    pageSection.hidden = false;
    stats = res.body;
    loadedAt = Date.now();
    renderStats();
  }

  let pageSection = null;

  function mount(root) {
    container = root;
    onlineBtn = h('button', {
      type: 'button',
      className: 'admin-overview__online',
      hidden: true,
      onClick: () => Admin.jump({ section: 'online-machines' })
    });
    subtitleEl = h('p', { className: 'admin-muted' }, '后端运行情况一览');
    refreshBtn = makeRefreshButton(() => void load());
    errorWrap = h('div');
    bodyWrap = h('div', { className: 'admin-overview__scroll' });
    blockedWrap = h('div', { style: { flex: '1', display: 'flex' }, hidden: true });

    pageSection = h('section', { className: 'admin-page admin-overview' },
      h('header', { className: 'admin-page__header' },
        h('div', null, h('h1', null, '运营概览'), onlineBtn, subtitleEl),
        refreshBtn
      ),
      errorWrap,
      bodyWrap
    );

    container.replaceChildren(pageSection, blockedWrap);
  }

  Admin.registerSection('overview', {
    mount,
    onShow() {
      if (Date.now() - loadedAt > 30_000) void load();
    },
    onReset() {
      requestSeq++;
      stats = null;
      loadedAt = 0;
      hoverIdx = null;
      focusIdx = null;
      selectedVersionId = null;
      if (plotObserver) {
        plotObserver.disconnect();
        plotObserver = null;
      }
      if (blockedWrap) blockedWrap.hidden = true;
      if (pageSection) pageSection.hidden = false;
      if (errorWrap) errorWrap.replaceChildren();
      if (bodyWrap) bodyWrap.replaceChildren();
    }
  });
})();

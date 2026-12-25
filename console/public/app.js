/* AutoLoop 实时看板前端：零依赖、原生 JS。只读消费 /api/dashboard 与 /api/task
 * 信息架构：顶层菜单「当前的」/「历史的」；历史任务逐条概要，点击进入二级详情页（5 个页签）。
 * 图片展示：图片画廊按分组筛选 + 分页 + 大图灯箱（上一张 / 下一张 / 原图 / 键盘）。
 * 进行中任务：正在跑卡片与运行中任务行带流动光效（遵循 prefers-reduced-motion）。 */
(() => {
  'use strict';

  const state = {
    data: null, kernel: null, pollMs: 2000, lastFetch: 0, error: null,
    view: 'current',          // current | history | task
    historyTab: 'tasks',      // tasks | runs | cards
    runFilter: 'all',         // all | dev | review | watchdog | accept
    tokenWin: 'total',        // today | week | total
    taskId: null, detail: null, tab: 'overview',
    galleryFilter: 'all', galleryShown: 12, galleryList: [], fileCaps: {},
    lbList: [], lbIndex: 0, cardModal: null, roleSwitch: null, roleBusy: false,
    paused: false, dataHash: '', taskHash: '', topHash: '', lastRouteKey: '', timer: null,
    historyQuery: '', histComposing: false,
  };

  const $app = document.getElementById('app');
  const $top = document.getElementById('topbar');
  const $lb = document.getElementById('lightbox');
  const $lbImg = document.getElementById('lb-img');
  const $lbCap = document.getElementById('lb-cap');
  const $lbCount = document.getElementById('lb-count');
  const $lbOpen = document.getElementById('lb-open');
  const $lbState = document.getElementById('lb-state');
  const $lbPrev = document.getElementById('lb-prev');
  const $lbNext = document.getElementById('lb-next');
  const $cardModal = document.getElementById('card-modal');
  const $cardModalBody = document.getElementById('card-modal-body');

  /* ============================== formatters ============================== */
  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC_MAP[c]); }
  function parseTs(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return v;
    const t = Date.parse(v);
    return isNaN(t) ? null : t;
  }
  function ms(v) { return parseTs(v) || 0; }
  function isoTime(v) {
    const t = parseTs(v);
    return t == null ? '' : new Date(t).toISOString();
  }
  function normQuery(s) {
    return String(s == null ? '' : s).replace(/[\u3000\t\r\n]+/g, ' ').trim().toLowerCase();
  }
  function queryTokens(q) {
    const n = normQuery(q);
    return n ? n.split(/\s+/).filter(Boolean) : [];
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function fmtTime(v, withDate = true) {
    const t = parseTs(v);
    if (t == null) return '—';
    const d = new Date(t);
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    return withDate ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}` : hm;
  }
  function fmtDur(sec) {
    if (sec == null || isNaN(sec)) return '—';
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    if (h) return `${h}小时${pad(m)}分`;
    if (m) return `${m}分${pad(s)}秒`;
    return `${s}秒`;
  }
  function agoText(sec) {
    if (sec == null || isNaN(sec)) return '—';
    sec = Math.max(0, Math.round(sec));
    if (sec < 60) return `${sec} 秒前`;
    if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`;
    if (sec < 86400) return `${Math.floor(sec / 3600)} 小时前`;
    return `${Math.floor(sec / 86400)} 天前`;
  }
  function fmtBytes(n) {
    if (n == null) return '—';
    if (n < 1024) return `${n} B`;
    if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1073741824) return `${(n / 1048576).toFixed(2)} MB`;
    return `${(n / 1073741824).toFixed(2)} GB`;
  }
  function clampText(t, n) {
    const s = String(t == null ? '' : t).replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n) + '…' : s;
  }
  function baseName(p) { return String(p || '').split('/').pop(); }
  function toolBreakdown(tools) {
    if (!tools) return '';
    return Object.entries(tools).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}×${v}`).join(' · ');
  }
  function fmtCredits(c) {
    if (c == null || isNaN(c)) return '—';
    const n = Number(c);
    if (n >= 100) return n.toFixed(0);
    if (n >= 10) return n.toFixed(1);
    return n.toFixed(3);
  }
  function fmtInt(n) {
    if (n == null || isNaN(n)) return '—';
    return Number(n).toLocaleString('en-US');
  }
  function fmtTok(n) {
    if (n == null || isNaN(n)) return '—';
    n = Number(n);
    if (n === 0) return '0';
    if (n < 1000) return String(Math.round(n));
    if (n < 1e6) return (n / 1e3).toFixed(n < 1e4 ? 2 : 1) + 'K';
    if (n < 1e9) return (n / 1e6).toFixed(n < 1e7 ? 2 : 1) + 'M';
    return (n / 1e9).toFixed(2) + 'B';
  }
  function fmtTokLong(n) { return n == null || isNaN(n) ? '—' : Number(n).toLocaleString('en-US'); }
  function pct(r) { return r == null || isNaN(r) ? '—' : (Number(r) * 100).toFixed(1) + '%'; }
  function usageShort(u) {
    if (!u) return '';
    const parts = [];
    if (u.credits != null) parts.push(`−${fmtCredits(u.credits)} 额度`);
    if (u.input || u.output) parts.push(`↑${fmtInt(u.input || 0)} ↓${fmtInt(u.output || 0)} tokens`);
    if (u.ratio != null) parts.push(`上下文 ${pct(u.ratio)}`);
    return parts.join(' · ');
  }

  /* ============================== badges ============================== */
  const STATE_META = {
    DEV: { label: 'DEV · 实现中', cls: 'st-dev' },
    REVIEW_PENDING: { label: 'REVIEW_PENDING · 待审核', cls: 'st-review' },
    ACCEPT_PENDING: { label: 'ACCEPT_PENDING · 待验收', cls: 'st-accept' },
    AWAITING_USER: { label: 'AWAITING_USER · 待终审', cls: 'st-await' },
    DONE: { label: 'DONE · 已完成', cls: 'st-done' },
    ASKED: { label: 'ASKED · 等答复', cls: 'st-asked' },
    ESCALATED: { label: 'ESCALATED · 已升级', cls: 'st-esc' },
    UNKNOWN: { label: 'UNKNOWN · 无状态记录', cls: 'st-unknown' },
  };
  function stateBadge(s) {
    const m = STATE_META[s] || { label: `${s || 'UNKNOWN'}`, cls: 'st-unknown' };
    return `<span class="badge ${m.cls}">${esc(m.label)}</span>`;
  }
  const AUTH_META = {
    strong: { label: '真实审核 · 证据充分', cls: 'auth-strong' },
    partial: { label: '有审核 · 证据不完整', cls: 'auth-partial' },
    bare: { label: '仅结论 · 无证据（疑似无脑通过）', cls: 'auth-bare' },
    none: { label: '无审核记录', cls: 'auth-none' },
  };
  function authMeta(level) { return AUTH_META[level] || AUTH_META.none; }
  const SIG_LABELS = { verdict: '裁决结论', reviewTime: '审核时间', versionBindings: '版本绑定', commands: '原始命令', rawOutputs: '原始输出', gates: '逐门禁判定', independentRerun: '独立复跑', conclusion: '审核结论' };
  function signalsText(sig) {
    if (!sig) return '—';
    if (Array.isArray(sig)) return sig.join(' + ') || '—';
    const on = Object.keys(sig).filter((k) => sig[k]);
    return on.map((k) => SIG_LABELS[k] || k).join(' + ') || '—';
  }
  function verdictBadge(flag) {
    return flag === 'PASS'
      ? '<span class="badge v-pass">审核 PASS</span>'
      : flag === 'FAIL'
        ? '<span class="badge v-fail">审核 FAIL</span>'
        : '<span class="badge v-none">未写 VERDICT</span>';
  }
  function runStateBadge(s) {
    const map = { done: 'v-pass', failed: 'v-fail', cancelled: 'v-none', running: 'live-badge', claimed: 'live-badge', queued: 'st-asked', retrying: 'st-asked', nothing: 'v-none' };
    return `<span class="badge ${map[s] || 'v-none'}">${esc(s || 'unknown')}</span>`;
  }
  function roleClass(roleKey) {
    if (roleKey === 'dev') return 'role-dev';
    if (roleKey === 'review') return 'role-review';
    if (roleKey === 'watchdog') return 'role-watchdog';
    if (roleKey === 'accept') return 'role-accept';
    if (roleKey === 'window') return 'role-window';
    if (roleKey === 'dispatch') return 'role-dispatch';
    if (roleKey === 'user') return 'role-user';
    return 'role-other';
  }
  function isRunningState(r) {
    return !!r && !r.finishedAt && ['claimed', 'running', 'queued', 'retrying'].includes(r.state);
  }

  /* ============================== topbar ============================== */
  function refreshText() {
    return `每 ${(state.pollMs || 2000) / 1000} 秒自动刷新${state.paused ? '（已暂停）' : ''}${state.lastFetch ? ` · 上次 ${fmtTime(state.lastFetch, false)}` : ''}`;
  }
  function activeMenu() {
    if (state.view === 'history') return 'history';
    if (state.view === 'task' && state.detail && state.detail.task) return state.detail.task.archived ? 'history' : 'current';
    if (state.view === 'task' && !state.detail) return '';
    return 'current';
  }
  function renderTopbar() {
    const k = state.kernel;
    const totals = (k && k.totals) || {};
    const d = state.data;
    const tk = d && d.tokens;
    const tokenRows = tk && Array.isArray(tk.rows) ? tk.rows : [];
    // 角色图例按实际 token 消耗方归属：直接取 Token 消耗·按角色 同一份会话聚合（tokens.rows），
    // 不再使用内核规则配置里的名义执行者（例如把看门狗固定写成审核者/Codex）
    const legendItem = (roleKey, badge, desc) => {
      const row = tokenRows.find((r) => r && r.roleKey === roleKey);
      const agents = row && Array.isArray(row.agents) ? row.agents : [];
      const names = agents.map((a) => a.agent).filter(Boolean);
      let txt;
      if (!d || !tk) txt = '读取中…';
      else if (names.length) txt = names.join(' / ');
      else txt = '暂无消耗记录';
      const bits = agents.map((a) => {
        const parts = [`${fmtInt(a.sessions)} 会话`, `${fmtInt(a.calls)} 次调用`];
        if (a.tokensReported && a.input + a.output > 0) parts.push(`入 ${fmtTok(a.input)} / 出 ${fmtTok(a.output)}`);
        if (a.credits > 0) parts.push(`额度 −${fmtCredits(a.credits)}`);
        return `${a.agent}（${parts.join('，')}）`;
      });
      const title = `${desc} · 按实际 token 消耗方归属（本机会话记录聚合）${bits.length ? '：' + bits.join('；') : '：暂无消耗记录'}`;
      return `<span class="lg lg-consumer" data-role="${esc(roleKey)}" title="${esc(title)}"><span class="role-badge ${roleClass(roleKey)}">${badge}</span><span class="lg-t">${esc(txt)}</span></span>`;
    };
    const liveN = d && Array.isArray(d.live) ? d.live.length : 0;
    const activeN = d && Array.isArray(d.tasks) ? d.tasks.length : 0;
    const archN = d && Array.isArray(d.archive) ? d.archive.length : 0;
    const menu = activeMenu();
    const rc = d && d.roleConfig;
    const roleChip = rc
      ? `<button class="pill-btn role-switch-btn" type="button" data-act="role-switch-open" title="手动切换默认实现者；审核者自动互补，验收固定为对话中的 WorkBuddy">角色：<b>${esc(rc.implementerLabel)}</b> 实现 → ${esc(rc.effectiveReviewerLabel)} 审 → WorkBuddy 验收</button>`
      : `<button class="pill-btn" type="button" data-act="role-switch-open">角色切换</button>`;
    const html = `
      <div class="brand-row">
        <div class="brand">
          <span class="logo">◆</span><span class="b-title">AutoLoop 看板</span>
          <span class="b-sub" title="只读观察；仅默认角色可在无任务时手动切换">只读 · 角色可切</span>
        </div>
        <nav class="main-menu" aria-label="主菜单">
          <a class="menu-btn ${menu === 'current' ? 'on' : ''}" href="#/current" data-menu="current"><span>当前的</span>${liveN ? `<span class="menu-live"><span class="pulse-dot"></span>运行中 ${liveN}</span>` : ''}<span class="menu-count">活跃 ${activeN}</span></a>
          <a class="menu-btn ${menu === 'history' ? 'on' : ''}" href="#/history" data-menu="history"><span>历史的</span><span class="menu-count">归档 ${archN}</span></a>
        </nav>
        <div class="top-actions">
          ${roleChip}
          <button class="pill-btn" type="button" data-act="refresh-now" title="立即刷新">↻ 刷新</button>
          <button class="pill-btn" type="button" data-act="pause" title="${state.paused ? '继续自动刷新' : '暂停自动刷新'}">${state.paused ? '▶ 继续' : 'Ⅱ 暂停'}</button>
          <span class="muted small" id="tf"></span>
        </div>
      </div>
      <div class="status-row">
        <span class="kdot ${k ? (k.ok === false ? 'off' : 'on') : 'idle'}"></span>
        <span class="k-state">内核${k ? (k.ok === false ? '未连接' : '已连接') : '连接中'}<span id="kseq" class="kseq"></span>${k && k.timezone ? ` · ${esc(k.timezone)}` : ''}</span>
        ${k && k.ok !== false ? `
          ${liveN ? `<span class="chip chip-live"><span class="pulse-dot"></span>运行中 <b>${liveN}</b></span>` : ''}
          <span class="chip"><i class="d ok"></i>今日完成 <b>${totals.doneToday ?? 0}</b></span>
          <span class="chip">今日轮次 <b>${k.todayRounds ?? '—'}</b></span>
          <span class="chip">累计完成 <b>${totals.done ?? '—'}</b></span>
          ${totals.attention ? `<span class="chip chip-attn">待人工处理 <b>${totals.attention}</b></span>` : ''}` : ''}
      </div>
      <div class="legend-row" data-sec="legend">
        ${legendItem('dev', '实现者', '实现者：写代码、交产出物')}
        ${legendItem('review', '审核者', '审核者：独立复核、复跑门禁、写 verdict')}
        ${legendItem('watchdog', '看门狗', '看门狗：内核定时巡检补轮')}
        ${legendItem('accept', '验收者', '验收者：执行独立验收')}
        ${legendItem('window', '窗口', '窗口：WorkBuddy 聊天窗口（不含看门狗，也不代替任何执行角色）')}
        <span class="lg" title="终审：AI老张头 放行 / 打回"><span class="role-badge role-user">终审</span><span class="lg-t">AI老张头</span></span>
      </div>`;
    if (html !== state.topHash) { $top.innerHTML = html; state.topHash = html; }
    const tf = document.getElementById('tf');
    if (tf) tf.textContent = refreshText();
    const ks = document.getElementById('kseq');
    if (ks) ks.textContent = k && k.seq ? ` #${k.seq}` : '';
  }

  /* ============================== shared pieces ============================== */
  function hashable(obj) {
    if (!obj) return '';
    const clone = JSON.parse(JSON.stringify(obj));
    delete clone.now;
    if (clone.kernel) delete clone.kernel.seq;
    if (clone.tokens) delete clone.tokens.updatedAt;
    const stripLive = (l) => {
      if (!l || typeof l !== 'object') return;
      delete l.elapsedSec;
      delete l.heartbeatAgeSec;
      if (l.session) delete l.session.lastActivityAgeSec;
    };
    if (Array.isArray(clone.live)) clone.live.forEach(stripLive);
    if (Array.isArray(clone.tasks)) clone.tasks.forEach((t) => { if (Array.isArray(t.live)) t.live.forEach(stripLive); });
    return JSON.stringify(clone);
  }
  function swapApp(html, restoreOpen) {
    const y = window.scrollY;
    const openKeys = restoreOpen
      ? new Set([...$app.querySelectorAll('details[data-k]')].filter((d) => d.open).map((d) => d.dataset.k))
      : new Set();
    const act = document.activeElement;
    let keepSearch = null;
    if (act && act.id === 'hist-search') {
      try { keepSearch = { start: act.selectionStart, end: act.selectionEnd }; } catch { keepSearch = { start: null, end: null }; }
    }
    $app.innerHTML = html;
    if (openKeys.size) {
      for (const d of $app.querySelectorAll('details[data-k]')) {
        if (openKeys.has(d.dataset.k)) d.open = true;
      }
    }
    if (restoreOpen && Math.abs(window.scrollY - y) > 2) window.scrollTo(0, y);
    if (keepSearch) {
      const inp = document.getElementById('hist-search');
      if (inp) {
        try { inp.focus({ preventScroll: true }); } catch { inp.focus(); }
        if (keepSearch.start != null) { try { inp.setSelectionRange(keepSearch.start, keepSearch.end); } catch { /* ignore */ } }
      }
    }
  }
  function footHtml(d) {
    const p = (d && d.paths) || {};
    return `<footer class="foot" data-sec="foot">
      <div class="foot-line"><span>只读看板 · 仅监听 127.0.0.1</span><span>数据来源：内核 CLI · 任务目录 · worker 日志 · 本机会话记录（真实读取，非写死）</span></div>
      <details class="foot-more" data-k="foot-paths"><summary>数据来源路径</summary>
        <div class="foot-paths">
          <div><label>内核</label><code>${esc(p.kernelHome || '—')}</code></div>
          <div><label>任务目录</label><code>${esc(p.pipeline || '—')}</code></div>
          <div><label>Qoder 会话</label><code>${esc(p.qoderSessions || '—')}</code></div>
          <div><label>Codex 会话</label><code>${esc(p.codexSessions || '—')}</code></div>
        </div>
      </details>
    </footer>`;
  }

  function renderStep(s, keyPrefix) {
    const ts = fmtTime(s.ts, false);
    const tail = s.usage ? `<span class="st-usage" title="该步所属模型调用的消耗（Qoder 上报 credits 额度与上下文占用）">${esc(usageShort(s.usage))}</span>` : '';
    if (s.kind === 'tool') {
      return `<li class="step step-tool"><span class="st-time">${esc(ts)}</span><span class="st-kind">工具</span><div class="st-body"><code class="tool-name">${esc(s.name)}</code> <span class="tool-sum">${esc(clampText(s.summary || '', 300))}</span>${tail}</div></li>`;
    }
    const kindLabel = s.kind === 'thinking' ? '思考' : '输出';
    const text = String(s.text || '');
    if (text.length > 420) {
      return `<li class="step step-${s.kind === 'thinking' ? 'thinking' : 'text'}"><span class="st-time">${esc(ts)}</span><span class="st-kind">${kindLabel}</span><div class="st-body"><details class="step-more" data-k="${esc(keyPrefix)}-${s.idx}"><summary>${esc(clampText(text, 180))}（展开全文 ${text.length} 字）</summary><div class="full-text">${esc(text)}</div></details>${tail}</div></li>`;
    }
    return `<li class="step step-${s.kind === 'thinking' ? 'thinking' : 'text'}"><span class="st-time">${esc(ts)}</span><span class="st-kind">${kindLabel}</span><div class="st-body">${esc(text)}${tail}</div></li>`;
  }

  function renderFileChip(f) {
    if (f.image) {
      return `<button class="fchip img" type="button" data-act="img" data-src="${esc(f.url)}" data-title="${esc(f.rel)}"><img src="${esc(f.url)}" alt="" loading="lazy"><span class="fc-name">${esc(baseName(f.rel))}</span><span class="fc-meta">${esc(fmtTime(f.mtime, false))} · ${esc(fmtBytes(f.size))}</span></button>`;
    }
    return `<a class="fchip" href="${esc(f.url)}" target="_blank" rel="noopener"><span class="fc-name">${esc(baseName(f.rel))}</span><span class="fc-meta">${esc(fmtTime(f.mtime, false))} · ${esc(fmtBytes(f.size))}</span></a>`;
  }

  /* ============================== live card（进行中：流动边框 + 扫描条 + 运行胶囊） ============================== */
  function renderLiveCard(l, keyPrefix) {
    const t = l.task;
    const rc = roleClass(l.roleKey);
    const steps = l.steps || [];
    const outputs = l.outputs || [];
    const u = l.session && l.session.usage ? l.session.usage : null;
    const counts = l.counts || {};
    const since = l.claimedAt || l.createdAt || '';
    const detailHref = t ? '#/task/' + encodeURIComponent(t.id) : '';
    return `<article class="live-card ${t ? 'is-clickable ' : ''}${rc}" data-live-id="${esc(l.id)}"${detailHref ? ` data-href="${detailHref}" role="link" tabindex="0" aria-label="点击查看任务详情：${esc(t.title)}"` : ''}>
      <div class="lc-shell">
        <div class="lc-bar"><i></i></div>
        <div class="live-top">
          <span class="role-badge ${rc}">${esc(l.role)}</span>
          <span class="live-pill"><span class="pulse-dot"></span>运行中</span>
          <span class="rule-name">${esc(l.rule)}</span>
          <span class="run-no">#${esc(l.id)}</span>
          <span class="agent-tag run-consumer" data-consumer="${esc(l.consumer || l.agentName)}" title="${esc(l.consumer && l.consumer !== l.agentName ? `实际 token 消耗方：${l.consumer}（规则配置执行者：${l.agentName}）` : `实际 token 消耗方：${l.consumer || l.agentName}`)}">${esc(l.consumer || l.agentName)}</span>
          <span class="spacer"></span>
          <span class="elapsed" data-since="${esc(since)}">已运行 …</span>
          <span class="heart" title="内核最近心跳">心跳 <span data-ago="${esc(l.heartbeatAt || '')}">…</span></span>
        </div>
        <div class="lc-inner">
          <div class="live-task">
            ${t
              ? `<a class="task-link" href="${detailHref}">${esc(t.title)}</a><code class="tid">${esc(t.id)}</code>${stateBadge(t.state)}
                 <span class="meta">第 ${t.round ?? '?'}${t.max_rounds ? ' / ' + t.max_rounds : ''} 轮</span>
                 <span class="meta">实现 ${esc(t.executorLabel || '—')}</span>
                 <span class="meta">审核 ${esc(t.reviewer ? t.reviewer.label : '尚未审核')}</span>
                 ${t.archived ? '<span class="badge b-archived">已归档</span>' : ''}
                 <a class="lc-detail" href="${detailHref}">查看详情 <span aria-hidden="true">→</span></a>`
              : `<span class="muted">未绑定任务${l.roleKey === 'watchdog' ? ' · 定时巡检' : l.roleKey === 'accept' ? ' · 验收轮次' : ''}${l.subject ? ` <code>${esc(l.subject)}</code>` : ''}</span>`}
          </div>
          ${l.nowDoing ? `<div class="now-doing"><span class="nd-label">现在在干什么</span><span class="nd-text">${esc(l.nowDoing.text)}</span></div>` : ''}
          ${l.session ? `
            <div class="live-metrics">
              <div class="lm"><label>轨迹</label><div class="lm-v">${counts.total ?? 0} 步</div><div class="lm-s">思考 ${counts.thinking ?? 0} · 工具 ${counts.tool ?? 0} · 文本 ${counts.text ?? 0}</div></div>
              ${u && u.calls ? `<div class="lm"><label>模型调用</label><div class="lm-v">${u.calls} 次</div><div class="lm-s">本会话 −${esc(fmtCredits(u.credits))} 额度</div></div>
                <div class="lm"><label>上下文占用</label><div class="lm-v">${esc(pct(u.ratioLast))}</div><div class="lm-s">峰值 ${esc(pct(u.ratioMax))}</div></div>
                <div class="lm"><label>Token</label><div class="lm-v ${u.tokensReported ? '' : 'dim'}">${u.tokensReported ? `↑${esc(fmtTok(u.input))} ↓${esc(fmtTok(u.output))}` : '未上报'}</div><div class="lm-s">${u.tokensReported ? '本会话' : 'Qoder 平台不返回 token'}</div></div>` : ''}
            </div>
            <div class="live-subline">会话 <code>${esc(String(l.session.sessionId || '').slice(0, 8))}</code> · ${esc(toolBreakdown(l.session.tools) || '暂无工具调用')}${l.session.lastTs ? ` · 最后活动 <span data-ago="${esc(l.session.lastTs)}"></span>` : ''}</div>
            ${l.lastThinking ? `<div class="think-box"><div class="think-head">最新思考<span class="t">${esc(fmtTime(l.lastThinking.ts, false))}</span></div><div class="think-text">${esc(clampText(l.lastThinking.text, 420))}</div></div>` : ''}
            <details class="steps-box" data-k="${esc(keyPrefix)}-steps-${esc(l.id)}">
              <summary>实时轨迹 <span class="muted">最近 ${steps.length} 步，最新在下方</span></summary>
              <ol class="steps">${steps.map((s) => renderStep(s, `lv-${l.id}`)).join('')}</ol>
            </details>`
          : `<div class="no-session">${esc(l.note || '暂无会话轨迹')}</div>`}
          ${!l.session && l.worker && l.worker.stderrTail && l.worker.stderrTail.length ? `<details class="steps-box" data-k="${esc(keyPrefix)}-err-${esc(l.id)}"><summary>运行输出尾部（stderr）</summary><pre class="run-out">${esc(l.worker.stderrTail.join('\n'))}</pre></details>` : ''}
          ${!l.session && l.worker && l.worker.stdoutTail ? `<pre class="run-out">${esc(l.worker.stdoutTail)}</pre>` : ''}
          ${outputs.length ? `<div class="live-outputs"><div class="lo-head">最新产出物</div><div class="file-chips">${outputs.slice(0, 6).map(renderFileChip).join('')}</div></div>` : ''}
        </div>
      </div>
    </article>`;
  }

  /* ============================== Token 消耗 · 按角色（真实会话记录聚合） ============================== */
  const TOKEN_WINS = [['today', '今日'], ['week', '近 7 天'], ['total', '累计']];
  function renderTokensSection(d) {
    const tk = d.tokens;
    if (!tk) return '';
    const win = state.tokenWin || 'total';
    const rows = (tk.windows && tk.windows[win]) || [];
    const winLabel = ({ today: '今日', week: '近 7 天', total: '累计' })[win] || win;
    let totalCalls = 0, totalIn = 0, totalOut = 0, totalCached = 0, totalSessions = 0, tokenSum = 0;
    for (const r of rows) {
      totalCalls += r.calls; totalIn += r.input; totalOut += r.output; totalCached += r.cached; totalSessions += r.sessions;
      tokenSum += r.input + r.output;
    }
    const share = (r) => (tokenSum > 0 ? Math.round(((r.input + r.output) / tokenSum) * 1000) / 10 : 0);
    const barRows = rows.filter((r) => r.input + r.output > 0);
    const barHtml = barRows.length
      ? `<div class="tk-bar" role="img" aria-label="各角色 token 占比">${barRows.map((r) => `<i class="tk-seg ${roleClass(r.roleKey)}" style="width:${Math.max(share(r), 1.5)}%" title="${esc(r.role)} ${esc(fmtTokLong(r.input + r.output))} tokens · ${share(r)}%"></i>`).join('')}</div>
         <div class="tk-bar-legend">${barRows.map((r) => `<span><i class="dot ${roleClass(r.roleKey)}"></i>${esc(r.role)} ${share(r)}%</span>`).join('')}</div>`
      : '';
    const rowsHtml = rows.map((r) => {
      const tot = r.input + r.output;
      const reported = r.tokensReported && tot > 0;
      const partial = reported && r.agents.some((a) => !a.tokensReported);
      const rc = roleClass(r.roleKey);
      const agentLines = r.agents.map((a) => {
        const bits = [`${fmtInt(a.calls)} 次调用`];
        if (a.tokensReported && a.input + a.output > 0) bits.push(`入 ${fmtTok(a.input)} · 出 ${fmtTok(a.output)}`);
        else bits.push('token 未上报');
        if (a.credits > 0) bits.push(`额度 −${fmtCredits(a.credits)}`);
        if (a.originalCredits > 0) bits.push(`原价 −${fmtCredits(a.originalCredits)}`);
        const modelTitle = Array.isArray(a.models) && a.models.length
          ? ` title="${esc(a.models.map((m) => `${m.model}：${fmtInt(m.calls)} 次 · 入 ${fmtTok(m.input)} / 出 ${fmtTok(m.output)} · 额度 −${fmtCredits(m.credits)}${m.originalCredits > 0 ? ` · 原价 −${fmtCredits(m.originalCredits)}` : ''}`).join('\n'))}"`
          : '';
        return `<span class="tk-agent"${modelTitle}><b>${esc(a.agent)}</b>${bits.join(' · ')}</span>`;
      }).join('');
      if (!r.sessions) {
        return `<div class="tk-row is-empty ${rc}">
          <div class="tk-role"><span class="role-badge ${rc}">${esc(r.role)}</span></div>
          <div class="tk-nums"><div class="tk-main"><span class="tk-big dim">—</span><span class="tk-dim">${esc(winLabel)}暂无消耗记录</span></div></div>
          <div class="tk-share"><span class="tk-share-txt dim">0%</span></div>
        </div>`;
      }
      return `<div class="tk-row ${rc}">
        <div class="tk-role"><span class="role-badge ${rc}">${esc(r.role)}</span></div>
        <div class="tk-nums">
          <div class="tk-main">
            ${reported
              ? `<span class="tk-big" title="${esc(fmtTokLong(tot))} tokens">${esc(fmtTok(tot))}</span><span class="tk-unit">tokens</span>${partial ? '<span class="tk-partial" title="该角色下部分执行平台未上报 token（仅统计已上报来源）">部分</span>' : ''}<span class="tk-dim" title="输入 ${esc(fmtTokLong(r.input))} · 输出 ${esc(fmtTokLong(r.output))} · 缓存命中 ${esc(fmtTokLong(r.cached))}">入 ${esc(fmtTok(r.input))} · 出 ${esc(fmtTok(r.output))} · 缓存 ${esc(fmtTok(r.cached))}</span>`
              : `<span class="tk-big dim">token 未上报</span><span class="tk-dim">该角色会话所在平台未返回 token 数${r.credits > 0 ? ` · 额度 −${esc(fmtCredits(r.credits))}` : ''}</span>`}
          </div>
          <div class="tk-sub">${fmtInt(r.calls)} 次调用 · ${fmtInt(r.sessions)} 个会话</div>
          <div class="tk-agents">${agentLines}</div>
        </div>
        <div class="tk-share"><div class="tk-share-bar"><i class="${rc}" style="width:${share(r)}%"></i></div><span class="tk-share-txt">${share(r)}%</span></div>
      </div>`;
    }).join('');
    const creditsBySource = {};
    for (const r of rows) for (const a of (r.agents || [])) if (a.credits > 0) creditsBySource[a.source] = (creditsBySource[a.source] || 0) + a.credits;
    const creditBits = [['qoder', 'Qoder'], ['codex', 'Codex'], ['workbuddy', 'WorkBuddy']]
      .filter(([k]) => creditsBySource[k] > 0)
      .map(([k, label]) => `${label} −${esc(fmtCredits(creditsBySource[k]))}`);
    const creditsLine = creditBits.length ? `<div class="tk-hero-credits">各平台额度（平台各自计量，仅作消耗参考）：${creditBits.join(' · ')}</div>` : '';
    const kt = (tk.kernel && tk.kernel[win]) || {};
    const files = tk.files || {};
    const costStr = (n) => '$' + (Number(n) || 0).toFixed(2);
    const ledgerText = (label, k) => (k && k.rounds != null
      ? `${label}：<b>${k.rounds}</b> 轮 · token 已上报 <b>${k.tokenReportedRounds ?? 0}</b>/${k.rounds} 轮（tokens <b>${esc(fmtTokLong(k.tokens ?? 0))}</b> · 缓存 <b>${esc(fmtTokLong(k.cached ?? 0))}</b>）· 费用已上报 <b>${k.costReportedRounds ?? 0}</b>/${k.rounds} 轮（<b>${esc(costStr(k.cost))}</b>）`
      : '');
    const ledgerParts = win === 'today' ? [ledgerText('今日', tk.kernel && tk.kernel.today)]
      : win === 'week' ? [ledgerText('近 7 天', tk.kernel && tk.kernel.week)]
      : [ledgerText('今日', tk.kernel && tk.kernel.today), ledgerText('近 7 天', tk.kernel && tk.kernel.week)];
    const ledgerBody = ledgerParts.filter(Boolean).join(' ｜ ');
    const kernelNote = ledgerBody ? `内核账本 ${ledgerBody} · ` : '';
    return `<section class="sec" data-sec="tokens">
      <div class="sec-head">
        <h2>Token 消耗 · 按角色</h2>
        <span class="sec-sub">真实读取本机会话记录（Codex / Qoder / WorkBuddy 只读解析）</span>
        <div class="sec-tools">${TOKEN_WINS.map(([k, l]) => `<button class="filter-btn ${win === k ? 'on' : ''}" type="button" data-act="token-win" data-w="${k}">${l}</button>`).join('')}</div>
      </div>
      <div class="token-panel">
        <div class="tk-hero">
          <div class="tk-hero-left">
            <div class="tk-hero-label">${esc(winLabel)} · 已上报 token 合计</div>
            <div class="tk-hero-num" title="${esc(fmtTokLong(tokenSum))} tokens">${esc(fmtTok(tokenSum))}<span>tokens</span></div>
            <div class="tk-hero-sub">入 ${esc(fmtTok(totalIn))} · 出 ${esc(fmtTok(totalOut))} · 缓存命中 ${esc(fmtTok(totalCached))} · ${fmtInt(totalCalls)} 次调用 · ${fmtInt(totalSessions)} 个会话</div>
            ${creditsLine}
          </div>
          <div class="tk-hero-bar">${barHtml}</div>
        </div>
        <div class="tk-rows">${rowsHtml}</div>
        <div class="tk-foot">${kernelNote}来源：Codex 会话 ${files.codex ?? '—'} 个 · Qoder 会话 ${files.qoder ?? '—'} 个 · WorkBuddy 窗口会话 ${files.workbuddy ?? '—'} 个${tk.updatedAt ? ` · 更新于 ${esc(fmtTime(tk.updatedAt, false))}` : ''}。Qoder 平台不返回 token（恒 0），只记录额度 credits；因此「实现者」的 token 只统计 Codex 会话。WorkBuddy 窗口会话按聊天窗口真实模型调用记录统计（悬停代理行看按模型分项）；内核账本来自内核 run.usage 汇总（cli-wrap 的 [autoloop-usage] 标记经 command 插件入库，Qoder 轮次仍如实计未上报）。</div>
      </div>
    </section>`;
  }

  /* ============================== task summary rows（概要层） ============================== */
  function taskMetaBits(t, withTime = true) {
    const c = t.counts || {};
    return `<span class="hm"><i>轮次</i><b>${t.round ?? '—'}${t.max_rounds ? ' / ' + t.max_rounds : ''}</b></span>
      <span class="hm"><i>实现</i><b>${esc(t.executorLabel || (t.hasState ? '—' : '未知'))}</b></span>
      <span class="hm"><i>审核</i><b>${esc(t.reviewer ? t.reviewer.label : '尚未审核')}</b></span>
      ${withTime ? `<span class="hm"><i>更新</i><b>${esc(fmtTime(t.updatedAt))}</b></span>` : ''}
      <span class="hm"><i>文件</i><b>${c.output ?? 0} 产出 · ${c.work ?? 0} 过程 · ${c.evidence ?? 0} 证据 · ${c.images ?? 0} 图</b></span>`;
  }
  function taskVerdictBits(t) {
    const v = t.verdict;
    const a = v && v.authenticity;
    if (!v) return '<span class="badge v-none">尚未审核</span>';
    return `${verdictBadge(v.flag)}${a ? `<span class="badge ${authMeta(a.level).cls}">${esc(authMeta(a.level).label)}</span>` : ''}`;
  }

  function renderActiveRow(t) {
    const running = t.live && t.live.length;
    return `<a class="hist-row active-row ${running ? 'running' : ''}" href="#/task/${encodeURIComponent(t.id)}">
      <div class="hr-main">
        <div class="hr-title"><span class="hr-name">${esc(t.title)}</span><code class="tid">${esc(t.id)}</code></div>
        <div class="hr-badges">
          ${running ? '<span class="badge live-badge"><span class="pulse-dot"></span>运行中</span>' : ''}
          ${stateBadge(t.state)}
          ${taskVerdictBits(t)}
        </div>
      </div>
      <div class="hr-meta">${taskMetaBits(t)}</div>
      <span class="hr-arrow" aria-hidden="true">→</span>
    </a>`;
  }

  function renderHistoryRow(t) {
    const iso = isoTime(t.updatedAt);
    return `<a class="hist-row" href="#/task/${encodeURIComponent(t.id)}" data-search-title="${esc(t.title)}">
      <div class="hr-main">
        <div class="hr-title"><span class="hr-name">${esc(t.title)}</span><code class="tid">${esc(t.id)}</code></div>
        <div class="hr-badges">
          ${stateBadge(t.state)}
          ${taskVerdictBits(t)}
          <span class="hr-time" title="最近更新时间：${esc(fmtTime(t.updatedAt))}"><span class="hr-time-k">更新</span><time${iso ? ` datetime="${esc(iso)}"` : ''}>${esc(fmtTime(t.updatedAt))}</time>${iso ? `<span class="hr-time-ago" data-ago="${esc(iso)}"></span>` : ''}</span>
        </div>
      </div>
      <div class="hr-meta">${taskMetaBits(t, false)}</div>
      <span class="hr-arrow" aria-hidden="true">→</span>
    </a>`;
  }

  /* ============================== 当前的 ============================== */
  function currentHtml(d) {
    const k = d.kernel || {};
    const tasks = d.tasks || [];
    const live = d.live || [];
    return `
      ${k.ok === false ? `<div class="banner bad">内核 CLI 读取失败：${esc(k.error || '未知错误')}（任务目录数据仍可查看）</div>` : ''}
      ${state.error ? `<div class="banner bad">最近一次刷新失败：${esc(state.error)}（显示上次成功的数据）</div>` : ''}
      <section class="sec" data-sec="live">
        <div class="sec-head"><h2>正在跑${live.length ? `<span class="sec-count live">${live.length}</span>` : ''}</h2><span class="sec-sub">实时阶段与轨迹 · 点击卡片查看详情 · 每 ${(state.pollMs || 2000) / 1000} 秒刷新</span></div>
        ${live.length ? `<div class="live-list">${live.map((l) => renderLiveCard(l, 'live')).join('')}</div>` : '<div class="empty slim">当前没有正在运行的轮次。</div>'}
      </section>
      ${renderTokensSection(d)}
      <section class="sec" data-sec="tasks">
        <div class="sec-head"><h2>当前进行中的任务${tasks.length ? `<span class="sec-count">${tasks.length}</span>` : ''}</h2><span class="sec-sub">点击进入详情</span></div>
        ${tasks.length ? `<div class="hist-list">${tasks.map(renderActiveRow).join('')}</div>` : '<div class="empty slim">当前没有进行中的任务。</div>'}
      </section>
      ${footHtml(d)}`;
  }

  /* ============================== 历史的 ============================== */
  function runSummaryText(r) {
    const s = String(r.summary || r.error || (r.events && r.events[0] && r.events[0].summary) || '').replace(/\s+/g, ' ').trim();
    return s.length > 120 ? s.slice(0, 120) + '…' : (s || '—');
  }
  function isQuotaError(r) { return /RateLimitError|Credits exhausted|额度/i.test(String(r.summary || r.error || '')); }
  function runSummaryHtml(r) {
    const raw = String(r.summary || r.error || (r.events && r.events[0] && r.events[0].summary) || '').replace(/\s+/g, ' ').trim();
    if (isQuotaError(r)) {
      const who = r.consumer || r.agentName || '执行者';
      return `<span class="badge warn">${esc(who)} 额度不足（429）</span>${raw ? `<details class="inline-details"><summary>原始报错</summary><pre class="run-out">${esc(raw.slice(0, 900))}</pre></details>` : ''}`;
    }
    if (!raw) return '<span class="muted">—</span>';
    if (raw.length > 140) return `${esc(raw.slice(0, 140))}…<details class="inline-details"><summary>全文</summary><div class="run-full">${esc(raw.slice(0, 1200))}</div></details>`;
    return esc(raw);
  }

  function consumerBadge(r) {
    if (r.wrapMode === 'direct' && (r.roleKey === 'review' || r.roleKey === 'accept')) return '<span class="badge v-none">review-wrap：Codex 直接执行</span>';
    return '';
  }
  function renderRecentRuns(runs) {
    if (!runs.length) return '<div class="empty slim">暂无轮次流水。</div>';
    const rows = runs.map((r) => `<tr>
      <td class="mono nw">#${esc(r.id)}</td>
      <td><span class="role-badge ${roleClass(r.roleKey)}">${esc(r.role)}</span><div class="run-sub">${esc(r.rule)}</div></td>
      <td class="nw"><span class="run-consumer" data-consumer="${esc(r.consumer || r.agentName || r.agent)}"${r.consumer && r.agentName && r.consumer !== r.agentName ? ` title="实际 token 消耗方：${esc(r.consumer)}（规则配置执行者：${esc(r.agentName)}）"` : ` title="实际 token 消耗方：${esc(r.consumer || r.agentName || r.agent)}"`}>${esc(r.consumer || r.agentName || r.agent)}</span>${consumerBadge(r) ? `<div class="run-sub">${consumerBadge(r)}</div>` : ''}</td>
      <td>${runStateBadge(r.state)}${r.attempts > 1 ? `<div class="run-sub">尝试 ${r.attempts} 次</div>` : ''}</td>
      <td class="nw">${r.subject ? (r.taskExists ? `<a href="#/task/${encodeURIComponent(r.subject)}"><code>${esc(r.subject)}</code></a>` : `<code>${esc(r.subject)}</code>`) : '<span class="muted">—</span>'}</td>
      <td class="mono nw">${esc(r.claimedAt ? fmtTime(r.claimedAt) : fmtTime(r.createdAt))}</td>
      <td class="num">${fmtDur(r.durationSec)}</td>
      <td class="run-sum">${runSummaryHtml(r)}</td>
    </tr>`).join('');
    return `<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>轮次</th><th>角色 / 规则</th><th>执行者</th><th>状态</th><th>对象</th><th>开始时间</th><th class="num">耗时</th><th>结果摘要</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  }

  function cardBlock(c, withAbout) {
    const opts = c.options || [];
    const chosen = c.choice;
    const linksN = Array.isArray(c.links) ? c.links.length : 0;
    const isChosen = (o, i) => chosen != null && (String(chosen) === String(i) || String(chosen) === String(i + 1) || String(c.answer || '') === String(o));
    const done = c.state === 'answered' || c.state === 'resolved' || c.state === 'done';
    return `<div class="card-row" role="button" tabindex="0" data-act="open-card" data-card-id="${esc(c.id)}" aria-label="打开弹窗查看卡片：${esc(c.title || '')}" title="点击打开弹窗卡片（全文 / 选项 / 可点击交付物链接）">
      <div class="cr-head">
        <span class="badge ${done ? 'v-pass' : 'st-await'}">${esc(c.kind || 'card')} · ${esc(c.state || '')}</span>
        <b>${esc(c.title || '')}</b>
        <span class="muted">#${esc(c.id || '')}</span>
        <span class="muted">${esc(fmtTime(c.createdAt))}${c.decidedAt ? ' · 答复于 ' + esc(fmtTime(c.decidedAt, false)) : ''}${c.closedAt && !c.decidedAt ? ' · 关闭于 ' + esc(fmtTime(c.closedAt, false)) : ''}${c.by ? ' · 答复人 ' + esc(c.by) : ''}</span>
        <span class="cr-open">弹窗查看${linksN ? ` · ${linksN} 个链接` : ''} ↗</span>
      </div>
      ${c.text ? `<div class="cr-text">${esc(c.text)}</div>` : ''}
      ${opts.length ? `<div class="cr-text">选项：${opts.map((o, i) => `<span class="opt ${isChosen(o, i) ? 'chosen' : ''}">${i + 1}. ${esc(o)}${isChosen(o, i) ? '（已选）' : ''}</span>`).join('')}</div>` : ''}
      ${c.answer ? `<div class="cr-text">你的答复：<b>${esc(c.answer)}</b></div>` : ''}
      ${withAbout && c.about ? `<details data-k="card-about-${esc(c.id)}"><summary>卡片全文</summary><pre class="md">${esc(c.about)}</pre></details>` : ''}
    </div>`;
  }

  function historyTabsHtml(d) {
    const arch = d.archive || [];
    const runs = d.recentRuns || [];
    const cards = d.recentCards || [];
    const items = [['tasks', '已归档任务', arch.length, '#/history'], ['runs', '最近轮次', runs.length, '#/history/runs'], ['cards', '最近卡片', cards.length, '#/history/cards']];
    return `<nav class="sub-tabs" aria-label="历史的子菜单">${items.map(([key, label, n, href]) => `<a class="sub-tab ${state.historyTab === key ? 'on' : ''}" href="${href}" data-htab="${key}">${label} ${n}</a>`).join('')}</nav>`;
  }

  function historyHtml(d) {
    const k = d.kernel || {};
    const arch = d.archive || [];
    const runs = d.recentRuns || [];
    const cards = d.recentCards || [];
    let body = '';
    if (state.historyTab === 'runs') {
      const defs = [['all', '全部'], ['dev', '实现者'], ['review', '审核者'], ['watchdog', '看门狗']];
      if (runs.some((r) => r.roleKey === 'accept')) defs.push(['accept', '验收者']);
      const cnt = (f) => (f === 'all' ? runs.length : runs.filter((r) => r.roleKey === f).length);
      const list = state.runFilter === 'all' ? runs : runs.filter((r) => r.roleKey === state.runFilter);
      body = `<section class="sec">
        <div class="sec-head"><h2>最近轮次<span class="sec-count">${runs.length}</span></h2><span class="sec-sub">内核轮次流水 · 可按角色筛选</span>
          <div class="sec-tools">${defs.map(([f, l]) => `<button class="filter-btn ${state.runFilter === f ? 'on' : ''}" type="button" data-act="run-filter" data-f="${f}">${l} ${cnt(f)}</button>`).join('')}</div>
        </div>
        ${list.length ? renderRecentRuns(list) : '<div class="empty slim">该角色下暂无轮次流水。</div>'}
      </section>`;
    } else if (state.historyTab === 'cards') {
      body = `<section class="sec">
        <div class="sec-head"><h2>最近卡片<span class="sec-count">${cards.length}</span></h2><span class="sec-sub">内核终审 / 通知 / 提问</span></div>
        ${cards.length ? cards.map((c) => cardBlock(c, false)).join('') : '<div class="empty slim">暂无卡片记录。</div>'}
      </section>`;
    } else {
      const q = state.historyQuery || '';
      body = `<section class="sec" data-sec="history-tasks">
        <div class="sec-head"><h2>已归档历史任务<span class="sec-count">${arch.length}</span></h2><span class="sec-sub">点击进入详情</span></div>
        ${arch.length ? `<div class="hist-search" role="search">
            <span class="hs-ico" aria-hidden="true">⌕</span>
            <input id="hist-search" class="hs-input" type="search" placeholder="按标题搜索历史任务…" value="${esc(q)}" autocomplete="off" spellcheck="false" aria-label="按标题搜索历史任务">
            <button class="pill-btn hs-clear" type="button" data-act="hist-clear" ${q ? '' : 'hidden'}>清空</button>
            <span class="hs-meta" id="hist-meta">共 ${arch.length} 条 · 按更新时间从新到旧</span>
          </div>
          <div class="hist-list" id="hist-list">${arch.map(renderHistoryRow).join('')}</div>
          <div class="empty slim hist-empty" id="hist-empty" hidden>
            <span>没有匹配「<b id="hist-empty-q"></b>」的已归档任务。</span>
            <div class="empty-act"><button class="pill-btn" type="button" data-act="hist-clear">清空搜索</button></div>
          </div>`
        : '<div class="empty slim">暂无已归档的历史任务。</div>'}
      </section>`;
    }
    return `
      ${k.ok === false ? `<div class="banner bad">内核 CLI 读取失败：${esc(k.error || '未知错误')}（任务目录数据仍可查看）</div>` : ''}
      ${state.error ? `<div class="banner bad">最近一次刷新失败：${esc(state.error)}（显示上次成功的数据）</div>` : ''}
      ${historyTabsHtml(d)}
      ${body}
      ${footHtml(d)}`;
  }

  /* 历史任务按标题过滤（不重绘 DOM，输入焦点不丢；空查询显示全部） */
  function applyHistoryFilter() {
    if (state.view !== 'history' || state.historyTab !== 'tasks') return;
    const list = document.getElementById('hist-list');
    if (!list) return;
    const rows = [...list.querySelectorAll('a.hist-row')];
    const tokens = queryTokens(state.historyQuery);
    let shown = 0;
    for (const row of rows) {
      const title = String(row.dataset.searchTitle || '').toLowerCase();
      const hit = !tokens.length || tokens.every((tok) => title.includes(tok));
      row.hidden = !hit;
      if (hit) shown++;
    }
    const meta = document.getElementById('hist-meta');
    if (meta) meta.textContent = tokens.length ? `匹配 ${shown} / ${rows.length} 条 · 按更新时间从新到旧` : `共 ${rows.length} 条 · 按更新时间从新到旧`;
    const empty = document.getElementById('hist-empty');
    if (empty) {
      empty.hidden = !(tokens.length && shown === 0);
      const qEl = document.getElementById('hist-empty-q');
      if (qEl) qEl.textContent = String(state.historyQuery || '').trim();
    }
    const clearBtn = document.querySelector('.hist-search [data-act="hist-clear"]');
    if (clearBtn) clearBtn.hidden = !tokens.length;
  }

  /* 仅替换变化的区块；正在跑的卡片外壳保持不动，动画不中断 */
  function patchLiveSection(ns, os) {
    const nCards = [...ns.querySelectorAll('.live-card')];
    const oCards = [...os.querySelectorAll('.live-card')];
    const sameIds = nCards.length === oCards.length && nCards.every((c, i) => c.dataset.liveId === oCards[i].dataset.liveId);
    if (!sameIds) { os.innerHTML = ns.innerHTML; if (os.className !== ns.className) os.className = ns.className; return; }
    if (!nCards.length) { if (os.innerHTML !== ns.innerHTML) os.innerHTML = ns.innerHTML; return; }
    const nh = ns.querySelector('.sec-head'), oh = os.querySelector('.sec-head');
    if (nh && oh && nh.innerHTML !== oh.innerHTML) oh.innerHTML = nh.innerHTML;
    for (let i = 0; i < nCards.length; i++) {
      const nc = nCards[i], oc = oCards[i];
      if (oc.className !== nc.className) oc.className = nc.className;
      const nInner = nc.querySelector('.lc-inner'), oInner = oc.querySelector('.lc-inner');
      if (nInner && oInner && nInner.innerHTML !== oInner.innerHTML) oInner.innerHTML = nInner.innerHTML;
      const hb = [['.heart [data-ago]', 'ago'], ['.elapsed[data-since]', 'since']];
      for (const [sel, attr] of hb) {
        const nv = nc.querySelector(sel), ov = oc.querySelector(sel);
        if (nv && ov && nv.dataset[attr] !== ov.dataset[attr]) ov.dataset[attr] = nv.dataset[attr];
      }
    }
  }
  function patchCurrentSections(html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const newSecs = [...tpl.content.querySelectorAll('[data-sec]')];
    const oldSecs = [...$app.querySelectorAll('[data-sec]')];
    if (!newSecs.length || newSecs.length !== oldSecs.length || newSecs.some((s, i) => s.dataset.sec !== oldSecs[i].dataset.sec)) { swapApp(html, true); return; }
    const y = window.scrollY;
    const openKeys = new Set([...$app.querySelectorAll('details[data-k]')].filter((d) => d.open).map((d) => d.dataset.k));
    for (let i = 0; i < newSecs.length; i++) {
      const ns = newSecs[i], os = oldSecs[i];
      if (ns.dataset.sec === 'live') patchLiveSection(ns, os);
      else if (ns.outerHTML !== os.outerHTML) os.innerHTML = ns.innerHTML;
    }
    if (openKeys.size) for (const d of $app.querySelectorAll('details[data-k]')) if (openKeys.has(d.dataset.k)) d.open = true;
    if (Math.abs(window.scrollY - y) > 2) window.scrollTo(0, y);
  }

  function renderView(force) {
    const d = state.data;
    if (!d) {
      $app.innerHTML = state.error ? `<div class="banner bad">看板数据加载失败：${esc(state.error)}</div>` : '<div class="loading">正在连接本地看板服务…</div>';
      return;
    }
    // 正在搜索框输入（含中文输入法组合中）时不重绘历史列表，避免打断输入；失焦后下一轮自动补齐
    const act = document.activeElement;
    const focusInSearch = state.view === 'history' && state.historyTab === 'tasks' && act && act.id === 'hist-search';
    if (!force && (focusInSearch || state.histComposing)) return;
    const routeKey = state.view === 'history' ? 'history|' + state.historyTab + '|' + state.runFilter : 'current';
    const h = hashable(d);
    if (!force && h === state.dataHash && routeKey === state.lastRouteKey) return;
    const switched = routeKey !== state.lastRouteKey;
    state.dataHash = h;
    state.lastRouteKey = routeKey;
    if (state.view === 'history') {
      swapApp(historyHtml(d), !switched);
      if (state.historyTab === 'tasks') applyHistoryFilter();
      return;
    }
    const html = currentHtml(d);
    if (!switched && $app.querySelector('[data-sec="live"]')) patchCurrentSections(html);
    else swapApp(html, !switched);
  }

  /* ============================== task detail ============================== */
  const TABS = [['overview', '概览'], ['audit', '审核真实性'], ['files', '产出物与过程'], ['think', '思考过程'], ['runs', '轮次与角色']];

  function extractUserWords(specText) {
    if (!specText) return null;
    const lines = String(specText).split('\n');
    let inSec = false;
    const out = [];
    for (const ln of lines) {
      if (/^##\s+用户原话/.test(ln)) { inSec = true; continue; }
      if (inSec && /^##\s+/.test(ln)) break;
      if (inSec) out.push(ln);
    }
    const text = out.join('\n').trim();
    if (!text) return null;
    const q = text.split('\n').map((l) => l.replace(/^>\s?/, '')).join('\n').trim();
    return (q || text).replace(/\n{2,}/g, '\n');
  }

  function renderTaskTokens(det) {
    const tk = det.tokens;
    if (!tk || !tk.sessions) return '<div class="muted small">暂无该任务的会话用量记录。</div>';
    const rows = (tk.rows || []).filter((r) => r.sessions > 0);
    const items = rows.map((r) => {
      const tot = r.input + r.output;
      const reported = r.tokensReported && tot > 0;
      const agents = r.agents.map((a) => {
        const parts = [`${fmtInt(a.calls)} 次`];
        if (a.tokensReported && a.input + a.output > 0) parts.push(`入 ${fmtTok(a.input)} · 出 ${fmtTok(a.output)}`);
        else parts.push('token 未上报');
        if (a.credits > 0) parts.push(`额度 −${fmtCredits(a.credits)}`);
        return `<div class="tt-agent"><span class="tt-agent-name">${esc(a.agent)}</span>${esc(parts.join(' · '))}</div>`;
      }).join('');
      return `<div class="tt-row ${roleClass(r.roleKey)}">
        <div class="tt-head"><span class="role-badge ${roleClass(r.roleKey)}">${esc(r.role)}</span>
          ${reported ? `<span class="tt-num" title="${esc(fmtTokLong(tot))} tokens">${esc(fmtTok(tot))} <i>tokens</i></span>` : '<span class="tt-num dim">token 未上报</span>'}
        </div>
        ${agents}
      </div>`;
    }).join('');
    const footBits = [`${fmtInt(tk.sessions)} 个会话`, `${fmtInt(tk.calls)} 次调用`];
    if (tk.input || tk.output) footBits.push(`入 ${fmtTok(tk.input)} · 出 ${fmtTok(tk.output)} · 缓存 ${fmtTok(tk.cached)}`);
    if (tk.credits > 0) footBits.push(`额度 −${fmtCredits(tk.credits)}`);
    return `<div class="tt-wrap">${items}</div><div class="tt-foot">${esc(footBits.join(' · '))}</div>`;
  }

  function tabOverview(det) {
    const t = det.task;
    const v = det.verdict;
    const vs = t.verdictSummary;
    const live = det.live;
    const auth = vs && vs.authenticity;
    const userWords = extractUserWords(t.specText);
    return `
      ${live ? `<div class="live-banner"><span class="pulse-dot"></span><b>正在运行</b><span>轮次 #${esc(live.id)} · ${esc(live.role)}</span>${live.nowDoing ? `<span class="lb-doing">${esc(live.nowDoing.text)}</span>` : ''}<a href="#/current">实时轨迹 →</a></div>` : ''}
      ${t.reviewer && t.reviewer.note ? `<div class="note-inline">${esc(t.reviewer.note)}</div>` : ''}
      ${vs && vs.flagConflict ? `<div class="note-inline warn">裁决校正：${esc(vs.flagConflict)}</div>` : ''}
      <div class="ov-grid">
        <div class="ov-main">
          <div class="panel">
            <h3>状态概览</h3>
            <div class="ov-stats">
              <div class="ov-stat"><label>当前状态</label><div>${stateBadge(t.state)} ${t.archived ? '<span class="badge b-archived">已归档</span>' : '<span class="badge b-active">未归档</span>'}</div></div>
              <div class="ov-stat"><label>经过轮次</label><div>第 ${t.round ?? '—'}${t.max_rounds ? ' / ' + t.max_rounds : ''} 轮</div></div>
              <div class="ov-stat"><label>实现者</label><div>${esc(t.executorLabel || (t.hasState ? '—' : '未知'))}</div></div>
              <div class="ov-stat"><label>审核者</label><div>${t.reviewer ? esc(t.reviewer.label) : '尚未审核'}</div></div>
              <div class="ov-stat"><label>审核结论</label><div>${v ? `${verdictBadge(v.flag)} ${auth ? `<span class="badge ${authMeta(auth.level).cls}">${esc(authMeta(auth.level).label)}</span>` : ''}` : '<span class="badge v-none">尚未审核</span>'}</div></div>
              <div class="ov-stat"><label>最近更新</label><div>${esc(fmtTime(t.updatedAt))}</div></div>
            </div>
          </div>
          ${vs && vs.reasonExcerpt ? `<div class="panel quote-panel ${v && v.flag === 'FAIL' ? 'fail' : ''}">
            <h3>${v && v.flag === 'FAIL' ? '审核未通过理由' : '审核通过理由'}${t.verdictUrl ? `<a class="ext-link" href="${esc(t.verdictUrl)}" target="_blank" rel="noopener">verdict.md 原文 ↗</a>` : ''}</h3>
            <div class="quote-body">${esc(vs.reasonExcerpt)}</div>
          </div>` : ''}
          <div class="panel">
            <h3>需求${t.specUrl ? `<a class="ext-link" href="${esc(t.specUrl)}" target="_blank" rel="noopener">spec.md 原文 ↗</a>` : ''}</h3>
            ${userWords ? `<div class="uw-card"><label>用户原话（逐字）</label><blockquote>${esc(userWords)}</blockquote></div>` : ''}
            ${t.specText
              ? `<details class="fold" data-k="ov-spec"><summary>完整需求卡 <span class="muted">spec.md · ${t.specText.length} 字</span></summary><pre class="md">${esc(t.specText)}</pre></details>`
              : '<div class="muted">该任务没有 spec.md。</div>'}
            ${t.answersText ? `<details class="fold" data-k="ov-answers"><summary>用户答复 <span class="muted">answers.md · ${t.answersText.length} 字</span></summary><pre class="md">${esc(t.answersText)}</pre></details>` : ''}
            <details class="fold" data-k="state-raw"><summary>state.json 原文</summary><pre>${esc(t.stateRaw || '（没有 state.json）')}</pre></details>
          </div>
        </div>
        <aside class="ov-side">
          <div class="panel">
            <h3>本任务消耗 <span class="muted">按角色</span></h3>
            ${renderTaskTokens(det)}
          </div>
          <div class="panel">
            <h3>文件与目录</h3>
            <div class="kv-list">
              <div class="kv"><label>交付产出物</label><b>${t.counts.output}</b></div>
              <div class="kv"><label>过程文件</label><b>${t.counts.work}</b></div>
              <div class="kv"><label>证据材料</label><b>${t.counts.evidence}</b></div>
              <div class="kv"><label>图片</label><b>${t.counts.images}</b></div>
            </div>
            <div class="path-list">
              <div class="path-row"><label>项目目录</label><code>${esc(t.project_dir || '—')}</code></div>
              <div class="path-row"><label>任务目录</label><code>${esc((t.archived ? 'archive/' : 'tasks/') + t.id)}</code></div>
            </div>
          </div>
        </aside>
      </div>`;
  }

  function tabAudit(det) {
    const v = det.verdict;
    if (!v) return `<div class="empty">该任务还没有 verdict.md —— 尚未进入审核，或审核还没产出结论。</div>`;
    const a = v.authenticity || { level: 'none', label: '无审核记录', desc: '', signals: [], notes: [] };
    const am = authMeta(a.level);
    const gs = v.gateSummary || { total: 0, pass: 0, fail: 0 };
    const st = v.stats || {};
    const okN = (a.notes || []).filter((n) => n.ok).length;
    const badN = (a.notes || []).length - okN;

    const bindRows = (v.bindings || []).map((b) => {
      const c = b.check || {};
      let stCell;
      if (c.status === 'match') {
        const moved = c.resolvedPath && !String(c.resolvedPath).endsWith(String(b.path)) ? `<div class="run-sub">实盘位置：${esc(c.resolvedPath)}</div>` : '';
        stCell = `<span class="badge v-pass">✓ 一致</span>${moved}`;
      } else if (c.status === 'mismatch') {
        stCell = `<span class="badge v-fail">✗ 不一致</span><div class="run-sub">当前 ${esc(c.actualBytes)} 字节 · ${esc(String(c.actualSha || '').slice(0, 16))}…</div>`;
      } else if (c.status === 'missing') {
        stCell = '<span class="badge v-none">✗ 当前缺失</span>';
      } else {
        stCell = '<span class="badge v-none">未校验</span>';
      }
      return `<tr><td class="mono">${esc(b.path)}</td><td class="num">${b.bytes ?? '—'}</td><td class="mono">${esc(String(b.sha256 || '').slice(0, 24))}…</td><td>${stCell}</td></tr>`;
    }).join('');

    const gateRows = (v.gates || []).map((g) => `<tr><td class="nw">${esc(g.gate)}</td><td>${g.verdict === 'PASS' ? '<span class="badge v-pass">PASS</span>' : g.verdict === 'FAIL' ? '<span class="badge v-fail">FAIL</span>' : `<span class="badge v-none">${esc(g.verdict || '—')}</span>`}</td><td>${esc(g.reason || '')}</td></tr>`).join('');

    const cmds = (v.cmdList || []).map((c, i) => `<details data-k="cmd-${i}"><summary><code>$ ${esc(clampText(c.cmd, 170))}</code></summary><pre>${esc(c.output || '（未识别到输出）')}</pre></details>`).join('');

    const rr = v.rerun || { detected: false, items: [] };
    const rerunList = (rr.items || []).map((it) => `<li><span>${it.hasCommand ? '<span class="badge v-pass">带命令</span>' : '<span class="badge v-none">无命令</span>'}</span><span>${it.hasHash ? '<span class="badge v-pass">带哈希</span>' : '<span class="badge v-none">无哈希</span>'}</span><span>${esc(it.title)}</span></li>`).join('');

    return `
      <div class="auth-banner ${am.cls}">
        <div class="ab-head"><span class="ab-title">${esc(a.label)}</span>${verdictBadge(v.flag)}</div>
        ${a.desc ? `<div class="ab-desc">${esc(a.desc)}</div>` : ''}
        <div class="ab-grid">
          <div><label>审核时间</label>${esc(v.reviewTime || '未记录')}</div>
          <div><label>逐门禁</label>${gs.pass}/${gs.total} PASS${gs.fail ? ` · ${gs.fail} FAIL` : ''}</div>
          <div><label>版本绑定</label>${st.bindings ?? 0} 份</div>
          <div><label>独立复跑</label>${rr.detected ? (rr.items || []).length + ' 项' : '未发现'}</div>
          <div><label>原始命令</label>${st.commands ?? 0} 条 · ${st.rawBlocks ?? 0} 块</div>
          <div><label>SHA-256</label>${st.sha256 ?? 0} 个</div>
          <div class="wide"><label>判定依据信号</label>${esc(signalsText(a.signals))}</div>
        </div>
      </div>
      ${v.flagConflict ? `<div class="note-inline warn">裁决校正：${esc(v.flagConflict)}</div>` : ''}
      ${(a.notes || []).length ? `<div class="panel">
        <h3>真实性判定依据 <span class="muted">${okN} 项满足 · ${badN} 项缺失</span></h3>
        <div class="checks">${a.notes.map((n) => `<div class="check ${n.ok ? 'ok' : 'no'}"><span class="ck">${n.ok ? '✓' : '✗'}</span><span>${esc(n.text)}</span></div>`).join('')}</div>
      </div>` : ''}
      ${(v.times || []).length > 1 ? `<details class="panel" data-k="audit-times"><summary>时间记录 <span class="muted">${v.times.length} 条</span></summary><ul class="list-plain">${v.times.map((x) => `<li><b>${esc(x.label)}</b><span>${esc(x.value)}</span></li>`).join('')}</ul></details>` : ''}
      <div class="panel">
        <h3>版本绑定 <span class="muted">记录字节 + SHA-256 · 右侧为实盘复算</span></h3>
        ${bindRows ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>文件</th><th class="num">记录字节</th><th>记录 SHA-256</th><th>实盘校验</th></tr></thead><tbody>${bindRows}</tbody></table></div>` : '<div class="muted">verdict.md 没有版本绑定表（无法确认审核针对的是哪个版本）。</div>'}
      </div>
      <div class="panel">
        <h3>逐门禁判定 <span class="muted">PASS ${gs.pass} · FAIL ${gs.fail} · 共 ${gs.total} 项</span></h3>
        ${gateRows ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>门禁</th><th>判定</th><th>理由</th></tr></thead><tbody>${gateRows}</tbody></table></div>` : '<div class="muted">verdict.md 未包含逐门禁判定。</div>'}
      </div>
      <div class="panel">
        <h3>独立复跑 <span class="muted">${rr.detected ? esc(rr.sectionTitle || '') + ' · ' + (rr.items || []).length + ' 项' : '未发现独立复跑章节'}</span></h3>
        ${rr.detected
          ? (rerunList ? `<ul class="list-plain">${rerunList}</ul>` : '<div class="muted">章节存在但未解析出条目。</div>')
          : '<div class="muted">verdict.md 中没有「独立复跑」章节 —— 如果同时缺少原始命令输出，则很可能是照抄实现者自测或直接写 PASS。</div>'}
      </div>
      <details class="panel fold-panel" data-k="audit-cmds">
        <summary>原始命令与输出 <span class="muted">${(v.cmdList || []).length} 条命令 · ${(v.rawBlocks || []).length} 段无命令输出块</span></summary>
        <div class="fold-body">
          ${cmds || '<div class="muted">未解析到带 $ 命令的代码块。</div>'}
          ${(v.rawBlocks || []).length ? `<details data-k="rawblocks"><summary>其他原始输出块（${(v.rawBlocks || []).length} 段）</summary>${(v.rawBlocks || []).map((b) => `<pre>${esc(b)}</pre>`).join('')}</details>` : ''}
        </div>
      </details>
      <div class="panel">
        <h3>审核结论 <span class="muted">verdict.md「审核结论」段</span></h3>
        ${v.conclusion ? `<pre class="md quote-pre">${esc(v.conclusion)}</pre>` : '<div class="muted">未找到「审核结论」段。</div>'}
      </div>
      <details class="panel" data-k="verdict-raw"><summary>verdict.md 原文（${esc(fmtBytes(v.size))} · 文件更新于 ${esc(fmtTime(v.mtime))}）</summary><pre class="md">${esc(v.raw || '')}</pre></details>`;
  }

  /* ============================== 图片画廊（分组筛选 + 分页 + 加载态） ============================== */
  const GALLERY_PAGE = 12;
  function collectGallery(det) {
    const f = det.files || {};
    const seen = new Set();
    const items = [];
    const push = (group, groupLabel, arr) => {
      for (const x of (arr || []).filter((y) => y.image).slice().sort((a, b) => (b.mtime || 0) - (a.mtime || 0))) {
        if (seen.has(x.rel)) continue;
        seen.add(x.rel);
        items.push({ ...x, group, groupLabel });
      }
    };
    push('output', '交付产出物', f.output);
    push('work', '中间过程', f.work);
    push('evidence', '证据材料', f.evidence);
    push('other', '任务根目录', (f.all || []).filter((x) => !x.rel.startsWith('work/') && !x.rel.startsWith('evidence/') && x.image));
    return items;
  }
  function imgCard(f, idx, taskId) {
    const name = baseName(f.rel);
    const disp = f.group === 'output' ? `output/${taskId}/${f.rel}` : f.rel;
    return `<figure class="img-card">
      <button class="img-open" type="button" data-act="img" data-gidx="${idx}" aria-label="查看大图：${esc(name)}" title="点击查看大图">
        <span class="img-frame"><img src="${esc(f.url)}" alt="${esc(name)}" loading="lazy"><span class="img-state">加载中…</span></span>
        <span class="img-zoom">查看大图</span>
      </button>
      <figcaption class="ic-meta">
        <span class="ic-name" title="${esc(disp)}">${esc(name)}</span>
        <span class="ic-sub"><span class="g-tag g-${esc(f.group)}">${esc(f.groupLabel)}</span><span class="muted">${esc(fmtTime(f.mtime, false))} · ${esc(fmtBytes(f.size))}</span></span>
      </figcaption>
    </figure>`;
  }

  const TABLE_PAGE = 8;
  function fileTable(files, emptyText, key) {
    if (!files || !files.length) return `<div class="muted">${esc(emptyText || '（无文件）')}</div>`;
    const sorted = files.slice().sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
    const capN = state.fileCaps[key] || TABLE_PAGE;
    const shown = sorted.slice(0, capN);
    const rows = shown.map((x) => `<tr>
      <td class="mono nw">${esc(fmtTime(x.mtime))}</td>
      <td><a href="${esc(x.url)}" target="_blank" rel="noopener"><code>${esc(x.rel)}</code></a>${x.image ? ` <button class="pill-btn" type="button" data-act="img" data-src="${esc(x.url)}" data-title="${esc(x.rel)}">预览</button>` : ''}</td>
      <td class="num">${esc(fmtBytes(x.size))}</td>
    </tr>`).join('');
    return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>修改时间（时间戳）</th><th>文件（点击打开原文）</th><th class="num">大小</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${sorted.length > shown.length
        ? `<div class="more-row"><button class="pill-btn" type="button" data-act="more" data-key="${esc(key)}">显示更多（${shown.length} / ${sorted.length}，还有 ${sorted.length - shown.length} 个）</button></div>`
        : (sorted.length > TABLE_PAGE ? `<div class="muted small">已显示全部 ${sorted.length} 个文件。</div>` : '')}`;
  }

  function tabFiles(det) {
    const f = det.files || { all: [], work: [], evidence: [], output: [], images: [] };
    const gallery = collectGallery(det);
    const counts = { output: 0, work: 0, evidence: 0, other: 0 };
    for (const x of gallery) counts[x.group] = (counts[x.group] || 0) + 1;
    const groups = [['all', '全部图片', gallery.length], ['output', '交付产出物', counts.output], ['work', '中间过程', counts.work], ['evidence', '证据材料', counts.evidence]];
    if (counts.other) groups.push(['other', '任务根目录', counts.other]);
    let filter = state.galleryFilter || 'all';
    if (filter !== 'all' && !groups.some(([g]) => g === filter)) filter = 'all';
    const filtered = filter === 'all' ? gallery : gallery.filter((x) => x.group === filter);
    state.galleryList = filtered;
    const shownN = Math.max(GALLERY_PAGE, state.galleryShown || GALLERY_PAGE);
    const shown = filtered.slice(0, shownN);
    const curLabel = (groups.find(([g]) => g === filter) || ['all', '全部图片'])[1];
    const outOther = (f.output || []).filter((x) => !x.image);
    const workImgs = (f.work || []).filter((x) => x.image).length;
    const workOther = (f.work || []).filter((x) => !x.image);
    const evImgs = (f.evidence || []).filter((x) => x.image).length;
    const evOther = (f.evidence || []).filter((x) => !x.image);
    const rootFiles = (f.all || []).filter((x) => !x.rel.startsWith('work/') && !x.rel.startsWith('evidence/'));
    const outId = det.task.id;
    return `
      <div class="panel gallery-panel">
        <h3>图片画廊 <span class="muted">${gallery.length} 张 · 点击大图预览（← → 切换，Esc 关闭）</span></h3>
        <div class="gallery-tools">
          ${groups.map(([g, label, n]) => `<button class="filter-btn ${filter === g ? 'on' : ''}" type="button" data-act="gfilter" data-f="${g}">${label} ${n}</button>`).join('')}
          <span class="muted small">显示 ${shown.length} / ${filtered.length}${filter !== 'all' ? '（' + esc(curLabel) + '）' : ''}</span>
        </div>
        ${filtered.length
          ? `<div class="img-grid">${shown.map((x, i) => imgCard(x, i, outId)).join('')}</div>
             <div class="gallery-foot">
               ${filtered.length > shown.length
                 ? `<button class="pill-btn" type="button" data-act="gmore">显示更多（还有 ${filtered.length - shown.length} 张）</button>`
                 : `<span class="muted small">已显示全部 ${filtered.length} 张</span>`}
             </div>`
          : `<div class="empty slim">${filter === 'all' ? '该任务暂无图片。' : `「${esc(curLabel)}」分组暂无图片。`}${filter !== 'all' ? `<div class="empty-act"><button class="pill-btn" type="button" data-act="gfilter" data-f="all">查看全部图片</button></div>` : ''}</div>`}
      </div>
      <div class="panel">
        <h3>交付产出物 <span class="muted">output/${esc(outId)} · ${(f.output || []).length} 个文件${counts.output ? ` · ${counts.output} 张图片见上方画廊` : ''}</span></h3>
        ${outOther.length ? fileTable(outOther, '', 'output') : `<div class="muted">${(f.output || []).length ? '全部为图片，见上方图片画廊。' : '暂无文件。'}</div>`}
      </div>
      <div class="panel">
        <h3>中间过程 <span class="muted">work/ · ${(f.work || []).length} 个文件${workImgs ? ` · ${workImgs} 张图片见画廊` : ''}</span>${workImgs ? `<button class="pill-btn" type="button" data-act="gfilter" data-f="work">只看图片 ${workImgs}</button>` : ''}</h3>
        ${fileTable(workOther, 'work/ 下没有非图片文件。', 'work')}
      </div>
      <div class="panel">
        <h3>证据材料 <span class="muted">evidence/ · ${(f.evidence || []).length} 个文件${evImgs ? ` · ${evImgs} 张图片见画廊` : ''}</span>${evImgs ? `<button class="pill-btn" type="button" data-act="gfilter" data-f="evidence">只看图片 ${evImgs}</button>` : ''}</h3>
        ${fileTable(evOther, 'evidence/ 下暂无文件。', 'evidence')}
      </div>
      <div class="panel">
        <h3>任务根文件 <span class="muted">spec / verdict / gates / state 等</span></h3>
        ${fileTable(rootFiles, '任务根目录没有额外文件。', 'root')}
      </div>`;
  }

  function tabThink(det) {
    const ss = (det.sessions || []).slice().sort((a, b) => ms(a.firstTs) - ms(b.firstTs));
    const liveNote = det.live ? '<div class="live-banner"><span class="pulse-dot"></span><b>正在运行</b><a href="#/current">查看实时轨迹 →</a></div>' : '';
    if (!ss.length) {
      return `${liveNote}<div class="empty">没有找到该任务的 Qoder 会话记录。审核（Codex）、看门狗与验收不产生 Qoder 思考流，证据见「审核真实性」与「轮次与角色」。</div>`;
    }
    const cards = ss.map((s, i) => {
      const sid = s.sessionId || ('s' + i);
      const c = s.counts || {};
      const u = s.usage || {};
      const steps = s.steps || [];
      const usageLine = u.calls ? `<div class="sess-usage">
        <span class="su-item"><label>模型调用</label><b>${u.calls}</b> 次</span>
        <span class="su-item"><label>额度</label><b>−${esc(fmtCredits(u.credits))}</b></span>
        <span class="su-item"><label>上下文</label>${esc(pct(u.ratioFirst))} → ${esc(pct(u.ratioLast))}<span class="muted"> 峰值 ${esc(pct(u.ratioMax))}</span></span>
        <span class="su-item">${u.tokensReported ? `tokens ↑${esc(fmtInt(u.input))} ↓${esc(fmtInt(u.output))}` : '<span class="muted" title="Qoder 平台 input_tokens / output_tokens 恒为 0">token 未上报</span>'}</span>
      </div>` : '';
      return `<article class="sess-card">
        <div class="sess-head">
          <span class="role-badge role-dev">Qoder 会话</span>
          <code>${esc(sid)}</code>
          ${s.rule ? `<span class="rule-name">${esc(s.rule)}</span>` : ''}
          <span class="muted">${esc(fmtTime(s.firstTs))} → ${esc(fmtTime(s.lastTs, false))} · ${fmtDur(s.durationSec)}</span>
        </div>
        <div class="sess-chips">
          <span class="pill">思考 ${c.thinking ?? 0}</span><span class="pill">工具 ${c.tool ?? 0}</span><span class="pill">文本 ${c.text ?? 0}</span><span class="pill">共 ${c.total ?? steps.length} 步</span>
          <span class="pill muted">${esc(toolBreakdown(s.tools) || '—')}</span>
        </div>
        ${usageLine}
        <details class="steps-box" data-k="sess-${esc(sid)}">
          <summary>思考与工具轨迹 <span class="muted">共 ${steps.length} 步 · 按时间顺序${s.truncatedSteps ? ` · 更早 ${s.truncatedSteps} 步已截断` : ''}</span></summary>
          <ol class="steps">${steps.map((st) => renderStep(st, `ss-${sid}`)).join('')}</ol>
        </details>
        ${s.finalText ? `<details class="sess-final" data-k="final-${esc(sid)}"><summary>该轮最终输出 <span class="muted">${s.finalText.length} 字</span></summary><pre class="md">${esc(s.finalText)}</pre></details>` : ''}
      </article>`;
    }).join('');
    return `${liveNote}<div class="note-inline">读自 Qoder 本机会话记录。每步的「额度 · 上下文」是该步所属模型调用的消耗；Qoder 平台不返回 token 数。</div>${cards}`;
  }

  function tabRuns(det) {
    // 轮次时间线按时间倒序：最新的轮次在最上面（与服务端 /api/task runs 顺序一致）
    const runs = (det.runs || []).slice().sort((a, b) => ((ms(b.createdAt || b.claimedAt) || 0) - (ms(a.createdAt || a.claimedAt) || 0)) || ((b.id || 0) - (a.id || 0)));
    const cards = det.cards || [];
    const runHtml = runs.length ? runs.map((r) => {
      const w = r.worker;
      const kkey = esc(r.id);
      return `<div class="run-row ${roleClass(r.roleKey)} ${isRunningState(r) ? 'running' : ''}">
        <div class="rr-rail"><i></i></div>
        <div class="rr-body">
          <div class="rr-main">
            <span class="run-no">#${esc(r.id)}</span>
            <span class="role-badge ${roleClass(r.roleKey)}">${esc(r.role || '其他')}</span>
            <span class="rule-name">${esc(r.rule)}</span>
            <span class="muted run-consumer" data-consumer="${esc(r.consumer || r.agentName || r.agent)}"${r.consumer && r.agentName && r.consumer !== r.agentName ? ` title="实际 token 消耗方：${esc(r.consumer)}（规则配置执行者：${esc(r.agentName)}）"` : ` title="实际 token 消耗方：${esc(r.consumer || r.agentName || r.agent)}"`}>${esc(r.consumer || r.agentName || r.agent)}</span>
            ${runStateBadge(r.state)}
            ${r.attempts > 1 ? `<span class="badge v-none">尝试 ${r.attempts} 次</span>` : ''}
            ${consumerBadge(r) || ''}
          </div>
          <div class="rr-meta">${esc(fmtTime(r.claimedAt || r.createdAt))}${r.finishedAt ? ' → ' + esc(fmtTime(r.finishedAt, false)) : ' · 运行中'}${r.durationSec != null ? ' · 耗时 ' + fmtDur(r.durationSec) : ''}${r.sessionIds && r.sessionIds.length ? ' · Qoder 会话 ' + r.sessionIds.map((x) => esc(String(x).slice(0, 8))).join(', ') : ''}</div>
          <div class="rr-msg">${runSummaryHtml(r)}</div>
          ${w && w.stderrTail && w.stderrTail.length ? `<details data-k="run-err-${kkey}"><summary>stderr 尾部</summary><pre class="run-out">${esc(w.stderrTail.join('\n'))}</pre></details>` : ''}
          ${w && w.stdout ? `<details data-k="run-out-${kkey}"><summary>stdout 尾部（最后 ${w.stdout.length} 字）</summary><pre class="run-out">${esc(w.stdout)}</pre></details>` : ''}
        </div>
      </div>`;
    }).join('') : '<div class="muted">内核最近 60 条轮次里没有该任务的记录。</div>';
    return `
      <div class="panel">
        <h3>轮次时间线 <span class="muted">内核 run + worker 日志，按时间倒序 · 最新在上</span></h3>
        <div class="run-timeline">${runHtml}</div>
      </div>
      <div class="panel">
        <h3>终审与人工交互 <span class="muted">${cards.length} 张卡片</span></h3>
        ${cards.length ? cards.map((c) => cardBlock(c, true)).join('') : '<div class="muted">没有找到该任务相关的终审 / 通知卡片。</div>'}
      </div>`;
  }

  function taskHtml(det) {
    const t = det.task;
    const live = det.live;
    let body;
    switch (state.tab) {
      case 'audit': body = tabAudit(det); break;
      case 'files': body = tabFiles(det); break;
      case 'think': body = tabThink(det); break;
      case 'runs': body = tabRuns(det); break;
      default: body = tabOverview(det);
    }
    const backHref = t.archived ? '#/history' : '#/current';
    const backLabel = t.archived ? '历史的' : '当前的';
    return `
      <div class="detail-head ${live ? 'is-live' : ''}">
        <div class="dh-top">
          <a class="back" href="${backHref}">← 返回${backLabel}</a>
          ${live ? '<span class="live-pill dh-live"><span class="pulse-dot"></span>正在运行</span>' : ''}
        </div>
        <div class="dh-title">
          <h1>${esc(t.title)}</h1>
          <code class="tid">${esc(t.id)}</code>
          ${stateBadge(t.state)}
          ${t.archived ? '<span class="badge b-archived">已归档</span>' : '<span class="badge b-active">未归档</span>'}
        </div>
        <div class="dh-meta">
          <span class="hm"><i>轮次</i><b>${t.round ?? '—'}${t.max_rounds ? ' / ' + t.max_rounds : ''}</b></span>
          <span class="hm"><i>实现</i><b>${esc(t.executorLabel || '—')}</b></span>
          <span class="hm"><i>审核</i><b>${esc(t.reviewer ? t.reviewer.label : '尚未审核')}</b></span>
          <span class="hm"><i>结论</i><b>${det.verdict ? esc(det.verdict.flag || '未写 VERDICT') : '尚未审核'}</b></span>
          <span class="hm"><i>更新</i><b>${esc(fmtTime(t.updatedAt))}</b></span>
        </div>
      </div>
      <nav class="tabs" aria-label="任务详情页签">${TABS.map(([key, label]) => `<button class="tab-btn ${state.tab === key ? 'on' : ''}" type="button" data-act="tab" data-tab="${key}">${label}</button>`).join('')}</nav>
      <div class="tab-body">${body}</div>`;
  }

  function renderTask(force) {
    const det = state.detail;
    if (!det) {
      $app.innerHTML = state.error ? `<div class="banner bad">任务加载失败：${esc(state.error)}</div>` : '<div class="loading">加载任务详情…</div>';
      return;
    }
    if (det.notFound) {
      $app.innerHTML = `<div class="empty">找不到任务 <code>${esc(state.taskId)}</code>。<a href="#/current">返回当前的</a> · <a href="#/history">返回历史的</a></div>`;
      state.taskHash = '';
      return;
    }
    const routeKey = 'task|' + state.taskId + '|' + state.tab;
    const h = hashable(det);
    if (!force && h === state.taskHash && routeKey === state.lastRouteKey) return;
    const switched = routeKey !== state.lastRouteKey;
    state.taskHash = h;
    state.lastRouteKey = routeKey;
    swapApp(taskHtml(det), !switched);
  }

  /* ============================== lightbox（大图预览） ============================== */
  function showLightbox() {
    const list = state.lbList || [];
    const it = list[state.lbIndex];
    if (!it) { closeLightbox(); return; }
    const n = list.length;
    if ($lbState) { $lbState.textContent = '加载中…'; $lbState.classList.remove('err'); $lbState.style.display = ''; }
    $lbImg.classList.remove('loaded');
    $lbImg.src = it.url;
    $lbImg.alt = it.name || it.rel || '';
    const disp = it.disp || it.rel || it.url;
    $lbCap.innerHTML = `<div class="lb-title">${esc(disp)}</div><div class="lb-sub">${it.groupLabel ? `<span class="g-tag g-${esc(it.group || '')}">${esc(it.groupLabel)}</span>` : ''}${it.mtime ? `<span>${esc(fmtTime(it.mtime))}</span>` : ''}${it.size != null ? `<span>${esc(fmtBytes(it.size))}</span>` : ''}<span>${n > 1 ? '键盘 ← → 切换 · Esc 关闭' : 'Esc 关闭'}</span></div>`;
    if ($lbCount) $lbCount.textContent = n > 1 ? `${state.lbIndex + 1} / ${n}` : '';
    if ($lbOpen) $lbOpen.href = it.url;
    if ($lbPrev) $lbPrev.style.visibility = n > 1 ? 'visible' : 'hidden';
    if ($lbNext) $lbNext.style.visibility = n > 1 ? 'visible' : 'hidden';
  }
  function openLightboxList(list, index) {
    state.lbList = Array.isArray(list) ? list.filter(Boolean) : [];
    state.lbIndex = Math.max(0, Math.min(index || 0, Math.max(0, state.lbList.length - 1)));
    if (!state.lbList.length) return;
    $lb.hidden = false;
    document.body.style.overflow = 'hidden';
    showLightbox();
  }
  function closeLightbox() {
    $lb.hidden = true;
    $lbImg.removeAttribute('src');
    document.body.style.overflow = '';
    state.lbList = []; state.lbIndex = 0;
  }
  function stepLightbox(d) {
    const n = (state.lbList || []).length;
    if (n <= 1) return;
    state.lbIndex = (state.lbIndex + d + n) % n;
    showLightbox();
  }

  /* ============================== 弹窗卡片（确认 / 裁决 / 通知：交互式弹窗 + 可点击链接） ============================== */
  let cardModalReturn = null;
  function findCardById(id) {
    if (id == null) return null;
    const key = String(id);
    const lists = [];
    if (state.detail && Array.isArray(state.detail.cards)) lists.push(state.detail.cards);
    const d = state.data;
    if (d) {
      if (Array.isArray(d.recentCards)) lists.push(d.recentCards);
      for (const arr of [d.tasks, d.archive]) if (Array.isArray(arr)) for (const t of arr) if (t && Array.isArray(t.cards)) lists.push(t.cards);
    }
    for (const list of lists) {
      const hit = list.find((c) => c && String(c.id) === key);
      if (hit) return hit;
    }
    return null;
  }
  function cardModalHtml(c) {
    const opts = Array.isArray(c.options) ? c.options : [];
    const chosen = c.choice;
    const isChosen = (o, i) => chosen != null && (String(chosen) === String(i) || String(chosen) === String(i + 1) || String(c.answer || '') === String(o));
    const rec = c.recommend != null && opts.length ? (opts[Number(c.recommend)] || null) : null;
    const done = c.state === 'answered' || c.state === 'resolved' || c.state === 'done';
    const links = Array.isArray(c.links) ? c.links.filter((l) => l && l.p) : [];
    const metaBits = [];
    if (c.by) metaBits.push(`答复人 ${c.by}`);
    if (c.rule) metaBits.push(`规则 ${c.rule}`);
    if (c.createdAt) metaBits.push(`创建 ${fmtTime(c.createdAt)}`);
    if (c.decidedAt) metaBits.push(`答复 ${fmtTime(c.decidedAt)}`);
    if (c.closedAt && !c.decidedAt) metaBits.push(`关闭 ${fmtTime(c.closedAt)}`);
    const optsHtml = opts.length
      ? `<div class="cm-sec"><div class="cm-label">选项（点击查看说明）${rec ? ` · 建议：${esc(rec)}` : ''}</div><div class="cm-opts">${opts.map((o, i) => `<button class="cm-opt ${isChosen(o, i) ? 'chosen' : ''}" type="button" data-act="card-opt" data-opt-text="${esc(o)}">${i + 1}. ${esc(o)}${isChosen(o, i) ? '（已选）' : ''}</button>`).join('')}</div><div class="cm-hint" id="card-opt-hint" role="status">看板只读：选项仅供回看，实际确认 / 裁决请在 WorkBuddy 窗口的弹窗交互卡片中点击提交。</div></div>`
      : '';
    const linkBits = [];
    if (c.lane) linkBits.push(`<a class="cm-link" href="#/task/${encodeURIComponent(c.lane)}" data-act="card-task-link" title="打开任务详情"><span class="cm-link-k">任务</span><code>${esc(c.lane)}</code><span class="cm-link-go">查看详情 →</span></a>`);
    for (const l of links) linkBits.push(`<a class="cm-link" href="/files?p=${encodeURIComponent(l.p)}" target="_blank" rel="noopener" title="打开交付物：${esc(l.p)}"><span class="cm-link-k">交付物</span><code>${esc(l.label)}</code><span class="cm-link-go">打开 ↗</span></a>`);
    const linksHtml = linkBits.length ? `<div class="cm-sec"><div class="cm-label">可点击链接（交付物 / 任务）</div><div class="cm-links">${linkBits.join('')}</div></div>` : '';
    const text = String(c.text || '').trim();
    const about = String(c.about || '').trim();
    return `
      <div class="cm-head">
        <span class="badge ${done ? 'v-pass' : 'st-await'}">${esc(c.kind || 'card')} · ${esc(c.state || '')}</span>
        <h3 id="card-modal-title">${esc(c.title || '卡片')}</h3>
        <span class="muted">#${esc(c.id ?? '')}</span>
        <button class="cm-close" type="button" data-act="close-card-modal" aria-label="关闭弹窗" title="关闭（Esc）">×</button>
      </div>
      ${metaBits.length ? `<div class="cm-meta">${metaBits.map(esc).join(' · ')}</div>` : ''}
      ${text ? `<div class="cm-sec"><div class="cm-label">卡片内容</div><div class="cm-text">${esc(text)}</div></div>` : ''}
      ${c.answer ? `<div class="cm-sec"><div class="cm-label">答复</div><div class="cm-answer">${esc(c.answer)}</div></div>` : ''}
      ${optsHtml}
      ${linksHtml}
      ${about && about !== text ? `<div class="cm-sec"><div class="cm-label">卡片全文</div><pre class="cm-about">${esc(about)}</pre></div>` : ''}
      <div class="cm-foot"><span class="muted small">Esc 或点击遮罩关闭 · 看板只读，不代你提交确认</span></div>`;
  }
  function openCardModal(c) {
    if (!c || !$cardModal || !$cardModalBody) return;
    const html = cardModalHtml(c);
    state.cardModal = c;
    $cardModalBody.innerHTML = html;
    cardModalReturn = document.activeElement && document.activeElement.focus ? document.activeElement : null;
    $cardModal.hidden = false;
    document.body.style.overflow = 'hidden';
    const btn = $cardModal.querySelector('.cm-close');
    if (btn) { try { btn.focus({ preventScroll: true }); } catch { btn.focus(); } }
  }
  function closeCardModal() {
    if (!$cardModal) return;
    const wasOpen = !$cardModal.hidden;
    $cardModal.hidden = true;
    $cardModalBody.innerHTML = '';
    state.cardModal = null;
    state.roleSwitch = false;
    document.body.style.overflow = '';
    const back = cardModalReturn;
    cardModalReturn = null;
    if (wasOpen && back && document.contains(back)) { try { back.focus({ preventScroll: true }); } catch { /* ignore */ } }
  }
  /* 角色切换弹窗：复用 #card-modal，弹窗内选择默认实现者，审核者自动互补 */
  const ROLE_LABEL = { qoder: 'Qoder', codex: 'Codex', qwen: '千问' };
  function roleSwitchHtml(rc) {
    if (!rc) return '<div class="empty">角色配置读取中…</div>';
    const opts = (rc.backends || []).map((b) => {
      const cur = b.key === rc.implementer;
      const rev = ROLE_LABEL[b.autoReviewer] || b.autoReviewer;
      return `<button class="rs-opt ${cur ? 'on' : ''}" type="button" data-act="role-set" data-impl="${esc(b.key)}" ${state.roleBusy ? 'disabled' : ''}>
        <span class="rs-name">${esc(b.label)} 实现 → ${esc(rev)} 审核${cur ? ' · 当前' : ''}</span>
        <span class="rs-desc">验收固定由对话中的 WorkBuddy 窗口执行；自动互补，禁止自审</span>
      </button>`;
    }).join('');
    return `
      <div class="cm-head">
        <span class="badge st-await">角色切换</span>
        <h3 id="card-modal-title">手动切换默认实现者</h3>
        <button class="cm-close" type="button" data-act="close-card-modal" aria-label="关闭弹窗" title="关闭（Esc）">×</button>
      </div>
      <div class="cm-sec"><div class="cm-label">当前链路</div><div class="rs-current"><b>${esc(rc.implementerLabel)}</b> 实现 → <b>${esc(rc.effectiveReviewerLabel)}</b> 审核（互补）→ <b>${esc(rc.acceptorLabel)}</b> 验收 → 你终审放行</div></div>
      <div class="cm-sec"><div class="cm-label">选择默认实现者（点击即切换）</div><div class="rs-opts">${opts}</div></div>
      <div class="cm-sec"><div class="cm-hint">切换只影响之后用 <code>agent-autoloop emit dispatch.default --subject &lt;任务ID&gt;</code> 派单的新任务；已在跑或已有 executor 的任务不被改动。审核者始终与实现者互补，验收固定为对话中的 WorkBuddy，不占任何 CLI 额度。</div></div>
      <div class="cm-foot"><span class="muted small">${state.roleBusy ? '正在保存…' : 'Esc 或点击遮罩关闭 · 配置写入 .role-defaults.json 即时生效'}</span></div>`;
  }
  function openRoleModal() {
    if (!$cardModal || !$cardModalBody) return;
    state.roleSwitch = true;
    state.cardModal = { kind: 'role-switch' };
    $cardModalBody.innerHTML = roleSwitchHtml(state.data && state.data.roleConfig);
    cardModalReturn = document.activeElement && document.activeElement.focus ? document.activeElement : null;
    $cardModal.hidden = false;
    document.body.style.overflow = 'hidden';
    const btn = $cardModal.querySelector('.cm-close');
    if (btn) { try { btn.focus({ preventScroll: true }); } catch { btn.focus(); } }
  }
  async function setRoleBackend(impl) {
    if (state.roleBusy) return;
    state.roleBusy = true;
    if ($cardModalBody) $cardModalBody.innerHTML = roleSwitchHtml(state.data && state.data.roleConfig);
    try {
      const r = await fetch('/api/role-config', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ implementer: impl, reviewer: 'auto' }),
      });
      const out = await r.json();
      if (!r.ok || !out.ok) throw new Error(out.error || ('HTTP ' + r.status));
      await refresh(true);
      if (state.cardModal && state.roleSwitch && $cardModalBody) {
        $cardModalBody.innerHTML = roleSwitchHtml(state.data && state.data.roleConfig);
      }
    } catch (e) {
      if ($cardModalBody) {
        $cardModalBody.innerHTML = `<div class="cm-sec"><div class="cm-hint">切换失败：${esc(String((e && e.message) || e))}</div></div>` + roleSwitchHtml(state.data && state.data.roleConfig);
      }
    } finally {
      state.roleBusy = false;
      if ($cardModalBody && state.cardModal && state.roleSwitch) {
        $cardModalBody.innerHTML = roleSwitchHtml(state.data && state.data.roleConfig);
      }
    }
  }
  if ($lbImg) {
    $lbImg.addEventListener('load', () => {
      if ($lbImg.getAttribute('src')) {
        $lbImg.classList.add('loaded');
        if ($lbState) $lbState.style.display = 'none';
      }
    });
    $lbImg.addEventListener('error', () => {
      if ($lbImg.getAttribute('src') && $lbState) {
        $lbState.style.display = '';
        $lbState.classList.add('err');
        $lbState.textContent = '图片加载失败（文件可能已被移动或无法读取）';
      }
    });
  }
  // 画廊缩略图的加载态 / 失败态（捕获阶段代理 load/error）
  document.addEventListener('load', (e) => {
    const t = e.target;
    if (t && t.tagName === 'IMG') {
      const fr = t.closest && t.closest('.img-frame');
      if (fr) fr.classList.add('loaded');
    }
  }, true);
  document.addEventListener('error', (e) => {
    const t = e.target;
    if (t && t.tagName === 'IMG') {
      const fr = t.closest && t.closest('.img-frame');
      if (fr) {
        fr.classList.add('err');
        const s = fr.querySelector('.img-state');
        if (s) s.textContent = '图片加载失败';
      }
    }
  }, true);

  /* ============================== 客户端时间跳动（不重绘 DOM，动画不中断） ============================== */
  function tickTimes() {
    const now = Date.now();
    for (const el of document.querySelectorAll('[data-since]')) {
      const t = ms(el.dataset.since);
      el.textContent = t ? `已运行 ${fmtDur(Math.max(0, Math.round((now - t) / 1000)))}` : '已运行 —';
    }
    for (const el of document.querySelectorAll('[data-ago]')) {
      const t = ms(el.dataset.ago);
      el.textContent = t ? agoText(Math.max(0, Math.round((now - t) / 1000))) : '—';
    }
  }

  /* ============================== routing & polling ============================== */
  function parseHash() {
    const raw = String(location.hash || '').replace(/^#/, '');
    let m = raw.match(/^\/task\/([^/]+)(?:\/([a-z]+))?$/);
    if (m) {
      state.view = 'task';
      state.taskId = decodeURIComponent(m[1]);
      const tab = m[2];
      state.tab = tab && TABS.some((t) => t[0] === tab) ? tab : 'overview';
      return;
    }
    m = raw.match(/^\/history(?:\/(tasks|runs|cards))?$/);
    if (m) {
      state.view = 'history';
      state.historyTab = m[1] || 'tasks';
      state.taskId = null;
      return;
    }
    state.view = 'current';
    state.taskId = null;
  }

  async function refresh(force) {
    if (!force && (state.paused || document.hidden || !$lb.hidden || state.cardModal)) return;
    const view = state.view, taskId = state.taskId;
    try {
      if (view !== 'task') {
        const r = await fetch('/api/dashboard', { cache: 'no-store' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const data = await r.json();
        if (view !== state.view || state.view === 'task') return;
        state.data = data; state.kernel = data.kernel || null; if (data.pollMs) state.pollMs = data.pollMs;
        state.error = null;
      } else {
        const [dashRes, detRes] = await Promise.all([
          fetch('/api/dashboard', { cache: 'no-store' }).catch(() => null),
          fetch('/api/task?id=' + encodeURIComponent(taskId), { cache: 'no-store' }),
        ]);
        if (dashRes && dashRes.ok) {
          try {
            const d = await dashRes.json();
            state.data = d; state.kernel = d.kernel || null; if (d.pollMs) state.pollMs = d.pollMs;
          } catch { /* 顶栏保持旧数据 */ }
        }
        let det;
        if (detRes.status === 404) det = { notFound: true, id: taskId };
        else if (!detRes.ok) throw new Error('HTTP ' + detRes.status);
        else det = await detRes.json();
        if (view !== state.view || taskId !== state.taskId) return;
        state.detail = det;
        state.error = det && det.ok === false && det.error ? det.error : null;
      }
    } catch (e) {
      state.error = String((e && e.message) || e);
    }
    state.lastFetch = Date.now();
    renderTopbar();
    if (state.view === 'task') renderTask(); else renderView();
    tickTimes();
  }

  function schedule() {
    clearTimeout(state.timer);
    state.timer = setTimeout(async () => {
      try { await refresh(false); } catch { /* ignore */ }
      schedule();
    }, state.pollMs || 2000);
  }

  /* ============================== events ============================== */
  document.addEventListener('click', (e) => {
    const target = e.target;
    const el = target.closest ? target.closest('[data-act]') : null;
    if (!el) {
      // 弹窗卡片：点击遮罩空白处关闭
      if ($cardModal && !$cardModal.hidden && e.target === $cardModal) { closeCardModal(); return; }
      // 正在跑卡片整卡可点：点击非交互区域进入任务详情（链接/按钮/折叠面板/文本选择不抢）
      const card = target.closest ? target.closest('.live-card[data-href]') : null;
      if (card) {
        const interactive = target.closest('a, button, summary, details, pre, input, select, textarea, label, [contenteditable="true"]');
        const sel = window.getSelection ? String(window.getSelection()) : '';
        if (!interactive && !sel) { location.hash = card.dataset.href; return; }
      }
      if (e.target === $lb || (e.target.classList && (e.target.classList.contains('lb-stage') || e.target.classList.contains('lb-frame')))) closeLightbox();
      return;
    }
    const act = el.dataset.act;
    if (act === 'open-card') {
      const interactive = target.closest('a, button, summary, details, pre, input, select, textarea, label, [contenteditable="true"]');
      const sel = window.getSelection ? String(window.getSelection()) : '';
      if (interactive && interactive !== el) return;
      if (sel) return;
      e.preventDefault();
      openCardModal(findCardById(el.dataset.cardId));
    } else if (act === 'close-card-modal') {
      e.preventDefault();
      closeCardModal();
    } else if (act === 'role-switch-open') {
      e.preventDefault();
      openRoleModal();
    } else if (act === 'role-set') {
      e.preventDefault();
      setRoleBackend(el.dataset.impl);
    } else if (act === 'card-opt') {
      const hint = document.getElementById('card-opt-hint');
      if (hint) hint.textContent = `你点了选项「${el.dataset.optText || ''}」：看板只读，仅供回看；实际确认 / 裁决请在 WorkBuddy 窗口的弹窗交互卡片中点击提交。`;
    } else if (act === 'card-task-link') {
      closeCardModal();
    } else if (act === 'img') {
      e.preventDefault();
      if (el.dataset.gidx != null && el.dataset.gidx !== '') {
        openLightboxList(state.galleryList || [], Number(el.dataset.gidx));
      } else {
        const rel = el.dataset.title || '';
        openLightboxList([{ url: el.dataset.src, rel, name: baseName(rel), disp: rel, groupLabel: '', group: '', mtime: null, size: null }], 0);
      }
    } else if (act === 'close-lightbox') {
      closeLightbox();
    } else if (act === 'lb-prev') {
      e.preventDefault();
      stepLightbox(-1);
    } else if (act === 'lb-next') {
      e.preventDefault();
      stepLightbox(1);
    } else if (act === 'refresh-now') {
      refresh(true);
    } else if (act === 'pause') {
      state.paused = !state.paused;
      state.topHash = '';
      renderTopbar();
      if (!state.paused) refresh(true);
    } else if (act === 'hist-clear') {
      state.historyQuery = '';
      const inp = document.getElementById('hist-search');
      if (inp) { inp.value = ''; inp.focus({ preventScroll: true }); }
      applyHistoryFilter();
    } else if (act === 'token-win') {
      state.tokenWin = el.dataset.w || 'total';
      renderView(true);
    } else if (act === 'run-filter') {
      state.runFilter = el.dataset.f || 'all';
      renderView(true);
    } else if (act === 'gfilter') {
      state.galleryFilter = el.dataset.f || 'all';
      state.galleryShown = GALLERY_PAGE;
      state.taskHash = '';
      renderTask(true);
    } else if (act === 'gmore') {
      state.galleryShown = (state.galleryShown || GALLERY_PAGE) + GALLERY_PAGE;
      state.taskHash = '';
      renderTask(true);
    } else if (act === 'more') {
      const k = el.dataset.key || 'x';
      state.fileCaps[k] = (state.fileCaps[k] || TABLE_PAGE) + 20;
      state.taskHash = '';
      renderTask(true);
    } else if (act === 'tab') {
      state.tab = el.dataset.tab || 'overview';
      state.taskHash = '';
      try { history.replaceState(null, '', '#/task/' + encodeURIComponent(state.taskId) + '/' + state.tab); } catch { /* ignore */ }
      renderTask(true);
      window.scrollTo(0, 0);
    }
  });
  document.addEventListener('input', (e) => {
    const t = e.target;
    if (t && t.id === 'hist-search') {
      state.historyQuery = t.value;
      applyHistoryFilter();
    }
  });
  document.addEventListener('compositionstart', (e) => {
    if (e.target && e.target.id === 'hist-search') state.histComposing = true;
  });
  document.addEventListener('compositionend', (e) => {
    if (e.target && e.target.id === 'hist-search') {
      state.histComposing = false;
      state.historyQuery = e.target.value;
      applyHistoryFilter();
    }
  });
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if ($cardModal && !$cardModal.hidden) {
      if (e.key === 'Escape') { e.preventDefault(); closeCardModal(); }
      return;
    }
    if (t && t.id === 'hist-search' && e.key === 'Escape' && (t.value || state.historyQuery)) {
      e.preventDefault();
      state.historyQuery = '';
      t.value = '';
      applyHistoryFilter();
      return;
    }
    if (t && t.classList && t.classList.contains('live-card') && t.dataset.href && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      location.hash = t.dataset.href;
      return;
    }
    if (t && t.classList && t.classList.contains('card-row') && t.dataset.act === 'open-card' && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      openCardModal(findCardById(t.dataset.cardId));
      return;
    }
    if ($lb.hidden) return;
    if (e.key === 'Escape') closeLightbox();
    else if (e.key === 'ArrowLeft') { e.preventDefault(); stepLightbox(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); stepLightbox(1); }
  });
  window.addEventListener('hashchange', () => {
    if (state.cardModal) closeCardModal();
    const prevTaskId = state.taskId;
    parseHash();
    if (state.view === 'task' && state.taskId !== prevTaskId) {
      state.detail = null; state.taskHash = '';
      state.galleryFilter = 'all'; state.galleryShown = GALLERY_PAGE; state.galleryList = []; state.fileCaps = {};
    }
    state.lastRouteKey = '';
    window.scrollTo(0, 0);
    if (state.view === 'task') {
      if (!state.detail) $app.innerHTML = '<div class="loading">加载任务详情…</div>';
      refresh(true);
    } else {
      renderTopbar();
      renderView(true);
      refresh(true);
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !state.paused) refresh(false);
  });

  /* ============================== boot ============================== */
  parseHash();
  renderTopbar();
  tickTimes();
  setInterval(tickTimes, 1000);
  refresh(true).finally(schedule);
})();

#!/usr/bin/env node
// AutoLoop 本地可视化看板 · 只读服务端（零依赖：仅 Node 标准库）
// 数据来源（全部实时读取，无写死数据）：
//   1) 内核 CLI：agent-autoloop status --json / why <轮次> --json / runs 交付验收 --json
//   2) 任务目录：autoloop-pipeline/tasks/*、archive/*、output/*、inbox/*
//   3) 轮次原始日志：~/.agent-autoloop/worker/runs/<轮次>-<尝试>/（stdout/stderr/exit/context）
//   4) Qoder 会话记录：~/.qoder-cn/projects/<编码后的项目路径>/*.jsonl（思考 / 工具调用 / 输出）
//   5) 本机会话用量（按角色 Token/额度）：Qoder / CodeBuddy / Codex / WorkBuddy 窗口会话记录只读解析
// 只监听 127.0.0.1，只读，不提供任何写接口。
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PIPELINE = path.resolve(process.env.AUTOLOOP_PIPELINE || path.join(__dirname, '..'));
const HOME = process.env.HOME || '/Users/Admin';
const KERNEL_HOME = process.env.AUTOLOOP_HOME || path.join(HOME, '.agent-autoloop');
const CLI = path.join(KERNEL_HOME, 'app', 'bin', 'agent-autoloop.ts');
const WORKER_RUNS = path.join(KERNEL_HOME, 'worker', 'runs');
const NODE24 = process.env.AUTOLOOP_NODE || '/Users/Admin/.nvm/versions/node/v24.24.0/bin/node';
const CLI_NODE = fs.existsSync(NODE24) ? NODE24 : process.execPath;
const QODER_DIR = process.env.AUTOLOOP_QODER_DIR || path.join(HOME, '.qoder-cn', 'projects', PIPELINE.replace(/[^A-Za-z0-9]/g, '-'));
const CODEBUDDY_DIR = process.env.AUTOLOOP_CODEBUDDY_DIR || path.join(HOME, '.codebuddy', 'projects', PIPELINE.replace(/[^A-Za-z0-9]/g, '-').replace(/^-+/, ''));
// 2026-12-25 起停用 CBC：看板不再解析 CodeBuddy 会话，也不在任何角色/标识中展示
const INCLUDE_CODEBUDDY = false;
const CODEX_DIR = process.env.AUTOLOOP_CODEX_DIR || path.join(HOME, '.codex', 'sessions');
// WorkBuddy 窗口自身会话：~/.workbuddy/projects/<编码后的工作区根目录>/*.jsonl（聊天窗口里「窗口」角色模型的真实用量）
const WORKSPACE_ROOT = path.dirname(PIPELINE);
const WORKBUDDY_DIR = process.env.AUTOLOOP_WORKBUDDY_DIR || path.join(HOME, '.workbuddy', 'projects', WORKSPACE_ROOT.replace(/[^A-Za-z0-9]/g, '-').replace(/^-+/, ''));
const PORT = Number(process.env.PORT || 8787);
const HOST = '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const POLL_MS = 2000;
// 进程实际加载的 server.mjs 内容指纹：start.sh 用它判断端口上的进程是不是当前版本（磁盘改了但没重启 → 自动重启）
const SERVER_FILE = fileURLToPath(import.meta.url);
const SERVER_BUILD = (() => {
  try { return crypto.createHash('sha256').update(fs.readFileSync(SERVER_FILE)).digest('hex'); } catch { return null; }
})();
const STARTED_AT = new Date().toISOString();

const IMG_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
const BIN_MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.bmp': 'image/bmp', '.mp4': 'video/mp4', '.pdf': 'application/pdf',
};
const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
};

/* ============================== 通用小工具 ============================== */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function execNode(args, { timeout = 20000, maxBuffer = 8 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      PATH: `${path.dirname(CLI_NODE)}:/Users/Admin/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH || ''}`,
    };
    execFile(CLI_NODE, ['--disable-warning=ExperimentalWarning', CLI, ...args], { cwd: KERNEL_HOME, env, timeout, maxBuffer }, (err, stdout, stderr) => {
      if (err && !stdout) return reject(new Error(String(stderr || err.message).slice(0, 500)));
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function toIso(v) {
  if (v == null) return null;
  if (typeof v === 'number') return new Date(v).toISOString();
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
const ms = (v) => { const iso = toIso(v); return iso ? Date.parse(iso) : null; };

async function readFileText(file, max = Infinity) {
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) return null;
    if (st.size <= max) return await fsp.readFile(file, 'utf8');
    const fd = await fsp.open(file, 'r');
    const buf = Buffer.alloc(max);
    await fd.read(buf, 0, max, 0);
    await fd.close();
    return buf.toString('utf8');
  } catch { return null; }
}

async function readFileTail(file, max = 4000) {
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) return '';
    const start = Math.max(0, st.size - max);
    const fd = await fsp.open(file, 'r');
    const buf = Buffer.alloc(st.size - start);
    await fd.read(buf, 0, buf.length, start);
    await fd.close();
    return buf.toString('utf8');
  } catch { return ''; }
}

async function readFileHead(file, max = 600) {
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) return '';
    const fd = await fsp.open(file, 'r');
    const buf = Buffer.alloc(Math.min(max, st.size));
    await fd.read(buf, 0, buf.length, 0);
    await fd.close();
    return buf.toString('utf8');
  } catch { return ''; }
}

function fileUrl(rel) {
  return '/files?p=' + encodeURIComponent(rel.split(path.sep).join('/'));
}

async function listFiles(dir, { depth = 5, cap = 800, root = dir } = {}) {
  const acc = [];
  async function walk(d, level) {
    let entries;
    try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (acc.length >= cap) return;
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const p = path.join(d, e.name);
      let st;
      try { st = await fsp.stat(p); } catch { continue; }
      if (st.isDirectory()) {
        if (level < depth) await walk(p, level + 1);
      } else if (st.isFile()) {
        const rel = path.relative(root, p).split(path.sep).join('/');
        acc.push({
          rel, size: st.size, mtime: st.mtimeMs,
          image: IMG_EXT.has(path.extname(e.name).toLowerCase()),
          url: fileUrl(path.relative(PIPELINE, p)),
        });
      }
    }
  }
  await walk(dir, 0);
  acc.sort((a, b) => b.mtime - a.mtime);
  return acc;
}

/* ============================== 内核 CLI（status / why） ============================== */
let statusCache = { at: 0, data: null, pending: null };
async function getStatus() {
  const now = Date.now();
  if (statusCache.data && now - statusCache.at < 1500) return statusCache.data;
  if (statusCache.pending) return statusCache.pending;
  statusCache.pending = (async () => {
    try {
      const { stdout } = await execNode(['status', '--json']);
      const data = JSON.parse(stdout);
      statusCache = { at: Date.now(), data, pending: null };
      return data;
    } catch (e) {
      const fallback = { __error: String(e.message || e) };
      statusCache = { at: Date.now(), data: fallback, pending: null };
      return fallback;
    }
  })();
  return statusCache.pending;
}

const whyCache = new Map(); // runId -> {at, data}
async function getWhy(runId) {
  const now = Date.now();
  const c = whyCache.get(runId);
  if (c && now - c.at < 5000) return c.data;
  let data = { ok: false, seenAt: null, claimedAt: null, timeline: [] };
  try {
    const { stdout, ok } = await execNode(['why', String(runId), '--json'], { timeout: 15000 });
    if (ok) {
      const entries = JSON.parse(stdout);
      let seenAt = null, claimedAt = null;
      const timeline = [];
      for (const e of entries) {
        if (!e || !Array.isArray(e.changes)) continue;
        for (const c of e.changes) {
          if (c.table === 'runs' && c.row && c.row.id === runId) {
            if (c.row.seen_at) {
              const s = ms(c.row.seen_at);
              if (s && (seenAt == null || s > seenAt)) seenAt = s;
            }
            if (c.row.claimed_at) {
              const s = ms(c.row.claimed_at);
              if (s && (claimedAt == null || s < claimedAt)) claimedAt = s;
            }
          }
        }
        if (e.type === 'heartbeat' || e.type === 'claimNext' || e.type === 'finish') {
          if (timeline.length < 60) timeline.push({ at: toIso(e.at), type: e.type });
        }
      }
      data = { ok: true, seenAt: seenAt ? new Date(seenAt).toISOString() : null, claimedAt: claimedAt ? new Date(claimedAt).toISOString() : null, timeline };
    }
  } catch { /* 保留降级结果 */ }
  whyCache.set(runId, { at: now, data });
  if (whyCache.size > 80) { const k = whyCache.keys().next().value; whyCache.delete(k); }
  return data;
}

/* ============================== 角色 / 轮次 ============================== */
// 内核 status 只带最近约 60 条轮次；更早的审核轮次（已归档/老任务）从内核只读子命令 `runs 交付验收 --json` 回查，用于识别「CBC 额度耗尽 → Codex 代审」
let reviewRunsCache = { at: 0, runs: [], pending: null };
async function getReviewRuns() {
  const now = Date.now();
  if (reviewRunsCache.at && now - reviewRunsCache.at < 20000) return reviewRunsCache.runs;
  if (reviewRunsCache.pending) return reviewRunsCache.pending;
  reviewRunsCache.pending = (async () => {
    const seen = new Map();
    try {
      let before = null;
      for (let page = 0; page < 12; page++) {
        const { stdout, ok } = await execNode(['runs', '交付验收', '--json', ...(before != null ? ['--before', String(before)] : [])], { timeout: 15000 });
        if (!ok) break;
        const data = JSON.parse(stdout);
        const list = Array.isArray(data.runs) ? data.runs : [];
        for (const r of list) if (r && typeof r.id === 'number' && !seen.has(r.id)) seen.set(r.id, r);
        const next = data.before;
        if (next == null || list.length === 0 || next === before) break;
        before = next;
      }
    } catch { /* 降级：只用已取到的页 */ }
    const runs = [...seen.values()]
      .map((r) => slimRun(r))
      .filter((r) => r.roleKey === 'review')
      .sort((a, b) => a.id - b.id);
    reviewRunsCache = { at: Date.now(), runs, pending: null };
    return runs;
  })();
  return reviewRunsCache.pending;
}

function roleOfRule(ruleName) {
  const r = String(ruleName || '');
  if (/WorkBuddy\s*验收/.test(r)) return { role: '验收者', roleKey: 'accept' };
  if (/交付验收|审核|验收/.test(r)) return { role: '审核者', roleKey: 'review' };
  if (/看门狗/.test(r)) return { role: '看门狗', roleKey: 'watchdog' };
  if (/派单|拆步|扫描收件箱/.test(r)) return { role: '窗口派单', roleKey: 'dispatch' };
  if (/实现|返工|执行单步/.test(r)) return { role: '实现者', roleKey: 'dev' };
  return { role: '其他', roleKey: 'other' };
}

/* 轮次的实际 token 消耗方（看板「执行者」展示与图例、token 明细保持同一套口径）：
 * 2026-12-25 起审核 / 看门狗 / 验收统一由 Codex 执行，实现者为 Qoder 或 Codex。 */
function runConsumerLabel(roleKey, agentId, agentName) {
  if (roleKey === 'review') return 'Codex（代审）';
  if (roleKey === 'accept') return 'Codex（代验收）';
  if (roleKey === 'watchdog') return agentId === 'dev' ? 'Qoder' : 'Codex（代巡检）';
  if (agentId === 'dev') return 'Qoder';
  if (agentId === 'codex') return 'Codex';
  return agentName || agentId || null;
}

/* 卡片正文里引用的交付物路径（只返回盘上真实存在的文件；任务归档后 tasks/ ↔ archive/ 自动换位解析） */
const CARD_LINK_RE = /((?:tasks|archive|reports|output|console)\/[A-Za-z0-9._\-\/]+\.(?:md|txt|json|png|jpe?g|webp|gif|html|pdf|log|mjs|js|css|sh))/g;
async function cardLinks(c) {
  const text = `${(c && c.text) || ''}\n${(c && c.about) || ''}`;
  const out = [];
  const seen = new Set();
  for (const m of String(text).matchAll(CARD_LINK_RE)) {
    const raw = m[1].replace(/[.,;:]+$/, '');
    if (seen.has(raw) || raw.split('/').includes('..')) continue;
    seen.add(raw);
    const cands = [raw];
    if (raw.startsWith('tasks/')) cands.push('archive/' + raw.slice(6));
    if (raw.startsWith('archive/')) cands.push('tasks/' + raw.slice(8));
    let rel = null;
    for (const cand of cands) {
      try {
        const abs = path.resolve(PIPELINE, cand);
        if (!abs.startsWith(PIPELINE + path.sep)) continue;
        if ((await fsp.stat(abs)).isFile()) { rel = cand; break; }
      } catch { /* 试下一个候选 */ }
    }
    if (rel) out.push({ label: raw, p: rel });
    if (out.length >= 8) break;
  }
  return out;
}

function subjectOfRun(r) {
  const ev = Array.isArray(r.events) ? r.events : [];
  const hit = ev.find((e) => e && e.subject);
  return hit ? hit.subject : null;
}

function slimRun(r) {
  const ev = Array.isArray(r.events) ? r.events : [];
  const role = roleOfRule(r.rule);
  return {
    id: r.id, rule: r.rule, agent: r.agent, role: role.role, roleKey: role.roleKey,
    state: r.state, attempts: r.attempts ?? 0, manual: !!r.manual,
    createdAt: r.createdAt || null, claimedAt: r.claimedAt || null, finishedAt: r.finishedAt || null,
    subject: subjectOfRun(r),
    summary: String(r.summary || '').slice(0, 600),
    error: String(r.error || '').slice(0, 300),
    events: ev.slice(0, 4).map((e) => ({ type: e.type || null, subject: e.subject || null, summary: String(e.summary || '').slice(0, 200) })),
  };
}

const ACTIVE_STATES = new Set(['claimed', 'running', 'queued', 'retrying']);
function isActiveRun(r) {
  if (!r) return false;
  if (r.finishedAt) return false;
  return ACTIVE_STATES.has(r.state) || !['done', 'cancelled', 'failed', 'nothing'].includes(r.state);
}

/* ============================== worker 轮次原始日志 ============================== */
const workerCache = new Map(); // runId -> {key, data}
let workerDirList = { at: 0, names: [] };
async function listWorkerDirs() {
  const now = Date.now();
  if (now - workerDirList.at < 1500) return workerDirList.names;
  try { workerDirList = { at: now, names: await fsp.readdir(WORKER_RUNS) }; } catch { workerDirList = { at: now, names: [] }; }
  return workerDirList.names;
}
async function findWorkerDir(runId) {
  const match = (n) => n.startsWith(`${runId}-`) && /^\d+$/.test(n.slice(String(runId).length + 1));
  let names = (await listWorkerDirs()).filter(match);
  if (!names.length) {
    // 刚启动的轮次目录可能还没进缓存列表：绕开缓存再查一次
    try { names = (await fsp.readdir(WORKER_RUNS)).filter(match); } catch { return null; }
  }
  if (!names.length) return null;
  let best = null, bestT = -1;
  for (const n of names) {
    try {
      const st = await fsp.stat(path.join(WORKER_RUNS, n));
      if (st.mtimeMs > bestT) { bestT = st.mtimeMs; best = n; }
    } catch { /* ignore */ }
  }
  return best;
}

function pidAlive(pid) {
  if (!pid || typeof pid !== 'number') return null;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function readRunWorker(runId) {
  const dirName = await findWorkerDir(runId);
  if (!dirName) return null;
  const dir = path.join(WORKER_RUNS, dirName);
  const f = (n) => path.join(dir, n);
  const stats = {};
  for (const n of ['entry.json', 'exit-1', 'stdout-1.log', 'stderr-1.log', 'context.json']) {
    try { stats[n] = await fsp.stat(f(n)); } catch { stats[n] = null; }
  }
  const key = dirName + '|' + Object.values(stats).map((s) => (s ? `${s.size}:${s.mtimeMs}` : 'x')).join('|');
  const cached = workerCache.get(runId);
  if (cached && cached.key === key) return cached.data;

  const data = { dir: dirName, attempt: Number(dirName.slice(String(runId).length + 1)) || 1, launchedAt: null, pid: null, pidAlive: null, exitCode: null, stdout: '', stderrHead: '', stderrTail: '', fallback: false, wrapMode: null, contextEvents: [], stdoutSize: stats['stdout-1.log']?.size ?? 0, stderrSize: stats['stderr-1.log']?.size ?? 0 };
  if (stats['entry.json']) {
    try {
      const entry = JSON.parse(await fsp.readFile(f('entry.json'), 'utf8'));
      // 只取安全字段，绝不透传 entry.token / job.token
      data.launchedAt = typeof entry.launchedAt === 'number' ? toIso(entry.launchedAt) : null;
      data.pid = typeof entry.pid === 'number' ? entry.pid : null;
      data.pidAlive = pidAlive(data.pid);
    } catch { /* ignore */ }
  }
  if (stats['exit-1']) {
    const ex = (await readFileText(f('exit-1'), 100)) || '';
    data.exitCode = ex.trim() === '' ? null : Number(ex.trim());
    if (Number.isNaN(data.exitCode)) data.exitCode = ex.trim();
  }
  if (stats['stdout-1.log']) data.stdout = (await readFileTail(f('stdout-1.log'), 6000)) || '';
  if (stats['stderr-1.log']) {
    data.stderrHead = await readFileHead(f('stderr-1.log'), 600);
    data.stderrTail = await readFileTail(f('stderr-1.log'), 1800);
    const errAll = `${data.stderrHead}\n${data.stderrTail}`;
    // review-wrap 标记：direct = 2026-12-24 起 CBC 已停用，审核/验收直接由 Codex 执行；fallback = 旧版检测到 CBC 额度耗尽后降级 Codex
    data.wrapMode = /\[review-wrap\]/.test(errAll) ? (/CBC 已停用/.test(errAll) ? 'direct' : (/CBC 额度耗尽/.test(errAll) ? 'fallback' : 'wrap')) : null;
    data.fallback = data.wrapMode === 'fallback';
  }
  if (stats['context.json']) {
    try {
      const ctx = JSON.parse(await fsp.readFile(f('context.json'), 'utf8'));
      data.contextEvents = (ctx.events || []).map((e) => ({ type: e.type || null, subject: e.subject || null, summary: String(e.summary || '').slice(0, 300) }));
    } catch { /* ignore */ }
  }
  workerCache.set(runId, { key, data });
  if (workerCache.size > 120) { const k = workerCache.keys().next().value; workerCache.delete(k); }
  return data;
}

/* ============================== Qoder 会话索引与解析 ============================== */
let sessionIndex = { at: 0, byName: new Map() };

function parseSessionHead(head) {
  const rm = head.match(/按规则「([^」]+)」/);
  const rule = rm ? rm[1] : null;
  let subject = null;
  const sm = head.match(/发生了：(?:\\n|\s)*-\s*\S+\s+[\w.]+\s+([A-Za-z0-9][A-Za-z0-9._-]*)/);
  if (sm) subject = sm[1];
  if (!subject) {
    const fm = head.match(/(?:dispatch\.qoder|dispatch\.codex|dev\.rework\.\w+|dev\.done|card\.answered)\s+([A-Za-z0-9][A-Za-z0-9._-]*)/);
    if (fm) subject = fm[1];
  }
  let firstTs = null;
  const tm = head.match(/"timestamp":"(20\d\d-\d\d-\d\dT[0-9:.]+Z?)"/);
  if (tm) firstTs = tm[1];
  if (!firstTs) { const tn = head.match(/"timestamp":(\d{13})/); if (tn) firstTs = new Date(Number(tn[1])).toISOString(); }
  return { rule, subject, firstTs: toIso(firstTs) };
}

async function getSessionIndex(force = false) {
  if (!force && Date.now() - sessionIndex.at < 8000) return sessionIndex.byName;
  let names = [];
  try { names = (await fsp.readdir(QODER_DIR)).filter((n) => n.endsWith('.jsonl')); } catch { sessionIndex = { at: Date.now(), byName: new Map() }; return sessionIndex.byName; }
  const prev = sessionIndex.byName;
  const next = new Map();
  let cursor = 0;
  const CONCURRENCY = 16;
  async function worker() {
    while (cursor < names.length) {
      const name = names[cursor++];
      const file = path.join(QODER_DIR, name);
      let st;
      try { st = await fsp.stat(file); } catch { continue; }
      const key = `${st.size}:${st.mtimeMs}`;
      const old = prev.get(name);
      if (old && old.key === key) { next.set(name, old); continue; }
      try {
        const head = await readFileHead(file, 32768);
        const info = parseSessionHead(head);
        next.set(name, { key, file, name, sessionId: name.replace(/\.jsonl$/, ''), size: st.size, mtimeMs: st.mtimeMs, ...info });
      } catch { /* skip broken file */ }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  sessionIndex = { at: Date.now(), byName: next };
  return next;
}

function sessionEntriesForSubject(index, subject) {
  if (!subject) return [];
  const out = [];
  for (const e of index.values()) if (e.subject === subject) out.push(e);
  out.sort((a, b) => (ms(a.firstTs) || 0) - (ms(b.firstTs) || 0));
  return out;
}

function sessionsForRun(run, index, subject) {
  if (!subject) return [];
  if (!/Qoder/i.test(String(run.rule || ''))) return []; // Qoder 会话只属于 Qoder 执行的规则轮次，审核/看门狗/Codex 不关联
  const created = ms(run.claimedAt || run.createdAt);
  const finished = run.finishedAt ? ms(run.finishedAt) : Date.now();
  if (!created) return [];
  return sessionEntriesForSubject(index, subject).filter((e) => {
    const ft = ms(e.firstTs);
    if (!ft) return false;
    return ft >= created - 30000 && ft <= Math.max(finished, created + 120000) + 90000;
  });
}

function truncateJson(v, max = 600) {
  let s;
  try { s = JSON.stringify(v); } catch { s = String(v); }
  s = s || '';
  return s.length > max ? s.slice(0, max) + '…' : s;
}

function toolSummary(name, input) {
  const inp = input && typeof input === 'object' ? input : {};
  const rel = (p) => {
    if (typeof p !== 'string') return '';
    const abs = path.resolve(String(p));
    if (abs === PIPELINE) return '.';
    if (abs.startsWith(PIPELINE + path.sep)) return path.relative(PIPELINE, abs).split(path.sep).join('/');
    return p;
  };
  switch (name) {
    case 'Bash': return String(inp.description || String(inp.command || '').split('\n')[0] || '').slice(0, 160);
    case 'Read': return rel(inp.file_path);
    case 'Write': return rel(inp.file_path);
    case 'Edit': return rel(inp.file_path) + (inp.old_string ? ` · 改 ${String(inp.old_string).length}→${String(inp.new_string || '').length} 字` : '');
    case 'Grep': return `${inp.pattern || ''}${inp.path ? ' @ ' + rel(inp.path) : ''}`.slice(0, 160);
    case 'Glob': return `${inp.pattern || ''}${inp.path ? ' @ ' + rel(inp.path) : ''}`.slice(0, 160);
    case 'Skill': return String(inp.skill || inp.name || '');
    case 'Task':
    case 'Agent': return String(inp.description || inp.subagent_type || '').slice(0, 160);
    case 'TaskStop': return String(inp.task_id || '');
    case 'mcp_list': return String(inp.keyword || inp.server || '');
    case 'mcp_call': return String(inp.toolName || '');
    case 'ImageGen': return String(inp.name || inp.prompt || '').slice(0, 120);
    default: return truncateJson(inp, 140);
  }
}

const sessionCache = new Map(); // file -> {key, data}
async function loadSession(file, { maxSteps = 500 } = {}) {
  let st;
  try { st = await fsp.stat(file); } catch { return null; }
  const key = `${st.size}:${st.mtimeMs}`;
  const cached = sessionCache.get(file);
  if (cached && cached.key === key) return cached.data;
  let raw = '';
  try { raw = await fsp.readFile(file, 'utf8'); } catch { return null; }
  const steps = [];
  const counts = { thinking: 0, text: 0, tool: 0, total: 0 };
  const tools = {};
  // 每次模型调用（assistant 消息带 usage）：Qoder 平台 input/output tokens 恒为 0，真实可用的是 credits 与 context_usage_ratio
  const usage = { calls: 0, credits: 0, input: 0, output: 0, cacheCreate: 0, cacheRead: 0, tokensReported: false, ratioFirst: null, ratioLast: null, ratioMax: null };
  const round6 = (v) => (typeof v === 'number' && isFinite(v) ? Math.round(v * 1e6) / 1e6 : 0);
  let finalText = null, firstTs = null, lastTs = null;
  let seq = 0;
  for (const line of raw.split('\n')) {
    if (!line) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    const ts = o.timestamp != null ? toIso(o.timestamp) : null;
    if (ts) { if (!firstTs) firstTs = ts; lastTs = ts; }
    if (o.type !== 'assistant') continue;
    const content = o.message && o.message.content;
    const blocks = Array.isArray(content) ? content : (content ? [content] : []);
    let firstIdxOfMsg = -1;
    for (const b of blocks) {
      if (!b || !b.type) continue;
      if (b.type === 'thinking') {
        const text = String(b.thinking || '').trim();
        if (!text) continue;
        const idx = seq++;
        if (firstIdxOfMsg < 0) firstIdxOfMsg = steps.length;
        counts.thinking++; counts.total++;
        steps.push({ idx, kind: 'thinking', ts, text: text.slice(0, 4500) });
      } else if (b.type === 'text') {
        const text = String(b.text || '').trim();
        if (!text) continue;
        const idx = seq++;
        if (firstIdxOfMsg < 0) firstIdxOfMsg = steps.length;
        counts.text++; counts.total++;
        finalText = text;
        steps.push({ idx, kind: 'text', ts, text: text.slice(0, 4500) });
      } else if (b.type === 'tool_use') {
        const name = b.name || 'tool';
        const idx = seq++;
        if (firstIdxOfMsg < 0) firstIdxOfMsg = steps.length;
        counts.tool++; counts.total++;
        tools[name] = (tools[name] || 0) + 1;
        steps.push({ idx, kind: 'tool', ts, name, summary: toolSummary(name, b.input), input: truncateJson(b.input, 500) });
      }
    }
    const u = o.message && o.message.usage;
    if (u && typeof u === 'object') {
      const credits = typeof u.credits === 'number' && isFinite(u.credits) ? u.credits : null;
      const inp = Number(u.input_tokens) || 0, out = Number(u.output_tokens) || 0;
      const cc = Number(u.cache_creation_input_tokens) || 0, cr = Number(u.cache_read_input_tokens) || 0;
      const ratio = typeof u.context_usage_ratio === 'number' && isFinite(u.context_usage_ratio) ? u.context_usage_ratio : null;
      usage.calls += 1;
      if (credits != null) usage.credits += credits;
      usage.input += inp; usage.output += out; usage.cacheCreate += cc; usage.cacheRead += cr;
      if (inp || out || cc || cr) usage.tokensReported = true;
      if (ratio != null) {
        if (usage.ratioFirst == null) usage.ratioFirst = ratio;
        usage.ratioLast = ratio;
        if (usage.ratioMax == null || ratio > usage.ratioMax) usage.ratioMax = ratio;
      }
      if (firstIdxOfMsg >= 0) {
        steps[firstIdxOfMsg].usage = { credits: credits != null ? round6(credits) : null, input: inp, output: out, cacheCreate: cc, cacheRead: cr, ratio: ratio != null ? round6(ratio) : null };
      }
    }
  }
  const trimmed = steps.length > maxSteps ? steps.slice(-maxSteps) : steps;
  const data = {
    sessionId: path.basename(file, '.jsonl'), firstTs, lastTs, size: st.size, mtimeMs: st.mtimeMs,
    counts, tools, finalText: finalText ? finalText.slice(0, 6000) : null,
    usage: { ...usage, credits: round6(usage.credits), ratioFirst: usage.ratioFirst != null ? round6(usage.ratioFirst) : null, ratioLast: usage.ratioLast != null ? round6(usage.ratioLast) : null, ratioMax: usage.ratioMax != null ? round6(usage.ratioMax) : null },
    steps: trimmed, truncatedSteps: steps.length - trimmed.length,
  };
  sessionCache.set(file, { key, data });
  if (sessionCache.size > 40) { const k = sessionCache.keys().next().value; sessionCache.delete(k); }
  return data;
}

/* ============================== 按角色 Token / 额度统计（只读解析本机会话记录） ==============================
 * 内核 status 的 spending 由 run.usage 汇总（2026-12-22 起 cli-wrap 输出 [autoloop-usage] 标记 + 本机 command 插件
 * ~/.agent-autoloop/plugins/command/agent.ts 写入；Qoder 平台不返回 token，Qoder 轮次仍如实计 missing），
 * 真实用量同时分散在各执行平台的会话记录里，这里按「角色」只读聚合：
 *   - Qoder（实现者）：~/.qoder-cn/projects/<pipeline>/*.jsonl  → assistant 消息 usage.credits（token 字段恒 0，平台未上报）
 *   - CodeBuddy（CBC 审核 / 看门狗 / 验收）：~/.codebuddy/projects/<pipeline>/*.jsonl → providerData.usage（每次模型调用一条）
 *   - Codex（Codex 实现 / 代审 / 代巡检）：~/.codex/sessions 下所有 jsonl（仅 cwd == pipeline 的会话）→ token_usage_record.payload.usage（按次）
 *   - WorkBuddy 窗口（窗口）：~/.workbuddy/projects/<工作区>/*.jsonl → providerData.usage（每次模型调用一条，含 model / credits / original_credit）
 * 只读；按文件大小 + mtime 增量追加解析，15 秒节流刷新，不阻塞每次轮询。 */
const TOKEN_ROLE_ORDER = ['dev', 'review', 'watchdog', 'accept', 'window', 'dispatch', 'other'];
const TOKEN_ROLE_LABEL = { dev: '实现者', review: '审核者', watchdog: '看门狗', accept: '验收者', window: '窗口', dispatch: '窗口派单', other: '其他' };
const TOKEN_ROLE_MAIN = new Set(['dev', 'review', 'watchdog', 'accept', 'window']);
const TOKEN_AGENT_ORDER = { qoder: 0, codex: 1, workbuddy: 2 };
const TOKEN_SUBJECT_RE = /发生了：(?:\\n|\s)*-\s*\S+\s+[\w.]+\s+([A-Za-z0-9][A-Za-z0-9._-]*)/;
const TOKEN_REFRESH_MS = 15000;
const tokenFiles = new Map(); // abs file -> entry（offset 为已读到的字节位置，tail 为未换行的残片）
let tokenSnap = null;
let tokenBuilding = null;

function tokenAgentLabel(source, roleKey) {
  if (source === 'qoder') return 'Qoder';
  if (source === 'codex') return roleKey === 'review' ? 'Codex（代审）' : roleKey === 'watchdog' ? 'Codex（代巡检）' : roleKey === 'accept' ? 'Codex（代验收）' : 'Codex';
  if (source === 'workbuddy') return 'WorkBuddy';
  return String(source || '未知');
}

function emptyModelStat(model) {
  return { model, calls: 0, input: 0, output: 0, cached: 0, credits: 0, originalCredits: 0 };
}

function newTokenEntry(source, file, st) {
  return {
    source, file, ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, offset: 0, tail: '',
    rule: null, subject: null, headParsed: false, skip: false,
    calls: 0, input: 0, output: 0, cached: 0, credits: 0, originalCredits: 0, lastTs: null, models: null,
  };
}

function readSlice(file, start, end) {
  const len = Math.max(0, end - start);
  if (!len) return Promise.resolve('');
  return fsp.open(file, 'r').then(async (fh) => {
    try {
      const buf = Buffer.allocUnsafe(len);
      let read = 0;
      while (read < len) {
        const r = await fh.read(buf, read, len - read, start + read);
        if (!r.bytesRead) break;
        read += r.bytesRead;
      }
      return buf.toString('utf8', 0, read);
    } finally { await fh.close(); }
  });
}

function parseQoderTokenLine(e, line) {
  if (line.indexOf('"usage":{') < 0 || line.indexOf('"type":"assistant"') < 0) return;
  const ui = line.indexOf('"usage":{');
  const seg = line.slice(ui, ui + 2000);
  const cm = seg.match(/"credits":(-?[0-9.eE+-]+)/);
  const im = seg.match(/"input_tokens":(\d+)/);
  const om = seg.match(/"output_tokens":(\d+)/);
  if (!cm && !im && !om) return;
  e.calls += 1;
  if (cm) e.credits += Number(cm[1]) || 0;
  if (im) e.input += Number(im[1]) || 0;
  if (om) e.output += Number(om[1]) || 0;
  const tm = line.match(/"timestamp":(\d{13})/);
  if (tm) { const t = Number(tm[1]); if (!e.lastTs || t > e.lastTs) e.lastTs = t; }
}

function parseCodebuddyTokenLine(e, line) {
  if (line.indexOf('"providerData"') < 0 || line.indexOf('"usage"') < 0) return;
  let o; try { o = JSON.parse(line); } catch { return; }
  const pd = o.providerData; const u = pd && pd.usage;
  if (!u || !(u.requests || u.inputTokens || u.outputTokens)) return;
  e.calls += 1;
  e.input += Number(u.inputTokens) || 0;
  e.output += Number(u.outputTokens) || 0;
  let cached = Array.isArray(u.inputTokensDetails) && u.inputTokensDetails[0] ? Number(u.inputTokensDetails[0].cached_tokens) || 0 : 0;
  if (!cached && pd.rawUsage) cached = Number(pd.rawUsage.prompt_cache_hit_tokens) || 0;
  e.cached += cached;
  if (pd.rawUsage && typeof pd.rawUsage.credit === 'number' && isFinite(pd.rawUsage.credit)) e.credits += pd.rawUsage.credit;
}

function parseWorkbuddyTokenLine(e, line) {
  // WorkBuddy 窗口会话：function_call / assistant message / model-usage 三类记录带 providerData.usage（每次模型调用一条）
  if (line.indexOf('"providerData"') < 0 || line.indexOf('"usage"') < 0) return;
  let o; try { o = JSON.parse(line); } catch { return; }
  const pd = o.providerData; const u = pd && pd.usage;
  if (!u || !(u.requests || u.inputTokens || u.outputTokens)) return;
  const input = Number(u.inputTokens) || 0;
  const output = Number(u.outputTokens) || 0;
  let cached = Array.isArray(u.inputTokensDetails) && u.inputTokensDetails[0] ? Number(u.inputTokensDetails[0].cached_tokens) || 0 : 0;
  const raw = pd.rawUsage || {};
  if (!cached) cached = Number(raw.prompt_cache_hit_tokens) || 0;
  const rawCredit = typeof raw.credit === 'number' && isFinite(raw.credit) ? raw.credit : 0;
  const rawOriginal = typeof raw.original_credit === 'number' && isFinite(raw.original_credit) ? raw.original_credit : 0;
  e.calls += 1;
  e.input += input; e.output += output; e.cached += cached; e.credits += rawCredit; e.originalCredits += rawOriginal;
  const model = String(pd.model || 'unknown');
  if (!e.models) e.models = {};
  const m = e.models[model] || (e.models[model] = emptyModelStat(model));
  m.calls += 1; m.input += input; m.output += output; m.cached += cached; m.credits += rawCredit; m.originalCredits += rawOriginal;
  const ts = typeof o.timestamp === 'number' ? o.timestamp : Date.parse(o.timestamp);
  if (!isNaN(ts) && (!e.lastTs || ts > e.lastTs)) e.lastTs = ts;
}

function parseCodexTokenLine(e, line) {
  if (!line) return;
  if (e.rule == null && line.indexOf('按规则「') >= 0) {
    const m = line.match(/按规则「([^」]+)」/);
    if (m) e.rule = m[1];
    if (!e.subject) { const sm = line.match(TOKEN_SUBJECT_RE); if (sm) e.subject = sm[1]; }
  }
  if (line.indexOf('"type":"token_usage_record"') >= 0) {
    let o; try { o = JSON.parse(line); } catch { return; }
    const u = o.payload && o.payload.usage;
    if (!u) return;
    e.calls += 1;
    e.input += Number(u.input_tokens) || 0;
    e.output += Number(u.output_tokens) || 0;
    e.cached += Number(u.cached_input_tokens) || 0;
    const t = Date.parse(o.timestamp);
    if (!isNaN(t) && (!e.lastTs || t > e.lastTs)) e.lastTs = t;
  }
}

async function consumeTokenFile(e, st) {
  if (st.size < e.offset || (e.ino && e.ino !== st.ino)) {
    Object.assign(e, { ino: st.ino, offset: 0, tail: '', rule: null, subject: null, headParsed: false, calls: 0, input: 0, output: 0, cached: 0, credits: 0, originalCredits: 0, lastTs: null, models: null });
  }
  e.ino = st.ino;
  if (st.size === e.offset && e.mtimeMs === st.mtimeMs) return;
  const text = await readSlice(e.file, e.offset, st.size);
  const combined = e.tail + text;
  const idx = combined.lastIndexOf('\n');
  let lines = [], tail = combined;
  if (idx >= 0) { lines = combined.slice(0, idx).split('\n'); tail = combined.slice(idx + 1); }
  if (!e.headParsed && e.source !== 'codex' && e.source !== 'workbuddy') {
    const info = parseSessionHead(combined.slice(0, 32768));
    if (info.rule) e.rule = info.rule;
    if (info.subject) e.subject = info.subject;
    e.headParsed = true;
  }
  for (const line of lines) {
    if (!line) continue;
    if (e.source === 'qoder') parseQoderTokenLine(e, line);
    else if (e.source === 'codebuddy') parseCodebuddyTokenLine(e, line);
    else if (e.source === 'workbuddy') parseWorkbuddyTokenLine(e, line);
    else parseCodexTokenLine(e, line);
  }
  e.tail = tail;
  e.offset = st.size;
  e.size = st.size;
  e.mtimeMs = st.mtimeMs;
  if (e.source === 'codebuddy') e.lastTs = st.mtimeMs;
  if (!e.lastTs) e.lastTs = st.mtimeMs;
}

async function runPool(jobs, limit = 8) {
  let cursor = 0;
  async function worker() {
    while (cursor < jobs.length) {
      const j = jobs[cursor++];
      try { await j(); } catch { /* 单个文件解析失败不影响整体统计 */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));
}

async function refreshDirEntries(dir, source, seen, jobs) {
  let names = [];
  try { names = (await fsp.readdir(dir)).filter((n) => n.endsWith('.jsonl')); } catch { return; }
  for (const n of names) {
    const f = path.join(dir, n);
    seen.add(f);
    jobs.push(async () => {
      let st; try { st = await fsp.stat(f); } catch { return; }
      const prev = tokenFiles.get(f);
      if (prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs && prev.ino === st.ino) return;
      let e = prev;
      if (!e) { e = newTokenEntry(source, f, st); tokenFiles.set(f, e); }
      await consumeTokenFile(e, st);
    });
  }
}

async function listJsonlRec(dir, out = [], depth = 0) {
  if (depth > 6) return out;
  let ents = [];
  try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const ent of ents) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) await listJsonlRec(p, out, depth + 1);
    else if (ent.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

async function refreshCodexEntries(seen, jobs) {
  const files = await listJsonlRec(CODEX_DIR);
  for (const f of files) {
    seen.add(f);
    jobs.push(async () => {
      let st; try { st = await fsp.stat(f); } catch { return; }
      const prev = tokenFiles.get(f);
      if (prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs && prev.ino === st.ino) return;
      if (prev && prev.skip) { prev.size = st.size; prev.mtimeMs = st.mtimeMs; return; }
      if (!prev) {
        let head = '';
        try { head = await readSlice(f, 0, Math.min(262144, st.size)); } catch { return; }
        const nl = head.indexOf('\n');
        const firstLine = nl >= 0 ? head.slice(0, nl) : head;
        let meta = null; try { meta = JSON.parse(firstLine); } catch { return; } // 首行还没写完，下次刷新再判
        if (!meta || !meta.payload || meta.payload.cwd !== PIPELINE) {
          tokenFiles.set(f, { source: 'codex', file: f, ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, offset: 0, tail: '', rule: null, subject: null, headParsed: true, skip: true, calls: 0, input: 0, output: 0, cached: 0, credits: 0, lastTs: null });
          return;
        }
        const e = newTokenEntry('codex', f, st);
        e.headParsed = true;
        tokenFiles.set(f, e);
        await consumeTokenFile(e, st);
      } else {
        await consumeTokenFile(prev, st);
      }
    });
  }
}

const roundCredits = (n) => Math.round((Number(n) || 0) * 1e4) / 1e4;
function modelsOut(map) {
  if (!map || !map.size) return undefined;
  return [...map.values()]
    .sort((a, b) => (b.input + b.output) - (a.input + a.output) || b.calls - a.calls)
    .map((m) => ({ ...m, credits: roundCredits(m.credits), originalCredits: roundCredits(m.originalCredits) }));
}
function mergeModels(target, list) {
  if (!Array.isArray(list)) return;
  for (const m of list) {
    const cur = target.get(m.model) || emptyModelStat(m.model);
    cur.calls += m.calls || 0; cur.input += m.input || 0; cur.output += m.output || 0; cur.cached += m.cached || 0;
    cur.credits += m.credits || 0; cur.originalCredits += m.originalCredits || 0;
    target.set(m.model, cur);
  }
}

function buildTokenRows(sessions, minTs) {
  const byRole = new Map();
  const ensure = (roleKey) => {
    let r = byRole.get(roleKey);
    if (!r) {
      r = { roleKey, role: TOKEN_ROLE_LABEL[roleKey] || roleKey, calls: 0, sessions: 0, input: 0, output: 0, cached: 0, credits: 0, originalCredits: 0, tokensReported: false, agents: new Map() };
      byRole.set(roleKey, r);
    }
    return r;
  };
  for (const key of TOKEN_ROLE_ORDER) if (TOKEN_ROLE_MAIN.has(key)) ensure(key);
  for (const s of sessions) {
    if (s.lastTs < minTs) continue;
    const r = ensure(s.roleKey);
    const orig = Number(s.originalCredits) || 0;
    r.calls += s.calls; r.sessions += 1; r.input += s.input; r.output += s.output; r.cached += s.cached; r.credits += s.credits; r.originalCredits += orig;
    if (s.input || s.output || s.cached) r.tokensReported = true;
    let a = r.agents.get(s.agent);
    if (!a) { a = { agent: s.agent, source: s.source, sessions: 0, calls: 0, input: 0, output: 0, cached: 0, credits: 0, originalCredits: 0, tokensReported: false, models: new Map() }; r.agents.set(s.agent, a); }
    a.sessions += 1; a.calls += s.calls; a.input += s.input; a.output += s.output; a.cached += s.cached; a.credits += s.credits; a.originalCredits += orig;
    if (s.input || s.output || s.cached) a.tokensReported = true;
    mergeModels(a.models, s.models);
  }
  return TOKEN_ROLE_ORDER.filter((k) => byRole.has(k) && (TOKEN_ROLE_MAIN.has(k) || byRole.get(k).sessions > 0)).map((k) => {
    const r = byRole.get(k);
    const agents = [...r.agents.values()].sort((a, b) => (TOKEN_AGENT_ORDER[a.source] ?? 9) - (TOKEN_AGENT_ORDER[b.source] ?? 9)).map((a) => {
      const models = modelsOut(a.models);
      return { agent: a.agent, source: a.source, sessions: a.sessions, calls: a.calls, input: a.input, output: a.output, cached: a.cached, credits: roundCredits(a.credits), originalCredits: roundCredits(a.originalCredits), tokensReported: a.tokensReported, ...(models ? { models } : {}) };
    });
    return { roleKey: r.roleKey, role: r.role, calls: r.calls, sessions: r.sessions, input: r.input, output: r.output, cached: r.cached, credits: roundCredits(r.credits), originalCredits: roundCredits(r.originalCredits), tokensReported: r.tokensReported, agents };
  });
}

function computeTokenSnap() {
  const now = Date.now();
  const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
  const weekStart = new Date(dayStart.getTime() - 6 * 86400000);
  const sessions = [];
  const files = { qoder: 0, codebuddy: 0, codex: 0, workbuddy: 0 };
  for (const e of tokenFiles.values()) {
    if (e.skip) continue;
    if (!INCLUDE_CODEBUDDY && e.source === 'codebuddy') continue;
    files[e.source] = (files[e.source] || 0) + 1;
    if (!e.calls) continue;
    const isWindow = e.source === 'workbuddy';
    const role = isWindow ? { roleKey: 'window', role: TOKEN_ROLE_LABEL.window } : roleOfRule(e.rule);
    const subject = !isWindow && e.subject && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(e.subject) ? e.subject : null;
    const models = isWindow && e.models ? modelsOut(new Map(Object.entries(e.models))) : undefined;
    sessions.push({
      source: e.source, roleKey: role.roleKey, agent: tokenAgentLabel(e.source, role.roleKey), rule: isWindow ? 'WorkBuddy 窗口会话' : (e.rule || null), subject,
      calls: e.calls, input: e.input, output: e.output, cached: e.cached, credits: roundCredits(e.credits), originalCredits: roundCredits(e.originalCredits),
      ...(models ? { models } : {}),
      lastTs: e.lastTs || e.mtimeMs || 0,
    });
  }
  return {
    at: now, dayStart: dayStart.getTime(), weekStart: weekStart.getTime(), files, sessions,
    windows: {
      today: buildTokenRows(sessions, dayStart.getTime()),
      week: buildTokenRows(sessions, weekStart.getTime()),
      total: buildTokenRows(sessions, 0),
    },
  };
}

async function rebuildTokenIndex() {
  if (tokenBuilding) return tokenBuilding;
  tokenBuilding = (async () => {
    const seen = new Set();
    const jobs = [];
    await Promise.all([
      refreshDirEntries(QODER_DIR, 'qoder', seen, jobs),
      INCLUDE_CODEBUDDY ? refreshDirEntries(CODEBUDDY_DIR, 'codebuddy', seen, jobs) : Promise.resolve(),
      refreshCodexEntries(seen, jobs),
      refreshDirEntries(WORKBUDDY_DIR, 'workbuddy', seen, jobs),
    ]);
    await runPool(jobs, 8);
    for (const f of [...tokenFiles.keys()]) if (!seen.has(f)) tokenFiles.delete(f);
    tokenSnap = computeTokenSnap();
    return tokenSnap;
  })().finally(() => { tokenBuilding = null; });
  return tokenBuilding;
}

async function getTokenSnap() {
  if (!tokenSnap) {
    await rebuildTokenIndex();
    return tokenSnap;
  }
  if (Date.now() - tokenSnap.at >= TOKEN_REFRESH_MS && !tokenBuilding) rebuildTokenIndex().catch(() => {});
  return tokenSnap;
}

/* ============================== verdict.md 解析 ============================== */
const verdictCache = new Map(); // file -> {key, data}

// 按 Markdown 二级标题切出一段（跳过代码围栏内的伪标题；### 子标题不截断）
function extractMdSection(text, headRe) {
  const lines = text.split('\n');
  let start = -1, title = null, inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/^```/.test(ln.trim())) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = ln.match(headRe);
    if (m) { start = i; title = (m[1] !== undefined ? m[1] : ln).trim(); break; }
  }
  if (start < 0) return null;
  let end = lines.length;
  inFence = false;
  for (let j = start + 1; j < lines.length; j++) {
    const ln = lines[j];
    if (/^```/.test(ln.trim())) { inFence = !inFence; continue; }
    if (!inFence && /^##(?!#)\s/.test(ln)) { end = j; break; }
  }
  return { title, body: lines.slice(start + 1, end).join('\n') };
}

// 裁决行必须是独立一行「VERDICT: PASS|FAIL」（允许粗体/引用/行尾括注），取最后一行；
// 代码块内的示例仅在全文没有代码块外裁决行时才作为兜底，避免正文/证据引用里的 PASS 覆盖最终裁决。
function extractVerdictFlag(text) {
  const outside = [];
  const all = [];
  let inFence = false;
  for (const raw of text.split('\n')) {
    const t = raw.trim();
    if (t.startsWith('```')) { inFence = !inFence; continue; }
    const m = t.match(/^(?:>\s*)?[*_`]*VERDICT[*_`]*\s*[:：]\s*[*_`]*(PASS|FAIL)\b[*_`]*\s*(?:[（(].*|[—–-]{1,2}\s.*)?$/i);
    if (!m) continue;
    const v = m[1].toUpperCase();
    all.push(v);
    if (!inFence) outside.push(v);
  }
  const lines = outside.length ? outside : all;
  return lines.length ? lines[lines.length - 1] : null;
}

function conclusionJudgesFail(conclusion) {
  if (!conclusion) return false;
  if (/(?:审核|验收)未通过/.test(conclusion)) return true;
  return /(?:判(?:定|决|为)?\s*(?:本轮|本单|该单)?\s*(?:为|是)?\s*[:：]?\s*FAIL\b|(?:结论|裁决)\s*[:：为是]+\s*FAIL\b)/i.test(conclusion);
}

function parseVerdict(text) {
  if (!text || !text.trim()) return null;
  let flag = extractVerdictFlag(text);
  if (!flag) {
    const hits = [...text.matchAll(/\[(PASS|FAIL)\]/gi)].map((x) => x[1].toUpperCase());
    if (hits.length) flag = hits.includes('FAIL') ? 'FAIL' : 'PASS';
  }
  if (!flag && /验收未通过/.test(text)) flag = 'FAIL';

  const times = [...text.matchAll(/(审核时间|裁决时间|验收时间|终审时间)\s*[:：]\s*([^\n]+)/g)].map((x) => ({ label: x[1], value: x[2].trim() }));

  // 代码块：原始命令与输出
  const codeBlocks = [...text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((x) => x[1]);
  const rawBlocks = codeBlocks.map((b) => b.trim()).filter((b) => b.length > 0);
  const commands = [];
  for (const b of codeBlocks) {
    let cur = null;
    for (const ln of b.split('\n')) {
      if (/^\s{0,3}\$ /.test(ln)) {
        if (cur) commands.push(cur);
        cur = { cmd: ln.replace(/^\s{0,3}\$ /, '').trim(), output: [] };
      } else if (cur) cur.output.push(ln);
    }
    if (cur) commands.push(cur);
  }
  const cmdList = commands.map((c) => ({ cmd: c.cmd.slice(0, 500), output: c.output.join('\n').trim().slice(0, 4000) })).filter((c) => c.cmd);

  // 版本绑定：| 路径 | 字节数 | sha256 |
  const bindings = [];
  const shaSet = new Set();
  for (const line of text.split('\n')) {
    if (!line.includes('|')) continue;
    const mm = line.match(/^\|\s*`?([^|`]+?)`?\s*\|\s*(\d+)\s*\|\s*`?([0-9a-fA-F]{64})`?\s*\|/);
    if (mm) {
      const p = mm[1].trim();
      const sha = mm[3].toLowerCase();
      if (p && !/^[-:\s]+$/.test(p) && !bindings.find((b) => b.path === p && b.sha256 === sha)) {
        bindings.push({ path: p, bytes: Number(mm[2]), sha256: sha });
      }
    }
  }
  for (const s of text.match(/\b[0-9a-f]{64}\b/g) || []) shaSet.add(s);

  // 逐门禁判定：表格行 + 列表 [PASS] + 粗体编号 — PASS（代码块内为示例，跳过）
  const gates = [];
  let gateFence = false;
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t.startsWith('```')) { gateFence = !gateFence; continue; }
    if (gateFence) continue;
    if (t.startsWith('|')) {
      const cells = t.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      if (cells.length >= 3) {
        const g0 = cells[0].replace(/\*\*/g, '').replace(/`/g, '').trim();
        if (/^(?:[GA]\d+)(?:\s|$|[、.：:])/.test(g0)) {
          let vIdx = -1, verdict = null;
          for (let i = 1; i < cells.length; i++) {
            const c = cells[i].replace(/\*\*/g, '').trim();
            const vm = c.match(/^(PASS|FAIL)\b/i);
            if (vm) { vIdx = i; verdict = vm[1].toUpperCase(); break; }
          }
          if (vIdx > 0) {
            const parenthetical = cells[vIdx].replace(/\*\*/g, '').replace(/^(PASS|FAIL)/i, '').trim();
            const reasonParts = cells.filter((_, i) => i !== 0 && i !== vIdx).map((c) => c.replace(/\*\*/g, ''));
            if (parenthetical) reasonParts.unshift(parenthetical.replace(/^[（(]|[）)]$/g, ''));
            gates.push({ gate: g0.slice(0, 160), verdict, reason: reasonParts.join(' · ').slice(0, 700) });
          }
        }
      }
    }
    let bm = t.match(/^[-*]\s*\[(PASS|FAIL)\]\s*(.+)$/i);
    if (bm) { gates.push({ gate: bm[2].replace(/`/g, '').slice(0, 160), verdict: bm[1].toUpperCase(), reason: '' }); continue; }
    bm = t.match(/^\*\*\s*(\d+[.、]\s*.+?)\s*[—–-]+\s*(PASS|FAIL)\s*\*\*/i);
    if (bm) { gates.push({ gate: bm[1].replace(/`/g, '').slice(0, 160), verdict: bm[2].toUpperCase(), reason: '' }); }
  }

  // 独立复跑小节
  let rerun = { detected: false, sectionTitle: null, items: [] };
  const rerunSec = extractMdSection(text, /^##\s+(.*(?:独立复跑|独立重渲染|独立重跑).*)$/);
  if (rerunSec) {
    rerun.detected = true;
    rerun.sectionTitle = rerunSec.title.replace(/^##\s*/, '').trim();
    const parts = rerunSec.body.split(/\n###\s+/).slice(1);
    for (const p of parts) {
      const nl = p.indexOf('\n');
      const title = (nl >= 0 ? p.slice(0, nl) : p).trim();
      const pb = nl >= 0 ? p.slice(nl + 1) : '';
      rerun.items.push({ title: title.slice(0, 160), hasCommand: /\$\s/.test(pb), hasHash: /\b[0-9a-f]{64}\b/.test(pb) });
    }
  }
  const rerunKeyword = /独立复跑|独立重渲染|逐份重算|独立重跑|独立复核/.test(text);

  // 审核结论段
  let conclusion = '';
  const conclSec = extractMdSection(text, /^##\s*(?:审核结论|验收结论|结论|总评).*$/);
  if (conclSec) {
    let body = conclSec.body;
    const vm = body.match(/^VERDICT\s*[:：]/m);
    if (vm) body = body.slice(0, vm.index);
    conclusion = body.replace(/\n-{3,}\s*$/g, '').trim();
  }

  // 抽查事实表（C1..）等不计入门禁
  const total = gates.length;
  const passCount = gates.filter((g) => g.verdict === 'PASS').length;
  const failCount = gates.filter((g) => g.verdict === 'FAIL').length;

  // 冲突兜底：裁决行写 PASS，但逐门禁存在 FAIL 或结论段明确判 FAIL → 不得静默显示为通过
  let flagConflict = null;
  const failGates = gates.filter((g) => g.verdict === 'FAIL');
  const conclFail = conclusionJudgesFail(conclusion);
  if (flag === 'PASS' && (failGates.length || conclFail)) {
    const names = failGates.slice(0, 3).map((g) => (g.gate.match(/^[GA]\d+/) || [g.gate.slice(0, 16)])[0]).join('、');
    flagConflict = failGates.length
      ? `裁决行写的是 PASS，但逐门禁判定有 ${failGates.length} 项 FAIL（${names}）${conclFail ? '，且审核结论明确判 FAIL' : ''}，已按 FAIL 处理`
      : '裁决行写的是 PASS，但审核结论明确判 FAIL/未通过，已按 FAIL 处理';
    flag = 'FAIL';
  }

  const signals = {
    verdict: !!flag,
    reviewTime: times.length > 0,
    versionBindings: bindings.length > 0,
    commands: cmdList.length > 0,
    rawOutputs: rawBlocks.length > 0,
    gates: total > 0,
    independentRerun: rerun.detected && rerun.items.length > 0,
    conclusion: conclusion.length > 20,
  };
  const strongCore = signals.versionBindings && (cmdList.length >= 1 || rawBlocks.length >= 2) && total >= 3 && signals.independentRerun;

  let level, label, desc;
  if (!flag && total === 0) {
    level = 'none';
    label = '无审核记录';
    desc = 'verdict.md 中没有裁决与逐项判定，无法判断是否经过真实审核。';
  } else if (strongCore) {
    level = 'strong';
    label = '真实审核 · 证据充分';
    desc = '有版本绑定（字节数 + SHA-256）、原始命令与输出、逐门禁判定，并含独立复跑记录。';
  } else if (signals.commands || signals.rawOutputs || signals.gates || signals.versionBindings || signals.independentRerun) {
    level = 'partial';
    label = '有审核 · 证据不完整';
    desc = '有部分可核对的审核痕迹，但缺少版本绑定或独立复跑等关键证据，建议人工抽查。';
  } else {
    level = 'bare';
    label = '仅结论 · 无证据（疑似无脑通过）';
    desc = '只写了审核结论，没有命令输出、哈希绑定或逐项判定可供复核。';
  }

  const notes = [];
  const push = (ok, txt) => notes.push({ ok, text: txt });
  push(signals.reviewTime, signals.reviewTime ? `审核时间：${times.map((t) => `${t.label} ${t.value}`).join('；').slice(0, 200)}` : '未记录审核时间');
  push(signals.versionBindings, signals.versionBindings ? `版本绑定：${bindings.length} 份交付物记录了字节数与 SHA-256` : '未做版本绑定（无字节数 + SHA-256）');
  push(signals.commands, signals.commands ? `原始命令与输出：${cmdList.length} 条命令、${rawBlocks.length} 段代码输出，共 ${shaSet.size} 个 SHA-256 摘要` : (signals.rawOutputs ? `只有 ${rawBlocks.length} 段原始输出，没有命令行` : '未贴原始命令与输出'));
  push(signals.gates, signals.gates ? `逐门禁判定：${total} 项（PASS ${passCount} · FAIL ${failCount}）` : '未逐项列出门禁判定');
  push(signals.independentRerun, signals.independentRerun ? `独立复跑：${rerun.items.length} 项（带命令 ${rerun.items.filter((i) => i.hasCommand).length} 项）` : (rerunKeyword ? '提到复核/复跑，但没有独立复跑小节' : '未发现独立复跑记录'));
  push(signals.conclusion, signals.conclusion ? '给出了审核结论与通过理由' : '未单独给出审核结论段');

  return {
    flag, flagConflict, reviewTime: times[0]?.value || null, times,
    authenticity: { level, label, desc, signals, notes },
    bindings, cmdList, rawBlocks: rawBlocks.map((b) => b.slice(0, 4000)),
    gates, gateSummary: { total, pass: passCount, fail: failCount },
    rerun, shas: [...shaSet],
    conclusion: conclusion.slice(0, 6000),
    stats: { commands: cmdList.length, rawBlocks: rawBlocks.length, sha256: shaSet.size, bindings: bindings.length, gates: total },
  };
}

function cleanMd(s, max = 300) {
  return String(s || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\*\*/g, '').replace(/`/g, '').replace(/^#+\s*/gm, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

async function getVerdict(dir) {
  const file = path.join(dir, 'verdict.md');
  let st;
  try { st = await fsp.stat(file); } catch { return null; }
  const key = `${st.size}:${st.mtimeMs}`;
  const cached = verdictCache.get(file);
  if (cached && cached.key === key) return cached.data;
  const text = await readFileText(file, 400000);
  if (text == null) return null;
  const parsed = parseVerdict(text);
  const data = parsed ? { ...parsed, raw: text, size: st.size, mtime: st.mtimeMs } : null;
  verdictCache.set(file, { key, data });
  if (verdictCache.size > 60) { const k = verdictCache.keys().next().value; verdictCache.delete(k); }
  return data;
}

/* ============================== 版本绑定实盘校验 ============================== */
const hashCache = new Map(); // abs -> {key, sha, bytes}
async function sha256File(abs) {
  let st;
  try { st = await fsp.stat(abs); } catch { return null; }
  if (!st.isFile()) return null;
  const key = `${st.size}:${st.mtimeMs}`;
  const c = hashCache.get(abs);
  if (c && c.key === key) return c;
  try {
    const buf = await fsp.readFile(abs);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    const rec = { key, sha, bytes: buf.length };
    hashCache.set(abs, rec);
    if (hashCache.size > 300) { const k = hashCache.keys().next().value; hashCache.delete(k); }
    return rec;
  } catch { return null; }
}

async function verifyBinding(b) {
  const candidates = [b.path];
  if (b.path.startsWith('tasks/')) candidates.push('archive/' + b.path.slice(6));
  if (b.path.startsWith('archive/')) candidates.push('tasks/' + b.path.slice(8));
  for (const rel of candidates) {
    const abs = path.resolve(PIPELINE, rel);
    if (!abs.startsWith(PIPELINE + path.sep)) continue;
    const rec = await sha256File(abs);
    if (!rec) continue;
    const match = rec.sha === b.sha256 && rec.bytes === b.bytes;
    return { status: match ? 'match' : 'mismatch', actualBytes: rec.bytes, actualSha: rec.sha, resolvedPath: rel };
  }
  return { status: 'missing', actualBytes: null, actualSha: null, resolvedPath: null };
}

/* ============================== 任务 / 归档 / 产出物扫描 ============================== */
async function dirNames(base) {
  try {
    const names = await fsp.readdir(base);
    const out = [];
    for (const n of names) {
      if (n.startsWith('.')) continue;
      try { if ((await fsp.stat(path.join(base, n))).isDirectory()) out.push(n); } catch { /* skip */ }
    }
    return out;
  } catch { return []; }
}

async function scanOutput(outputId) {
  const dir = path.join(PIPELINE, 'output', outputId);
  let st;
  try { st = await fsp.stat(dir); if (!st.isDirectory()) return null; } catch { return null; }
  const files = await listFiles(dir, { depth: 4, cap: 300 });
  return { id: outputId, dir, files, images: files.filter((f) => f.image), mtime: st.mtimeMs };
}

function runRoleLabel(roleKey) {
  return { dev: '实现者', review: '审核者', watchdog: '看门狗', accept: '验收者', dispatch: '窗口派单', other: '执行' }[roleKey] || '执行';
}

async function buildTaskSummary({ dir, archived, runs, sessionIdx, recentCards, tokenSnap }) {
  const id = path.basename(dir);
  let state = null, stateMtime = null, stateRaw = null;
  try {
    const sp = path.join(dir, 'state.json');
    stateRaw = await fsp.readFile(sp, 'utf8');
    state = JSON.parse(stateRaw);
    stateMtime = (await fsp.stat(sp)).mtimeMs;
  } catch { /* 归档任务可能没有 state.json */ }

  const [files, verdict, specText, answersText] = await Promise.all([
    listFiles(dir, { depth: 5, cap: 800 }),
    getVerdict(dir),
    readFileText(path.join(dir, 'spec.md'), 20000),
    readFileText(path.join(dir, 'answers.md'), 20000),
  ]);
  const outs = await scanOutput(id);

  const workFiles = files.filter((f) => f.rel.startsWith('work/'));
  const evidenceFiles = files.filter((f) => f.rel.startsWith('evidence/'));
  const outputFiles = outs ? outs.files : [];

  const taskRuns = runs.filter((r) => r.subject === id);
  let reviewRuns = taskRuns.filter((r) => r.roleKey === 'review');
  // 内核 status 只保留最近约 60 条轮次：任务已有 verdict 时回查内核 runs 流水，把落在窗口外的审核轮次补回来（只读）
  if (verdict) {
    const have = new Set(reviewRuns.map((r) => r.id));
    const extra = [];
    for (const r of await getReviewRuns()) {
      if (r.subject === id && !have.has(r.id)) { have.add(r.id); extra.push(r); }
    }
    if (extra.length) {
      reviewRuns = [...reviewRuns, ...extra].sort((a, b) => a.id - b.id);
      taskRuns.push(...extra);
      taskRuns.sort((a, b) => a.id - b.id);
    }
  }
  const devRuns = taskRuns.filter((r) => r.roleKey === 'dev');
  // 审核包装当前/当时的运行模式（取最新的含 [review-wrap] 标记的审核轮次）
  let reviewerWrap = null;
  for (const rr of reviewRuns.slice().sort((a, b) => b.id - a.id)) {
    // 按轮次 id 从新到旧找；内核 status 的 runs 顺序不保证与 id 一致
    const w = await readRunWorker(rr.id);
    if (w && w.wrapMode) { reviewerWrap = w.wrapMode; break; }
  }
  const executor = state?.executor || null;
  const executorLabel = executor === 'qoder' ? 'Qoder' : executor === 'codex' ? 'Codex' : null;
  const hasReviewEvidence = !!verdict || reviewRuns.length > 0;
  let reviewer = null;
  if (hasReviewEvidence) {
    // 审核者归属按实际 token 消耗方：取本任务审核角色会话记录里的真实平台（tokenAgentLabel 命名，与 token 面板一致）
    const taskSess = tokenSnap ? tokenSnap.sessions.filter((s) => s.subject === id) : [];
    const reviewRows = buildTokenRows(taskSess, 0).filter((r) => r.roleKey === 'review' && r.sessions > 0);
    let agents = reviewRows.length ? reviewRows[0].agents.map((a) => a.agent) : [];
    if (!agents.length && reviewerWrap) agents = ['Codex（代审）'];
    const label = agents.length ? agents.join(' / ') : '未记录消耗方';
    let note = null;
    if (reviewerWrap === 'direct') note = '审核包装 review-wrap：审核直接由 Codex 执行（stderr 标记 [review-wrap]）';
    else if (reviewerWrap === 'fallback') note = '审核包装 review-wrap 当时检测到额度耗尽，自动降级由 Codex 独立审核（stderr 标记 [review-wrap]）';
    else if (reviewerWrap === 'wrap') note = '审核包装 review-wrap 执行审核（stderr 标记 [review-wrap]）';
    else if (!agents.length) note = '该任务没有审核会话的 token 记录，无法确认实际审核消耗方';
    reviewer = { name: agents[0] || null, agents, label, fallback: reviewerWrap === 'fallback', wrapMode: reviewerWrap, note };
  }

  const allFiles = [...outputFiles, ...files];
  const latestFiles = allFiles.slice().sort((a, b) => b.mtime - a.mtime).slice(0, 8).map((f) => ({ ...f, source: outputFiles.includes(f) ? 'output' : (f.rel.startsWith('work/') ? 'work' : f.rel.startsWith('evidence/') ? 'evidence' : 'task') }));

  let updatedAt = stateMtime || 0;
  if (verdict?.mtime) updatedAt = Math.max(updatedAt, verdict.mtime);
  if (files.length) updatedAt = Math.max(updatedAt, files[0].mtime);
  if (outs) updatedAt = Math.max(updatedAt, outs.mtime);
  if (!updatedAt) { try { updatedAt = (await fsp.stat(dir)).mtimeMs; } catch { updatedAt = null; } }

  const verdictSummary = verdict ? {
    flag: verdict.flag,
    flagConflict: verdict.flagConflict || null,
    reviewTime: verdict.reviewTime,
    authenticity: verdict.authenticity,
    gateSummary: verdict.gateSummary,
    stats: verdict.stats,
    rerunItems: verdict.rerun.items.length,
    reasonExcerpt: cleanMd(verdict.conclusion, 320) || (verdict.gates.length ? verdict.gates.filter((g) => g.verdict === 'PASS' && g.reason).map((g) => cleanMd(g.gate + '：' + g.reason, 120)).slice(0, 2).join(' / ') : ''),
    url: fileUrl(path.relative(PIPELINE, path.join(dir, 'verdict.md'))),
  } : null;

  const sessions = sessionEntriesForSubject(sessionIdx, id);

  const cards = [];
  for (const c of (recentCards || []).filter((x) => x && (x.lane === id || String(x.title || '').includes(id)))) {
    cards.push({ ...c, links: await cardLinks(c) });
  }

  return {
    id,
    archived: !!archived,
    title: state?.title || id,
    state: state?.state || (archived ? 'DONE' : 'UNKNOWN'),
    hasState: !!state,
    round: state?.round ?? null,
    max_rounds: state?.max_rounds ?? null,
    executor,
    executorLabel,
    reviewer,
    project_dir: state?.project_dir || null,
    watchdog_at: state?.watchdog_at || null,
    updatedAt,
    stateMtime,
    counts: {
      files: files.length, work: workFiles.length, evidence: evidenceFiles.length,
      output: outputFiles.length, images: allFiles.filter((f) => f.image).length,
    },
    verdict: verdictSummary,
    verdictRaw: verdict ? verdict.raw : null,
    verdictFull: verdict || null,
    specText: specText || null,
    answersText: answersText || null,
    stateRaw,
    files: { all: files, work: workFiles, evidence: evidenceFiles, output: outputFiles, images: allFiles.filter((f) => f.image) },
    latestFiles,
    outputImages: outputFiles.filter((f) => f.image).slice(0, 4),
    runs: taskRuns,
    devRunsCount: devRuns.length,
    reviewRunsCount: reviewRuns.length,
    sessionsCount: sessions.length,
    cards,
  };
}

/* ============================== 正在运行的轮次（实时） ============================== */
async function buildLiveRun(run, ctx) {
  const role = roleOfRule(run.rule);
  const agent = ctx.agentsById[run.agent] || null;
  const agentName = agent?.name || run.agent || '—';
  const subject = subjectOfRun(run);
  const task = subject ? ctx.findTask(subject) : null;
  const createdMs = ms(run.claimedAt || run.createdAt);
  const elapsedSec = createdMs ? Math.max(0, Math.round((Date.now() - createdMs) / 1000)) : null;

  const [worker, why] = await Promise.all([readRunWorker(run.id), getWhy(run.id)]);
  const sessions = sessionsForRun(run, ctx.sessionIdx, subject);
  let sess = null, sessEntry = null;
  if (sessions.length) {
    sessEntry = sessions[sessions.length - 1];
    sess = await loadSession(sessEntry.file, { maxSteps: 400 });
  }
  const steps = sess ? sess.steps.slice(-18) : [];
  const last = sess && sess.steps.length ? sess.steps[sess.steps.length - 1] : null;
  const lastTs = sess?.lastTs || null;
  const lastActivityAgeSec = lastTs ? Math.max(0, Math.round((Date.now() - ms(lastTs)) / 1000)) : null;
  const heartbeatAgeSec = why.seenAt ? Math.max(0, Math.round((Date.now() - ms(why.seenAt)) / 1000)) : null;

  let nowDoing = null;
  if (last) {
    if (last.kind === 'tool') nowDoing = { kind: 'tool', text: `调用工具 ${last.name}${last.summary ? ' · ' + last.summary : ''}` };
    else if (last.kind === 'thinking') nowDoing = { kind: 'thinking', text: '思考中：' + last.text.replace(/\s+/g, ' ').slice(0, 140) };
    else nowDoing = { kind: 'text', text: '撰写输出：' + last.text.replace(/\s+/g, ' ').slice(0, 140) };
  }
  const thinkingSteps = sess ? sess.steps.filter((s) => s.kind === 'thinking') : [];
  const lastThinking = thinkingSteps.length ? thinkingSteps[thinkingSteps.length - 1] : null;

  return {
    id: run.id, rule: run.rule, role: role.role, roleKey: role.roleKey,
    agentId: run.agent, agentName, consumer: runConsumerLabel(role.roleKey, run.agent, agentName, worker), state: run.state,
    createdAt: run.createdAt || null, claimedAt: run.claimedAt || null, elapsedSec,
    subject,
    task: task ? { id: task.id, title: task.title, state: task.state, archived: task.archived, round: task.round, max_rounds: task.max_rounds, executor: task.executor, executorLabel: task.executorLabel, reviewer: task.reviewer, verdictFlag: task.verdict?.flag || null, authenticity: task.verdict?.authenticity || null } : null,
    heartbeatAgeSec, heartbeatAt: why.seenAt,
    worker: worker ? {
      dir: worker.dir, attempt: worker.attempt, pid: worker.pid, pidAlive: worker.pidAlive, launchedAt: worker.launchedAt,
      exitCode: worker.exitCode, fallback: worker.fallback, stdoutSize: worker.stdoutSize, stderrSize: worker.stderrSize,
      stdoutTail: worker.stdoutSize > 0 && run.finishedAt ? worker.stdout.slice(-1200) : '',
      stderrTail: worker.stderrTail ? worker.stderrTail.split('\n').filter((l) => l.trim()).slice(-6).map((l) => l.slice(0, 240)) : [],
      contextEvents: worker.contextEvents,
    } : null,
    session: sess ? {
      sessionId: sess.sessionId, firstTs: sess.firstTs, lastTs: sess.lastTs, lastActivityAgeSec,
      counts: sess.counts, tools: sess.tools, truncatedSteps: sess.truncatedSteps, usage: sess.usage,
    } : null,
    nowDoing,
    counts: sess ? sess.counts : null,
    lastThinking: lastThinking ? { ts: lastThinking.ts, text: lastThinking.text } : null,
    steps,
    outputs: task ? task.latestFiles.slice(0, 8) : [],
    outputImages: task ? task.outputImages.slice(0, 3) : [],
    note: sess ? null : (role.roleKey === 'review' ? '审核轮次由 review-wrap 执行（当前由 Codex 代审），没有 Qoder 思考流；可看下方运行输出尾部与任务目录的 verdict.md。' : (role.roleKey === 'watchdog' ? '看门狗巡检是内核定时补轮，无任务绑定；通常只检查状态、不产出文件。' : (role.roleKey === 'accept' ? '验收轮次由 review-wrap 执行（当前由 Codex 代验收），没有 Qoder 思考流；结果见任务详情与终审卡片。' : '尚未找到该轮次的会话记录（可能刚启动或该执行者不写会话文件）。'))),
  };
}

/* ============================== 组装 dashboard / task detail ============================== */
const OUTPUT_MIME_OVERRIDE = { '.html': 'text/plain; charset=utf-8', '.htm': 'text/plain; charset=utf-8', '.svg': 'text/plain; charset=utf-8', '.js': 'text/plain; charset=utf-8', '.mjs': 'text/plain; charset=utf-8' };

async function collectContext() {
  const [st, tokenSnap] = await Promise.all([getStatus(), getTokenSnap()]);
  const ok = !st.__error;
  const runs = ok ? (st.runs || []).map(slimRun) : [];
  const agents = (st.agents || []).map((a) => ({ id: a.id, name: a.name, online: !!a.online, use: a.use, worker: a.worker, doneToday: a.totals?.doneToday ?? null, done: a.totals?.done ?? null, running: a.totals?.running ?? null, limited: a.limited || null }));
  const agentsById = Object.fromEntries(agents.map((a) => [a.id, a]));
  const lines = (st.lines || []).map((l) => ({ id: l.id, name: l.name, agent: l.agent, agentName: agentsById[l.agent]?.name || l.agent, types: l.types || [], every: l.every || null, paused: l.paused || null, done: l.totals?.done ?? null, doneToday: l.totals?.doneToday ?? null, running: l.totals?.running ?? null, role: roleOfRule(l.name).role, roleKey: roleOfRule(l.name).roleKey }));
  const cards = [...(st.cards || []), ...(st.recentCards || [])];
  const seenCard = new Set();
  const allCards = cards.filter((c) => { if (!c || seenCard.has(c.id)) return false; seenCard.add(c.id); return true; });
  const sessionIdx = await getSessionIndex();

  const [taskNames, archiveNames, inbox] = await Promise.all([
    dirNames(path.join(PIPELINE, 'tasks')),
    dirNames(path.join(PIPELINE, 'archive')),
    fsp.readdir(path.join(PIPELINE, 'inbox')).catch(() => []),
  ]);

  const tasks = [];
  for (const n of taskNames) {
    tasks.push(await buildTaskSummary({ dir: path.join(PIPELINE, 'tasks', n), archived: false, runs, sessionIdx, recentCards: allCards, tokenSnap }));
  }
  const archive = [];
  for (const n of archiveNames) {
    archive.push(await buildTaskSummary({ dir: path.join(PIPELINE, 'archive', n), archived: true, runs, sessionIdx, recentCards: allCards, tokenSnap }));
  }
  const byId = new Map();
  for (const t of [...tasks, ...archive]) if (!byId.has(t.id)) byId.set(t.id, t);

  return {
    st, ok, runs, agents, agentsById, lines, allCards, sessionIdx, tasks, archive, tokenSnap,
    inbox: inbox.filter((n) => !n.startsWith('.')),
    findTask: (id) => byId.get(id) || null,
  };
}

let dashPending = null;
async function buildDashboardData() {
  const ctx = await collectContext();
  const { st, ok, runs } = ctx;
  const activeRuns = runs.filter((r) => isActiveRun(r));
  const live = [];
  for (const r of activeRuns) live.push(await buildLiveRun(r, ctx));

  const stripTask = (t) => ({
    id: t.id, archived: t.archived, title: t.title, state: t.state, hasState: t.hasState,
    round: t.round, max_rounds: t.max_rounds, executor: t.executor, executorLabel: t.executorLabel,
    reviewer: t.reviewer, watchdog_at: t.watchdog_at, updatedAt: t.updatedAt,
    counts: t.counts, verdict: t.verdict, latestFiles: t.latestFiles.slice(0, 6), outputImages: t.outputImages.slice(0, 3),
    runsCount: t.runs.length, devRunsCount: t.devRunsCount, reviewRunsCount: t.reviewRunsCount,
    sessionsCount: t.sessionsCount,
    cards: t.cards.map((c) => ({ id: c.id, kind: c.kind, state: c.state, title: c.title, text: String(c.text || '').slice(0, 1200), options: c.options || [], choice: c.choice ?? null, answer: c.answer || null, by: c.by || null, rule: c.rule || null, lane: c.lane || null, createdAt: c.createdAt || null, decidedAt: c.decidedAt || null, closedAt: c.closedAt || null, about: String(c.about || '').slice(0, 1200), links: c.links || [] })),
    live: live.filter((l) => l.subject === t.id).map((l) => ({ runId: l.id, rule: l.rule, role: l.role, elapsedSec: l.elapsedSec })),
  });

  const taskSummaries = ctx.tasks.map(stripTask).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const archiveSummaries = ctx.archive.map(stripTask).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  // 最近轮次（含看门狗巡检、终审答复；执行者按实际 token 消耗方标注）
  const taskIdSet = new Set([...taskSummaries, ...archiveSummaries].map((t) => t.id));
  const recentRuns = [];
  for (const r of runs.slice(0, 16)) {
    const w = await readRunWorker(r.id);
    const agentName = ctx.agentsById[r.agent]?.name || r.agent;
    recentRuns.push({
      ...r,
      agentName,
      consumer: runConsumerLabel(r.roleKey, r.agent, agentName, w),
      wrapMode: w ? w.wrapMode : null,
      reviewByFallback: r.roleKey === 'review' && w ? w.fallback : null,
      taskExists: r.subject ? taskIdSet.has(r.subject) : null,
      durationSec: r.claimedAt && r.finishedAt ? Math.max(0, Math.round((ms(r.finishedAt) - ms(r.claimedAt)) / 1000)) : (r.createdAt && r.finishedAt ? Math.max(0, Math.round((ms(r.finishedAt) - ms(r.createdAt)) / 1000)) : null),
    });
  }

  const recentCards = [];
  for (const c of ctx.allCards.slice(0, 12)) {
    recentCards.push({
      id: c.id, kind: c.kind, state: c.state, title: c.title, text: String(c.text || '').slice(0, 1200),
      options: c.options || [], choice: c.choice ?? null, recommend: c.recommend ?? null, answer: c.answer || null, by: c.by || null,
      rule: c.rule || null, lane: c.lane || null, createdAt: c.createdAt || null, decidedAt: c.decidedAt || null, closedAt: c.closedAt || null,
      about: String(c.about || '').slice(0, 1200),
      links: await cardLinks(c),
    });
  }

  const tokenSnap = ctx.tokenSnap || await getTokenSnap();
  const tokenWindows = tokenSnap ? tokenSnap.windows : { today: [], week: [], total: [] };
  const spending = st.spending || {};
  // 内核账本（来自 run.usage 汇总）：rounds / tokens / cached / cost 以及 missing*（未上报轮数）
  const kernelLedger = (s) => {
    const rounds = s?.rounds ?? null;
    return {
      rounds, tokens: s?.tokens ?? null, cached: s?.cached ?? null, cost: s?.cost ?? null,
      missingTokens: s?.missingTokens ?? null, missingCost: s?.missingCost ?? null,
      tokenReportedRounds: rounds != null && s?.missingTokens != null ? Math.max(0, rounds - s.missingTokens) : null,
      costReportedRounds: rounds != null && s?.missingCost != null ? Math.max(0, rounds - s.missingCost) : null,
    };
  };
  const tokens = {
    ready: !!tokenSnap,
    updatedAt: tokenSnap ? new Date(tokenSnap.at).toISOString() : null,
    dayStart: tokenSnap ? new Date(tokenSnap.dayStart).toISOString() : null,
    weekStart: tokenSnap ? new Date(tokenSnap.weekStart).toISOString() : null,
    // 验收合同字段：tokens.rows 与累计窗口同一数组（同一份聚合，避免两套计算漂移）
    rows: tokenWindows.total,
    windows: tokenWindows,
    files: tokenSnap ? tokenSnap.files : null,
    kernel: {
      today: kernelLedger(spending.today),
      week: kernelLedger(spending.week),
    },
    paths: { qoder: QODER_DIR, codex: CODEX_DIR, workbuddy: WORKBUDDY_DIR },
  };

  return {
    now: new Date().toISOString(),
    pollMs: POLL_MS,
    kernel: {
      ok, error: ok ? null : (st.__error || '未知错误'),
      seq: st.seq ?? null, timezone: st.timezone || null,
      totals: st.totals || null,
      spending: st.spending || null,
      todayRounds: st.spending?.today?.rounds ?? null, weekRounds: st.spending?.week?.rounds ?? null,
      agents: ctx.agents, lines: ctx.lines, openCards: (st.cards || []).length,
    },
    tokens,
    live,
    tasks: taskSummaries,
    archive: archiveSummaries,
    recentRuns,
    recentCards,
    inbox: ctx.inbox,
    roleConfig: readRoleConfig(),
    paths: { pipeline: PIPELINE, console: __dirname, kernelHome: KERNEL_HOME, qoderSessions: QODER_DIR, codexSessions: CODEX_DIR, workbuddySessions: WORKBUDDY_DIR },
  };
}

function buildDashboard() {
  if (dashPending) return dashPending;
  dashPending = buildDashboardData().finally(() => { dashPending = null; });
  return dashPending;
}

async function buildTaskDetail(id) {
  const ctx = await collectContext();
  const t = ctx.findTask(id);
  if (!t) return null;
  const dir = path.join(PIPELINE, t.archived ? 'archive' : 'tasks', id);

  // 版本绑定实盘校验
  let verdict = t.verdictFull;
  if (verdict) {
    const bindings = [];
    for (const b of verdict.bindings) {
      bindings.push({ ...b, check: await verifyBinding(b) });
    }
    verdict = { ...verdict, bindingsChecked: bindings };
  }

  // 会话（思考过程）
  const sessEntries = sessionEntriesForSubject(ctx.sessionIdx, id);
  const sessions = [];
  for (const e of sessEntries) {
    const s = await loadSession(e.file, { maxSteps: 500 });
    if (!s) continue;
    sessions.push({
      sessionId: s.sessionId, rule: e.rule || null, firstTs: s.firstTs, lastTs: s.lastTs,
      durationSec: s.firstTs && s.lastTs ? Math.max(0, Math.round((ms(s.lastTs) - ms(s.firstTs)) / 1000)) : null,
      counts: s.counts, tools: s.tools, truncatedSteps: s.truncatedSteps, usage: s.usage, finalText: s.finalText, steps: s.steps,
      liveNow: ctx.runs.some((r) => isActiveRun(r) && r.events?.some((ev) => ev.subject === id)),
    });
  }

  // 轮次（内核 run + worker 原始日志 + 关联会话）· 时间倒序，最新在最上面
  const runs = [];
  const runTimeDesc = (a, b) => ((ms(b.createdAt) || ms(b.claimedAt) || 0) - (ms(a.createdAt) || ms(a.claimedAt) || 0)) || ((b.id || 0) - (a.id || 0));
  for (const r of t.runs.slice().sort(runTimeDesc)) {
    const w = await readRunWorker(r.id);
    const linked = sessionsForRun(r, ctx.sessionIdx, id).map((e) => e.sessionId);
    const reviewByFallback = r.roleKey === 'review' && w ? w.fallback : null;
    const agentName = ctx.agentsById[r.agent]?.name || r.agent;
    runs.push({
      ...r, agentName, consumer: runConsumerLabel(r.roleKey, r.agent, agentName, w), wrapMode: w ? w.wrapMode : null,
      durationSec: r.claimedAt && r.finishedAt ? Math.max(0, Math.round((ms(r.finishedAt) - ms(r.claimedAt)) / 1000)) : (r.createdAt && r.finishedAt ? Math.max(0, Math.round((ms(r.finishedAt) - ms(r.createdAt)) / 1000)) : null),
      worker: w ? {
        dir: w.dir, attempt: w.attempt, exitCode: w.exitCode, fallback: w.fallback, stderrSize: w.stderrSize, stdoutSize: w.stdoutSize,
        stdout: w.stdout ? w.stdout.slice(-2500) : '',
        stderrTail: w.stderrTail ? w.stderrTail.split('\n').filter((l) => l.trim()).slice(-8).map((l) => l.slice(0, 260)) : [],
      } : null,
      reviewByFallback,
      sessionIds: linked,
    });
  }

  // 卡片（终审 / 通知）：带弹窗展示所需的完整正文、交付物链接与可点击文件
  const cards = [];
  for (const c of ctx.allCards.filter((x) => x && (x.lane === id || String(x.title || '').includes(id)))) {
    cards.push({
      id: c.id, kind: c.kind, state: c.state, title: c.title, text: String(c.text || '').slice(0, 1200),
      options: c.options || [], choice: c.choice ?? null, recommend: c.recommend ?? null, answer: c.answer || null, by: c.by || null,
      rule: c.rule || null, lane: c.lane || null, createdAt: c.createdAt || null, decidedAt: c.decidedAt || null, closedAt: c.closedAt || null,
      about: String(c.about || '').slice(0, 800),
      links: await cardLinks(c),
    });
  }

  // 实时状态（若该任务正在跑）
  let live = null;
  const activeRun = ctx.runs.find((r) => isActiveRun(r) && r.events?.some((ev) => ev.subject === id));
  if (activeRun) live = await buildLiveRun(activeRun, ctx);

  // 本任务按角色汇总的 token / 额度消耗（来自会话记录索引，按 subject 归属）
  const tokenSnap = await getTokenSnap();
  const taskSess = tokenSnap ? tokenSnap.sessions.filter((s) => s.subject === id) : [];
  const taskTokens = {
    sessions: taskSess.length,
    calls: taskSess.reduce((n, s) => n + s.calls, 0),
    input: taskSess.reduce((n, s) => n + s.input, 0),
    output: taskSess.reduce((n, s) => n + s.output, 0),
    cached: taskSess.reduce((n, s) => n + s.cached, 0),
    credits: Math.round(taskSess.reduce((n, s) => n + s.credits, 0) * 1e4) / 1e4,
    rows: buildTokenRows(taskSess, 0).filter((r) => r.sessions > 0 && r.roleKey !== 'dispatch'),
  };

  return {
    now: new Date().toISOString(),
    pollMs: POLL_MS,
    task: {
      id: t.id, archived: t.archived, title: t.title, state: t.state, hasState: t.hasState,
      round: t.round, max_rounds: t.max_rounds, executor: t.executor, executorLabel: t.executorLabel,
      reviewer: t.reviewer, project_dir: t.project_dir, watchdog_at: t.watchdog_at, updatedAt: t.updatedAt, stateMtime: t.stateMtime,
      counts: t.counts, specText: t.specText, answersText: t.answersText, stateRaw: t.stateRaw,
      latestFiles: t.latestFiles,
      verdictSummary: {
        flag: verdict?.flag ?? null, flagConflict: verdict?.flagConflict || null, reviewTime: verdict?.reviewTime ?? null,
        authenticity: verdict?.authenticity ?? null, gateSummary: verdict?.gateSummary ?? null,
        stats: verdict?.stats ?? null,
        reasonExcerpt: cleanMd(verdict?.conclusion, 360) || '',
      },
      verdictUrl: fileUrl(path.relative(PIPELINE, path.join(dir, 'verdict.md'))),
      specUrl: fileUrl(path.relative(PIPELINE, path.join(dir, 'spec.md'))),
    },
    verdict: verdict ? {
      flag: verdict.flag, flagConflict: verdict.flagConflict || null, reviewTime: verdict.reviewTime, times: verdict.times, authenticity: verdict.authenticity,
      bindings: verdict.bindingsChecked, cmdList: verdict.cmdList.slice(0, 60), rawBlocks: verdict.rawBlocks.slice(0, 40),
      gates: verdict.gates, gateSummary: verdict.gateSummary, rerun: verdict.rerun, shas: verdict.shas.slice(0, 80),
      conclusion: verdict.conclusion, stats: verdict.stats, raw: verdict.raw, mtime: verdict.mtime, size: verdict.size,
    } : null,
    files: {
      all: t.files.all, work: t.files.work, evidence: t.files.evidence, output: t.files.output, images: t.files.images,
    },
    tokens: taskTokens,
    runs, sessions, cards, live,
  };
}

/* ============================== 角色默认配置（看板手动切换） ============================== */
const ROLE_CONFIG_FILE = path.join(PIPELINE, '.role-defaults.json');
const ROLE_BACKENDS = ['qoder', 'codex', 'qwen'];
const ROLE_LABELS = { qoder: 'Qoder', codex: 'Codex', qwen: '千问' };
const AUTO_PAIR = { qoder: 'codex', codex: 'qoder', qwen: 'codex' };

function readRoleConfig() {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(ROLE_CONFIG_FILE, 'utf8')) || {}; } catch { /* 用默认 */ }
  const implementer = ROLE_BACKENDS.includes(raw.implementer) ? raw.implementer : 'qoder';
  const reviewer = ROLE_BACKENDS.includes(raw.reviewer) && raw.reviewer !== implementer ? raw.reviewer : 'auto';
  const effectiveReviewer = reviewer === 'auto' ? (AUTO_PAIR[implementer] || 'codex') : reviewer;
  return {
    implementer,
    implementerLabel: ROLE_LABELS[implementer],
    reviewer,
    effectiveReviewer,
    effectiveReviewerLabel: ROLE_LABELS[effectiveReviewer],
    acceptor: 'workbuddy-window',
    acceptorLabel: 'WorkBuddy 窗口',
    backends: ROLE_BACKENDS.map((k) => ({ key: k, label: ROLE_LABELS[k], autoReviewer: AUTO_PAIR[k] })),
    updatedAt: raw.updatedAt || null,
    file: ROLE_CONFIG_FILE,
  };
}

function writeRoleConfig(body) {
  const input = body && typeof body === 'object' ? body : {};
  const implementer = ROLE_BACKENDS.includes(input.implementer) ? input.implementer : null;
  if (!implementer) return { ok: false, error: '实现者只能是 qoder / codex / qwen' };
  let reviewer = 'auto';
  if (input.reviewer !== undefined && input.reviewer !== 'auto') {
    if (!ROLE_BACKENDS.includes(input.reviewer)) return { ok: false, error: '审核者只能是 auto / qoder / codex / qwen' };
    if (input.reviewer === implementer) return { ok: false, error: '审核者不能与实现者相同（自审保护）' };
    reviewer = input.reviewer;
  }
  const payload = {
    implementer,
    reviewer,
    acceptor: 'workbuddy-window',
    updatedAt: new Date().toISOString(),
    note: '由 AutoLoop 看板角色切换维护；reviewer=auto 表示按实现者自动互补',
  };
  const tmp = ROLE_CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, ROLE_CONFIG_FILE);
  return { ok: true, roleConfig: readRoleConfig() };
}

/* ============================== HTTP ============================== */
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}
function sendText(res, code, text, mime = 'text/plain; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': mime, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(text);
}
function sendFile(res, abs, mime) {
  fs.stat(abs, (err, st) => {
    if (err || !st.isFile()) return sendText(res, 404, '404 not found');
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': st.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(abs).pipe(res);
  });
}

async function serveFiles(req, res, url) {
  const rel = url.searchParams.get('p') || '';
  const abs = path.resolve(PIPELINE, rel);
  if (abs !== PIPELINE && !abs.startsWith(PIPELINE + path.sep)) return sendText(res, 403, '403 forbidden');
  if (abs === PIPELINE) return sendText(res, 403, '403 forbidden');
  let real, realRoot;
  try {
    realRoot = await fsp.realpath(PIPELINE);
    real = await fsp.realpath(abs);
  } catch { return sendText(res, 404, '404 not found'); }
  if (!real.startsWith(realRoot + path.sep)) return sendText(res, 403, '403 forbidden');
  let st;
  try { st = await fsp.stat(real); } catch { return sendText(res, 404, '404 not found'); }
  if (!st.isFile()) return sendText(res, 404, '404 not found');
  const ext = path.extname(real).toLowerCase();
  // 图片/视频/PDF 按原类型内联；其余一律当纯文本返回，避免用户文件里的脚本在本页面源下执行
  let mime = BIN_MIME[ext] || 'text/plain; charset=utf-8';
  if (ext === '.json') mime = 'text/plain; charset=utf-8';
  // ETag + no-cache：看板每 2 秒重绘时浏览器只做 304 校验，不重复下载大图
  const etag = `W/"${st.size.toString(16)}-${Math.round(st.mtimeMs).toString(16)}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache' });
    return res.end();
  }
  res.writeHead(200, {
    'Content-Type': mime, 'Content-Length': st.size, 'Cache-Control': 'no-cache', 'ETag': etag,
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(real).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || HOST}`);
    const p = url.pathname;

    if (p === '/api/role-config' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
      catch { return sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
      const out = writeRoleConfig(body);
      return sendJson(res, out.ok ? 200 : 400, out);
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 405, { ok: false, error: '只读看板：只支持 GET（角色切换请用 POST /api/role-config）' });
    }

    if (p === '/' || p === '/index.html') return sendFile(res, path.join(PUBLIC_DIR, 'index.html'), STATIC_MIME['.html']);
    if (p === '/app.js' || p === '/style.css') {
      const f = path.join(PUBLIC_DIR, p.slice(1));
      return sendFile(res, f, STATIC_MIME[path.extname(f)]);
    }
    if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }

    if (p === '/api/health') {
      return sendJson(res, 200, { ok: true, service: 'autoloop-console', now: new Date().toISOString(), pid: process.pid, port: PORT, pipeline: PIPELINE, build: SERVER_BUILD, startedAt: STARTED_AT });
    }

    if (p === '/api/role-config') return sendJson(res, 200, readRoleConfig());

    if (p === '/api/dashboard') {
      const data = await buildDashboard();
      return sendJson(res, 200, data);
    }

    if (p === '/api/task') {
      const id = url.searchParams.get('id') || '';
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) return sendJson(res, 400, { ok: false, error: 'bad task id' });
      const data = await buildTaskDetail(id);
      if (!data) return sendJson(res, 404, { ok: false, error: 'task not found: ' + id });
      return sendJson(res, 200, data);
    }

    if (p === '/files') return serveFiles(req, res, url);

    return sendJson(res, 404, { ok: false, error: 'not found' });
  } catch (e) {
    try { sendJson(res, 500, { ok: false, error: String(e && e.stack || e).slice(0, 1200) }); } catch { /* ignore */ }
  }
});

server.keepAliveTimeout = 5000;
server.listen(PORT, HOST, () => {
  console.log(`[autoloop-console] 只读看板已启动：http://${HOST}:${PORT}  (pipeline=${PIPELINE} build=${String(SERVER_BUILD).slice(0, 12)})`);
  const t0 = Date.now();
  rebuildTokenIndex().then((s) => {
    console.log(`[autoloop-console] token 统计索引就绪：${Date.now() - t0}ms · 有用量会话 ${s.sessions.length} · 文件 qoder=${s.files.qoder} codebuddy=${s.files.codebuddy} codex=${s.files.codex}`);
  }).catch((e) => console.warn('[autoloop-console] token 统计索引构建失败：', (e && e.message) || e));
});

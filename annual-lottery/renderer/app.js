/* =========================================================
   年会抽奖原型 v2 · 逻辑
   - 数据：localStorage（名单/奖项/记录/日志）+ 快照 + IndexedDB（音频）
   - 大屏 / 控制台 / 管理后台 多窗口同步
   ========================================================= */
'use strict';

const STORAGE_KEY = 'annual_lottery_proto_v1';
const SNAPSHOT_KEY = 'annual_lottery_proto_snapshots_v1';
const CMD_KEY = 'annual_lottery_proto_cmd';
const UI_KEY = 'annual_lottery_proto_ui';
const ALIVE_KEY = 'annual_lottery_proto_alive';
const AUDIO_DB = 'annual_lottery_proto_audio';
const MAX_SNAPSHOTS = 10;

/* Electron 桌面桥（浏览器中不存在，自动降级为纯 Web 模式） */
const desktop = (typeof window !== 'undefined' && window.lotteryDesktop) ? window.lotteryDesktop : null;
const isDesktop = !!(desktop && desktop.isDesktop);

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const uid = (prefix = 'id') => prefix + '_' + Math.random().toString(36).slice(2, 9);

const THEMES = ['gold', 'red', 'blue'];
const THEME_NAMES = { gold: '暗金 · 恒星日冕', red: '红金 · 剧院启幕', blue: '深蓝 · 无限光廊' };
const SCENE_KEYS = ['preheat', 'drawing', 'reveal'];

/* ------------------------- 示例数据 ------------------------- */
const SURNAMES = ['王', '李', '张', '刘', '陈', '杨', '黄', '赵', '吴', '周', '徐', '孙', '马', '朱', '胡', '郭', '何', '高', '林', '罗', '郑', '梁', '谢', '宋', '唐', '许', '韩', '冯', '邓', '曹'];
const GIVEN = ['伟', '芳', '娜', '敏', '静', '丽', '强', '磊', '军', '洋', '勇', '艳', '杰', '娟', '涛', '明', '超', '秀英', '霞', '平', '刚', '桂英', '文博', '思远', '雨桐', '梓涵', '一鸣', '嘉怡', '子轩', '欣怡'];
const DEPTS = ['技术部', '产品部', '设计部', '市场部', '运营部', '人事行政', '财务部', '销售部'];

function makeSampleParticipants(n = 80) {
  const out = [];
  const used = new Set();
  for (let g = 0; g < 60 && out.length < n; g++) {
    for (let s = 0; s < SURNAMES.length && out.length < n; s++) {
      const name = SURNAMES[s] + GIVEN[(s * 7 + g * 3) % GIVEN.length];
      if (used.has(name)) continue;
      used.add(name);
      const dept = DEPTS[out.length % DEPTS.length];
      out.push({
        id: 'p' + (out.length + 1),
        name,
        empNo: 'EMP' + String(out.length + 1).padStart(3, '0'),
        dept,
        group: dept,
        enabled: true,
        fixedPrizeId: '',
        banned: false,
        weight: 1,
      });
    }
  }
  return out;
}

function defaultPrizes() {
  return [
    { id: 'pr_1', name: '特等奖', total: 1, perDraw: 1, repeatable: false, desc: 'MacBook Pro 14', groups: [], quotas: {}, isTemp: false },
    { id: 'pr_2', name: '一等奖', total: 3, perDraw: 1, repeatable: false, desc: 'iPad Air', groups: [], quotas: {}, isTemp: false },
    { id: 'pr_3', name: '二等奖', total: 10, perDraw: 5, repeatable: false, desc: '降噪耳机', groups: [], quotas: {}, isTemp: false },
    { id: 'pr_4', name: '三等奖', total: 30, perDraw: 10, repeatable: false, desc: '蓝牙音箱', groups: [], quotas: {}, isTemp: false },
    { id: 'pr_5', name: '幸运奖', total: 20, perDraw: 10, repeatable: false, desc: '定制礼盒', groups: [], quotas: {}, isTemp: false },
  ];
}

function defaultState() {
  return {
    settings: {
      title: '2027 年度盛典', subtitle: 'ANNUAL PARTY', theme: 'gold', sound: true,
      bgmVolume: 50, sfxVolume: 70,
      bgm: { preheat: 'off', drawing: 'off', reveal: 'off' },
      rehearsal: false, controlledMode: false,
    },
    participants: makeSampleParticipants(80),
    prizes: defaultPrizes(),
    records: [],
    lastBatch: null,
    rehearsal: { records: [], lastBatch: null },
    currentPrizeId: 'pr_4',
    auditLog: [],
  };
}

/* ------------------------- 状态规范化 / 持久化 ------------------------- */
function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeState(raw) {
  const d = defaultState();
  const data = raw && typeof raw === 'object' ? raw : {};
  const s = Object.assign({}, d.settings, data.settings || {});
  s.bgm = Object.assign({ preheat: 'off', drawing: 'off', reveal: 'off' }, (data.settings && data.settings.bgm) || {});
  s.bgmVolume = clampNum(s.bgmVolume, 0, 100, 50);
  s.sfxVolume = clampNum(s.sfxVolume, 0, 100, 70);
  s.rehearsal = !!s.rehearsal;
  s.controlledMode = !!s.controlledMode;
  s.sound = s.sound !== false;
  if (THEMES.indexOf(s.theme) < 0) s.theme = 'gold';

  const participants = (Array.isArray(data.participants) ? data.participants : d.participants).map(p => ({
    id: p.id || uid('p'),
    name: String(p.name == null ? '' : p.name).trim() || '未命名',
    empNo: String(p.empNo == null ? '' : p.empNo),
    dept: String(p.dept == null ? '' : p.dept),
    group: String(p.group != null && p.group !== '' ? p.group : (p.dept || '')),
    enabled: p.enabled !== false,
    fixedPrizeId: p.fixedPrizeId || '',
    banned: !!p.banned,
    weight: clampNum(p.weight, 1, 10, 1),
  }));

  const prizes = (Array.isArray(data.prizes) && data.prizes.length ? data.prizes : d.prizes).map(p => ({
    id: p.id || uid('pr'),
    name: String(p.name == null ? '' : p.name).trim() || '未命名奖项',
    total: Math.max(1, Math.floor(Number(p.total) || 1)),
    perDraw: Math.max(1, Math.floor(Number(p.perDraw) || 1)),
    repeatable: !!p.repeatable,
    desc: String(p.desc == null ? '' : p.desc),
    groups: Array.isArray(p.groups) ? p.groups.map(g => String(g).trim()).filter(Boolean) : [],
    quotas: (p.quotas && typeof p.quotas === 'object' && !Array.isArray(p.quotas)) ? p.quotas : {},
    isTemp: !!p.isTemp,
  }));

  const normalizeRecords = list => (Array.isArray(list) ? list : []).map(r => ({
    id: r.id || uid('r'),
    participantId: r.participantId || '',
    name: String(r.name == null ? '' : r.name),
    empNo: String(r.empNo == null ? '' : r.empNo),
    dept: String(r.dept == null ? '' : r.dept),
    group: String(r.group == null ? '' : r.group),
    prizeId: r.prizeId || '',
    prizeName: String(r.prizeName == null ? '' : r.prizeName),
    time: Number(r.time) || Date.now(),
    status: r.status === 'claimed' ? 'claimed' : 'pending',
    claimedAt: Number(r.claimedAt) || 0,
  }));

  const fixBatch = (batch, records) => {
    if (!batch || typeof batch !== 'object') return null;
    if (!Array.isArray(batch.recordIds)) {
      batch.recordIds = records.filter(r => r.prizeId === batch.prizeId && r.time === batch.time).map(r => r.id);
    }
    if (!Array.isArray(batch.winners)) batch.winners = [];
    return batch;
  };

  const records = normalizeRecords(data.records);
  const rehearsalRaw = data.rehearsal && typeof data.rehearsal === 'object' ? data.rehearsal : {};
  const rehearsal = {
    records: normalizeRecords(rehearsalRaw.records),
    lastBatch: fixBatch(rehearsalRaw.lastBatch, normalizeRecords(rehearsalRaw.records)),
  };
  const auditLog = (Array.isArray(data.auditLog) ? data.auditLog : []).slice(0, 500);

  let currentPrizeId = data.currentPrizeId;
  if (!prizes.some(p => p.id === currentPrizeId)) {
    currentPrizeId = prizes.some(p => p.id === 'pr_4') ? 'pr_4' : prizes[0].id;
  }
  return {
    settings: s,
    participants,
    prizes,
    records,
    lastBatch: fixBatch(data.lastBatch, records),
    rehearsal,
    currentPrizeId,
    auditLog,
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    return normalizeState(JSON.parse(raw));
  } catch (e) {
    return defaultState();
  }
}

let desktopSaveTimer = null;
function saveState() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
  if (isDesktop) {
    clearTimeout(desktopSaveTimer);
    desktopSaveTimer = setTimeout(() => {
      try { desktop.saveState(JSON.stringify(state)); } catch (e) {}
    }, 150);
  }
}
function flushDesktopSave() {
  if (!isDesktop) return;
  clearTimeout(desktopSaveTimer);
  try { desktop.saveState(JSON.stringify(state)); } catch (e) {}
}

let state = loadState();
if (isDesktop && desktop.initialState) {
  try {
    state = normalizeState(JSON.parse(desktop.initialState));
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
  } catch (e) {}
}

/* 运行时 UI 状态（不持久化） */
const ui = {
  rolling: false,
  stopping: false,
  pending: [],
  pendingPrizeId: null,
  revealOpen: false,
  revealMode: 'reveal', // reveal | list
  revealRecordIds: [],
  revealPrizeId: null,
  demo: false,
};

/* 大屏动画状态 */
const screenState = {
  rotX: -14, rotY: 0, speed: 0.12, targetSpeed: 0.12, raf: null,
  cards: [], builtKey: '', flashTimer: null,
  stopping: false, stopStart: 0, stopFrom: 0, stopDur: 1400,
};

let remote = { rolling: false };
let audioList = [];

/* ------------------------- 基础工具 ------------------------- */
function currentView() {
  const h = location.hash || '#/';
  if (h.startsWith('#/control')) return 'control';
  if (h.startsWith('#/admin')) return 'admin';
  return 'screen';
}

function getPrize(id) {
  return state.prizes.find(p => p.id === id) || state.prizes[0] || null;
}
function currentPrize() {
  return getPrize(state.currentPrizeId);
}

/* 正式场 / 彩排场共用的“当前数据桶” */
function activeBucket() {
  return state.settings.rehearsal ? state.rehearsal : state;
}
function getRecords() {
  return activeBucket().records;
}
function getLastBatch() {
  return activeBucket().lastBatch;
}

function hasQuotas(prize) {
  return !!(prize && prize.quotas && Object.keys(prize.quotas).length);
}
function prizeTotal(prize) {
  if (!prize) return 0;
  if (hasQuotas(prize)) {
    return Object.keys(prize.quotas).reduce((sum, g) => sum + Math.max(0, Number(prize.quotas[g]) || 0), 0);
  }
  return Math.max(0, Number(prize.total) || 0);
}
function drawnCount(prizeId) {
  return getRecords().filter(r => r.prizeId === prizeId).length;
}
function quotaRemaining(prize, group) {
  const quota = Number(prize.quotas[group]) || 0;
  const drawn = getRecords().filter(r => r.prizeId === prize.id && (r.group || '') === group).length;
  return Math.max(0, quota - drawn);
}
function remainingOf(prize) {
  if (!prize) return 0;
  if (hasQuotas(prize)) {
    return Object.keys(prize.quotas).reduce((sum, g) => sum + quotaRemaining(prize, g), 0);
  }
  return Math.max(0, (Number(prize.total) || 0) - drawnCount(prize.id));
}

/* 可参与抽奖的人：启用 + 分组范围 + 未中奖 + 受控禁止 + 分组名额 */
function eligibleFor(prize) {
  if (!prize) return [];
  const records = getRecords();
  const won = new Set(records.map(r => r.participantId));
  const controlled = !!state.settings.controlledMode;
  return state.participants.filter(p => {
    if (p.enabled === false) return false;
    if (prize.groups && prize.groups.length && !prize.groups.includes(p.group || '')) return false;
    if (!prize.repeatable && won.has(p.id)) return false;
    if (controlled && p.banned) return false;
    if (hasQuotas(prize)) {
      const quota = Number(prize.quotas[p.group || '']) || 0;
      if (quota <= 0) return false;
      if (quotaRemaining(prize, p.group || '') <= 0) return false;
    }
    return true;
  });
}

function fmtTime(ts) {
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function statusText(s) {
  return s === 'claimed' ? '已领取' : '待领取';
}
function escapeHtml(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function toast(msg) {
  let el = document.getElementById('globalToast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'globalToast';
    el.className = 'global-toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('is-show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('is-show'), 2400);
}

/* ------------------------- 审计日志 / 快照 ------------------------- */
function audit(action, detail) {
  state.auditLog = state.auditLog || [];
  state.auditLog.unshift({ id: uid('log'), time: Date.now(), action, detail: detail || '' });
  if (state.auditLog.length > 500) state.auditLog.length = 500;
}

function readSnapshots() {
  try { return JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || '[]') || []; } catch (e) { return []; }
}
function writeSnapshots(list) {
  try { localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(list.slice(0, MAX_SNAPSHOTS))); } catch (e) {}
}
function takeSnapshot(label) {
  try {
    const list = readSnapshots();
    list.unshift({
      id: uid('snap'),
      time: Date.now(),
      label: label || '手动快照',
      records: (state.records || []).length,
      rehearsalRecords: (state.rehearsal && state.rehearsal.records ? state.rehearsal.records.length : 0),
      state: JSON.parse(JSON.stringify(state)),
    });
    writeSnapshots(list);
  } catch (e) {}
}

/* ------------------------- 随机与抽奖算法 ------------------------- */
function randomInt(max) {
  const arr = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / max) * max;
  let x;
  do { crypto.getRandomValues(arr); x = arr[0]; } while (x >= limit);
  return x % max;
}
function randomFloat() {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return arr[0] / 0x100000000;
}

/* 等概率无放回抽样（Fisher–Yates） */
function shufflePick(pool, n) {
  const arr = pool.slice();
  const out = [];
  for (let i = 0; i < n && i < arr.length; i++) {
    const j = i + randomInt(arr.length - i);
    [arr[i], arr[j]] = [arr[j], arr[i]];
    out.push(arr[i]);
  }
  return out;
}

/* 加权无放回抽样（受控模式权重） */
function weightedPick(pool, n) {
  const arr = pool.slice();
  const out = [];
  while (out.length < n && arr.length) {
    const weights = arr.map(p => Math.max(0.01, Number(p.weight) || 1));
    const total = weights.reduce((a, b) => a + b, 0);
    let r = randomFloat() * total;
    let idx = 0;
    for (; idx < arr.length; idx++) {
      r -= weights[idx];
      if (r <= 0) break;
    }
    if (idx >= arr.length) idx = arr.length - 1;
    out.push(arr[idx]);
    arr.splice(idx, 1);
  }
  return out;
}

/* 为一轮抽奖选出中奖者：处理必中、分组名额、权重 */
function pickWinners(prize, want) {
  const controlled = !!state.settings.controlledMode;
  const pool = eligibleFor(prize);
  const n = Math.min(want, remainingOf(prize), pool.length);
  if (n <= 0 || !pool.length) return { winners: [], forced: 0 };

  let picked = [];
  let rest = pool.slice();
  let forcedCount = 0;

  if (controlled) {
    const forced = rest.filter(p => p.fixedPrizeId === prize.id);
    for (const f of forced) {
      if (picked.length >= n) break;
      picked.push(f);
      rest = rest.filter(x => x.id !== f.id);
      forcedCount++;
    }
  }

  let remain = n - picked.length;
  if (remain > 0) {
    if (hasQuotas(prize)) {
      const groups = Object.keys(prize.quotas).filter(g => (Number(prize.quotas[g]) || 0) > 0);
      const pickedByGroup = {};
      picked.forEach(p => { const g = p.group || ''; pickedByGroup[g] = (pickedByGroup[g] || 0) + 1; });
      let guard = 0;
      while (remain > 0 && guard < 5000) {
        guard++;
        let took = false;
        for (const g of groups) {
          if (remain <= 0) break;
          const quota = Number(prize.quotas[g]) || 0;
          const used = quota - quotaRemaining(prize, g) + (pickedByGroup[g] || 0);
          if (used >= quota) continue;
          const cand = rest.filter(p => (p.group || '') === g);
          if (!cand.length) continue;
          const one = controlled ? weightedPick(cand, 1) : shufflePick(cand, 1);
          picked.push(one[0]);
          pickedByGroup[g] = (pickedByGroup[g] || 0) + 1;
          rest = rest.filter(x => x.id !== one[0].id);
          remain--;
          took = true;
        }
        if (!took) break;
      }
    } else {
      const more = controlled ? weightedPick(rest, remain) : shufflePick(rest, remain);
      picked = picked.concat(more);
    }
  }
  return { winners: picked.slice(0, n), forced: forcedCount };
}

/* ------------------------- 音效 / 背景音乐 ------------------------- */
let audioCtx = null;
let bgmAudio = null;
let bgmSynth = null;
let bgmScene = null;
let rollSfxTimer = null;

function ensureAudioCtx() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    audioCtx = new AC();
  }
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}
function sfxVol() {
  if (!state.settings.sound) return 0;
  return clampNum(state.settings.sfxVolume, 0, 100, 70) / 100;
}
function bgmVol() {
  if (!state.settings.sound) return 0;
  return clampNum(state.settings.bgmVolume, 0, 100, 50) / 100;
}

function playChime() {
  const vol = sfxVol();
  if (vol <= 0) return;
  try {
    const ctx = ensureAudioCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      const t = now + i * 0.09;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.16 * vol, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
      o.connect(g);
      g.connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.6);
    });
  } catch (e) {}
}

function playTick() {
  const vol = sfxVol();
  if (vol <= 0) return;
  try {
    const ctx = ensureAudioCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'square';
    o.frequency.value = 880 + Math.random() * 240;
    g.gain.setValueAtTime(0.05 * vol, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
    o.connect(g);
    g.connect(ctx.destination);
    o.start(now);
    o.stop(now + 0.05);
  } catch (e) {}
}

function startRollSfx() {
  stopRollSfx();
  if (sfxVol() <= 0) return;
  rollSfxTimer = setInterval(() => { if (ui.rolling) playTick(); }, 110);
}
function stopRollSfx() {
  clearInterval(rollSfxTimer);
  rollSfxTimer = null;
}

/* 内置合成配乐（无音频文件也能有背景音乐） */
function startSynthBgm(scene, vol) {
  try {
    const ctx = ensureAudioCtx();
    if (!ctx) return;
    const patterns = {
      preheat: { step: 0.42, notes: [261.63, 329.63, 392.0, 329.63, 293.66, 369.99, 440.0, 369.99] },
      drawing: { step: 0.16, notes: [392.0, 440.0, 493.88, 587.33, 493.88, 440.0, 392.0, 329.63] },
      reveal: { step: 0.2, notes: [523.25, 659.25, 783.99, 1046.5, 783.99, 659.25, 783.99, 1046.5] },
    };
    const pat = patterns[scene] || patterns.preheat;
    let i = 0;
    const playNote = () => {
      if (bgmScene !== scene) return;
      const now = ctx.currentTime;
      const f = pat.notes[i % pat.notes.length];
      i++;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = scene === 'drawing' ? 'triangle' : 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.11 * vol, now + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, now + pat.step * 1.6);
      o.connect(g);
      g.connect(ctx.destination);
      o.start(now);
      o.stop(now + pat.step * 1.7);
      if (bgmSynth && bgmSynth.nodes.length < 40) bgmSynth.nodes.push(o);
    };
    playNote();
    bgmSynth = { timer: setInterval(playNote, pat.step * 1000), nodes: [] };
  } catch (e) {}
}

function stopBgm() {
  if (bgmAudio) {
    try { bgmAudio.pause(); } catch (e) {}
    bgmAudio = null;
  }
  if (bgmSynth) {
    clearInterval(bgmSynth.timer);
    bgmSynth = null;
  }
  bgmScene = null;
}

function setBgmScene(scene) {
  if (bgmScene === scene) return;
  stopBgm();
  bgmScene = scene;
  const vol = bgmVol();
  if (vol <= 0) return;
  const choice = (state.settings.bgm && state.settings.bgm[scene]) || 'off';
  if (!choice || choice === 'off') return;
  if (choice === 'synth') {
    startSynthBgm(scene, vol);
  } else if (choice.indexOf('idb:') === 0) {
    const key = choice.slice(4);
    audioGetByKey(key).then(rec => {
      if (!rec || bgmScene !== scene) return;
      try {
        const audio = new Audio(rec.dataUrl);
        audio.loop = true;
        audio.volume = bgmVol();
        bgmAudio = audio;
        audio.play().catch(() => {});
      } catch (e) {}
    });
  }
}

/* 根据大屏当前状态切换配乐场景 */
function updateBgmScene() {
  if (currentView() !== 'screen') { stopBgm(); return; }
  let scene = 'preheat';
  if (ui.rolling || ui.stopping) scene = 'drawing';
  else if (ui.revealOpen && ui.revealMode === 'reveal') scene = 'reveal';
  setBgmScene(scene);
}

/* ------------------------- 音频 IndexedDB ------------------------- */
function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(AUDIO_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('audio')) req.result.createObjectStore('audio', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function audioPut(key, rec) {
  return idbOpen().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction('audio', 'readwrite');
    tx.objectStore('audio').put(Object.assign({ key }, rec));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }));
}
async function audioGetAll() {
  try {
    const db = await idbOpen();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('audio', 'readonly');
      const req = tx.objectStore('audio').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } catch (e) {
    return [];
  }
}
async function audioGetByKey(key) {
  const all = await audioGetAll();
  return all.find(a => a.key === key) || null;
}
async function loadAudioList() {
  audioList = await audioGetAll();
  return audioList;
}

/* ------------------------- 撒花 / 星空 ------------------------- */
function burstConfetti() {
  const host = $('#view-screen');
  if (!host || currentView() !== 'screen') return;
  const colors = ['#f2c879', '#ffe9b8', '#ff8a3d', '#ff5a4d', '#7ee0ff', '#ffffff', '#b7f5c2'];
  for (let i = 0; i < 70; i++) {
    const c = document.createElement('i');
    c.className = 'confetti';
    c.style.left = (Math.random() * 100) + '%';
    c.style.background = colors[i % colors.length];
    c.style.width = (5 + Math.random() * 6).toFixed(0) + 'px';
    c.style.height = (9 + Math.random() * 8).toFixed(0) + 'px';
    c.style.setProperty('--dx', ((Math.random() - 0.5) * 280).toFixed(0) + 'px');
    c.style.setProperty('--rot', (360 + Math.random() * 720).toFixed(0) + 'deg');
    c.style.animationDuration = (2.2 + Math.random() * 1.6).toFixed(2) + 's';
    c.style.animationDelay = (Math.random() * 0.5).toFixed(2) + 's';
    host.appendChild(c);
    setTimeout(() => c.remove(), 4800);
  }
}

function initStars() {
  const box = $('#stars');
  if (!box) return;
  const frag = document.createDocumentFragment();
  for (let i = 0; i < 90; i++) {
    const s = document.createElement('span');
    s.className = 'star';
    s.style.left = (Math.random() * 100).toFixed(2) + '%';
    s.style.top = (Math.random() * 100).toFixed(2) + '%';
    const size = 1 + Math.random() * 2.2;
    s.style.width = s.style.height = size.toFixed(1) + 'px';
    s.style.setProperty('--dur', (2.4 + Math.random() * 3).toFixed(2) + 's');
    s.style.setProperty('--delay', (-Math.random() * 4).toFixed(2) + 's');
    frag.appendChild(s);
  }
  box.appendChild(frag);
}

/* ------------------------- 跨窗口同步 ------------------------- */
function pingAlive() {
  try { localStorage.setItem(ALIVE_KEY, String(Date.now())); } catch (e) {}
}
function screenAlive() {
  const ts = Number(localStorage.getItem(ALIVE_KEY) || 0);
  return Date.now() - ts < 4000;
}
function readRemoteUi() {
  try { return JSON.parse(localStorage.getItem(UI_KEY) || 'null') || {}; } catch (e) { return {}; }
}
function syncUi() {
  if (currentView() !== 'screen') return;
  const payload = {
    rolling: ui.rolling || ui.stopping,
    currentPrizeId: state.currentPrizeId,
    demo: ui.demo,
    rehearsal: state.settings.rehearsal,
    ts: Date.now(),
  };
  try { localStorage.setItem(UI_KEY, JSON.stringify(payload)); } catch (e) {}
  if (isDesktop) { try { desktop.uiChanged(payload); } catch (e) {} }
}
function sendCommand(cmd) {
  const payload = Object.assign({ id: Date.now() + '_' + Math.random().toString(36).slice(2, 7) }, cmd);
  if (isDesktop) {
    try { desktop.sendCommand(payload); } catch (e) {}
    if (currentView() === 'screen') handleCommand(payload);
    return;
  }
  try { localStorage.setItem(CMD_KEY, JSON.stringify(payload)); } catch (e) {}
  if (currentView() === 'screen') handleCommand(payload);
}

/* ------------------------- 抽奖流程 ------------------------- */
function startDraw(countOverride, prizeIdOverride) {
  if (ui.rolling || ui.stopping) return;
  if (prizeIdOverride && state.prizes.some(p => p.id === prizeIdOverride)) {
    state.currentPrizeId = prizeIdOverride;
  }
  const prize = currentPrize();
  if (!prize) return toast('请先配置奖项');
  if (remainingOf(prize) <= 0) return toast(`「${prize.name}」已抽完`);
  const pool = eligibleFor(prize);
  if (!pool.length) return toast('没有可参与抽奖的人员');
  const want = Math.max(1, Math.floor(Number(countOverride) || Number(prize.perDraw) || 1));
  const count = Math.min(want, remainingOf(prize), pool.length);
  const picked = pickWinners(prize, count);
  if (!picked.winners.length) return toast('没有可参与抽奖的人员');

  ui.pending = picked.winners;
  ui.pendingPrizeId = prize.id;
  ui.rolling = true;
  ui.stopping = false;
  ui.revealOpen = false;
  ui.revealMode = 'reveal';
  ui.revealRecordIds = [];
  screenState.targetSpeed = 9;
  startFlash();
  startRollSfx();
  $('#sphereWrap')?.classList.add('is-rolling');
  renderScreen();
  syncUi();
}

function stopDraw(skip) {
  if (!ui.rolling) return;
  ui.rolling = false;
  stopFlash();
  stopRollSfx();
  $('#sphereWrap')?.classList.remove('is-rolling');
  if (skip || !ui.pending.length) {
    finishReveal();
    return;
  }
  ui.stopping = true;
  screenState.stopping = true;
  screenState.stopStart = performance.now();
  screenState.stopFrom = Math.max(screenState.speed, 3);
  screenState.stopDur = 1400;
  screenState.targetSpeed = 0.12;
  renderScreen();
  syncUi();
}

function finishReveal() {
  const winners = ui.pending || [];
  const prize = getPrize(ui.pendingPrizeId) || currentPrize();
  ui.pending = [];
  ui.pendingPrizeId = null;
  ui.stopping = false;
  screenState.stopping = false;
  if (!prize || !winners.length) {
    ui.rolling = false;
    renderScreen();
    syncUi();
    return;
  }
  const now = Date.now();
  const recs = winners.map(p => ({
    id: uid('r'),
    participantId: p.id,
    name: p.name,
    empNo: p.empNo || '',
    dept: p.dept || '',
    group: p.group || '',
    prizeId: prize.id,
    prizeName: prize.name,
    time: now,
    status: 'pending',
    claimedAt: 0,
  }));
  const bucket = activeBucket();
  bucket.records.push(...recs);
  bucket.lastBatch = {
    prizeId: prize.id,
    prizeName: prize.name,
    recordIds: recs.map(r => r.id),
    winners: winners.map(p => ({ id: p.id, name: p.name, empNo: p.empNo || '', dept: p.dept || '', group: p.group || '' })),
    time: now,
  };
  if (remainingOf(prize) <= 0) {
    const next = state.prizes.find(p => p.id !== prize.id && remainingOf(p) > 0);
    if (next) state.currentPrizeId = next.id;
  }
  const rehearsalTag = state.settings.rehearsal ? '（彩排）' : '';
  audit('抽奖揭晓', `${prize.name} · ${winners.map(w => w.name).join('、')}${rehearsalTag}`);
  saveState();
  takeSnapshot(`抽奖揭晓：${prize.name} × ${winners.length}${rehearsalTag}`);

  ui.rolling = false;
  ui.revealOpen = true;
  ui.revealMode = 'reveal';
  ui.revealRecordIds = recs.map(r => r.id);
  ui.revealPrizeId = prize.id;
  renderAll();
  burstConfetti();
  playChime();
  syncUi();
}

function undoLast() {
  const bucket = activeBucket();
  const batch = bucket.lastBatch;
  if (!batch) return toast('没有可撤销的抽奖');
  const ids = new Set(batch.recordIds || []);
  bucket.records = bucket.records.filter(r => !ids.has(r.id));
  bucket.lastBatch = null;
  if (batch.prizeId && state.prizes.some(p => p.id === batch.prizeId)) state.currentPrizeId = batch.prizeId;
  const rehearsalTag = state.settings.rehearsal ? '（彩排）' : '';
  audit('撤销整轮', `${batch.prizeName || ''}${rehearsalTag}`);
  saveState();
  takeSnapshot(`撤销整轮：${batch.prizeName || ''}${rehearsalTag}`);
  ui.revealOpen = false;
  ui.revealMode = 'reveal';
  ui.revealRecordIds = [];
  renderAll();
  syncUi();
  toast('已撤销上一轮抽奖');
}

function resetProgress() {
  const label = state.settings.rehearsal ? '彩排场' : '正式场';
  if (!confirm(`确定清空${label}的全部中奖记录与抽奖进度吗？名单与奖项配置会保留。`)) return;
  const bucket = activeBucket();
  bucket.records = [];
  bucket.lastBatch = null;
  audit('重置进度', label);
  saveState();
  takeSnapshot(`重置进度（${label}）`);
  ui.revealOpen = false;
  ui.revealRecordIds = [];
  renderAll();
  syncUi();
  toast('已重置抽奖进度');
}

function setCurrentPrize(id) {
  if (!state.prizes.some(p => p.id === id)) return;
  state.currentPrizeId = id;
  saveState();
  renderScreen();
  renderControl();
  renderWinners();
  syncUi();
}

/* ------------------------- 作废 / 领取 / 补抽 ------------------------- */
function findRecord(recordId) {
  return getRecords().find(r => r.id === recordId) || null;
}

function claimRecord(recordId) {
  const r = findRecord(recordId);
  if (!r) return;
  if (r.status === 'claimed') return;
  r.status = 'claimed';
  r.claimedAt = Date.now();
  audit('标记领取', `${r.prizeName} · ${r.name}`);
  saveState();
  renderAll();
  toast(`已标记领取：${r.name}`);
}

function voidRecord(recordId, opts) {
  const bucket = activeBucket();
  const idx = bucket.records.findIndex(r => r.id === recordId);
  if (idx < 0) return;
  const r = bucket.records[idx];
  if (!(opts && opts.silent) && !confirm(`作废「${r.name}」的「${r.prizeName}」中奖资格？名额将退回奖池并记入操作日志。`)) return;
  bucket.records.splice(idx, 1);
  if (bucket.lastBatch && Array.isArray(bucket.lastBatch.recordIds)) {
    bucket.lastBatch.recordIds = bucket.lastBatch.recordIds.filter(id => id !== recordId);
    if (!bucket.lastBatch.recordIds.length) bucket.lastBatch = null;
  }
  if (!ui.rolling && !ui.stopping && state.prizes.some(p => p.id === r.prizeId) && remainingOf(getPrize(r.prizeId)) > 0) {
    state.currentPrizeId = r.prizeId;
  }
  if (ui.revealOpen && ui.revealMode === 'reveal') {
    ui.revealRecordIds = (ui.revealRecordIds || []).filter(id => id !== recordId);
    if (!ui.revealRecordIds.length) ui.revealOpen = false;
  }
  const rehearsalTag = state.settings.rehearsal ? '（彩排）' : '';
  audit('作废中奖', `${r.prizeName} · ${r.name}（名额已退回）${rehearsalTag}`);
  saveState();
  takeSnapshot(`作废：${r.prizeName} · ${r.name}`);
  renderAll();
  syncUi();
  toast(`已作废 ${r.name}，名额已退回，可点「补抽 1 人」`);
}

function redrawOne(prizeId) {
  if (ui.rolling || ui.stopping) return toast('抽奖进行中');
  const targetId = prizeId || ui.revealPrizeId || state.currentPrizeId;
  const prize = getPrize(targetId);
  if (!prize) return toast('请先选择奖项');
  if (remainingOf(prize) <= 0) return toast(`「${prize.name}」名额已满，无法补抽`);
  if (!eligibleFor(prize).length) return toast('没有可补抽的人员');
  ui.revealOpen = false;
  ui.revealRecordIds = [];
  state.currentPrizeId = prize.id;
  saveState();
  renderScreen();
  renderReveal();
  renderControl();
  startDraw(1, prize.id);
  toast(`正在为「${prize.name}」补抽 1 人`);
}

/* ------------------------- 揭晓层 / 名单 ------------------------- */
function openWinnersModal() {
  ui.revealOpen = true;
  ui.revealMode = 'list';
  renderReveal();
}
function closeReveal() {
  ui.revealOpen = false;
  ui.revealMode = 'reveal';
  ui.revealRecordIds = [];
  renderReveal();
  updateBgmScene();
}
function replayReveal() {
  const b = getLastBatch();
  if (!b || !Array.isArray(b.recordIds) || !b.recordIds.length) return toast('暂无可重放的结果');
  ui.revealOpen = true;
  ui.revealMode = 'reveal';
  ui.revealRecordIds = b.recordIds.slice();
  ui.revealPrizeId = b.prizeId;
  renderReveal();
  burstConfetti();
  playChime();
}

/* ------------------------- 临时加奖 / 彩排 / 演示模式 ------------------------- */
function addTempPrize(name, count) {
  const n = Math.max(1, Math.floor(Number(count) || 1));
  const prize = {
    id: uid('tmp'),
    name: String(name || '').trim() || '临时奖',
    total: n,
    perDraw: 1,
    repeatable: false,
    desc: '现场临时加奖',
    groups: [],
    quotas: {},
    isTemp: true,
  };
  state.prizes.push(prize);
  state.currentPrizeId = prize.id;
  audit('临时加奖', `${prize.name} · ${n} 个名额`);
  saveState();
  takeSnapshot(`临时加奖：${prize.name} × ${n}`);
  renderAll();
  syncUi();
  toast(`已添加临时奖「${prize.name}」，共 ${n} 个名额`);
  return prize;
}

function toggleRehearsal(force) {
  if (ui.rolling || ui.stopping) return toast('抽奖进行中，无法切换模式');
  const next = typeof force === 'boolean' ? force : !state.settings.rehearsal;
  if (next === state.settings.rehearsal) return;
  state.settings.rehearsal = next;
  audit(next ? '进入彩排模式' : '退出彩排模式', '');
  saveState();
  ui.revealOpen = false;
  ui.revealRecordIds = [];
  renderAll();
  syncUi();
  toast(next ? '已进入彩排模式：抽奖不会写入正式记录' : '已退出彩排模式，回到正式场');
}

function resetRehearsal() {
  if (!state.settings.rehearsal) return toast('请先进入彩排模式');
  if (!confirm('清空彩排记录，重新开始彩排？正式场进度不受影响。')) return;
  state.rehearsal = { records: [], lastBatch: null };
  ui.revealOpen = false;
  ui.revealRecordIds = [];
  audit('重新彩排', '清空彩排记录');
  saveState();
  renderAll();
  syncUi();
  toast('彩排记录已清空');
}

function toggleDemo(force) {
  const next = typeof force === 'boolean' ? force : !ui.demo;
  ui.demo = next;
  const screen = $('#view-screen');
  if (screen) screen.classList.toggle('is-demo', next && currentView() === 'screen');
  if (next) {
    closeMoreMenu();
    toast('已进入演示模式，按 Esc 退出');
    try {
      if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
        const p = document.documentElement.requestFullscreen();
        if (p && p.catch) p.catch(() => {});
      }
    } catch (e) {}
  } else {
    toast('已退出演示模式');
  }
  renderScreen();
  syncUi();
}

function handleCommand(cmd) {
  if (!cmd || !cmd.action) return;
  switch (cmd.action) {
    case 'start': startDraw(cmd.count, cmd.prizeId); break;
    case 'stop': stopDraw(false); break;
    case 'skip': stopDraw(true); break;
    case 'replay': replayReveal(); break;
    case 'redraw': redrawOne(cmd.prizeId); break;
    case 'closeReveal': closeReveal(); break;
    case 'demo': toggleDemo(typeof cmd.force === 'boolean' ? cmd.force : undefined); break;
    case 'setPrize': setCurrentPrize(cmd.prizeId); break;
    default: break;
  }
}

/* ------------------------- 配置导出 / 导入 / 快照恢复 ------------------------- */
function saveViaDesktop(defaultName, filters, content, encoding) {
  try {
    desktop.saveFile({ defaultName, filters, content, encoding: encoding || 'utf8' }).then(res => {
      if (res && res.ok) toast('已保存：' + res.filePath);
      else if (res && !res.canceled) toast('保存失败：' + (res.error || '未知错误'));
    }).catch(() => toast('保存失败'));
  } catch (e) { toast('保存失败'); }
}

function exportConfig() {
  const payload = { app: 'annual-lottery', version: 2, exportedAt: Date.now(), state };
  const json = JSON.stringify(payload, null, 2);
  audit('导出配置', '');
  saveState();
  if (isDesktop) {
    saveViaDesktop(`年会抽奖配置_${state.settings.title || '活动'}.json`, [{ name: 'JSON 文件', extensions: ['json'] }], json, 'utf8');
    return;
  }
  const blob = new Blob([json], { type: 'application/json' });
  downloadBlob(blob, `年会抽奖配置_${state.settings.title || '活动'}.json`);
  toast('已导出配置 JSON');
}

function importConfigFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      const raw = data && data.state ? data.state : data;
      if (!raw || !Array.isArray(raw.participants) || !Array.isArray(raw.prizes)) throw new Error('文件格式不正确');
      if (!confirm('导入配置将覆盖当前名单、奖项、设置与中奖进度，确定继续？')) return;
      state = normalizeState(raw);
      audit('导入配置', file.name);
      saveState();
      takeSnapshot('导入配置：' + file.name);
      ui.revealOpen = false;
      ui.revealRecordIds = [];
      renderAll();
      syncUi();
      toast('配置已导入');
    } catch (err) {
      toast('导入失败：' + (err && err.message ? err.message : '未知错误'));
    }
  };
  reader.readAsText(file);
}

function restoreSnapshot(id) {
  const snap = readSnapshots().find(s => s.id === id);
  if (!snap) return;
  if (!confirm(`恢复 ${fmtTime(snap.time)} 的快照「${snap.label}」？当前名单、奖项、设置与中奖进度会被覆盖。`)) return;
  state = normalizeState(JSON.parse(JSON.stringify(snap.state)));
  audit('恢复快照', `${snap.label} · ${fmtTime(snap.time)}`);
  saveState();
  ui.revealOpen = false;
  ui.revealRecordIds = [];
  renderAll();
  syncUi();
  toast('已恢复快照');
}

function deleteSnapshot(id) {
  const list = readSnapshots();
  const snap = list.find(s => s.id === id);
  if (!snap) return;
  if (!confirm(`删除快照「${snap.label}」（${fmtTime(snap.time)}）？`)) return;
  writeSnapshots(list.filter(s => s.id !== id));
  renderBackup();
  toast('快照已删除');
}

function resetAll() {
  if (!confirm('恢复出厂将清空名单、奖项、中奖记录、设置与全部快照，并恢复默认示例数据，确定继续？')) return;
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(UI_KEY);
  localStorage.removeItem(SNAPSHOT_KEY);
  state = defaultState();
  audit('恢复出厂', '');
  saveState();
  ui.revealOpen = false;
  ui.revealRecordIds = [];
  renderAll();
  syncUi();
  toast('已恢复默认数据');
}

/* ------------------------- 3D 球体 ------------------------- */
const SPHERE_MAX = 90;

function buildSphere(force) {
  const wrap = $('#sphereWrap');
  const sphere = $('#sphere');
  if (!wrap || !sphere) return;
  const people = state.participants.filter(p => p.enabled !== false);
  const key = people.length + '|' + people.map(p => p.id).join(',') + '|' + wrap.clientWidth + 'x' + wrap.clientHeight;
  if (!force && screenState.builtKey === key) return;
  screenState.builtKey = key;
  sphere.innerHTML = '';
  screenState.cards = [];
  if (!people.length) return;

  let sample = people;
  if (people.length > SPHERE_MAX) {
    sample = [];
    for (let i = 0; i < SPHERE_MAX; i++) sample.push(people[Math.floor(i * people.length / SPHERE_MAX)]);
  }
  const n = sample.length;
  const wrapW = wrap.clientWidth || 720;
  const wrapH = wrap.clientHeight || 620;
  const R = Math.max(150, Math.min(wrapW, wrapH) * 0.4);
  const golden = Math.PI * (3 - Math.sqrt(5));

  sample.forEach((p, i) => {
    const lat = Math.asin(1 - 2 * (i + 0.5) / n) * 180 / Math.PI;
    const lon = (golden * i * 180 / Math.PI) % 360;
    const el = document.createElement('div');
    el.className = 'name-card';
    el.dataset.pid = p.id;
    el.innerHTML = '<span class="n"></span><span class="d"></span>';
    el.querySelector('.n').textContent = p.name;
    el.querySelector('.d').textContent = p.dept || p.empNo || '';
    el.style.transform = `rotateY(${lon.toFixed(2)}deg) rotateX(${(-lat).toFixed(2)}deg) translateZ(${R.toFixed(0)}px)`;
    sphere.appendChild(el);
    screenState.cards.push(el);
  });
}

function startLoop() {
  if (screenState.raf) return;
  let last = performance.now();
  const tick = now => {
    screenState.raf = requestAnimationFrame(tick);
    const dt = Math.min(50, now - last) / 16.67;
    last = now;
    if (screenState.stopping) {
      const t = Math.min(1, (now - screenState.stopStart) / screenState.stopDur);
      const eased = 1 - Math.pow(1 - t, 3);
      screenState.speed = screenState.stopFrom * (1 - eased);
      screenState.rotY += screenState.speed * dt;
      if (t >= 1) {
        screenState.stopping = false;
        finishReveal();
      }
    } else {
      screenState.speed += (screenState.targetSpeed - screenState.speed) * Math.min(1, 0.07 * dt);
      screenState.rotY += screenState.speed * dt;
    }
    if (screenState.rotY > 36000) screenState.rotY -= 36000;
    const sphere = $('#sphere');
    if (sphere) sphere.style.transform = `rotateX(${screenState.rotX}deg) rotateY(${screenState.rotY.toFixed(2)}deg)`;
  };
  screenState.raf = requestAnimationFrame(tick);
}

function startFlash() {
  stopFlash();
  screenState.flashTimer = setInterval(() => {
    if (!ui.rolling || !screenState.cards.length) return;
    screenState.cards.forEach(c => c.classList.remove('flash'));
    for (let i = 0; i < 3; i++) {
      const c = screenState.cards[Math.floor(Math.random() * screenState.cards.length)];
      if (c) c.classList.add('flash');
    }
  }, 70);
}
function stopFlash() {
  clearInterval(screenState.flashTimer);
  screenState.flashTimer = null;
  screenState.cards.forEach(c => c.classList.remove('flash'));
}

function closeMoreMenu() {
  const menu = $('#moreMenu');
  if (menu) menu.hidden = true;
}

/* ------------------------- 大屏渲染 ------------------------- */
function renderScreen() {
  const screen = $('#view-screen');
  if (!screen) return;
  document.body.dataset.theme = state.settings.theme || 'gold';
  $('#brandTitle').textContent = state.settings.title || '年会抽奖';
  $('#brandSub').textContent = state.settings.subtitle || '';

  const badge = $('#modeBadge');
  if (badge) {
    const parts = [];
    if (state.settings.rehearsal) parts.push({ text: '彩排模式', cls: 'is-rehearsal' });
    if (state.settings.controlledMode) parts.push({ text: '受控模式', cls: 'is-controlled' });
    if (ui.demo) parts.push({ text: '演示模式', cls: 'is-demo' });
    if (parts.length) {
      badge.hidden = false;
      badge.textContent = parts.map(p => p.text).join(' · ');
      badge.className = 'mode-badge ' + parts.map(p => p.cls).join(' ');
    } else {
      badge.hidden = true;
    }
  }
  screen.classList.toggle('is-demo', ui.demo && currentView() === 'screen');

  const prize = currentPrize();
  const rolling = ui.rolling;
  const busy = ui.rolling || ui.stopping;

  $('#stageEyebrow').textContent = ui.stopping ? '即将揭晓' : (rolling ? '抽奖进行中' : (state.settings.rehearsal ? '彩排 · 年度盛典' : '年度盛典'));
  $('#stagePrizeName').textContent = prize ? prize.name : '未设置奖项';
  $('#stagePrizeSub').textContent = prize
    ? `本轮 ${Math.min(Number(prize.perDraw) || 1, Math.max(1, remainingOf(prize)))} 位 · 已抽 ${drawnCount(prize.id)}/${prizeTotal(prize)} · 剩余 ${remainingOf(prize)}${prize.desc ? ' · ' + prize.desc : ''}`
    : '请先到管理后台配置奖项';
  $('#stageHint').innerHTML = '按 <kbd>空格</kbd> 开始 / 停止 · <kbd>F</kbd> 全屏 · <kbd>R</kbd> 复位 · <kbd>Esc</kbd> 演示模式退出';

  const tabs = $('#prizeTabs');
  tabs.innerHTML = '';
  state.prizes.forEach(p => {
    const drawn = drawnCount(p.id);
    const remain = remainingOf(p);
    const btn = document.createElement('button');
    btn.className = 'prize-tab' + (p.id === prize?.id ? ' is-active' : '') + (remain <= 0 ? ' is-done' : '');
    btn.innerHTML = '<div class="pt-name"></div><div class="pt-meta"><span></span><span></span></div><div class="pt-bar"><i></i></div>';
    btn.querySelector('.pt-name').textContent = p.name + (p.isTemp ? ' · 临时' : '');
    const spans = btn.querySelectorAll('.pt-meta span');
    spans[0].textContent = `已抽 ${drawn}/${prizeTotal(p)}`;
    spans[1].textContent = remain > 0 ? `剩余 ${remain}` : '已抽完';
    btn.querySelector('.pt-bar i').style.width = Math.min(100, prizeTotal(p) ? (drawn / prizeTotal(p)) * 100 : 0) + '%';
    btn.addEventListener('click', () => {
      if (busy) return toast('抽奖进行中，请先停止');
      setCurrentPrize(p.id);
    });
    tabs.appendChild(btn);
  });

  const btnDraw = $('#btnDraw');
  btnDraw.classList.toggle('is-rolling', rolling);
  btnDraw.disabled = ui.stopping;
  $('#btnDrawText').textContent = rolling ? '停止抽奖' : (ui.stopping ? '揭晓中…' : '开始抽奖');

  $('#btnSound').classList.toggle('is-off', !state.settings.sound);
  $('#btnUndo').disabled = !getLastBatch();
  const moreRehearsal = $('#moreRehearsal');
  if (moreRehearsal) moreRehearsal.textContent = state.settings.rehearsal ? '退出彩排模式' : '进入彩排模式';

  buildSphere(false);
  updateBgmScene();
}

function renderReveal() {
  const overlay = $('#revealOverlay');
  if (!overlay) return;
  if (!ui.revealOpen) {
    overlay.hidden = true;
    return;
  }
  const grid = $('#revealGrid');
  const btnReplay = $('#btnReplay');
  const btnRedraw = $('#btnRedraw');
  const btnClose = $('#btnCloseReveal');
  const rehearsalTag = state.settings.rehearsal ? '（彩排）' : '';

  if (ui.revealMode === 'list') {
    const records = getRecords();
    overlay.hidden = false;
    $('#revealEyebrow').textContent = '中奖名单' + rehearsalTag;
    $('#revealPrize').textContent = `共 ${records.length} 条记录`;
    grid.innerHTML = '';
    if (!records.length) {
      grid.innerHTML = '<div class="winner-list-empty">还没有中奖记录</div>';
    } else {
      records.slice().reverse().forEach(r => {
        const row = document.createElement('div');
        row.className = 'winner-list-row';
        row.dataset.rid = r.id;
        row.innerHTML = `<span class="wl-prize"></span><span class="wl-name"></span><span class="wl-meta"></span>
          <span class="wl-status"><span class="status-tag ${r.status === 'claimed' ? 'st-claimed' : 'st-pending'}">${statusText(r.status)}</span></span>
          <span class="wl-ops">
            ${r.status === 'claimed' ? '' : '<button class="link-ok" data-act="claim">标记领取</button>'}
            <button class="link-danger" data-act="void">作废</button>
          </span>`;
        row.querySelector('.wl-prize').textContent = r.prizeName;
        row.querySelector('.wl-name').textContent = r.name;
        row.querySelector('.wl-meta').textContent = [r.empNo, r.dept].filter(Boolean).join(' · ') + ' · ' + fmtTime(r.time);
        grid.appendChild(row);
      });
    }
    if (btnReplay) btnReplay.hidden = true;
    if (btnRedraw) btnRedraw.hidden = true;
    if (btnClose) btnClose.textContent = '关闭';
    return;
  }

  const records = (ui.revealRecordIds || []).map(findRecord).filter(Boolean);
  if (!records.length) {
    ui.revealOpen = false;
    overlay.hidden = true;
    return;
  }
  overlay.hidden = false;
  const prize = ui.revealPrizeId ? getPrize(ui.revealPrizeId) : null;
  $('#revealEyebrow').textContent = '恭喜获奖' + rehearsalTag;
  $('#revealPrize').textContent = prize ? prize.name : '';
  grid.innerHTML = '';
  records.forEach((r, i) => {
    const card = document.createElement('div');
    card.className = 'winner-card';
    card.dataset.rid = r.id;
    card.style.animationDelay = (i * 0.06).toFixed(2) + 's';
    card.innerHTML = `
      <div class="wc-name"></div>
      <div class="wc-meta"></div>
      <div class="wc-status"><span class="status-tag ${r.status === 'claimed' ? 'st-claimed' : 'st-pending'}">${statusText(r.status)}</span></div>
      <div class="wc-actions">
        ${r.status === 'claimed' ? '' : '<button data-act="claim">标记领取</button>'}
        <button data-act="void" class="is-danger">未到场 / 作废</button>
      </div>`;
    card.querySelector('.wc-name').textContent = r.name;
    card.querySelector('.wc-meta').textContent = [r.empNo, r.dept].filter(Boolean).join(' · ');
    grid.appendChild(card);
  });
  if (btnReplay) btnReplay.hidden = false;
  if (btnRedraw) btnRedraw.hidden = false;
  if (btnClose) btnClose.textContent = '继续';
}

/* ------------------------- 控制台渲染 ------------------------- */
function renderControl() {
  const sel = $('#controlPrize');
  if (!sel) return;
  sel.innerHTML = '';
  state.prizes.forEach(p => {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = `${p.name}（剩余 ${remainingOf(p)}/${prizeTotal(p)}）${p.isTemp ? ' [临时]' : ''}`;
    sel.appendChild(o);
  });
  if (state.prizes.some(p => p.id === state.currentPrizeId)) sel.value = state.currentPrizeId;

  const prize = currentPrize();
  const pool = eligibleFor(prize);
  const remain = prize ? remainingOf(prize) : 0;
  const maxCount = Math.max(1, Math.min(remain, pool.length));
  const countInput = $('#controlCount');
  if (document.activeElement !== countInput) {
    countInput.value = Math.min(Math.max(1, Number(prize?.perDraw) || 1), maxCount);
  }
  countInput.max = maxCount;
  $('#controlEligible').textContent = prize
    ? `可参与人数 ${pool.length} · 该奖项剩余 ${remain} 个名额 · 本轮最多抽 ${maxCount} 人${prize.groups && prize.groups.length ? ' · 限定分组：' + prize.groups.join('、') : ''}`
    : '请先到管理后台配置奖项';

  const banner = $('#controlModeBanner');
  if (banner) {
    const parts = [];
    if (state.settings.rehearsal) parts.push('<strong>彩排模式</strong>：抽奖只写入彩排记录，不写入正式中奖记录');
    if (state.settings.controlledMode) parts.push('<strong>受控模式已开启</strong>：必中 / 禁止 / 权重生效，操作会记入日志');
    banner.hidden = !parts.length;
    banner.classList.toggle('is-controlled', !!state.settings.controlledMode && !state.settings.rehearsal);
    banner.innerHTML = parts.join('　·　');
  }

  const rolling = remote.rolling;
  const startBtn = $('#btnControlStart');
  startBtn.textContent = rolling ? '停止抽奖' : '开始抽奖';
  startBtn.classList.toggle('is-rolling', rolling);
  $('#controlStatus').textContent = '状态：' + (rolling ? '抽奖中…' : '空闲') + (state.settings.rehearsal ? ' · 彩排场' : ' · 正式场');

  // 本轮中奖
  const batchBox = $('#controlBatch');
  const batch = getLastBatch();
  const batchRecords = batch && Array.isArray(batch.recordIds) ? batch.recordIds.map(findRecord).filter(Boolean) : [];
  $('#controlBatchNote').textContent = batch && batch.prizeName ? `${batch.prizeName}${state.settings.rehearsal ? '（彩排）' : ''}` : '';
  batchBox.innerHTML = '';
  if (!batchRecords.length) {
    batchBox.innerHTML = '<div class="batch-empty">本轮还没有中奖记录</div>';
  } else {
    batchRecords.forEach(r => {
      const item = document.createElement('div');
      item.className = 'batch-item';
      item.dataset.rid = r.id;
      item.innerHTML = `
        <span class="bi-name"></span>
        <span class="bi-meta"></span>
        <span class="status-tag ${r.status === 'claimed' ? 'st-claimed' : 'st-pending'}">${statusText(r.status)}</span>
        <span class="bi-ops">
          ${r.status === 'claimed' ? '' : '<button class="link-ok" data-act="claim">领取</button>'}
          <button class="link-danger" data-act="void">作废</button>
        </span>`;
      item.querySelector('.bi-name').textContent = r.name;
      item.querySelector('.bi-meta').textContent = [r.empNo, r.dept].filter(Boolean).join(' · ');
      batchBox.appendChild(item);
    });
  }

  // 最近中奖
  const recent = $('#controlRecent');
  recent.innerHTML = '';
  const list = getRecords().slice(-8).reverse();
  if (!list.length) recent.innerHTML = '<li class="recent-empty" style="justify-content:center">还没有中奖记录</li>';
  list.forEach(r => {
    const li = document.createElement('li');
    li.innerHTML = '<span class="r-prize"></span><span class="r-name"></span><span class="r-meta"></span>';
    li.querySelector('.r-prize').textContent = r.prizeName;
    li.querySelector('.r-name').textContent = r.name;
    li.querySelector('.r-meta').textContent = [r.dept, fmtTime(r.time)].filter(Boolean).join(' · ');
    recent.appendChild(li);
  });

  // 进度
  const prog = $('#controlProgress');
  prog.innerHTML = '';
  state.prizes.forEach(p => {
    const drawn = drawnCount(p.id);
    const item = document.createElement('div');
    item.className = 'progress-item' + (p.id === state.currentPrizeId ? ' is-current' : '');
    item.innerHTML = '<div class="pi-head"><span class="pi-name"></span><span class="pi-num"></span></div><div class="pi-bar"><i></i></div>';
    item.querySelector('.pi-name').textContent = p.name + (p.isTemp ? ' · 临时' : '');
    item.querySelector('.pi-num').textContent = `已抽 ${drawn}/${prizeTotal(p)} · 剩余 ${remainingOf(p)}`;
    item.querySelector('.pi-bar i').style.width = Math.min(100, prizeTotal(p) ? (drawn / prizeTotal(p)) * 100 : 0) + '%';
    prog.appendChild(item);
  });

  const btnReh = $('#btnToggleRehearsal');
  if (btnReh) btnReh.textContent = state.settings.rehearsal ? '退出彩排' : '进入彩排';
  const btnResetReh = $('#btnResetRehearsal');
  if (btnResetReh) btnResetReh.disabled = !state.settings.rehearsal;
}

function refreshConn() {
  if (currentView() !== 'control') return;
  const bar = $('#connBar');
  if (!bar) return;
  const alive = screenAlive();
  bar.classList.toggle('is-online', alive);
  $('#connText').textContent = alive ? '大屏窗口已连接，可实时控制' : '未检测到大屏窗口，请点击右侧按钮打开大屏窗口';
  const ru = readRemoteUi();
  const rolling = alive && !!ru.rolling;
  if (rolling !== remote.rolling) {
    remote.rolling = rolling;
    renderControl();
  }
}

/* ------------------------- 管理后台渲染 ------------------------- */
let audioListLoaded = false;

function renderAdmin() {
  if (currentView() !== 'admin') return;
  renderPeople();
  renderPrizes();
  renderWinners();
  renderControlled();
  renderBackup();
  renderAudit();
  fillSettings();
  renderSettingsAudio();
  if (!audioListLoaded) {
    audioListLoaded = true;
    loadAudioList().then(() => { if (currentView() === 'admin') renderSettingsAudio(); });
  }
}

function renderPeople() {
  const tbody = $('#peopleTbody');
  if (!tbody) return;
  const q = ($('#peopleSearch')?.value || '').trim().toLowerCase();
  const list = state.participants.filter(p => !q || [p.name, p.empNo, p.dept, p.group].some(v => String(v || '').toLowerCase().includes(q)));
  const enabledCount = state.participants.filter(p => p.enabled !== false).length;
  $('#peopleCount').textContent = `${state.participants.length} 人`;
  $('#peopleEnabled').textContent = enabledCount;
  $('#peopleTotal').textContent = state.participants.length;
  tbody.innerHTML = '';
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="td-empty">暂无人员，请导入名单或载入示例名单</td></tr>';
    return;
  }
  list.forEach(p => {
    const idx = state.participants.indexOf(p) + 1;
    const tr = document.createElement('tr');
    tr.dataset.pid = p.id;
    tr.innerHTML = `<td></td><td></td><td></td><td></td>
      <td><input type="text" class="group-input" value=""></td>
      <td><span class="status-tag ${p.enabled === false ? 'st-void' : 'st-claimed'}">${p.enabled === false ? '停用' : '启用'}</span></td>
      <td><button class="link-plain" data-act="toggle">${p.enabled === false ? '启用' : '停用'}</button> <button class="link-danger" data-act="del">删除</button></td>`;
    const tds = tr.querySelectorAll('td');
    tds[0].textContent = idx;
    tds[1].textContent = p.name;
    tds[2].textContent = p.empNo || '—';
    tds[3].textContent = p.dept || '—';
    tr.querySelector('.group-input').value = p.group || '';
    tbody.appendChild(tr);
  });
}

function parseGroupList(text) {
  return String(text || '').split(/[,，]/).map(s => s.trim()).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i);
}
function parseQuotaList(text) {
  const out = {};
  String(text || '').split(/[,，]/).map(s => s.trim()).filter(Boolean).forEach(item => {
    const parts = item.split(/[:：]/).map(s => s.trim());
    if (parts.length < 2) return;
    const n = Math.max(0, Math.floor(Number(parts[1]) || 0));
    if (parts[0] && n > 0) out[parts[0]] = n;
  });
  return out;
}

function renderPrizes() {
  const box = $('#prizeList');
  if (!box) return;
  const ae = document.activeElement;
  if (ae && box.contains(ae) && /INPUT|TEXTAREA|SELECT/.test(ae.tagName)) return;
  box.innerHTML = '';
  if (!state.prizes.length) {
    box.innerHTML = '<p class="field-hint">暂无奖项，点击右上角「添加奖项」创建。</p>';
    return;
  }
  state.prizes.forEach((p, i) => {
    const row = document.createElement('div');
    row.className = 'prize-row';
    row.innerHTML = `
      <div class="prize-line">
        <div class="p-index">${i + 1}${p.isTemp ? '<span class="p-tag">临时</span>' : ''}</div>
        <input type="text" class="p-name" placeholder="奖项名称">
        <input type="number" class="p-total" min="1" step="1" title="总人数">
        <input type="number" class="p-per" min="1" step="1" title="单次抽取个数">
        <label class="p-check"><input type="checkbox" class="p-rep"> 可重复中奖</label>
        <div class="p-ops">
          <button class="mini-btn" data-op="up" title="上移">↑</button>
          <button class="mini-btn" data-op="down" title="下移">↓</button>
          <button class="mini-btn danger" data-op="del" title="删除">✕</button>
        </div>
      </div>
      <div class="prize-extra">
        <input type="text" class="p-desc" placeholder="奖品描述，如 蓝牙音箱">
        <input type="text" class="p-groups" placeholder="参与分组（留空 = 全员，多个用逗号分隔）">
        <input type="text" class="p-quotas" placeholder="分组名额，如 技术部:2,市场部:1（可选）">
      </div>`;
    const nameEl = row.querySelector('.p-name');
    const totalEl = row.querySelector('.p-total');
    const perEl = row.querySelector('.p-per');
    const repEl = row.querySelector('.p-rep');
    const descEl = row.querySelector('.p-desc');
    const groupsEl = row.querySelector('.p-groups');
    const quotasEl = row.querySelector('.p-quotas');
    nameEl.value = p.name;
    totalEl.value = p.total;
    perEl.value = p.perDraw;
    repEl.checked = !!p.repeatable;
    descEl.value = p.desc || '';
    groupsEl.value = (p.groups || []).join('，');
    quotasEl.value = Object.entries(p.quotas || {}).map(([g, n]) => `${g}:${n}`).join('，');

    const commit = () => {
      p.name = nameEl.value.trim() || '未命名奖项';
      p.total = Math.max(1, Math.floor(Number(totalEl.value) || 1));
      p.perDraw = Math.max(1, Math.floor(Number(perEl.value) || 1));
      p.repeatable = repEl.checked;
      p.desc = descEl.value.trim();
      p.groups = parseGroupList(groupsEl.value);
      p.quotas = parseQuotaList(quotasEl.value);
      audit('修改奖项', `${p.name} · 人数 ${prizeTotal(p)} · 单次 ${p.perDraw}${p.isTemp ? ' · 临时' : ''}`);
      saveState();
      refreshDerived();
      syncUi();
    };
    [nameEl, totalEl, perEl, repEl, descEl, groupsEl, quotasEl].forEach(el => el.addEventListener('change', commit));

    row.querySelector('[data-op="up"]').addEventListener('click', () => movePrize(i, -1));
    row.querySelector('[data-op="down"]').addEventListener('click', () => movePrize(i, 1));
    row.querySelector('[data-op="del"]').addEventListener('click', () => deletePrize(i));
    box.appendChild(row);
  });
}

function movePrize(i, dir) {
  const j = i + dir;
  if (j < 0 || j >= state.prizes.length) return;
  [state.prizes[i], state.prizes[j]] = [state.prizes[j], state.prizes[i]];
  audit('调整奖项顺序', `${state.prizes[j].name} → 第 ${j + 1} 位`);
  saveState();
  renderAll();
}

function deletePrize(i) {
  const p = state.prizes[i];
  if (!p) return;
  if (state.records.some(r => r.prizeId === p.id) && !confirm(`「${p.name}」已有中奖记录，删除奖项不会删除中奖记录，确定删除？`)) return;
  state.prizes.splice(i, 1);
  if (state.currentPrizeId === p.id) state.currentPrizeId = state.prizes[0]?.id || null;
  audit('删除奖项', p.name);
  saveState();
  renderAll();
  syncUi();
}

function refreshDerived() {
  renderScreen();
  renderReveal();
  renderControl();
  renderWinners();
  renderControlled();
}

function renderWinners() {
  const tbody = $('#winnersTbody');
  if (!tbody) return;
  $('#winnersCount').textContent = `${state.records.length} 条`;
  tbody.innerHTML = '';
  if (!state.records.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="td-empty">还没有中奖记录</td></tr>';
    return;
  }
  state.records.slice().reverse().forEach(r => {
    const tr = document.createElement('tr');
    tr.dataset.rid = r.id;
    tr.innerHTML = `<td></td><td></td><td></td><td></td><td></td>
      <td><span class="status-tag ${r.status === 'claimed' ? 'st-claimed' : 'st-pending'}">${statusText(r.status)}</span></td>
      <td>${r.status === 'claimed' ? '' : '<button class="link-ok" data-act="claim">标记领取</button> '}<button class="link-danger" data-act="void">作废</button></td>`;
    const tds = tr.querySelectorAll('td');
    tds[0].textContent = fmtTime(r.time);
    tds[1].textContent = r.prizeName;
    tds[2].textContent = r.name;
    tds[3].textContent = r.empNo || '—';
    tds[4].textContent = r.dept || '—';
    tbody.appendChild(tr);
  });
}

function renderControlled() {
  const tbody = $('#controlledTbody');
  if (!tbody) return;
  const toggle = $('#controlledToggle');
  if (toggle) toggle.checked = !!state.settings.controlledMode;
  const q = ($('#controlledSearch')?.value || '').trim().toLowerCase();
  const list = state.participants.filter(p => !q || [p.name, p.empNo, p.dept].some(v => String(v || '').toLowerCase().includes(q)));
  tbody.innerHTML = '';
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="td-empty">暂无人员</td></tr>';
    return;
  }
  list.forEach(p => {
    const tr = document.createElement('tr');
    tr.dataset.pid = p.id;
    tr.className = 'controlled-row';
    tr.innerHTML = `<td></td><td></td><td></td>
      <td><select class="c-fixed"></select></td>
      <td><label class="p-check"><input type="checkbox" class="c-banned"> 禁止</label></td>
      <td><input type="number" class="c-weight" min="1" max="10" step="1"></td>`;
    const tds = tr.querySelectorAll('td');
    tds[0].textContent = p.name;
    tds[1].textContent = p.empNo || '—';
    tds[2].textContent = p.dept || '—';
    const sel = tr.querySelector('.c-fixed');
    const opt0 = document.createElement('option');
    opt0.value = '';
    opt0.textContent = '不设置';
    sel.appendChild(opt0);
    state.prizes.forEach(pr => {
      const o = document.createElement('option');
      o.value = pr.id;
      o.textContent = pr.name + (pr.isTemp ? '（临时）' : '');
      sel.appendChild(o);
    });
    sel.value = state.prizes.some(pr => pr.id === p.fixedPrizeId) ? p.fixedPrizeId : '';
    const banned = tr.querySelector('.c-banned');
    banned.checked = !!p.banned;
    const weight = tr.querySelector('.c-weight');
    weight.value = p.weight || 1;

    sel.addEventListener('change', e => {
      p.fixedPrizeId = e.target.value;
      const target = e.target.value ? getPrize(e.target.value) : null;
      audit('受控设置', `${p.name} · 必中：${target ? target.name : '无'}`);
      saveState();
    });
    banned.addEventListener('change', e => {
      p.banned = e.target.checked;
      audit('受控设置', `${p.name} · ${p.banned ? '禁止中奖' : '取消禁止中奖'}`);
      saveState();
    });
    weight.addEventListener('change', e => {
      p.weight = clampNum(e.target.value, 1, 10, 1);
      e.target.value = p.weight;
      audit('受控设置', `${p.name} · 权重 ${p.weight}`);
      saveState();
    });
    tbody.appendChild(tr);
  });
}

function renderBackup() {
  const tbody = $('#snapshotTbody');
  if (!tbody) return;
  const list = readSnapshots();
  tbody.innerHTML = '';
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="td-empty">还没有快照，点击右上角「立即创建快照」</td></tr>';
    return;
  }
  list.forEach(s => {
    const tr = document.createElement('tr');
    tr.dataset.sid = s.id;
    tr.innerHTML = '<td></td><td></td><td></td><td><button class="link-plain" data-act="restore">恢复</button> <button class="link-danger" data-act="del-snap">删除</button></td>';
    const tds = tr.querySelectorAll('td');
    tds[0].textContent = fmtTime(s.time);
    tds[1].textContent = s.label || '快照';
    tds[2].textContent = `正式 ${s.records || 0} 条${s.rehearsalRecords ? ` / 彩排 ${s.rehearsalRecords} 条` : ''}`;
    tbody.appendChild(tr);
  });
}

function renderAudit() {
  const tbody = $('#auditTbody');
  if (!tbody) return;
  const logs = state.auditLog || [];
  $('#auditCount').textContent = `${logs.length} 条`;
  tbody.innerHTML = '';
  if (!logs.length) {
    tbody.innerHTML = '<tr><td colspan="3" class="td-empty">还没有操作日志</td></tr>';
    return;
  }
  logs.slice(0, 200).forEach(l => {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td></td><td></td>';
    const tds = tr.querySelectorAll('td');
    tds[0].textContent = fmtTime(l.time);
    tds[1].textContent = l.action;
    tds[2].textContent = l.detail || '';
    tbody.appendChild(tr);
  });
}

function renderSettingsAudio() {
  const ae = document.activeElement;
  if (ae && (ae.classList.contains('bgm-select') || ae.id === 'setBgmVolume' || ae.id === 'setSfxVolume')) return;
  SCENE_KEYS.forEach(scene => {
    const sel = $('#bgmSelect-' + scene);
    if (!sel) return;
    const opts = [
      { v: 'off', t: '关闭' },
      { v: 'synth', t: '内置合成配乐' },
    ].concat((audioList || []).map(a => ({ v: 'idb:' + a.key, t: a.name || ('音频 ' + a.key) })));
    sel.innerHTML = '';
    opts.forEach(o => {
      const op = document.createElement('option');
      op.value = o.v;
      op.textContent = o.t;
      sel.appendChild(op);
    });
    const cur = (state.settings.bgm && state.settings.bgm[scene]) || 'off';
    sel.value = opts.some(o => o.v === cur) ? cur : 'off';
  });
  const bv = $('#setBgmVolume');
  const sv = $('#setSfxVolume');
  if (bv) { bv.value = state.settings.bgmVolume; $('#bgmVolumeVal').textContent = state.settings.bgmVolume; }
  if (sv) { sv.value = state.settings.sfxVolume; $('#sfxVolumeVal').textContent = state.settings.sfxVolume; }
}

function fillSettings() {
  const titleEl = $('#setTitle');
  if (!titleEl) return;
  const ae = document.activeElement;
  if (ae === titleEl || ae === $('#setSubtitle') || ae === $('#setTheme')) return;
  titleEl.value = state.settings.title || '';
  $('#setSubtitle').value = state.settings.subtitle || '';
  $('#setTheme').value = state.settings.theme || 'gold';
}

/* ------------------------- 弹窗 ------------------------- */
function openModal(title, bodyNode, footNode) {
  $('#modalTitle').textContent = title;
  const body = $('#modalBody');
  body.innerHTML = '';
  if (bodyNode) body.appendChild(bodyNode);
  const foot = $('#modalFoot');
  foot.innerHTML = '';
  if (footNode) foot.appendChild(footNode);
  $('#modalMask').hidden = false;
}
function closeModal() {
  $('#modalMask').hidden = true;
}

/* ------------------------- 名单导入（Excel / CSV / 粘贴 + 预检） ------------------------- */
function parsePeopleRows(rows) {
  const out = [];
  const errors = [];
  const seen = new Set();
  let skipped = 0;
  (rows || []).forEach((cells, idx) => {
    const arr = (cells || []).map(c => String(c == null ? '' : c).trim());
    if (!arr.some(Boolean)) { skipped++; return; }
    const first = arr[0].replace(/^\uFEFF/, '');
    if (idx === 0 && /^(姓名|name|员工姓名)$/i.test(first)) return;
    let name = first;
    let empNo = '';
    let dept = '';
    let group = '';
    if (arr.length >= 4) { empNo = arr[1]; dept = arr[2]; group = arr[3]; }
    else if (arr.length === 3) { empNo = arr[1]; dept = arr[2]; }
    else if (arr.length === 2) { dept = arr[1]; }
    if (!name) { errors.push(`第 ${idx + 1} 行：姓名为空`); return; }
    if (!group) group = dept;
    const key = (empNo || name) + '|' + name;
    if (seen.has(key)) {
      errors.push(`第 ${idx + 1} 行：与前面重复（${name}${empNo ? ' / ' + empNo : ''}）`);
      return;
    }
    seen.add(key);
    out.push({ id: uid('p'), name, empNo, dept, group, enabled: true, fixedPrizeId: '', banned: false, weight: 1 });
  });
  return { list: out, errors, skipped };
}

function parsePeopleText(text) {
  const lines = String(text || '').split(/\r?\n/);
  return parsePeopleRows(lines.map(line => line.split(/[,\t，]/)));
}

async function parsePeopleFile(file) {
  const name = (file.name || '').toLowerCase();
  if (/\.(xlsx|xls)$/.test(name)) {
    if (!window.XLSX) throw new Error('Excel 解析库未加载，请改用 CSV');
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });
    return parsePeopleRows(rows);
  }
  const buf = await file.arrayBuffer();
  let text = new TextDecoder('utf-8').decode(buf);
  if (text.indexOf('\uFFFD') >= 0) {
    try { text = new TextDecoder('gbk').decode(buf); } catch (e) {}
  }
  if (/\.csv$/i.test(name) && window.XLSX) {
    try {
      const wb = XLSX.read(text, { type: 'string' });
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
      return parsePeopleRows(rows);
    } catch (e) {}
  }
  return parsePeopleText(text);
}

function openImportPrecheck(parsed, sourceLabel, replaceDefault) {
  const existing = state.participants;
  const existingEmp = new Set(existing.filter(p => p.empNo).map(p => p.empNo));
  const existingKeys = new Set(existing.map(p => (p.empNo || p.name) + '|' + p.name));
  const conflicts = parsed.list.filter(p => (p.empNo && existingEmp.has(p.empNo)) || existingKeys.has((p.empNo || p.name) + '|' + p.name));

  const body = document.createElement('div');
  body.innerHTML = `
    <div class="precheck-stats">
      <span class="precheck-stat">来源：<b>${escapeHtml(sourceLabel)}</b></span>
      <span class="precheck-stat">有效：<b>${parsed.list.length}</b> 人</span>
      <span class="precheck-stat ${parsed.errors.length ? 'is-err' : ''}">异常：<b>${parsed.errors.length}</b> 行</span>
      <span class="precheck-stat ${conflicts.length ? 'is-warn' : ''}">与现有名单冲突：<b>${conflicts.length}</b> 人</span>
      <span class="precheck-stat">空行跳过：<b>${parsed.skipped}</b></span>
    </div>
    <div class="table-wrap" style="max-height:240px">
      <table class="precheck-table">
        <thead><tr><th>#</th><th>姓名</th><th>工号</th><th>部门</th><th>分组</th></tr></thead>
        <tbody>${parsed.list.slice(0, 12).map((p, i) => `<tr><td>${i + 1}</td><td>${escapeHtml(p.name)}</td><td>${escapeHtml(p.empNo || '—')}</td><td>${escapeHtml(p.dept || '—')}</td><td>${escapeHtml(p.group || '—')}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">没有有效人员</td></tr>'}</tbody>
      </table>
    </div>
    ${parsed.list.length > 12 ? `<p class="muted">仅预览前 12 行，共 ${parsed.list.length} 人。</p>` : ''}
    ${parsed.errors.length ? `<details><summary class="err-text">查看 ${parsed.errors.length} 条异常</summary><ul>${parsed.errors.slice(0, 30).map(e => `<li class="err-text">${escapeHtml(e)}</li>`).join('')}</ul></details>` : ''}
    <div class="radio-row">
      <label><input type="radio" name="importMode" value="replace" ${replaceDefault ? 'checked' : ''}> 替换当前名单</label>
      <label><input type="radio" name="importMode" value="append" ${replaceDefault ? '' : 'checked'}> 追加导入</label>
      <label><input type="radio" name="importMode" value="skip"> 仅追加不冲突人员</label>
      <label><input type="radio" name="importMode" value="overwrite"> 追加并覆盖冲突工号</label>
    </div>`;

  const foot = document.createElement('div');
  foot.style.display = 'flex';
  foot.style.gap = '10px';
  const cancel = document.createElement('button');
  cancel.className = 'btn';
  cancel.textContent = '取消';
  const ok = document.createElement('button');
  ok.className = 'btn-primary btn-sm';
  ok.textContent = '确认导入';
  ok.disabled = !parsed.list.length;
  foot.append(cancel, ok);
  openModal('导入预检', body, foot);

  cancel.addEventListener('click', closeModal);
  ok.addEventListener('click', () => {
    const checked = body.querySelector('input[name="importMode"]:checked');
    const mode = checked ? checked.value : 'append';
    applyPeopleImport(parsed.list, mode);
    closeModal();
  });
}

function applyPeopleImport(list, mode) {
  const existing = state.participants;
  const keyOf = p => (p.empNo || p.name) + '|' + p.name;
  const existingKeys = new Set(existing.map(keyOf));
  const existingEmp = new Set(existing.filter(p => p.empNo).map(p => p.empNo));
  const clone = p => Object.assign({}, p);

  if (mode === 'replace') {
    state.participants = list.map(clone);
  } else if (mode === 'append') {
    state.participants = existing.concat(list.map(clone));
  } else if (mode === 'skip') {
    const add = list.filter(p => !existingKeys.has(keyOf(p)) && !(p.empNo && existingEmp.has(p.empNo)));
    state.participants = existing.concat(add.map(clone));
  } else if (mode === 'overwrite') {
    const next = existing.slice();
    list.forEach(p => {
      const idx = p.empNo ? next.findIndex(x => x.empNo === p.empNo) : next.findIndex(x => keyOf(x) === keyOf(p));
      if (idx >= 0) {
        next[idx] = Object.assign({}, next[idx], {
          name: p.name,
          empNo: p.empNo || next[idx].empNo,
          dept: p.dept || next[idx].dept,
          group: p.group || next[idx].group,
        });
      } else {
        next.push(clone(p));
      }
    });
    state.participants = next;
  }
  const modeNames = { replace: '替换', append: '追加', skip: '跳过冲突', overwrite: '覆盖冲突' };
  audit('导入名单', `${list.length} 人 · ${modeNames[mode] || mode}`);
  saveState();
  takeSnapshot('导入名单');
  renderAll();
  toast(`名单导入完成，当前共 ${state.participants.length} 人`);
}

function importPeople(replace) {
  const parsed = parsePeopleText($('#peopleInput')?.value || '');
  if (!parsed.list.length && !parsed.errors.length) return toast('没有解析到有效人员，请检查格式');
  openImportPrecheck(parsed, '粘贴内容', replace);
}

function downloadTemplate() {
  const rows = [
    ['姓名', '工号', '部门', '分组'],
    ['张三', 'EMP001', '技术部', '技术部'],
    ['李四', 'EMP002', '市场部', '市场部'],
    ['王五', 'EMP003', '产品部', '产品部'],
  ];
  if (window.XLSX) {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 12 }, { wch: 14 }, { wch: 14 }, { wch: 14 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '名单');
    if (isDesktop) {
      const b64 = XLSX.write(wb, { bookType: 'xlsx', type: 'base64' });
      saveViaDesktop('抽奖名单模板.xlsx', [{ name: 'Excel 工作簿', extensions: ['xlsx'] }], b64, 'base64');
      return;
    }
    XLSX.writeFile(wb, '抽奖名单模板.xlsx');
  } else {
    const csv = '\uFEFF' + rows.map(r => r.join(',')).join('\r\n');
    if (isDesktop) {
      saveViaDesktop('抽奖名单模板.csv', [{ name: 'CSV 文件', extensions: ['csv'] }], csv, 'utf8');
      return;
    }
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), '抽奖名单模板.csv');
  }
  toast('模板已下载');
}

/* ------------------------- 导出 / 打印 ------------------------- */
function exportCsv() {
  if (!state.records.length) return toast('暂无中奖记录');
  const header = ['时间', '奖项', '姓名', '工号', '部门', '状态'];
  const rows = state.records.map(r => [fmtTime(r.time), r.prizeName, r.name, r.empNo, r.dept, statusText(r.status)]);
  const csv = '\uFEFF' + [header].concat(rows)
    .map(row => row.map(v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`).join(','))
    .join('\r\n');
  if (isDesktop) {
    saveViaDesktop(`中奖记录_${state.settings.title || '年会'}.csv`, [{ name: 'CSV 文件', extensions: ['csv'] }], csv, 'utf8');
    return;
  }
  downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `中奖记录_${state.settings.title || '年会'}.csv`);
  toast('已导出 CSV');
}

function exportXlsx() {
  if (!state.records.length) return toast('暂无中奖记录');
  if (!window.XLSX) return exportCsv();
  const rows = [['时间', '奖项', '姓名', '工号', '部门', '状态']].concat(
    state.records.map(r => [fmtTime(r.time), r.prizeName, r.name, r.empNo, r.dept, statusText(r.status)])
  );
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [{ wch: 18 }, { wch: 14 }, { wch: 12 }, { wch: 14 }, { wch: 14 }, { wch: 10 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '中奖记录');
  if (isDesktop) {
    const b64 = XLSX.write(wb, { bookType: 'xlsx', type: 'base64' });
    saveViaDesktop(`中奖记录_${state.settings.title || '年会'}.xlsx`, [{ name: 'Excel 工作簿', extensions: ['xlsx'] }], b64, 'base64');
    return;
  }
  XLSX.writeFile(wb, `中奖记录_${state.settings.title || '年会'}.xlsx`);
  toast('已导出 Excel');
}

function printWinners() {
  if (!state.records.length) return toast('暂无中奖记录');
  const rows = state.records.map(r => `<tr><td>${fmtTime(r.time)}</td><td>${escapeHtml(r.prizeName)}</td><td>${escapeHtml(r.name)}</td><td>${escapeHtml(r.empNo || '')}</td><td>${escapeHtml(r.dept || '')}</td><td>${statusText(r.status)}</td></tr>`).join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>中奖名单</title><style>body{font-family:"Microsoft YaHei",sans-serif;padding:24px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #999;padding:6px 10px;font-size:13px;text-align:left}th{background:#eee}h1{font-size:20px}</style></head><body><h1>${escapeHtml(state.settings.title || '年会')} · 中奖名单</h1><table><thead><tr><th>时间</th><th>奖项</th><th>姓名</th><th>工号</th><th>部门</th><th>状态</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
  if (isDesktop) {
    try { desktop.printHtml(html); } catch (e) {}
    return;
  }
  const w = window.open('', '_blank');
  if (!w) return toast('请允许弹出窗口以打印');
  w.document.write(html);
  w.document.close();
  w.focus();
  setTimeout(() => { try { w.print(); } catch (e) {} }, 300);
}

/* ------------------------- 音频上传 ------------------------- */
async function handleAudioUpload(file, scene) {
  if (!file) return;
  if (!/^audio\//.test(file.type || '') && !/\.(mp3|wav|ogg|m4a|aac)$/i.test(file.name || '')) return toast('请选择音频文件');
  if (file.size > 4 * 1024 * 1024) return toast('音频过大（建议小于 3MB）');
  try {
    const dataUrl = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = rej;
      r.readAsDataURL(file);
    });
    const key = 'a_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    await audioPut(key, { name: file.name, type: file.type, dataUrl });
    await loadAudioList();
    state.settings.bgm[scene] = 'idb:' + key;
    audit('上传背景音乐', `${file.name} · ${scene}`);
    saveState();
    renderSettingsAudio();
    toast('音频已保存并应用到当前场景');
  } catch (e) {
    toast('音频保存失败');
  }
}

/* ------------------------- 路由 / 通用操作 ------------------------- */
function switchAdminTab(tab) {
  $$('.admin-tab').forEach(b => b.classList.toggle('is-active', b.dataset.tab === tab));
  $$('.admin-panel').forEach(sec => { sec.hidden = sec.id !== 'tab-' + tab; });
  if (tab === 'people') renderPeople();
  if (tab === 'prizes') renderPrizes();
  if (tab === 'winners') renderWinners();
  if (tab === 'controlled') renderControlled();
  if (tab === 'backup') renderBackup();
  if (tab === 'audit') renderAudit();
  if (tab === 'settings') {
    fillSettings();
    loadAudioList().then(() => { if (currentView() === 'admin') renderSettingsAudio(); });
    renderSettingsAudio();
  }
}

function cycleTheme() {
  const i = THEMES.indexOf(state.settings.theme || 'gold');
  state.settings.theme = THEMES[(i + 1) % THEMES.length];
  saveState();
  renderAll();
  toast('舞台主题：' + THEME_NAMES[state.settings.theme]);
}

function toggleSound() {
  state.settings.sound = !state.settings.sound;
  saveState();
  stopBgm();
  renderScreen();
  toast(state.settings.sound ? '音效与音乐已开启' : '音效与音乐已关闭');
}

function toggleFullscreen() {
  if (isDesktop) {
    try { desktop.toggleFullscreen(); } catch (e) {}
    return;
  }
  if (!document.fullscreenElement) {
    const p = document.documentElement.requestFullscreen && document.documentElement.requestFullscreen();
    if (p && p.catch) p.catch(() => toast('当前环境不支持全屏'));
  } else if (document.exitFullscreen) {
    document.exitFullscreen();
  }
}

function toggleDraw() {
  if (ui.stopping) return;
  if (ui.revealOpen) { closeReveal(); return; }
  if (ui.rolling) stopDraw(false); else startDraw();
}

function renderAll() {
  renderScreen();
  renderReveal();
  renderControl();
  renderAdmin();
}

function applyRoute() {
  const v = currentView();
  state = loadState();
  if (v !== 'screen') {
    if (ui.rolling || ui.stopping) {
      ui.rolling = false;
      ui.stopping = false;
      screenState.stopping = false;
      stopFlash();
      stopRollSfx();
    }
    ui.demo = false;
    stopBgm();
  }
  $('#view-screen').hidden = v !== 'screen';
  $('#view-control').hidden = v !== 'control';
  $('#view-admin').hidden = v !== 'admin';
  if (v === 'screen') {
    document.title = '大屏 · ' + (state.settings.title || '年会抽奖');
    pingAlive();
    ui.revealOpen = false;
    ui.revealMode = 'reveal';
    ui.revealRecordIds = [];
    renderScreen();
    renderReveal();
    requestAnimationFrame(() => buildSphere(true));
  } else if (v === 'control') {
    document.title = '控制台 · 年会抽奖';
    renderControl();
    refreshConn();
  } else {
    document.title = '管理后台 · 年会抽奖';
    renderAdmin();
  }
}

/* 外部（其它窗口 / 其它标签页）改了数据后的统一处理 */
function handleExternalStateChange(json) {
  if (json) {
    try {
      state = normalizeState(JSON.parse(json));
      try { localStorage.setItem(STORAGE_KEY, json); } catch (e) {}
    } catch (e) {
      state = loadState();
    }
  } else {
    state = loadState();
  }
  if (currentView() === 'screen') {
    stopBgm();
    if (ui.revealOpen && ui.revealMode === 'reveal') {
      ui.revealRecordIds = (ui.revealRecordIds || []).filter(id => getRecords().some(r => r.id === id));
      if (!ui.revealRecordIds.length) ui.revealOpen = false;
    }
  }
  renderAll();
}

/* ------------------------- 事件绑定 ------------------------- */
function bindEvents() {
  // 大屏
  $('#btnDraw').addEventListener('click', () => {
    if (ui.rolling) stopDraw(false);
    else if (!ui.stopping) startDraw();
  });
  $('#btnShowWinners').addEventListener('click', openWinnersModal);
  $('#btnUndo').addEventListener('click', undoLast);
  $('#btnReplay').addEventListener('click', replayReveal);
  $('#btnRedraw').addEventListener('click', () => redrawOne());
  $('#btnCloseReveal').addEventListener('click', closeReveal);
  $('#btnTheme').addEventListener('click', cycleTheme);
  $('#btnSound').addEventListener('click', toggleSound);
  $('#btnFullscreen').addEventListener('click', toggleFullscreen);
  $('#revealOverlay').addEventListener('click', e => {
    if (e.target === e.currentTarget) closeReveal();
  });
  $('#revealGrid').addEventListener('click', e => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const host = btn.closest('[data-rid]');
    if (!host) return;
    if (btn.dataset.act === 'claim') claimRecord(host.dataset.rid);
    else if (btn.dataset.act === 'void') voidRecord(host.dataset.rid);
  });
  $('#btnMore').addEventListener('click', e => {
    e.stopPropagation();
    const menu = $('#moreMenu');
    if (menu) menu.hidden = !menu.hidden;
  });
  $('#moreMenu').addEventListener('click', e => {
    const btn = e.target.closest('button[data-more]');
    if (!btn) return;
    const act = btn.dataset.more;
    $('#moreMenu').hidden = true;
    if (act === 'temp') {
      const name = prompt('临时奖项名称', '临时奖');
      if (name === null) return;
      const count = Number(prompt('名额数量', '3'));
      if (!count || count < 1) return toast('请输入有效名额');
      addTempPrize(name, count);
    } else if (act === 'rehearsal') {
      toggleRehearsal();
    } else if (act === 'demo') {
      toggleDemo(true);
    } else if (act === 'reset') {
      resetProgress();
    }
  });
  document.addEventListener('click', e => {
    const menu = $('#moreMenu');
    if (!menu || menu.hidden) return;
    if (e.target.closest('#moreMenu') || e.target.closest('#btnMore')) return;
    menu.hidden = true;
  });

  // 控制台
  $('#controlPrize').addEventListener('change', e => {
    setCurrentPrize(e.target.value);
    const prize = currentPrize();
    if (prize) $('#controlCount').value = Math.max(1, Math.min(Number(prize.perDraw) || 1, Math.max(1, remainingOf(prize))));
  });
  $('#btnControlStart').addEventListener('click', () => {
    if (!screenAlive()) return toast('请先打开大屏窗口');
    if (remote.rolling) {
      sendCommand({ action: 'stop' });
    } else {
      const count = Math.max(1, Math.floor(Number($('#controlCount').value) || 1));
      sendCommand({ action: 'start', count, prizeId: state.currentPrizeId });
    }
  });
  $('#btnControlSkip').addEventListener('click', () => {
    if (!screenAlive()) return toast('请先打开大屏窗口');
    sendCommand({ action: 'skip' });
  });
  $('#btnControlReplay').addEventListener('click', () => {
    if (!screenAlive()) return toast('请先打开大屏窗口');
    sendCommand({ action: 'replay' });
  });
  $('#btnControlRedraw').addEventListener('click', () => {
    if (!screenAlive()) return toast('请先打开大屏窗口');
    sendCommand({ action: 'redraw', prizeId: state.currentPrizeId });
  });
  $('#btnControlUndo').addEventListener('click', undoLast);
  $('#btnControlReset').addEventListener('click', resetProgress);
  $('#btnOpenScreen').addEventListener('click', () => {
    const url = location.href.split('#')[0] + '#/';
    window.open(url, 'lotteryScreen');
  });
  $('#btnAddTemp').addEventListener('click', () => {
    const name = ($('#tempName').value || '').trim();
    const count = Number($('#tempCount').value);
    if (!count || count < 1) return toast('请输入有效名额');
    addTempPrize(name || '临时奖', count);
    $('#tempName').value = '';
  });
  $('#btnToggleRehearsal').addEventListener('click', () => toggleRehearsal());
  $('#btnResetRehearsal').addEventListener('click', resetRehearsal);
  $('#btnToggleDemo').addEventListener('click', () => {
    if (!screenAlive()) return toast('请先打开大屏窗口');
    sendCommand({ action: 'demo' });
  });
  $('#controlBatch').addEventListener('click', e => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const host = btn.closest('[data-rid]');
    if (!host) return;
    if (btn.dataset.act === 'claim') claimRecord(host.dataset.rid);
    else if (btn.dataset.act === 'void') voidRecord(host.dataset.rid);
  });

  // 管理后台：人员
  $('#adminNav').addEventListener('click', e => {
    const btn = e.target.closest('.admin-tab');
    if (btn) switchAdminTab(btn.dataset.tab);
  });
  $('#btnLoadSample').addEventListener('click', () => {
    if (!confirm('载入 80 人示例名单将替换当前名单，确定继续？')) return;
    state.participants = makeSampleParticipants(80);
    audit('载入示例名单', '80 人');
    saveState();
    takeSnapshot('载入示例名单');
    renderAll();
    toast('已载入示例名单');
  });
  $('#peopleFile').addEventListener('change', async e => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = await parsePeopleFile(file);
      if (!parsed.list.length) toast('没有解析到有效人员' + (parsed.errors.length ? `，${parsed.errors.length} 行异常` : ''));
      openImportPrecheck(parsed, file.name, false);
    } catch (err) {
      toast('解析失败：' + (err && err.message ? err.message : '未知错误'));
    }
  });
  $('#btnDownloadTemplate').addEventListener('click', downloadTemplate);
  $('#btnImportReplace').addEventListener('click', () => importPeople(true));
  $('#btnAppendPeople').addEventListener('click', () => importPeople(false));
  $('#btnClearPeople').addEventListener('click', () => {
    if (!state.participants.length) return;
    if (!confirm('确定清空全部人员名单吗？中奖记录会保留。')) return;
    state.participants = [];
    audit('清空名单', '');
    saveState();
    renderAll();
    toast('名单已清空');
  });
  $('#peopleSearch').addEventListener('input', renderPeople);
  $('#peopleTbody').addEventListener('click', e => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const tr = btn.closest('tr');
    const p = state.participants.find(x => x.id === tr.dataset.pid);
    if (!p) return;
    if (btn.dataset.act === 'toggle') {
      p.enabled = p.enabled === false;
      audit('人员状态', `${p.name} · ${p.enabled ? '启用' : '停用'}`);
      saveState();
      renderAll();
    } else if (btn.dataset.act === 'del') {
      if (!confirm(`删除人员「${p.name}」？（已产生的中奖记录会保留）`)) return;
      state.participants = state.participants.filter(x => x.id !== p.id);
      audit('删除人员', p.name);
      saveState();
      renderAll();
    }
  });
  $('#peopleTbody').addEventListener('change', e => {
    const input = e.target.closest('.group-input');
    if (!input) return;
    const tr = input.closest('tr');
    const p = state.participants.find(x => x.id === tr.dataset.pid);
    if (!p) return;
    p.group = input.value.trim();
    audit('修改分组', `${p.name} → ${p.group || '（空）'}`);
    saveState();
    renderScreen();
    renderReveal();
    renderControl();
    renderControlled();
  });

  // 管理后台：奖项
  $('#btnAddPrize').addEventListener('click', () => {
    state.prizes.push({ id: uid('pr'), name: '新奖项', total: 5, perDraw: 1, repeatable: false, desc: '', groups: [], quotas: {}, isTemp: false });
    audit('添加奖项', '新奖项');
    saveState();
    renderAll();
    toast('已添加奖项');
  });
  $('#btnAddTempPrize').addEventListener('click', () => {
    const name = prompt('临时奖项名称', '临时奖');
    if (name === null) return;
    const n = Number(prompt('名额数量', '3'));
    if (!n || n < 1) return toast('请输入有效名额');
    addTempPrize(name, n);
  });
  $('#btnResetPrizes').addEventListener('click', () => {
    if (!confirm('恢复默认奖项配置？已有中奖记录会保留。')) return;
    state.prizes = defaultPrizes();
    if (!state.prizes.some(p => p.id === state.currentPrizeId)) state.currentPrizeId = 'pr_4';
    audit('恢复默认奖项', '');
    saveState();
    renderAll();
    toast('已恢复默认奖项');
  });

  // 管理后台：中奖记录
  $('#btnExportCsv').addEventListener('click', exportCsv);
  $('#btnExportXlsx').addEventListener('click', exportXlsx);
  $('#btnPrintWinners').addEventListener('click', printWinners);
  $('#btnClearWinners').addEventListener('click', () => {
    if (!state.records.length) return;
    if (!confirm('确定清空全部正式中奖记录吗？')) return;
    state.records = [];
    state.lastBatch = null;
    audit('清空中奖记录', '');
    saveState();
    takeSnapshot('清空中奖记录');
    renderAll();
    toast('中奖记录已清空');
  });
  $('#winnersTbody').addEventListener('click', e => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const rid = btn.closest('tr').dataset.rid;
    if (btn.dataset.act === 'claim') claimRecord(rid);
    else if (btn.dataset.act === 'void') voidRecord(rid);
  });

  // 管理后台：受控模式
  $('#controlledToggle').addEventListener('change', e => {
    state.settings.controlledMode = e.target.checked;
    audit('受控模式', e.target.checked ? '开启' : '关闭');
    saveState();
    takeSnapshot(e.target.checked ? '开启受控模式' : '关闭受控模式');
    renderAll();
    syncUi();
    toast(e.target.checked ? '已开启受控模式（必中 / 禁止 / 权重生效，操作会记录日志）' : '已关闭受控模式');
  });
  $('#controlledSearch').addEventListener('input', renderControlled);

  // 管理后台：备份与恢复
  $('#btnSnapshotNow').addEventListener('click', () => {
    takeSnapshot('手动快照');
    renderBackup();
    toast('已创建快照');
  });
  $('#btnExportConfig').addEventListener('click', exportConfig);
  $('#configFile').addEventListener('change', e => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    importConfigFile(file);
  });
  $('#snapshotTbody').addEventListener('click', e => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const sid = btn.closest('tr').dataset.sid;
    if (btn.dataset.act === 'restore') restoreSnapshot(sid);
    else if (btn.dataset.act === 'del-snap') deleteSnapshot(sid);
  });
  $('#btnResetAll').addEventListener('click', resetAll);

  // 管理后台：日志
  $('#btnClearAudit').addEventListener('click', () => {
    if (!state.auditLog.length) return;
    if (!confirm('确定清空全部操作日志吗？')) return;
    state.auditLog = [];
    saveState();
    renderAudit();
    toast('日志已清空');
  });

  // 管理后台：设置 / 音乐
  $('#btnSaveSettings').addEventListener('click', () => {
    state.settings.title = $('#setTitle').value.trim() || '年会抽奖';
    state.settings.subtitle = $('#setSubtitle').value.trim();
    state.settings.theme = $('#setTheme').value || 'gold';
    audit('保存设置', '');
    saveState();
    renderAll();
    toast('设置已保存');
  });
  $('#setBgmVolume').addEventListener('input', e => { $('#bgmVolumeVal').textContent = e.target.value; });
  $('#setSfxVolume').addEventListener('input', e => { $('#sfxVolumeVal').textContent = e.target.value; });
  $$('.bgm-upload').forEach(el => {
    el.addEventListener('change', e => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (file) handleAudioUpload(file, el.dataset.scene);
    });
  });
  $('#btnSaveAudio').addEventListener('click', () => {
    SCENE_KEYS.forEach(scene => {
      const sel = $('#bgmSelect-' + scene);
      state.settings.bgm[scene] = sel ? sel.value : 'off';
    });
    state.settings.bgmVolume = clampNum($('#setBgmVolume').value, 0, 100, 50);
    state.settings.sfxVolume = clampNum($('#setSfxVolume').value, 0, 100, 70);
    audit('保存音乐设置', `音乐 ${state.settings.bgmVolume}% · 音效 ${state.settings.sfxVolume}%`);
    saveState();
    renderAll();
    toast('音乐设置已保存（大屏窗口会自动生效）');
  });

  // 弹窗
  $('#modalClose').addEventListener('click', closeModal);
  $('#modalMask').addEventListener('click', e => { if (e.target === e.currentTarget) closeModal(); });

  // 大屏快捷键
  window.addEventListener('keydown', e => {
    if (currentView() !== 'screen') return;
    const tag = ((e.target && e.target.tagName) || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.code === 'Space') {
      e.preventDefault();
      toggleDraw();
    } else if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      if (tag === 'button' || tag === 'a') return;
      e.preventDefault();
      toggleDraw();
    } else if (e.code === 'PageDown' || e.code === 'PageUp') {
      e.preventDefault();
      toggleDraw();
    } else if (e.code === 'KeyF') {
      e.preventDefault();
      toggleFullscreen();
    } else if (e.code === 'KeyR') {
      e.preventDefault();
      screenState.rotX = -14;
      screenState.rotY = 0;
      toast('球体视角已复位');
    } else if (e.code === 'KeyD') {
      e.preventDefault();
      toggleDemo();
    } else if (e.code === 'Escape') {
      if (ui.demo) { toggleDemo(false); return; }
      const menu = $('#moreMenu');
      if (menu && !menu.hidden) { menu.hidden = true; return; }
      if (ui.revealOpen) closeReveal();
    }
  });

  window.addEventListener('resize', () => buildSphere(true));

  if (!isDesktop) {
    window.addEventListener('storage', e => {
      if (e.key === STORAGE_KEY) {
        handleExternalStateChange();
      } else if (e.key === CMD_KEY && currentView() === 'screen') {
        try { handleCommand(JSON.parse(e.newValue)); } catch (err) {}
      } else if (e.key === UI_KEY) {
        const ru = readRemoteUi();
        remote.rolling = !!ru.rolling;
        renderControl();
      }
    });
  }
}

function setupDesktopBridge() {
  if (!isDesktop) return;
  desktop.onStateChanged(json => handleExternalStateChange(json));
  desktop.onCommand(cmd => {
    try { handleCommand(cmd); } catch (e) {}
  });
  desktop.onUiChanged(payload => {
    remote.rolling = !!(payload && payload.rolling);
    renderControl();
  });
  // 大屏窗口里点击「控制台 / 管理后台」图标时，打开独立窗口而不是切换当前页
  document.addEventListener('click', e => {
    const a = e.target && e.target.closest ? e.target.closest('a[href="#/control"], a[href="#/admin"]') : null;
    if (!a) return;
    if (currentView() === 'screen') {
      e.preventDefault();
      desktop.openWindow(a.getAttribute('href').indexOf('control') >= 0 ? 'control' : 'admin');
    }
  });
  window.addEventListener('beforeunload', flushDesktopSave);
  flushDesktopSave();
}

function init() {
  initStars();
  bindEvents();
  applyRoute();
  startLoop();
  setupDesktopBridge();
  window.addEventListener('hashchange', applyRoute);
  setInterval(() => { if (currentView() === 'screen') pingAlive(); }, 1500);
  setInterval(refreshConn, 1000);
}

document.addEventListener('DOMContentLoaded', init);







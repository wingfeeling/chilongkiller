// ============================================================
//  關卡標準規格 v2（ar-park-level）
//  完整說明見 docs/level-spec.md
// ============================================================
//  ・世界由 1 公尺立方的「格」組成。x = 欄（往右），z = 列（往前，第 0 列是入口那一排），y = 高度（公尺）。
//  ・一層樓 = 6 格高。y = 0 是 1F 地面，y = 6 是 2F，y = -6 是 B1。
//  ・每一格最多放兩個物件：一個「地面類」（地板、岩漿、樓梯…）＋一個「空間類」（藤蔓…）。
//  ・物件寫法：{ t: 種類, x, y, z, r: 方向 0~3, p: { 參數 } }

export const LEVEL_FORMAT = 'ar-park-level';
export const LEVEL_VERSION = 2;
export const STOREY = 6;           // 一層樓的高度（格）
export const LIMITS = { minSize: 4, maxSize: 20, minStorey: -5, maxStorey: 5, maxObjects: 4000, maxCustom: 30 };

// 方向 r：0 = 往右(+欄)、1 = 往前(+列)、2 = 往左、3 = 往後
export const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
export const DIR_LABEL = ['往右 →', '往前 ↑', '往左 ←', '往後 ↓'];

export const storeyOf = (y) => Math.floor((y + 1e-6) / STOREY);
export const storeyLabel = (s) => (s >= 0 ? `${s + 1}F` : `B${-s}`);
export const cellKey = (x, y, z) => `${x},${y},${z}`;

const int = (v, d = 0) => (Number.isFinite(+v) ? Math.round(+v) : d);
const clampInt = (v, lo, hi, d) => Math.min(hi, Math.max(lo, int(v, d)));

// 把舊版（grid 字串 + traps）關卡轉成 v2 物件清單
export function fromLegacy(def) {
  const objects = [];
  const rows = def.grid.length, cols = def.grid[0].length;
  const at = new Map();
  const put = (o) => { at.set(`${o.x},${o.z}`, o); };
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const ch = def.grid[r][c];
    const t = { '#': 'lava', '.': 'floor', S: 'start', G: 'goal', J: 'jump' }[ch] || 'floor';
    put({ t, x: c, y: 0, z: r, r: t === 'start' || t === 'jump' ? 1 : 0 });
  }
  for (const tr of def.traps || []) {
    if (tr.type === 'ball') {
      for (const r of tr.lanes) for (let c = tr.cols[0]; c <= tr.cols[1]; c++)
        put({ t: 'ball', x: c, y: 0, z: r, r: tr.dir > 0 ? 0 : 2, p: { speed: tr.speed, every: tr.every } });
    } else if (tr.type === 'roller') {
      for (let c = tr.cols[0]; c <= tr.cols[1]; c++)
        put({ t: 'roller', x: c, y: 0, z: tr.row, r: tr.dir > 0 ? 0 : 2, p: { speed: tr.speed, every: tr.every } });
    } else if (tr.type === 'fire') {
      for (const [c, r] of tr.cells) put({ t: 'fire', x: c, y: 0, z: r, p: { every: tr.every } });
    }
  }
  at.forEach((o) => objects.push(o));
  const { grid, traps, cell, ...meta } = def;
  return { format: LEVEL_FORMAT, version: LEVEL_VERSION, ...meta, size: { w: cols, d: rows }, objects };
}

// 整理成標準格式（數字取整數、超出範圍的丟掉、同一格同一類只留最後一個）
export function normalizeLevel(raw, slotOf) {
  const L = raw.grid ? fromLegacy(raw) : { ...raw };
  const w = clampInt(L.size?.w, LIMITS.minSize, LIMITS.maxSize, 10);
  const d = clampInt(L.size?.d, LIMITS.minSize, LIMITS.maxSize, 10);
  const minY = LIMITS.minStorey * STOREY, maxY = (LIMITS.maxStorey + 1) * STOREY - 1;
  const seen = new Map();
  for (const o of L.objects || []) {
    if (!o || typeof o.t !== 'string') continue;
    const x = int(o.x, -1), y = int(o.y, 0), z = int(o.z, -1);
    if (x < 0 || x >= w || z < 0 || z >= d || y < minY || y > maxY) continue;
    const obj = { t: o.t.slice(0, 48), x, y, z };
    const r = clampInt(o.r, 0, 3, 0); if (r) obj.r = r;
    if (o.p && typeof o.p === 'object') {
      const p = {};
      for (const [k, v] of Object.entries(o.p)) if (Number.isFinite(+v) && /^[a-z]{1,12}$/i.test(k)) p[k] = +v;
      if (Object.keys(p).length) obj.p = p;
    }
    seen.set(`${cellKey(x, y, z)}|${slotOf ? slotOf(obj.t, L) : 'surface'}`, obj);
  }
  pairStairs(seen, minY, maxY);
  return {
    format: LEVEL_FORMAT, version: LEVEL_VERSION,
    id: String(L.id || 'level-' + Date.now().toString(36)).slice(0, 60),
    name: String(L.name || '未命名關卡').slice(0, 40),
    emoji: String(L.emoji || '🎪').slice(0, 4),
    desc: String(L.desc || '').slice(0, 200),
    author: L.author ? String(L.author).slice(0, 30) : undefined,
    difficulty: clampInt(L.difficulty, 1, 5, 2),
    color: typeof L.color === 'string' && L.color.length < 120 ? L.color : 'linear-gradient(135deg,#3ee0cf,#7b8cff)',
    available: L.available !== false,
    builtin: !!L.builtin,
    size: { w, d },
    objects: [...seen.values()],
    customObjects: Array.isArray(L.customObjects) ? L.customObjects.slice(0, LIMITS.maxCustom) : [],
    standard: L.standard || null,
  };
}

// 上樓樓梯和下樓樓梯是同一座樓梯：這一層有上樓樓梯，樓上同一格就一定有下樓樓梯（反過來也一樣）
// seen：Map("x,y,z|slot" → 物件)。缺另一半就自動補上（那格如果是入口或終點就不補）
export function stairPartner(o) {
  if (o.t === 'stairsUp') return { t: 'stairsDown', x: o.x, y: o.y + STOREY, z: o.z };
  if (o.t === 'stairsDown') return { t: 'stairsUp', x: o.x, y: o.y - STOREY, z: o.z };
  return null;
}
export function pairStairs(seen, minY = LIMITS.minStorey * STOREY, maxY = (LIMITS.maxStorey + 1) * STOREY - 1) {
  for (const o of [...seen.values()]) {
    const q = stairPartner(o);
    if (!q || q.y < minY || q.y > maxY) continue;
    const k = `${cellKey(q.x, q.y, q.z)}|surface`;
    const cur = seen.get(k);
    if (cur && (cur.t === q.t || cur.t === 'start' || cur.t === 'goal')) { if (cur.t === q.t && (cur.r || 0) !== (o.r || 0)) { if (o.r) cur.r = o.r; else delete cur.r; } continue; }
    if (o.r) q.r = o.r;
    seen.set(k, q);
  }
}

export const sizeLabel = (L) => `${L.size.w} × ${L.size.d} 公尺`;

export function storeyRange(level) {
  let lo = 0, hi = 0;
  for (const o of level.objects) { const s = storeyOf(o.y); lo = Math.min(lo, s); hi = Math.max(hi, s); }
  return { min: lo, max: hi };
}

// 給列表顯示用：幾層樓、地下幾層
export function storeyText(level) {
  const { min, max } = storeyRange(level);
  const parts = [];
  if (max > 0) parts.push(`地上 ${max + 1} 層`);
  if (min < 0) parts.push(`地下 ${-min} 層`);
  return parts.join('、') || '單層';
}

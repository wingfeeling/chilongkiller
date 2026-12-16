// 立體關卡模型：格子查詢、站立面、座標換算、步道連通距離
// 本地座標：入口格中心 = (0, 0)，往前走是 -z，往右是 +x，單位公尺。高度 y 另外記（玩家的「虛擬高度」）。
import { cellKey, storeyOf, STOREY } from './spec.js';
import { getDef } from './objects.js';

export class LevelWorld {
  constructor(level, anchor = null) {
    this.level = level;
    this.cols = level.size.w; this.rows = level.size.d;
    this.cs = 1;
    this.rebuild();
    // 錨點固定在載入時的入口位置（設計模式移動入口時，整個場地不會跟著跑）
    const a = anchor || (this.start ? { c: this.start.x, r: this.start.z } : { c: Math.floor(this.cols / 2), r: 0 });
    this.sc = a.c; this.sr = a.r;
  }

  rebuild() {
    this.cells = new Map();   // "x,y,z" → { surface, volume }
    this.columns = new Map(); // "x,z" → 站立面（由低到高）
    this.defs = new Map();
    this.start = null; this.goal = null;
    this.minY = 0; this.maxY = 0;
    for (const o of this.level.objects) this._index(o);
    for (const list of this.columns.values()) list.sort((a, b) => a.y - b.y);
  }

  def(type) {
    if (!this.defs.has(type)) this.defs.set(type, getDef(type, this.level));
    return this.defs.get(type);
  }

  _index(o) {
    const d = this.def(o.t);
    if (!d) return;
    const k = cellKey(o.x, o.y, o.z);
    let cell = this.cells.get(k);
    if (!cell) { cell = { surface: null, volume: null }; this.cells.set(k, cell); }
    cell[d.slot] = o;
    if (d.slot === 'surface' && d.surface !== 'none') {
      const ck = o.x + ',' + o.z;
      if (!this.columns.has(ck)) this.columns.set(ck, []);
      this.columns.get(ck).push(o);
    }
    if (o.t === 'start') this.start = o;
    if (o.t === 'goal') this.goal = o;
    this.minY = Math.min(this.minY, o.y); this.maxY = Math.max(this.maxY, o.y);
  }

  inGrid(c, r) { return c >= 0 && c < this.cols && r >= 0 && r < this.rows; }
  cell(c, h, r) { return this.cells.get(cellKey(c, Math.round(h), r)); }
  surfaceAt(c, r, h) { const k = this.cell(c, h, r); return k && Math.abs(Math.round(h) - h) < 0.05 ? k.surface : null; }
  volumeAt(c, r, layer) { return this.cell(c, layer, r)?.volume || null; }

  // 在 (c, r) 這一欄，高度 ≤ h + tol 的最高站立面
  surfaceBelow(c, r, h, tol = 0.05) {
    const list = this.columns.get(c + ',' + r);
    if (!list) return null;
    for (let i = list.length - 1; i >= 0; i--) if (list[i].y <= h + tol) return list[i];
    return null;
  }
  // 高度在 (lo, hi] 之間的站立面（最高的那個）
  surfaceBetween(c, r, lo, hi) {
    const list = this.columns.get(c + ',' + r);
    if (!list) return null;
    for (let i = list.length - 1; i >= 0; i--) if (list[i].y > lo && list[i].y <= hi) return list[i];
    return null;
  }

  isSafe(o) { const d = o && this.def(o.t); return !!d && d.surface === 'solid'; }
  isLava(o) { const d = o && this.def(o.t); return !!d && d.surface === 'lava'; }

  // 藤蔓：在高度 h 時抓得到藤蔓嗎（藤蔓格的範圍是 y ~ y+1）
  vineAt(c, r, h) {
    const L = Math.round(h);
    if (Math.abs(L - h) > 0.05) { const f = Math.floor(h); return this._isVine(this.volumeAt(c, r, f)); }
    return this._isVine(this.volumeAt(c, r, L)) || this._isVine(this.volumeAt(c, r, L - 1));
  }
  _isVine(o) { return !!o && (o.t === 'vine'); }

  toLocal(c, r) { return { x: (c - this.sc) * this.cs, z: -(r - this.sr) * this.cs }; }
  cellOf(x, z) { return { c: Math.round(x / this.cs) + this.sc, r: Math.round(-z / this.cs) + this.sr }; }
  bounds() {
    const a = this.toLocal(0, 0), b = this.toLocal(this.cols - 1, this.rows - 1), h = this.cs / 2;
    return { minX: Math.min(a.x, b.x) - h, maxX: Math.max(a.x, b.x) + h, minZ: Math.min(a.z, b.z) - h, maxZ: Math.max(a.z, b.z) + h };
  }

  // 判斷玩家在高度 h 時腳下是什麼：
  //   safe 可以站（含步道邊緣容錯）／ lava 岩漿 ／ empty 沒東西（會掉下去）／ outside 關卡範圍外
  resolve(x, z, h, tol) {
    const { c, r } = this.cellOf(x, z);
    const here = this.surfaceAt(c, r, h);
    if (here && this.isSafe(here)) return { c, r, kind: 'safe', obj: here };
    const half = this.cs / 2;
    let best = null;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dc && !dr) continue;
      const o = this.surfaceAt(c + dc, r + dr, h);
      if (!this.isSafe(o)) continue;
      const p = this.toLocal(c + dc, r + dr);
      const d = Math.hypot(Math.max(0, Math.abs(x - p.x) - half), Math.max(0, Math.abs(z - p.z) - half));
      if (d < tol && (!best || d < best.d)) best = { c: c + dc, r: r + dr, d, obj: o };
    }
    if (best) return { c: best.c, r: best.r, kind: 'safe', obj: best.obj, edge: true };
    if (!this.inGrid(c, r)) return { c, r, kind: 'outside', obj: null };
    if (here && this.isLava(here)) return { c, r, kind: 'lava', obj: here };
    return { c, r, kind: 'empty', obj: here };
  }

  // 同一高度上，兩格之間沿可走格子（上下左右）的步數；超過 max 回傳 max+1
  graphDist(a, b, h, max = 3) {
    if (!a || !b) return max + 1;
    if (a.c === b.c && a.r === b.r) return 0;
    const ok = (c, r) => this.isSafe(this.surfaceAt(c, r, h)) || this.vineAt(c, r, h);
    let frontier = [[a.c, a.r]];
    const seen = new Set([a.c + ',' + a.r]);
    for (let d = 1; d <= max; d++) {
      const next = [];
      for (const [c, r] of frontier) for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nc = c + dc, nr = r + dr, k = nc + ',' + nr;
        if (seen.has(k) || !ok(nc, nr)) continue;
        if (nc === b.c && nr === b.r) return d;
        seen.add(k); next.push([nc, nr]);
      }
      frontier = next;
    }
    return max + 1;
  }

  storeyRange() { return { min: storeyOf(this.minY), max: storeyOf(this.maxY) }; }
  // 小地圖：這一層、高度 ≤ h 的最上面那個物件
  topInStorey(c, r, h) {
    const base = storeyOf(h) * STOREY;
    const s = this.surfaceBelow(c, r, h, 0.3);
    return s && s.y >= base ? s : null;
  }
}

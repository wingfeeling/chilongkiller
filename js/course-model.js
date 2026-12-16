// 運動場格子模型：座標換算、可走判斷、步道連通距離
// 本地座標：入口格中心 = (0,0)，往前走是 -z，往右是 +x，單位公尺。
export class CourseModel {
  constructor(def) {
    this.def = def;
    this.grid = def.grid;
    this.rows = def.grid.length;
    this.cols = def.grid[0].length;
    this.cs = def.cell || 1;
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const t = this.grid[r][c];
        if (t === 'S') { this.sc = c; this.sr = r; }
        if (t === 'G') { this.gc = c; this.gr = r; }
      }
    }
  }
  type(c, r) {
    if (r < 0 || r >= this.rows || c < 0 || c >= this.cols) return null;
    return this.grid[r][c];
  }
  walkable(c, r) { const t = this.type(c, r); return t !== null && t !== '#'; }
  toLocal(c, r) { return { x: (c - this.sc) * this.cs, z: -(r - this.sr) * this.cs }; }
  cellOf(x, z) { return { c: Math.round(x / this.cs) + this.sc, r: Math.round(-z / this.cs) + this.sr }; }
  bounds() {
    const a = this.toLocal(0, 0), b = this.toLocal(this.cols - 1, this.rows - 1), h = this.cs / 2;
    return {
      minX: Math.min(a.x, b.x) - h, maxX: Math.max(a.x, b.x) + h,
      minZ: Math.min(a.z, b.z) - h, maxZ: Math.max(a.z, b.z) + h,
    };
  }
  // 判斷某點是在步道（含邊緣容錯）還是岩漿
  resolve(x, z, tol) {
    const { c, r } = this.cellOf(x, z);
    if (this.walkable(c, r)) return { c, r, lava: false };
    const h = this.cs / 2;
    let best = null;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dc && !dr) continue;
      if (!this.walkable(c + dc, r + dr)) continue;
      const p = this.toLocal(c + dc, r + dr);
      const d = Math.hypot(Math.max(0, Math.abs(x - p.x) - h), Math.max(0, Math.abs(z - p.z) - h));
      if (d < tol && (!best || d < best.d)) best = { c: c + dc, r: r + dr, d };
    }
    if (best) return { c: best.c, r: best.r, lava: false, edge: true };
    return { c, r, lava: true, outside: this.type(c, r) === null };
  }
  // 兩格之間沿步道（上下左右）的步數，超過 max 回傳 max+1
  graphDist(a, b, max = 3) {
    if (!a || !b) return max + 1;
    if (a.c === b.c && a.r === b.r) return 0;
    let frontier = [[a.c, a.r]];
    const seen = new Set([a.c + ',' + a.r]);
    for (let d = 1; d <= max; d++) {
      const next = [];
      for (const [c, r] of frontier) {
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nc = c + dc, nr = r + dr, k = nc + ',' + nr;
          if (seen.has(k) || !this.walkable(nc, nr)) continue;
          if (nc === b.c && nr === b.r) return d;
          seen.add(k); next.push([nc, nr]);
        }
      }
      frontier = next;
    }
    return max + 1;
  }
}

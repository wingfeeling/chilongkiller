// ============================================================
//  過關標準時間 & 金銀銅牌
// ============================================================
//  用「最短時間路線」估算（Dijkstra）：從入口出發，每一步依照動作花的時間計分，
//  找出到終點最快的走法，就是這個關卡的標準時間 T。
//
//  花費時間（秒）：
//    起步反應          2
//    走 1 格（1 公尺）  1 ÷ 0.9 m/s ≈ 1.1   （看著手機走路比平常慢）
//    經過機關格         岩漿縫 +1.2、大石球 +0.9、刺刺滾輪 +0.7、火球區 +0.7（等機關、閃避）
//    上樓樓梯           2.6（跳 + 上樓動畫）     下樓樓梯 2.2（蹲 + 下樓動畫）
//    藤蔓每格           往上 1.4、往下 1.2
//    彈跳蘑菇           跳 1 秒 + 空中時間（月球重力 g/3，彈 6.5 公尺上去約 2 秒）＋落下時間
//    從邊緣掉下去       落下時間 + 每掉一層樓（扣 1 顆心）加罰 15 秒
//  岩漿格不算路（正式闖關時穿越岩漿會直接失敗）。
//
//  獎牌：金牌 ≤ T × 0.9（要走得比估計快，不太好拿）
//        銅牌參考時間 = T × 1.6
//        銀牌 ≤ 金牌與銅牌參考時間的中間值（= T × 1.25）
//        超過銀牌時間，只要過關就是銅牌。
import { BUILTIN } from './objects.js';
import { STOREY } from './spec.js';
import { LevelWorld } from './world.js';

export const TIMING = {
  start: 2, walkSpeed: 0.9, stairsUp: 2.6, stairsDown: 2.2, vineUp: 1.4, vineDown: 1.2,
  g: 9.81 / 3, bounce: 6.5, ledge: 1.2, mushroomJump: 1, mushroomRange: 2.5, fallHeartPenalty: 15, maxHearts: 5,
  medals: { gold: 0.9, bronze: 1.6 },
};

const fallT = (d) => (d > 0 ? Math.sqrt((2 * d) / TIMING.g) : 0);
const storey = (y) => Math.floor((y + 1e-6) / STOREY);

class Heap {
  constructor() { this.a = []; }
  push(n) { const a = this.a; a.push(n); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && a[l][0] < a[m][0]) m = l; if (r < a.length && a[r][0] < a[m][0]) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } }
    return top;
  }
  get size() { return this.a.length; }
}

export function estimateTime(level) {
  const W = new LevelWorld(level);
  if (!W.start || !W.goal) return { ok: false, reason: !W.start ? '還沒有放入口' : '還沒有放終點' };
  const walk = 1 / TIMING.walkSpeed;
  const enterCost = (o) => {
    if (!o) return 0;
    const d = W.def(o.t);
    if (!d) return 0;
    if (['stairsUp', 'stairsDown', 'mushroom'].includes(o.t)) return 0; // 用了才算
    if (d.builtin) return BUILTIN[o.t].time || 0;
    return (d.triggers || []).some((t) => ['up', 'down', 'climb'].includes(t.do)) ? 0 : d.time || 0;
  };
  const standable = (c, r, h) => W.isSafe(W.surfaceAt(c, r, h)) || W.vineAt(c, r, h);
  // 從 (c,r) 高度 h 往下掉，會落在哪裡
  const landing = (c, r, h, fromH) => {
    if (W.vineAt(c, r, h)) return { h, cost: 0 };
    const s = W.surfaceBelow(c, r, h - 0.01);
    if (!s || !W.isSafe(s)) return null;
    const lost = Math.max(0, storey(fromH) - storey(s.y));
    if (lost >= TIMING.maxHearts) return null;
    return { h: s.y, cost: fallT(h - s.y) + lost * TIMING.fallHeartPenalty };
  };

  const dist = new Map();
  const key = (c, r, h) => `${c},${r},${h}`;
  const heap = new Heap();
  const s0 = [W.start.x, W.start.z, W.start.y];
  dist.set(key(...s0), 0); heap.push([0, ...s0]);
  const relax = (cost, c, r, h) => {
    const k = key(c, r, h);
    if (cost < (dist.get(k) ?? Infinity)) { dist.set(k, cost); heap.push([cost, c, r, h]); }
  };
  let found = null, guard = 0;
  while (heap.size && guard++ < 200000) {
    const [d, c, r, h] = heap.pop();
    if (d > (dist.get(key(c, r, h)) ?? Infinity)) continue;
    if (W.goal.x === c && W.goal.z === r && W.goal.y === h) { found = d; break; }
    const here = W.surfaceAt(c, r, h);
    // 走到隔壁格
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nc = c + dc, nr = r + dr;
      if (!W.inGrid(nc, nr)) continue;
      const o = W.surfaceAt(nc, nr, h);
      if (o && W.isLava(o)) continue;
      if (standable(nc, nr, h)) { relax(d + walk + enterCost(o), nc, nr, h); continue; }
      const L = landing(nc, nr, h, h);
      if (L) relax(d + walk + L.cost + enterCost(W.surfaceAt(nc, nr, L.h)), nc, nr, L.h);
    }
    // 樓梯
    if (here?.t === 'stairsUp' && standable(c, r, h + STOREY)) relax(d + TIMING.stairsUp, c, r, h + STOREY);
    if (here?.t === 'stairsDown') {
      const L = landing(c, r, h - STOREY + 0.01, h - STOREY);
      if (L) relax(d + TIMING.stairsDown + L.cost, c, r, L.h);
    }
    // 藤蔓
    if (W.vineAt(c, r, h) && W.volumeAt(c, r, h)?.t === 'vine' && standable(c, r, h + 1)) relax(d + TIMING.vineUp, c, r, h + 1);
    if (W.vineAt(c, r, h) && standable(c, r, h - 1)) relax(d + TIMING.vineDown, c, r, h - 1);
    // 彈跳蘑菇：可以落到附近、比較高的地方
    if (here?.t === 'mushroom') {
      // 蘑菇正上方有物件擋住：最多只彈到碰頭的高度（保守估計）
      let ceil = null;
      for (const q of W.columns.get(c + ',' + r) || []) if (q.y > h + 0.05) { ceil = q; break; }
      const top = ceil ? Math.max(0, ceil.y - TIMING.ledge - h) : TIMING.bounce;
      const apex = h + Math.min(TIMING.bounce, top), up = fallT(Math.min(TIMING.bounce, top)), R = Math.ceil(TIMING.mushroomRange);
      for (let dr = -R; dr <= R; dr++) for (let dc = -R; dc <= R; dc++) {
        const hd = Math.hypot(dc, dr);
        if (hd > TIMING.mushroomRange || !W.inGrid(c + dc, r + dr)) continue;
        const s = W.surfaceBetween(c + dc, r + dr, h + 0.5, apex + TIMING.ledge);
        if (!s || !W.isSafe(s)) continue;
        const t = TIMING.mushroomJump + up + (s.y <= apex ? fallT(apex - s.y) : 0.4) + hd * walk * 0.5;
        relax(d + t + enterCost(s), c + dc, r + dr, s.y);
      }
    }
    // 自訂物件：有 up/down/bounce 觸發的，用登記的 time 粗估
    const cd = here && W.def(here.t);
    if (cd && !cd.builtin) for (const tg of cd.triggers || []) {
      if (tg.do === 'up' || tg.do === 'down') {
        const target = h + (tg.do === 'up' ? 1 : -1) * Math.round(tg.value ?? 1) * STOREY;
        if (standable(c, r, target)) relax(d + (cd.time || 2), c, r, target);
      } else if (tg.do === 'climb') {
        const target = h + Math.round(tg.value ?? 1);
        if (standable(c, r, target)) relax(d + (cd.time || 1.5), c, r, target);
      }
    }
  }
  if (found == null) return { ok: false, reason: '從入口走不到終點（或一定要穿越岩漿、掉太多層）' };
  return medalsFor(found + TIMING.start);
}

const r1 = (v) => Math.round(v * 10) / 10;
export function medalsFor(T) {
  const gold = r1(T * TIMING.medals.gold);
  const bronzeRef = r1(T * TIMING.medals.bronze);
  const silver = r1((gold + bronzeRef) / 2);
  return { ok: true, timeS: r1(T), gold, silver, bronzeRef };
}

export function medalOf(timeS, std) {
  if (!std || !std.ok || timeS == null) return null;
  if (timeS <= std.gold) return 'gold';
  if (timeS <= std.silver) return 'silver';
  return 'bronze';
}
export const MEDAL = { gold: { icon: '🥇', label: '金牌' }, silver: { icon: '🥈', label: '銀牌' }, bronze: { icon: '🥉', label: '銅牌' } };

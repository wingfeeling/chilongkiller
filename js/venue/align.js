// 場地定位：把手機背面（鏡頭）貼在 QR 立牌中央，記下手機當下的位置與方向，就是那張 QR 的位置。
// 第一次設定場地時記錄每一張 QR → 場地配置（map）。之後玩家只要記錄任一張（或幾張）QR，
// 就能算出「玩家 AR 空間 → 場地座標」的轉換，觀眾就能看到放在同一個位置的運動場。
//
// 場地座標：公尺，y 朝上，地面 y = 0；原點在第 1 張被記錄的 QR 正下方的地面。
// QR 座標：中心為原點，x 往 QR 右邊，y 往上，z 從 QR 正面往外（朝向觀眾）。
import { mat4FromBasis, vec } from './venue-math.js';

const PHONE_HALF_THICKNESS = 0.006; // 手機貼著 QR，鏡頭在 QR 前方約半個手機厚度

// 立牌接近垂直時，當成完全垂直（手機貼不平造成的小角度誤差，到遠處會放大）
const SNAP_DEG = 5;

/** 手機（WebXR viewer）的姿勢矩陣（column-major 16 個數）→ QR 的中心、法向量、上方向（同一個座標系） */
export function qrFromPhone(m) {
  let up = [m[4], m[5], m[6]];
  let n = [m[8], m[9], m[10]];     // 手機螢幕朝外 = QR 正面朝外
  const p = [m[12], m[13], m[14]];
  const tilt = Math.asin(Math.min(1, Math.abs(n[1]))) * 180 / Math.PI;
  if (tilt < SNAP_DEG) { n = vec.normalize([n[0], 0, n[2]]); up = [0, 1, 0]; }
  else { n = vec.normalize(n); up = vec.normalize(vec.sub(up, vec.scale(n, vec.dot(up, n)))); }
  return { center: vec.sub(p, vec.scale(n, PHONE_HALF_THICKNESS)), normal: n, up, tilt };
}

/** 連續幾幀的 QR 記錄取平均（減少手晃） */
export function averageQr(list) {
  const k = 1 / list.length;
  const sum = (key) => list.reduce((a, q) => vec.add(a, q[key]), [0, 0, 0]);
  const n = vec.normalize(sum('normal'));
  let up = vec.normalize(sum('up'));
  up = vec.normalize(vec.sub(up, vec.scale(n, vec.dot(up, n))));
  const spread = Math.max(...list.map((q) => vec.norm(vec.sub(q.center, vec.scale(sum('center'), k)))));
  return { center: vec.scale(sum('center'), k), normal: n, up, spread };
}

/** 設定場地：所有 QR 的記錄（AR 空間）→ 場地配置。heightM = QR 中心離地高度 */
export function buildMap(marks, { sizeM, heightM }) {
  const floorY = marks.reduce((a, q) => a + q.center[1] - heightM, 0) / marks.length;
  const o = marks[0].center;
  return {
    version: 1,
    qrs: marks.map((q) => ({
      id: String(q.id), size: sizeM,
      center: [q.center[0] - o[0], q.center[1] - floorY, q.center[2] - o[2]].map(r4),
      normal: q.normal.map(r4), up: q.up.map(r4),
    })),
  };
}

const r4 = (x) => Math.round(x * 10000) / 10000;
const hAngle = (v) => Math.atan2(v[0], v[2]);

/**
 * 玩家定位：記錄到的 QR（AR 空間）＋場地配置 → AR 空間到場地座標的轉換（只有水平旋轉＋平移，重力方向兩邊一樣）
 * 回傳 { m: column-major 4x4, residual: 其他 QR 位置對不上的最大距離（公尺，只有 1 張時是 0） }
 */
export function alignToVenue(marks, map) {
  const byId = new Map(map.qrs.map((q) => [String(q.id), q]));
  const pairs = marks.map((a) => ({ a, b: byId.get(String(a.id)) })).filter((x) => x.b);
  if (!pairs.length) return null;
  let th;
  if (pairs.length >= 2) {
    // 用水平距離最遠的兩張算方向（越遠越準）
    let best = null;
    for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) {
      const d = Math.hypot(pairs[i].b.center[0] - pairs[j].b.center[0], pairs[i].b.center[2] - pairs[j].b.center[2]);
      if (!best || d > best.d) best = { i, j, d };
    }
    const P = pairs[best.i], Q = pairs[best.j];
    th = hAngle(vec.sub(Q.b.center, P.b.center)) - hAngle(vec.sub(Q.a.center, P.a.center));
  } else {
    th = hAngle(pairs[0].b.normal) - hAngle(pairs[0].a.normal);
  }
  const c = Math.cos(th), s = Math.sin(th);
  const rot = (p) => [c * p[0] + s * p[2], p[1], -s * p[0] + c * p[2]];
  let t = [0, 0, 0];
  for (const { a, b } of pairs) t = vec.add(t, vec.sub(b.center, rot(a.center)));
  t = vec.scale(t, 1 / pairs.length);
  const residual = Math.max(0, ...pairs.map(({ a, b }) => vec.norm(vec.sub(vec.add(rot(a.center), t), b.center))));
  return { m: mat4FromBasis([c, 0, -s], [0, 1, 0], [s, 0, c], t), residual };
}

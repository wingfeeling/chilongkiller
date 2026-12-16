// 動作追蹤：走路距離、蹲下、跳躍、爬升高度
//
// 跳躍判斷用兩種方法，任一種成立就算跳了一次（同一次跳躍不會重複計算）：
//
// 1) 高度＋上拋運動（AR 追蹤的手機高度）
//    手機高度超過站姿基準 TH（3 公分）開始計時，回落到 TH 以下停止，得到空中時間 T。
//    同時量上升時的最大速度與下降時的最大速度。
//    成立條件（都有容忍誤差）：
//      ・最高點比站姿高 ≥ 6 公分
//      ・和上一次上下起伏間隔 ≥ 0.55 秒（跑步時手機會規律地快速上下晃，不算跳）
//      ・上升速度 ≥ 0.55 m/s、下降速度 ≥ 0.35 m/s（慢慢舉高手機、踮腳時速度很慢）
//      ・T 在 0.1～1.1 秒之間
//      ・T 與理想上拋時間 Tpred = 2·√(2h/g) 的比值在 0.4～3.0 之間
//        （AR 追蹤有延遲、會把曲線抹平，所以比值容許範圍比理論寬）
//
// 2) 加速度計（失重偵測）
//    人在空中時手機跟著身體自由落體，加速度計讀數會掉到接近 0g；落地時會出現一個衝擊。
//    讀數 < 0.5g 持續 0.17～0.9 秒（排除跑步時很短的騰空），且之後 0.35 秒內出現 > 1.35g 的落地衝擊，
//    就判定為跳躍。這個方法不受 AR 追蹤延遲或跳躍時鏡頭模糊影響。
//
// 舉手（爬藤蔓用）：手機比站姿高 15 公分以上，再在 0.2～3 秒內放回站姿附近，算一次「舉手」。
//    跳躍也可能同時符合，所以遊戲只有在藤蔓格裡才會把它當成往上爬。
//
// 爬升判斷：高度升高後穩定維持 2 秒以上（晃動 < 6 公分），視為走上較高的地面，累計爬升高度。
import { GAME } from '../config.js';

const G = 9.81;
const J = {
  th: 0.03, minPeak: 0.06, minUpV: 0.55, minDownV: 0.35, minT: 0.1, maxT: 1.1, ratioMin: 0.4, ratioMax: 3.0,
  reachUp: 0.15, reachDown: 0.06, reachMin: 0.2, reachMax: 3.0,
  accFree: 0.5, accFreeMin: 0.17, accFreeMax: 0.9, accLand: 1.35, accLandWindow: 0.35,
  ...(GAME.jump || {}),
};

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

export class MotionTracker {
  constructor() { this.onEvent = null; this.reset(); }

  reset() {
    Object.assign(this, {
      distance: 0, crouches: 0, jumps: 0, climb: 0, jumpHeights: [],
      anchor: null, standEye: null, locked: false, counting: false, hist: [], buf: [],
      airborne: false, hAir: false, upT: 0, peak: 0, maxUpV: 0, maxDownV: 0, raised: false, raisedSince: 0,
      reachOn: false, reachT: 0, reaches: 0, reachCount: 0,
      crouching: false, crouchStart: -1, crouchEnd: -10, lastCrouch: null,
      lowSince: -1, preLowStand: null, lowMin: 0, lowMax: 0, rMin: 0, rMax: 0,
      lastTakeoff: -10, lastJumpT: -10, lastT: null, lastCheck: null, vel: 0,
      acc: { g: 1, ff: false, ffStart: 0, cand: null, pending: [] }, accSeen: false,
    });
  }

  start() { this.locked = true; this.counting = true; this.anchor = null; }

  // 暫停後恢復：清掉移動錨點與進行中的動作判斷，走回原位的距離不會被計入
  resume() {
    this.anchor = null; this.hAir = false; this.airborne = false; this.raised = false;
    this.crouchStart = -1; this.reachOn = false; this.buf = []; this.acc.cand = null; this.acc.ff = false; this.acc.pending = [];
  }

  _emit(type, info) { try { this.onEvent?.(type, info); } catch (e) { console.warn(e); } }

  // ---------- 加速度計（DeviceMotion） ----------
  // ts：performance.now()/1000；a：accelerationIncludingGravity（m/s²）
  motion(ts, a) {
    if (!a || a.x == null) return;
    this.accSeen = true;
    const g = Math.hypot(a.x, a.y, a.z) / G;
    const A = this.acc;
    A.g = g;
    if (g < J.accFree) {
      if (!A.ff) { A.ff = true; A.ffStart = ts; }
    } else {
      if (A.ff) {
        A.ff = false;
        const dur = ts - A.ffStart;
        if (dur >= J.accFreeMin && dur <= J.accFreeMax) A.cand = { start: A.ffStart, dur, until: ts + J.accLandWindow };
      }
      if (A.cand) {
        if (g >= J.accLand) { A.pending.push(A.cand); A.cand = null; }
        else if (ts > A.cand.until) A.cand = null;
      }
    }
  }

  _registerJump(takeoffT, peak, source) {
    if (takeoffT - this.lastJumpT < 0.7 && takeoffT - this.lastJumpT > -0.7) return; // 同一次跳躍（兩種方法都偵測到）
    this.lastJumpT = takeoffT;
    this.lastTakeoff = Math.max(this.lastTakeoff, takeoffT);
    // 起跳前的下蹲預備動作不算「蹲下」
    const lc = this.lastCrouch;
    if (lc && lc.counted && takeoffT - lc.start < 0.9 && takeoffT >= lc.start) { this.crouches = Math.max(0, this.crouches - 1); lc.counted = false; }
    if (this.counting) { this.jumps++; this.jumpHeights.push(peak); }
    this._emit('jump', { counted: this.counting, peak, source });
  }

  update(t, x, eye, z) {
    const dt = this.lastT == null ? 0 : Math.max(0, t - this.lastT);
    this.lastT = t;
    const nowS = performance.now() / 1000;

    // 站姿眼睛高度基準
    if (!this.locked || this.standEye == null) {
      this.hist.push(eye);
      if (this.hist.length > 90) this.hist.shift();
      this.standEye = median(this.hist);
    } else if (!this.hAir && !this.crouching && Math.abs(eye - this.standEye) < 0.05) {
      this.standEye += (eye - this.standEye) * Math.min(1, dt * 0.2);
    }
    if (this.standEye == null) return;
    const rel = eye - this.standEye;

    // 垂直速度（取約 0.05 秒前的樣本來算，濾掉單幀抖動）
    this.buf.push({ t, y: eye });
    while (this.buf.length > 2 && t - this.buf[0].t > 0.5) this.buf.shift();
    let ref = null;
    for (let i = this.buf.length - 1; i >= 0; i--) if (t - this.buf[i].t >= 0.05) { ref = this.buf[i]; break; }
    this.vel = ref && t > ref.t ? (eye - ref.y) / (t - ref.t) : 0;

    // 走路距離（錨點法：每移動 10 公分才累計，濾掉手機晃動；速度過快視為追蹤跳點）
    if (this.counting) {
      if (!this.anchor) this.anchor = { x, z, t };
      const d = Math.hypot(x - this.anchor.x, z - this.anchor.z);
      if (d >= 0.1) {
        const sp = d / Math.max(t - this.anchor.t, 1e-3);
        if (sp < 4.5) this.distance += d;
        this.anchor = { x, z, t };
      }
    }

    // 蹲下：眼睛高度比站姿低 max(25cm, 身高眼高的 18%) 並維持 0.15 秒
    const crouchTh = -Math.max(0.25, this.standEye * 0.18);
    if (!this.crouching) {
      if (rel < crouchTh) {
        if (this.crouchStart < 0) this.crouchStart = t;
        else if (t - this.crouchStart > 0.15) {
          this.crouching = true;
          this.lastCrouch = { start: this.crouchStart, counted: this.counting };
          if (this.counting) this.crouches++;
          this._emit('crouch', { counted: this.counting });
        }
      } else this.crouchStart = -1;
    } else if (rel > -0.12) {
      this.crouching = false; this.crouchStart = -1; this.crouchEnd = t;
    } else {
      // 長時間穩定停在低處 → 視為走到較低的地面，重新校正（不扣除已計的蹲下次數）
      if (t - this.lowSince > 4 && this.lowMax - this.lowMin < 0.06) { this.preLowStand = this.standEye; this.standEye = eye; this.crouching = false; this.crouchEnd = t; }
    }
    if (rel < crouchTh) {
      if (this.lowSince == null || this.lowSince < 0) { this.lowSince = t; this.lowMin = this.lowMax = eye; }
      this.lowMin = Math.min(this.lowMin, eye); this.lowMax = Math.max(this.lowMax, eye);
      if (this.lowMax - this.lowMin >= 0.06) { this.lowSince = t; this.lowMin = this.lowMax = eye; }
    } else this.lowSince = -1;

    // 舉手（往上爬藤蔓）
    if (!this.reachOn) {
      if (rel > J.reachUp && !this.crouching) { this.reachOn = true; this.reachT = t; }
    } else if (rel < J.reachDown) {
      this.reachOn = false;
      const T = t - this.reachT;
      if (T >= J.reachMin && T <= J.reachMax) { this.reaches++; if (this.counting) this.reachCount++; this._emit('reach', { counted: this.counting }); }
    } else if (t - this.reachT > J.reachMax) this.reachOn = false;

    // ---------- 跳躍方法 1：高度＋速度＋上拋運動 ----------
    if (this.raised) {
      this.rMin = Math.min(this.rMin, eye); this.rMax = Math.max(this.rMax, eye);
      if (rel < J.th) this.raised = false;
      else if (t - this.raisedSince > 2) {
        if (this.rMax - this.rMin < 0.06) {
          // 高度穩定維持在較高處 → 判定為走上了較高的地面（爬升），重新校正站姿基準
          const backFromLow = this.preLowStand != null && Math.abs(eye - this.preLowStand) < 0.12;
          if (this.counting && !backFromLow) this.climb += eye - this.standEye;
          this.preLowStand = null;
          this.standEye = eye; this.raised = false;
        } else { this.raisedSince = t; this.rMin = this.rMax = eye; }
      }
    } else if (!this.hAir) {
      if (rel > J.th && !this.crouching) {
        this.prevUpT = this.upT;
        this.hAir = true; this.upT = t; this.peak = rel; this.maxDownV = 0;
        // 起跳前 0.3 秒內的最大上升速度
        this.maxUpV = Math.max(0, this.vel);
        for (let i = 1; i < this.buf.length; i++) {
          const a = this.buf[i - 1], b = this.buf[i];
          if (t - b.t > 0.3 || b.t <= a.t) continue;
          this.maxUpV = Math.max(this.maxUpV, (b.y - a.y) / (b.t - a.t) * 0.85); // 單幀速度較抖，打個折
        }
      }
    } else {
      this.peak = Math.max(this.peak, rel);
      if (this.vel > 0) this.maxUpV = Math.max(this.maxUpV, this.vel);
      else this.maxDownV = Math.max(this.maxDownV, -this.vel);
      if (t - this.upT > J.maxT) {
        this.hAir = false; this.raised = true; this.raisedSince = t; this.rMin = this.rMax = eye;
      } else if (rel < J.th) {
        this.hAir = false;
        const T = t - this.upT;
        const hAbove = Math.max(this.peak - J.th, 0);
        const Tpred = 2 * Math.sqrt((2 * hAbove) / G);
        const ratio = Tpred > 0 ? T / Tpred : 99;
        const why = this.peak < J.minPeak ? '太低' : T < J.minT ? '太快' : T > J.maxT ? '太久'
          : this.maxUpV < J.minUpV ? '上升太慢' : this.maxDownV < J.minDownV ? '下降太慢'
          : ratio < J.ratioMin || ratio > J.ratioMax ? '不像拋物線'
          : this.upT - (this.prevUpT ?? -10) < 0.55 ? '像跑步的上下晃動' : 'ok';
        this.lastCheck = { src: '高度', T, Tpred, ratio, peak: this.peak, up: this.maxUpV, down: this.maxDownV, why };
        if (why === 'ok') this._registerJump(this.upT, this.peak, 'height');
      }
    }

    // ---------- 跳躍方法 2：加速度計失重 ----------
    const A = this.acc;
    while (A.pending.length) {
      const c = A.pending.shift();
      const takeoff = t - (nowS - c.start);
      const h = (G * c.dur * c.dur) / 8; // 由空中時間推算跳起高度
      this.lastCheck = { src: '加速度', T: c.dur, peak: h, why: 'ok' };
      this._registerJump(takeoff, Math.max(h, 0.05), 'accel');
    }

    this.airborne = this.hAir || (A.ff && nowS - A.ffStart > 0.08);
  }

  avgJumpHeight() {
    if (!this.jumpHeights.length) return 0;
    return this.jumpHeights.reduce((a, b) => a + b, 0) / this.jumpHeights.length;
  }
}

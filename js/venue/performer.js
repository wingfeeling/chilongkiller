// 玩家端：把運動場、玩家位置、闖關狀態即時傳給現場觀眾
import * as THREE from 'three';
import { VenueLive } from './live.js';

const r3 = (x) => Math.round(x * 1000) / 1000;
const r4 = (x) => Math.round(x * 10000) / 10000;

export class PerformerLink {
  constructor(venue, engine, { name = '玩家', onViewers, onReplaced } = {}) {
    this.venue = venue; this.engine = engine; this.name = name;
    this.X = new THREE.Matrix4();       // AR 空間 → 場地座標
    this.active = false; this.final = null; this.viewers = 0;
    this._m = new THREE.Matrix4(); this._p = new THREE.Vector3(); this._q = new THREE.Quaternion(); this._s = new THREE.Vector3();
    this.live = new VenueLive(venue.id, 'performer')
      .on('open', () => { if (this.active) this._hello(); })
      .on('viewers', (m) => { this.viewers = m.n || 0; onViewers?.(this.viewers); })
      .on('replaced', () => { if (this.active) { this.active = false; clearInterval(this.timer); onReplaced?.(); } });
  }

  setAlignment(m) { this.X.fromArray(m); }

  _placement() {
    const root = this.engine.courseRoot;
    root.updateMatrixWorld(true);
    return this._m.multiplyMatrices(this.X, root.matrixWorld).elements.map(r4);
  }

  _hello() {
    const e = this.engine;
    this.live.send({ type: 'hello', name: this.name, course: e.def, anchor: { c: e.world.sc, r: e.world.sr }, placement: this._placement(), design: !!e.design, status: this._status() });
  }

  // 運動場放好（或設計模式開始）後呼叫
  start() {
    this.active = true; this.final = null;
    this._hello();
    clearInterval(this.timer);
    let n = 0;
    this.timer = setInterval(() => {
      if (!this.active) return;
      this._pose();
      if (++n % 6 === 0) this._sendStatus();
    }, 80);
  }

  _pose() {
    const e = this.engine;
    if (e.mode !== 'ar') return;
    this._m.compose(e.viewerPos, e.viewerQuat, this._s.set(1, 1, 1)).premultiply(this.X).decompose(this._p, this._q, this._s);
    const p = e.lastPlayer || {};
    this.live.send({
      type: 'pose', p: this._p.toArray().map(r3), q: this._q.toArray().map(r4),
      vy: r3(e.vy || 0), eye: r3(p.eye ?? 1.5), se: r3(p.standEye ?? 1.5), ab: !!p.airborne, air: !!p.air,
      tk: p.lastTakeoff != null && e.time != null ? r3(e.time - p.lastTakeoff) : 99, ph: e.phase,
    });
  }

  _status() {
    const e = this.engine;
    const live = ['run', 'paused', 'resuming', 'design'].includes(e.phase);
    const st = this.final || (live ? e._stats(e.time || 0) : null);
    return {
      type: 'status', phase: e.phase, hearts: e.hearts, maxHearts: st?.maxHearts ?? e.hearts, design: !!e.design,
      timeS: st ? r3(st.durationS) : 0, distanceM: st ? r3(st.distanceM) : 0,
      jumps: st?.jumps || 0, crouches: st?.crouches || 0, reaches: st?.reaches || 0,
    };
  }
  _sendStatus() { const s = this._status(); const k = JSON.stringify(s); if (k !== this.lastStatus || Date.now() - (this.lastStatusT || 0) > 3000) { this.lastStatus = k; this.lastStatusT = Date.now(); this.live.send(s); } }

  // 闖關結束時，把最後的成績固定下來
  finish(stats) { this.final = stats; this._sendStatus(); }
  // 再挑戰：成績歸零
  restart() { this.final = null; if (this.active) this._hello(); }

  // 設計模式改了物件
  courseChanged() {
    if (!this.active) return;
    clearTimeout(this.courseT);
    this.courseT = setTimeout(() => { const e = this.engine; this.live.send({ type: 'course', course: e.def, anchor: { c: e.world.sc, r: e.world.sr }, placement: this._placement() }); }, 400);
  }

  stop() {
    if (this.active) this.live.send({ type: 'bye' });
    this.active = false;
    clearInterval(this.timer); clearTimeout(this.courseT);
  }
  close() { this.stop(); setTimeout(() => this.live.close(), 300); }
}

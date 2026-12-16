import * as THREE from 'three';
import { GAME } from '../config.js';
import { marbleTexture, arrowTexture, alertTexture, glowTexture, countdownTexture } from './textures.js';

// 場外倒數牌：機關出發前顯示 3、2、1
function makeCountSprite(root) {
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: countdownTexture(3), transparent: true, depthTest: false, depthWrite: false }));
  sp.scale.set(0.6, 0.6, 1); sp.renderOrder = 10; sp.visible = false;
  root.add(sp);
  return sp;
}
function setCount(sp, n) { const tex = countdownTexture(n); if (sp.material.map !== tex) { sp.material.map = tex; sp.material.needsUpdate = true; } }

const trapMat = (p) => new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0.1, ...p, transparent: true, opacity: GAME.trapOpacity });

// 機關以「軌道座標」(u = 滾動方向, v = 橫向) 計算，再旋轉成關卡座標。
// axis 'x'：u = x, v = z；axis 'z'：u = -z（往前）, v = x
function frameOf(axis, world) {
  const B = world.bounds();
  if (axis === 'x') return { rotY: 0, uv: (x, z) => ({ u: x, v: z }), xz: (u, v) => ({ x: u, z: v }), uMin: B.minX, uMax: B.maxX };
  return { rotY: Math.PI / 2, uv: (x, z) => ({ u: -z, v: x }), xz: (u, v) => ({ x: v, z: -u }), uMin: -B.maxZ, uMax: -B.minZ };
}
const onLevel = (p, y) => Math.abs((p.y ?? 0) - y) < 0.6 && !p.air;

// ---------- 滾動大石球：在兩線道以上的通道中，朝玩家所在線道滾過來，要閃到另一條線道 ----------
class BallTrap {
  constructor(world, spec, root, emit) {
    const { frame, lanesV, uA, uB, sign, y, params } = spec;
    this.F = frame; this.emit = emit; this.y = y;
    this.def = params;
    const cs = world.cs;
    this.r = 0.4;
    this.speed = params.speed || 1.6;
    this.dir = sign;
    this.laneV = lanesV;
    this.minU = uA - cs / 2; this.maxU = uB + cs / 2;
    this.minV = Math.min(...lanesV) - cs / 2; this.maxV = Math.max(...lanesV) + cs / 2;
    this.u0 = this.dir > 0 ? Math.min(this.minU - 0.3, frame.uMin - 0.6) : Math.max(this.maxU + 0.3, frame.uMax + 0.6);
    this.u1 = this.dir > 0 ? this.maxU + 0.3 : this.minU - 0.3;
    this.g = new THREE.Group(); this.g.rotation.y = frame.rotY; this.g.position.y = y; root.add(this.g);
    this.cd = makeCountSprite(this.g);
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(this.r, 28, 20), trapMat({ map: marbleTexture() }));
    this.g.add(this.mesh);
    const len = this.maxU - this.minU;
    this.arrows = this.laneV.map((v) => {
      const tex = arrowTexture(); tex.repeat.set(len / 0.6, 1);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(len, 0.6), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
      m.rotation.set(-Math.PI / 2, 0, this.dir > 0 ? 0 : Math.PI);
      m.position.set((this.minU + this.maxU) / 2, 0.035, v);
      this.g.add(m);
      return m;
    });
    this.reset();
  }
  reset() {
    this.state = 'idle'; this.timer = 1.5; this.mesh.visible = false; this.hitDone = false; this.cd.visible = false; this.lastN = 0;
    this.arrows.forEach((a) => (a.visible = false));
  }
  inZone(q, m = 0) { return q.u > this.minU - m && q.u < this.maxU + m && q.v > this.minV - m && q.v < this.maxV + m; }
  update(dt, t, p) {
    this.timer -= dt;
    let res = null;
    const q = this.F.uv(p.x, p.z), here = onLevel(p, this.y);
    if (this.state === 'idle') {
      if (this.timer <= 0) {
        if (here && this.inZone(q, 2.5)) {
          this.state = 'warn'; this.timer = GAME.trapCountdown || 3; this.lastN = 0;
          if (this.inZone(q) && Math.random() < 0.75) {
            let best = 0;
            this.laneV.forEach((v, i) => { if (Math.abs(q.v - v) < Math.abs(q.v - this.laneV[best])) best = i; });
            this.lane = best;
          } else this.lane = Math.floor(Math.random() * this.laneV.length);
          this.arrows[this.lane].visible = true;
          this.mesh.visible = true; this.mesh.position.set(this.u0, this.r, this.laneV[this.lane]);
          this.cd.visible = true; this.cd.position.set(this.u0, this.r * 2 + 0.45, this.laneV[this.lane]);
        } else this.timer = 0.5;
      }
    } else if (this.state === 'warn') {
      const a = this.arrows[this.lane];
      a.material.opacity = 0.35 + 0.6 * Math.abs(Math.sin(t * 10));
      a.material.map.offset.x -= dt * 1.5;
      const n = Math.max(1, Math.ceil(this.timer));
      if (n !== this.lastN) { this.lastN = n; setCount(this.cd, n); if (here) this.emit?.('trapCount', { n, kind: 'ball' }); }
      this.cd.position.y = this.r * 2 + 0.45 + Math.abs(Math.sin(t * 6)) * 0.08;
      this.mesh.rotation.z = Math.sin(t * 14) * 0.08;
      if (here && this.inZone(q, 1)) res = { hint: `⚠️ 大石球 ${n} 秒後滾出來！快閃到另一條線道！`, pri: 3 };
      if (this.timer <= 0) {
        this.state = 'roll'; this.u = this.u0; this.hitDone = false;
        this.mesh.visible = true; a.visible = false; this.cd.visible = false;
        if (here) this.emit?.('ballRoll', { dur: Math.abs(this.u1 - this.u0) / this.speed });
      }
    } else if (this.state === 'roll') {
      const v = this.laneV[this.lane];
      this.u += this.dir * this.speed * dt;
      this.mesh.position.set(this.u, this.r, v);
      this.mesh.rotation.z -= (this.dir * this.speed * dt) / this.r;
      if (here && this.inZone(q, 0.5)) res = { hint: '🪨 大石球來了！閃開！', pri: 3 };
      if (here && !this.hitDone && Math.hypot(q.u - this.u, q.v - v) < this.r + 0.18) {
        this.hitDone = true;
        res = { hit: true, msg: '被大石球撞到了！' };
      }
      if ((this.dir > 0 && this.u >= this.u1) || (this.dir < 0 && this.u <= this.u1)) {
        this.state = 'idle'; this.timer = Math.max(0.8, (this.def.every || 4.5) - 1.3 - (this.maxU - this.minU) / this.speed);
        this.mesh.visible = false;
      }
    }
    return res;
  }
  markers(p) {
    if (!onLevel(p, this.y)) return [];
    if (this.state === 'roll') return [{ ...this.F.xz(this.u, this.laneV[this.lane]), color: '#8d6e63' }];
    if (this.state === 'warn') return [{ ...this.F.xz(this.u0, this.laneV[this.lane]), color: '#8d6e63', ring: true }];
    return [];
  }
}

// ---------- 刺刺滾輪：上半身高度從前方滾過來，要蹲下躲開 ----------
class RollerTrap {
  constructor(world, spec, root, emit) {
    const { frame, v, uA, uB, sign, y, params } = spec;
    this.F = frame; this.emit = emit; this.y = y; this.def = params;
    const cs = world.cs;
    this.speed = params.speed || 1.0;
    this.dir = sign;
    this.v = v;
    this.minU = uA - cs / 2; this.maxU = uB + cs / 2;
    this.u0 = this.dir > 0 ? Math.min(this.minU, frame.uMin - 0.5) : Math.max(this.maxU, frame.uMax + 0.5);
    this.u1 = this.dir > 0 ? this.maxU : this.minU;
    this.g = new THREE.Group(); this.g.rotation.y = frame.rotY; this.g.position.y = y; root.add(this.g);
    this.cd = makeCountSprite(this.g);
    this.len = cs * 0.95;
    this.group = new THREE.Group();
    this.wheel = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, this.len, 20), trapMat({ color: '#7b3cff', emissive: '#3a0ca3', emissiveIntensity: 0.4 }));
    body.rotation.x = Math.PI / 2;
    this.wheel.add(body);
    const spikeGeo = new THREE.ConeGeometry(0.045, 0.13, 10);
    const spikeMat = trapMat({ color: '#e0e0e0', metalness: 0.8, roughness: 0.2 });
    const rings = 6, per = 8;
    for (let i = 0; i < rings; i++) {
      const zz = -this.len / 2 + 0.07 + (i * (this.len - 0.14)) / (rings - 1);
      for (let k = 0; k < per; k++) {
        const a = (k / per) * Math.PI * 2 + (i % 2) * 0.4;
        const s = new THREE.Mesh(spikeGeo, spikeMat);
        s.position.set(Math.cos(a) * 0.17, Math.sin(a) * 0.17, zz);
        s.rotation.z = a - Math.PI / 2;
        this.wheel.add(s);
      }
    }
    for (const s of [-1, 1]) {
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.03, 20), trapMat({ color: '#ffd23f' }));
      cap.rotation.x = Math.PI / 2; cap.position.z = (s * this.len) / 2;
      this.wheel.add(cap);
    }
    this.group.add(this.wheel);
    this.g.add(this.group);
    this.reset();
  }
  reset() { this.state = 'idle'; this.timer = 2; this.group.visible = false; this.hitDone = false; this.cd.visible = false; this.lastN = 0; }
  inRow(q, m = 0) { return Math.abs(q.v - this.v) < 0.5 + m && q.u > this.minU - m && q.u < this.maxU + m; }
  update(dt, t, p) {
    this.timer -= dt;
    let res = null;
    const q = this.F.uv(p.x, p.z), here = onLevel(p, this.y);
    const h = (p.standEye || 1.5) - 0.02;
    if (this.state === 'idle') {
      if (this.timer <= 0) {
        if (here && this.inRow(q, 2.5)) {
          this.state = 'warn'; this.timer = GAME.trapCountdown || 3; this.lastN = 0;
          this.u = this.u0; this.group.visible = true; this.cd.visible = true;
        } else this.timer = 0.5;
      }
    } else if (this.state === 'warn') {
      this.wheel.rotation.z += dt * 14;
      this.group.position.set(this.u, h, this.v);
      const n = Math.max(1, Math.ceil(this.timer));
      if (n !== this.lastN) { this.lastN = n; setCount(this.cd, n); if (here) this.emit?.('trapCount', { n, kind: 'roller' }); }
      this.cd.position.set(this.u, h + 0.5 + Math.abs(Math.sin(t * 6)) * 0.08, this.v);
      if (here && this.inRow(q, 1)) res = { hint: `⚙️ 刺刺滾輪 ${n} 秒後出發！準備蹲下！`, pri: 3 };
      if (this.timer <= 0) {
        this.state = 'roll'; this.hitDone = false; this.cd.visible = false;
        if (here) this.emit?.('rollerRoll', { dur: Math.abs(this.u1 - this.u0) / this.speed });
      }
    } else if (this.state === 'roll') {
      this.u += this.dir * this.speed * dt;
      this.wheel.rotation.z += (this.dir < 0 ? 1 : -1) * dt * 8;
      this.group.position.set(this.u, h, this.v);
      const ahead = (q.u - this.u) * this.dir;
      if (here && this.inRow(q, 0.3) && ahead > -0.3 && ahead < 2.5) res = { hint: '⬇️ 蹲下！刺刺滾輪來了！', pri: 4 };
      if (here && !this.hitDone && Math.abs(q.u - this.u) < 0.28 && Math.abs(q.v - this.v) < 0.6 && p.eye > (p.standEye || 1.5) - 0.28) {
        this.hitDone = true;
        res = { hit: true, msg: '被刺刺滾輪打到了！記得蹲低一點！' };
      }
      if ((this.dir > 0 && this.u >= this.u1) || (this.dir < 0 && this.u <= this.u1)) {
        this.state = 'idle'; this.group.visible = false; this.cd.visible = false;
        this.timer = Math.max(1, (this.def.every || 5.5) - (this.maxU - this.minU) / this.speed);
      }
    }
    return res;
  }
  markers(p) { return this.group.visible && onLevel(p, this.y) ? [{ ...this.F.xz(this.u, this.v), color: '#7b3cff' }] : []; }
}

// ---------- 岩漿縫：要用跳的跨過去 ----------
class JumpGap {
  constructor(world, spec) {
    this.F = spec.frame; this.y = spec.y;
    const q = this.F.uv(spec.x, spec.z);
    this.u = q.u; this.v = q.v; this.half = 0.22; this.w = world.cs / 2 + 0.1;
    this.reset();
  }
  reset() { this.side = null; this.pending = null; }
  update(dt, t, p, active) {
    let res = null;
    if (!onLevel(p, this.y)) { this.side = null; return null; }
    const q = this.F.uv(p.x, p.z);
    const inV = Math.abs(q.v - this.v) < this.w;
    const du = q.u - this.u;
    if (inV) {
      const s = du > this.half ? 1 : du < -this.half ? -1 : 0;
      if (s !== 0) {
        if (this.side && s !== this.side && active) {
          const ok = p.airborne || t - p.lastTakeoff < 1.5;
          if (!ok) this.pending = t;
        }
        this.side = s;
      }
      if (Math.abs(du) < 1.4 && !p.airborne) res = { hint: '⬆️ 前面有岩漿縫，跳過去！', pri: 2 };
    } else if (Math.abs(q.v - this.v) > 1.5) this.side = null;
    if (this.pending != null) {
      if (p.lastTakeoff >= this.pending - 1.5) this.pending = null;
      else if (t - this.pending > 1.3) { this.pending = null; res = { hit: true, msg: '沒有跳過去，腳被岩漿燙到了！' }; }
    }
    return res;
  }
  markers() { return []; }
}

// ---------- 火球區：隨機落下火球，地上紅圈＋驚嘆號提示落點 ----------
class FireZone {
  constructor(world, spec, root, emit) {
    this.def = spec.params; this.emit = emit; this.y = spec.y;
    this.cs = world.cs;
    this.cells = spec.cells.map(([c, r]) => world.toLocal(c, r));
    this.warnDur = 1.6; this.fallDur = 0.7; this.height = 4;
    const alertTex = alertTexture(), glow = glowTexture();
    this.g = new THREE.Group(); this.g.position.y = spec.y; root.add(this.g);
    this.items = [];
    for (let i = 0; i < 5; i++) {
      const mark = new THREE.Group();
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.62, 40), new THREE.MeshBasicMaterial({ color: '#ff1f3d', transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      const fill = new THREE.Mesh(new THREE.CircleGeometry(0.5, 40), new THREE.MeshBasicMaterial({ color: '#ff1f3d', transparent: true, opacity: 0.22, depthWrite: false }));
      const bang = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.42), new THREE.MeshBasicMaterial({ map: alertTex, transparent: true, depthWrite: false }));
      bang.position.z = 0.002;
      mark.add(ring, fill, bang);
      mark.rotation.x = -Math.PI / 2;
      const floatBang = new THREE.Sprite(new THREE.SpriteMaterial({ map: alertTex, transparent: true, depthWrite: false }));
      floatBang.scale.set(0.32, 0.32, 1);
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.22, 18, 14), trapMat({ color: '#ff6a00', emissive: '#ff3300', emissiveIntensity: 1.2 }));
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: GAME.trapOpacity }));
      halo.scale.set(0.9, 0.9, 1);
      ball.add(halo);
      const burst = new THREE.Mesh(new THREE.SphereGeometry(0.5, 20, 14), new THREE.MeshBasicMaterial({ color: '#ffb020', transparent: true, opacity: 0.6, depthWrite: false }));
      this.g.add(mark, floatBang, ball, burst);
      this.items.push({ mark, ring, floatBang, ball, burst, state: 'free', t0: 0, x: 0, z: 0 });
    }
    this.reset();
  }
  reset() {
    this.timer = 0.6;
    this.items.forEach((it) => { it.state = 'free'; it.mark.visible = it.floatBang.visible = it.ball.visible = it.burst.visible = false; });
  }
  inZone(x, z, m = 0) {
    const h = this.cs / 2 + m;
    return this.cells.some((c) => Math.abs(x - c.x) < h && Math.abs(z - c.z) < h);
  }
  spawn(t, p) {
    const it = this.items.find((i) => i.state === 'free');
    if (!it) return;
    let x, z, tries = 0;
    do {
      if (Math.random() < 0.6 && this.inZone(p.x, p.z)) {
        const a = Math.random() * Math.PI * 2, d = Math.random() * 0.5;
        x = p.x + Math.cos(a) * d; z = p.z + Math.sin(a) * d;
      } else {
        const c = this.cells[Math.floor(Math.random() * this.cells.length)];
        x = c.x + (Math.random() - 0.5) * 0.7; z = c.z + (Math.random() - 0.5) * 0.7;
      }
      tries++;
    } while ((!this.inZone(x, z) || this.items.some((o) => o !== it && o.state === 'warn' && Math.hypot(o.x - x, o.z - z) < 0.9)) && tries < 8);
    if (!this.inZone(x, z)) return;
    Object.assign(it, { state: 'warn', t0: t, x, z });
    it.mark.position.set(x, 0.03, z); it.mark.visible = true;
    it.floatBang.position.set(x, 0.9, z); it.floatBang.visible = true;
    it.fell = false;
    this.emit?.('fireWarn', { near: Math.hypot(p.x - x, p.z - z) < 1 });
  }
  update(dt, t, p) {
    let res = null;
    const here = onLevel(p, this.y);
    this.timer -= dt;
    if (this.timer <= 0) {
      if (here && this.inZone(p.x, p.z, 1.2)) this.spawn(t, p);
      this.timer = (this.def.every || 1.1) * (0.7 + Math.random() * 0.6);
    }
    let danger = false;
    for (const it of this.items) {
      if (it.state === 'free') continue;
      const age = t - it.t0;
      const dist = Math.hypot(p.x - it.x, p.z - it.z);
      if (it.state === 'warn') {
        const pulse = 1 + 0.08 * Math.sin(age * 18);
        it.mark.scale.set(pulse, pulse, 1);
        it.ring.material.opacity = 0.6 + 0.4 * Math.abs(Math.sin(age * 9));
        it.floatBang.position.y = 0.9 + Math.sin(age * 8) * 0.08;
        if (here && dist < 0.75) danger = true;
        const fallStart = this.warnDur - this.fallDur;
        if (age > fallStart) {
          const u = Math.min(1, (age - fallStart) / this.fallDur);
          it.ball.visible = true;
          if (!it.fell) { it.fell = true; if (here) this.emit?.('fireFall', { dist }); }
          it.ball.position.set(it.x, 0.22 + this.height * (1 - u * u), it.z);
        }
        if (age >= this.warnDur) {
          it.state = 'boom'; it.t0 = t;
          it.mark.visible = it.floatBang.visible = it.ball.visible = false;
          it.burst.visible = true; it.burst.position.set(it.x, 0.1, it.z);
          if (here) this.emit?.('boom', { dist });
          if (here && dist < 0.6 && p.eye < 2.6) res = { hit: true, msg: '被火球砸中了！' };
        }
      } else if (it.state === 'boom') {
        const u = age / 0.45;
        it.burst.scale.setScalar(0.3 + u * 1.2);
        it.burst.material.opacity = 0.6 * (1 - u);
        if (u >= 1) { it.state = 'free'; it.burst.visible = false; }
      }
    }
    if (!res) {
      if (danger) res = { hint: '🔥 火球要掉下來了！快離開紅圈！', pri: 5 };
      else if (here && this.inZone(p.x, p.z, 0.3)) res = { hint: '☄️ 火球區！看地上的紅圈，躲開它！', pri: 1 };
    }
    return res;
  }
  markers(p) { return onLevel(p, this.y) ? this.items.filter((i) => i.state === 'warn').map((i) => ({ x: i.x, z: i.z, color: '#ff1f3d', ring: true })) : []; }
}

// ---------- 把關卡裡的機關格子組成機關 ----------
// 大石球：同一方向、連續的格子是一條線道；起訖相同、相鄰平行的線道合成一組（球會挑玩家所在的線道滾）
// 刺刺滾輪：同一方向、連續的格子是一條軌道
// 火球區：相連（上下左右、同高度）的火球格是一區
// 岩漿縫：每一格各自判定
const dirInfo = (r = 0) => ({ axis: r % 2 === 0 ? 'x' : 'z', sign: r === 0 || r === 1 ? 1 : -1 });

function runsOf(world, objs) {
  // 依（高度、軸向、方向、所在線）分組，找出連續區段
  const lines = new Map();
  for (const o of objs) {
    const { axis, sign } = dirInfo(o.r);
    const line = axis === 'x' ? o.z : o.x, along = axis === 'x' ? o.x : o.z;
    const k = `${o.y}|${axis}|${sign}|${line}`;
    if (!lines.has(k)) lines.set(k, { y: o.y, axis, sign, line, cells: [] });
    lines.get(k).cells.push({ along, o });
  }
  const runs = [];
  for (const L of lines.values()) {
    L.cells.sort((a, b) => a.along - b.along);
    let cur = null;
    for (const c of L.cells) {
      if (cur && c.along === cur.b + 1) { cur.b = c.along; continue; }
      cur = { y: L.y, axis: L.axis, sign: L.sign, line: L.line, a: c.along, b: c.along, params: c.o.p || {} };
      runs.push(cur);
    }
  }
  return runs;
}

function runSpec(world, run) {
  const frame = frameOf(run.axis, world);
  // 軌道起訖（u）與線道位置（v）
  const uvOf = (along, line) => {
    const p = run.axis === 'x' ? world.toLocal(along, line) : world.toLocal(line, along);
    return frame.uv(p.x, p.z);
  };
  const A = uvOf(run.a, run.line), Bp = uvOf(run.b, run.line);
  return { frame, uA: Math.min(A.u, Bp.u), uB: Math.max(A.u, Bp.u), v: A.v, sign: run.sign, y: run.y, params: run.params };
}

export function createTraps(world, root, emit) {
  const by = (t) => world.level.objects.filter((o) => o.t === t);
  const traps = [];
  // 大石球
  const balls = runsOf(world, by('ball')).map((r) => ({ ...runSpec(world, r), run: r }));
  const used = new Set();
  balls.forEach((b, i) => {
    if (used.has(i)) return;
    const group = [b]; used.add(i);
    let grew = true;
    while (grew) {
      grew = false;
      balls.forEach((c, j) => {
        if (used.has(j)) return;
        const same = c.run.y === b.run.y && c.run.axis === b.run.axis && c.run.sign === b.run.sign && c.run.a === b.run.a && c.run.b === b.run.b;
        if (same && group.some((g) => Math.abs(g.run.line - c.run.line) === 1)) { group.push(c); used.add(j); grew = true; }
      });
    }
    traps.push(new BallTrap(world, { ...b, lanesV: group.map((g) => g.v) }, root, emit));
  });
  // 刺刺滾輪
  for (const r of runsOf(world, by('roller'))) traps.push(new RollerTrap(world, runSpec(world, r), root, emit));
  // 火球區
  const fires = by('fire'), seen = new Set();
  const fkey = (o) => `${o.x},${o.y},${o.z}`;
  const fmap = new Map(fires.map((o) => [fkey(o), o]));
  for (const f of fires) {
    if (seen.has(fkey(f))) continue;
    const comp = [], stack = [f]; seen.add(fkey(f));
    while (stack.length) {
      const o = stack.pop(); comp.push(o);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const k = `${o.x + dx},${o.y},${o.z + dz}`;
        if (fmap.has(k) && !seen.has(k)) { seen.add(k); stack.push(fmap.get(k)); }
      }
    }
    traps.push(new FireZone(world, { y: f.y, cells: comp.map((o) => [o.x, o.z]), params: f.p || {} }, root, emit));
  }
  // 岩漿縫：r 是跨越的方向（1/3 = 往前後跨，0/2 = 往左右跨）
  for (const j of by('jump')) {
    const p = world.toLocal(j.x, j.z);
    traps.push(new JumpGap(world, { frame: frameOf((j.r || 0) % 2 === 0 ? 'x' : 'z', world), x: p.x, z: p.z, y: j.y }));
  }
  return traps;
}

import * as THREE from 'three';
import { GAME } from '../config.js';
import { LevelWorld } from '../level/world.js';
import { storeyOf, STOREY, LIMITS, stairPartner } from '../level/spec.js';
import { buildCourseScene } from './course-builder.js';
import { createTraps } from './traps.js';
import { MotionTracker } from './tracker.js';
import { PALETTE } from './textures.js';

const tmpV = new THREE.Vector3();
const tmpM = new THREE.Matrix4();
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

export class GameEngine {
  static async arSupported() {
    try { return !!(navigator.xr && (await navigator.xr.isSessionSupported('immersive-ar'))); }
    catch { return false; }
  }

  constructor(container, overlayRoot, handlers = {}) {
    this.container = container; this.overlayRoot = overlayRoot; this.h = handlers;
    const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1;
    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: !mobile, alpha: true, powerPreference: 'high-performance' }));
    r.setPixelRatio(Math.min(window.devicePixelRatio, mobile ? 1.5 : 2));
    // 手機記憶體不足時 WebGL 會被系統收回，這時提示玩家而不是整個畫面卡住
    r.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this._crash(new Error('3D 畫面被系統中斷（可能是手機記憶體不足）'));
    });
    r.setSize(window.innerWidth, window.innerHeight);
    r.xr.enabled = true;
    r.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(r.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.02, 80);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x9977cc, 1.7));
    const dl = new THREE.DirectionalLight(0xffffff, 1.4); dl.position.set(3, 8, 4); this.scene.add(dl);

    this.clock = new THREE.Clock();
    this.tracker = new MotionTracker();
    this.tracker.onEvent = (type, info) => { this.emit(type, info); this.h.onMotion?.(type, info); this._onMotion(type); };
    this.rt = 0;            // 真實時間（畫面動畫用，暫停時也會走）
    this.frozen = false;    // 暫停時遊戲時間停止
    this.lostSince = -1;
    this._onDeviceMotion = (e) => this.tracker.motion(performance.now() / 1000, e.accelerationIncludingGravity);
    this.mode = null; this.phase = 'idle';
    this.viewerPos = new THREE.Vector3(0, 1.6, 0);
    this.viewerQuat = new THREE.Quaternion();
    this.hearts = GAME.maxHearts;
    this.lastHint = null;
    this.hitPos = new THREE.Vector3();
    this.hit = null;
    this.errCount = 0;
    this.lastUiT = -1;
    this._dotColor = new THREE.Color();
    this.preview = { keys: {}, yaw: 0, pitch: 0, crouch: 0, crouchHeld: false, jumpV: 0, jumpY: 0, joy: { x: 0, y: 0 }, baseEye: 1.6 };
    this._buildHelpers();
    this._bindPreviewInput();
    window.addEventListener('resize', () => this._resize());
  }

  emit(type, data) { try { this.h.onSfx?.(type, data || {}); } catch (e) { console.warn(e); } }

  // ---------------- 輔助物件：準星、掃描點、運動場範圍框、預覽地板 ----------------
  _buildHelpers() {
    const ret = new THREE.Group();
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.12, 0.16, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
    const dot = new THREE.Mesh(new THREE.CircleGeometry(0.03, 16).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#ff4fa3' }));
    ret.add(ring, dot); ret.visible = false;
    this.reticle = ret; this.scene.add(ret);

    this.dotCap = 2000;
    this.dots = new THREE.InstancedMesh(new THREE.CircleGeometry(0.035, 8).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85 }), this.dotCap);
    this.dots.count = 0; this.dots.frustumCulled = false;
    this.scene.add(this.dots);

    this.previewEnv = new THREE.Group();
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 60).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#cdeccf', transparent: true, opacity: 0.55, depthWrite: false }));
    const grid = new THREE.GridHelper(60, 60, '#9fd3a5', '#b5dfb9'); grid.position.y = 0.001;
    this.previewEnv.add(ground, grid); this.previewEnv.visible = false;
    this.scene.add(this.previewEnv);
  }

  loadCourse(level, opts = {}) {
    if (this.courseRoot) { this.scene.remove(this.courseRoot); this.built?.dispose(); this.built = null; }
    if (this.footprint) this.scene.remove(this.footprint);
    this.def = level;
    this.design = !!opts.design;
    this.world = new LevelWorld(level);
    this.model = this.world;
    this.vy = this.world.start?.y ?? 0;
    this.focusStorey = null;
    this.undoStack = [];
    // courseRoot = 放在真實地面的錨點；levelShift = 整個關卡上下移動（上樓時關卡往下降，感覺自己上了一層樓）
    this.courseRoot = new THREE.Group();
    this.levelShift = new THREE.Group();
    this.courseRoot.add(this.levelShift);
    this._buildLevel();
    // 暫停時的「站回這裡」標記：綠色圓圈＋光柱
    const pm = new THREE.Group();
    const tol = GAME.resumeTolerance || 0.15;
    pm.add(new THREE.Mesh(new THREE.RingGeometry(tol, tol + 0.06, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#00e676', transparent: true, opacity: 0.95, depthWrite: false })));
    pm.add(new THREE.Mesh(new THREE.RingGeometry(0.45, 0.5, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.7, depthWrite: false })));
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.2, 12, 1, true), new THREE.MeshBasicMaterial({ color: '#00e676', transparent: true, opacity: 0.35, depthWrite: false }));
    beam.position.y = 1.1; pm.add(beam);
    pm.children.forEach((m) => (m.renderOrder = 5));
    pm.position.y = 0.04; pm.visible = false;
    this.pauseMark = pm; this.courseRoot.add(pm);
    // 設計模式：目標格子的游標
    const ghost = new THREE.Group();
    const box = new THREE.BoxGeometry(0.98, 0.98, 0.98);
    ghost.add(new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({ color: '#00e5ff' })));
    ghost.add(new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: '#00e5ff', transparent: true, opacity: 0.12, depthWrite: false })));
    ghost.visible = false;
    this.ghost = ghost; this.levelShift.add(ghost);
    this.courseRoot.visible = false;
    this.scene.add(this.courseRoot);

    // 放置時的範圍框
    const b = this.world.bounds();
    const fp = new THREE.Group();
    const pts = [[b.minX, b.minZ], [b.maxX, b.minZ], [b.maxX, b.maxZ], [b.minX, b.maxZ], [b.minX, b.minZ]].map(([x, z]) => new THREE.Vector3(x, 0.02, z));
    fp.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: '#00f0ff' })));
    const fill = new THREE.Mesh(new THREE.PlaneGeometry(b.maxX - b.minX, b.maxZ - b.minZ).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: '#00f0ff', transparent: true, opacity: 0.12, depthWrite: false }));
    fill.position.set((b.minX + b.maxX) / 2, 0.01, (b.minZ + b.maxZ) / 2);
    fp.add(fill);
    // 迷宮預覽（只畫入口那一層可以走的格子）
    const tile = new THREE.PlaneGeometry(this.world.cs * 0.9, this.world.cs * 0.9).rotateX(-Math.PI / 2);
    const tmat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.35, depthWrite: false });
    for (let r = 0; r < this.world.rows; r++) for (let c = 0; c < this.world.cols; c++) {
      if (!this.world.isSafe(this.world.surfaceAt(c, r, this.vy))) continue;
      const p = this.world.toLocal(c, r);
      const m = new THREE.Mesh(tile, tmat); m.position.set(p.x, 0.015, p.z); fp.add(m);
    }
    fp.visible = false;
    this.footprint = fp; this.scene.add(fp);
  }

  // 重建關卡模型與機關（設計模式每次修改後呼叫）
  _buildLevel() {
    if (this.built) { this.levelShift.remove(this.built.root); this.built.dispose(); }
    if (this.trapRoot) this.levelShift.remove(this.trapRoot);
    this.built = buildCourseScene(this.world);
    this.levelShift.add(this.built.root);
    this.trapRoot = new THREE.Group();
    this.levelShift.add(this.trapRoot);
    this.traps = createTraps(this.world, this.trapRoot, (type, d) => this.emit(type, d));
    const s = storeyOf(this.vy || 0);
    this.focusStorey = null;
    this._focus(s);
  }

  _focus(s) {
    if (this.focusStorey === s) return;
    this.focusStorey = s;
    this.built?.setFocus(s);
    this.traps?.forEach((tr) => { if (tr.g) tr.g.visible = storeyOf(tr.y) === s; });
    this.h.onStorey?.(s, this.world.storeyRange());
  }

  // ---------------- 啟動 ----------------
  // opts.anchor：場地模式，先在 AR 裡記錄 QR 立牌位置，再放運動場（finishAnchor）
  async startAR(opts = {}) {
    const session = await navigator.xr.requestSession('immersive-ar', {
      // hit-test 改成「有就用」：沒有也能直接把運動場放在玩家前方
      optionalFeatures: ['hit-test', 'dom-overlay'],
      domOverlay: { root: this.overlayRoot },
    });
    this.renderer.xr.setReferenceSpaceType('local');
    await this.renderer.xr.setSession(session);
    this.session = session;
    const viewer = await session.requestReferenceSpace('viewer');
    try { this.hitSource = await session.requestHitTestSource({ space: viewer }); }
    catch (e) { console.warn('hit-test 無法使用，改用手機高度估計地面', e); this.hitSource = null; }
    session.addEventListener('end', () => {
      this.hitSource = null; this.session = null;
      const wasActive = this.mode === 'ar';
      this._halt();
      if (wasActive) this.h.onSessionEnd?.();
    });
    this.mode = 'ar';
    this.lostSince = -1;
    window.addEventListener('devicemotion', this._onDeviceMotion);
    this.scene.background = null;
    this.previewEnv.visible = false;
    this.renderer.domElement.style.filter = '';
    // AR 時畫面由相機＋XR 圖層繪製；網頁上的畫布要藏起來，否則會蓋住相機畫面
    this.renderer.domElement.style.visibility = 'hidden';
    if (opts.anchor) { this.phase = 'anchor'; if (this.courseRoot) this.courseRoot.visible = false; }
    else this._beginPlace();
    this.renderer.setAnimationLoop((time, frame) => this._loop(frame));
  }

  // 場地定位：目前手機（鏡頭）的姿勢，column-major 16 個數；追蹤中斷時回傳 null
  viewerMatrix() {
    if (this.mode !== 'ar' || this.lostSince >= 0) return null;
    return tmpM.compose(this.viewerPos, this.viewerQuat, tmpV.set(1, 1, 1)).toArray();
  }
  finishAnchor() { if (this.phase === 'anchor') this._beginPlace(); }

  startPreview() {
    this.mode = 'preview';
    this.renderer.domElement.style.visibility = '';
    this.scene.background = new THREE.Color('#bfe9ff');
    this.previewEnv.visible = true;
    const pv = this.preview;
    pv.yaw = 0; pv.pitch = -0.12; pv.crouch = 0; pv.jumpY = 0; pv.jumpV = 0;
    this.camera.position.set(0, pv.baseEye, 2.2);
    this._beginPlace();
    this.renderer.setAnimationLoop((time, frame) => this._loop(frame));
  }

  _halt() {
    this.renderer.setAnimationLoop(null);
    window.removeEventListener('devicemotion', this._onDeviceMotion);
    this.frozen = false;
    if (this.pauseMark) this.pauseMark.visible = false;
    this.mode = null; this.phase = 'idle';
    if (this.courseRoot) this.courseRoot.visible = false;
    if (this.footprint) this.footprint.visible = false;
    this.reticle.visible = false; this.dots.count = 0;
    this.renderer.domElement.style.visibility = '';
    this._setGray(false);
  }

  _crash(err) {
    console.error(err);
    const s = this.session;
    const cb = this.h.onError;
    this.mode = null;
    this._halt();
    if (s) s.end().catch(() => {});
    cb?.(err);
  }

  stop() {
    const s = this.session;
    this.mode = null;
    this._halt();
    if (s) s.end().catch(() => {});
  }

  // ---------------- 放置運動場（不掃描，直接放）----------------
  // 平地與淨空交給玩家依安全須知自行確認。手機有偵測到地面就用偵測到的高度，
  // 偵測不到就用「手機高度往下約 1.4 公尺」估計地面，運動場放在玩家前方。
  _beginPlace() {
    this.phase = 'place';
    this.scan = { floorYs: [] };
    this.dots.count = 0; this.dots.visible = false;
    if (this.courseRoot) this.courseRoot.visible = false;
  }

  floorY() {
    const a = this.scan?.floorYs;
    if (a && a.length) { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }
    return this.mode === 'ar' ? this.viewerPos.y - (GAME.assumedPhoneHeight || 1.4) : 0;
  }

  _updatePlace() {
    const fp = this.footprint;
    let aimed = null; // 預覽模式沒有準星
    if (this.mode === 'ar') {
      const f = tmpV.set(0, 0, -1).applyQuaternion(this.viewerQuat);
      const yaw = Math.atan2(-f.x, -f.z);
      const h = this.hit;
      aimed = !!h;
      if (h) {
        const a = this.scan.floorYs;
        a.push(h.y); if (a.length > 120) a.shift();
        fp.position.set(h.x, this.floorY(), h.z);
      } else {
        // 沒對到地面：放在玩家面對方向前方 1.5 公尺
        const d = GAME.placeAhead || 1.5;
        fp.position.set(this.viewerPos.x - Math.sin(yaw) * d, this.floorY(), this.viewerPos.z - Math.cos(yaw) * d);
      }
      fp.rotation.set(0, yaw, 0);
      fp.visible = true;
    } else {
      fp.position.set(0, 0, 0); fp.rotation.set(0, 0, 0); fp.visible = true;
    }
    this.placeValid = true;
    const now = this.time || 0;
    if (now - this.lastUiT > 0.2) { this.lastUiT = now; this.h.onPlaceUpdate?.({ valid: true, aimed }); }
  }

  confirmPlace() {
    if (this.phase !== 'place' || !this.placeValid) return false;
    this.courseRoot.position.copy(this.footprint.position);
    this.courseRoot.rotation.copy(this.footprint.rotation);
    this.courseRoot.visible = true;
    this.footprint.visible = false; this.reticle.visible = false; this.dots.visible = false;
    this._resetRun();
    this.emit('place');
    if (this.design) { this.startDesign(); this.h.onDesignStart?.(); return true; }
    this.phase = 'ready';
    this.h.onPlaced?.();
    return true;
  }

  rescan() { this.footprint.visible = false; this._beginPlace(); }

  // ---------------- 闖關流程 ----------------
  _resetRun() {
    this.hearts = GAME.maxHearts;
    this.invulnUntil = 0;
    this.lavaT = 0;
    const st = this.world.start;
    this.vy = st?.y ?? 0; this.vv = 0; this.air = false; this.bouncing = false; this.transit = null;
    this.lastStandH = this.vy; this.off = null; this.lastSafe = null; this.curCell = null; this.standT = {};
    this.lastCell = st ? { c: st.x, r: st.z, h: st.y } : null;
    this.tracker.reset();
    this.traps.forEach((tr) => tr.reset());
    this._setGray(false);
    this.lastHint = null;
    this.frozen = false; this.pausePos = null;
    if (this.pauseMark) this.pauseMark.visible = false;
    this.levelShift.position.y = -this.vy;
    this.focusStorey = null; this._focus(storeyOf(this.vy));
    this.h.onLava?.(false);
    this.h.onHearts?.(this.hearts, null);
  }

  arm() { if (this.phase === 'ready') this.phase = 'armed'; }

  retry() {
    if (!this.world) return;
    this._resetRun();
    this.phase = 'ready';
    this.h.onPlaced?.();
  }

  _startRun(t) {
    this.phase = 'run';
    this.runStart = t;
    this.tracker.start();
    const st = this.world.start;
    this.lastCell = st ? { c: st.x, r: st.z, h: st.y } : null;
    this.emit('start');
    this.h.onRunStart?.();
  }

  // ---------------- 暫停 ----------------
  // 暫停：計時和機關全部停止，記下玩家位置；要站回原位（誤差 15 公分內）才能繼續
  pause(reason = 'user') {
    if (this.phase === 'resuming') { this.phase = 'paused'; this.h.onPause?.(reason); return true; }
    if (this.phase !== 'run') return false;
    const p = this._player();
    this.pausePos = { x: p.x, z: p.z };
    this.pauseMark.position.set(p.x, 0.04, p.z); this.pauseMark.visible = true;
    this.phase = 'paused'; this.frozen = true; this.lastPauseUi = -1;
    if (this.off) { this.off = null; this.h.onLava?.(false); }
    this.lastHint = ''; this.h.onHint?.('');
    this.emit('pause');
    this.h.onPause?.(reason);
    return true;
  }

  requestResume() {
    if (this.phase !== 'paused' || !this.pauseOk) return false;
    this.phase = 'resuming'; this.resumeEnd = performance.now() / 1000 + (GAME.resumeCountdown || 3); this.lastCdN = 0;
    return true;
  }

  _updatePaused(dt) {
    const p = this._player();
    this.lastPlayer = p;
    const dx = this.pausePos.x - p.x, dz = this.pausePos.z - p.z;
    const dist = Math.hypot(dx, dz);
    const h = p.heading;
    // 換算成玩家面對方向的「前後、左右」
    const fwd = dx * Math.sin(h) - dz * Math.cos(h);
    const right = dx * Math.cos(h) + dz * Math.sin(h);
    const ok = dist <= (GAME.resumeTolerance || 0.15) && !this.trackingLost;
    this.pauseOk = ok;
    this.pauseMark.children[0].material.color.set(ok ? '#00e676' : '#ffd23f');
    this.pauseMark.children[1].material.opacity = 0.4 + 0.4 * Math.abs(Math.sin(this.rt * 4));
    let cd = 0;
    if (this.phase === 'resuming') {
      if (!ok) {
        this.phase = 'paused';
        this.emit('resumeCancel');
        this.h.onPauseUpdate?.({ dist, fwd, right, ok, cd: 0, cancelled: true, lost: this.trackingLost });
        return;
      }
      this.resumeCd = this.resumeEnd - performance.now() / 1000; // 用真實時間倒數，畫面卡頓也準
      cd = Math.max(1, Math.ceil(this.resumeCd));
      if (cd !== this.lastCdN) { this.lastCdN = cd; this.emit('resumeCount', { n: cd }); }
      if (this.resumeCd <= 0) {
        this.phase = 'run'; this.frozen = false;
        this.pauseMark.visible = false;
        this.tracker.resume();
        this.invulnUntil = (this.time || 0) + 1.0; // 恢復後 1 秒保護時間
        this.emit('resume');
        this.h.onResume?.();
        return;
      }
    }
    if (this.rt - this.lastPauseUi > 0.12 || this.phase === 'resuming') {
      this.lastPauseUi = this.rt;
      this.h.onPauseUpdate?.({ dist, fwd, right, ok, cd, lost: this.trackingLost });
    }
    this.h.onFrame?.(p, [{ x: this.pausePos.x, z: this.pausePos.z, color: ok ? '#00e676' : '#ffd23f', ring: true }]);
  }

  _player() {
    const pos = this.mode === 'ar' ? this.viewerPos : this.camera.position;
    const q = this.mode === 'ar' ? this.viewerQuat : this.camera.quaternion;
    this.courseRoot.updateMatrixWorld();
    const l = this.courseRoot.worldToLocal(tmpV.copy(pos));
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(q).applyQuaternion(this.courseRoot.quaternion.clone().invert());
    // x, z：在關卡上的位置；eye：手機離真實地面的高度（跳、蹲判斷用）；y：玩家在關卡裡的虛擬高度（站在第幾層）
    return { x: l.x, z: l.z, eye: l.y, heading: Math.atan2(dir.x, -dir.z), y: this.vy || 0 };
  }

  _stats(t) {
    const tr = this.tracker;
    return {
      durationS: Math.max(0, t - (this.runStart ?? t)),
      distanceM: tr.distance, crouches: tr.crouches, jumps: tr.jumps, reaches: tr.reachCount,
      climbM: tr.climb, avgJumpH: tr.avgJumpHeight(),
      hearts: this.hearts, maxHearts: GAME.maxHearts,
    };
  }

  _damage(t, msg, force = false) {
    if (this.phase !== 'run' && this.phase !== 'design') return;
    if (!force && t < this.invulnUntil) return;
    this.hearts = Math.max(0, this.hearts - 1);
    this.invulnUntil = t + GAME.invulnSeconds;
    navigator.vibrate?.(220);
    this.emit('hit', { hearts: this.hearts });
    this.h.onHearts?.(this.hearts, msg);
    if (this.hearts <= 0) {
      if (this.design) this._designRefill();
      else this._fail(t, msg);
    }
  }

  _hurt(t, n, msg) {
    for (let i = 0; i < n && (this.phase === 'run' || this.phase === 'design'); i++) this._damage(t, msg, true);
  }

  // 設計模式不會因為血扣光就離開關卡，只是補滿
  _designRefill() {
    setTimeout(() => { if (this.phase === 'design') { this.hearts = GAME.maxHearts; this.h.onHearts?.(this.hearts, null); this.h.onToast?.('🛠️ 設計模式：愛心歸零，已自動補滿'); } }, 700);
  }

  _instantDeath(t, msg) {
    if (this.design) {
      this.hearts = 0;
      this.emit('hit', { hearts: 0 });
      this.h.onHearts?.(0, '（正式闖關會直接失敗）' + msg);
      this._designRefill();
      return;
    }
    this.hearts = 0;
    navigator.vibrate?.([200, 80, 400]);
    this.emit('hit', { hearts: 0 });
    this.h.onHearts?.(0, msg);
    this._fail(t, msg);
  }

  _fail(t, msg) {
    this.phase = 'fail';
    this.emit('fail');
    this._setGray(true);
    this.h.onFail?.(this._stats(t), msg);
  }

  _win(t) {
    this.phase = 'win';
    this.emit('win');
    navigator.vibrate?.([80, 60, 80, 60, 200]);
    this.h.onWin?.(this._stats(t));
  }

  // ---------------- 立體移動：樓梯、藤蔓、蘑菇、掉落 ----------------
  _transit(to, dur, kind) {
    const lo = this.world.minY - STOREY * 2, hi = this.world.maxY + STOREY * 2;
    to = Math.max(lo, Math.min(hi, to));
    this.transit = { from: this.vy, to, t0: this.time, dur, kind };
    this.air = false; this.vv = 0;
    this.invulnUntil = Math.max(this.invulnUntil || 0, this.time + dur + 0.3);
    this.emit(kind);
  }

  _bounce(h) {
    const p = this.lastPlayer, W = this.world, R = GAME.ledgeReach || 1.2;
    if (p) {
      const { c, r } = W.cellOf(p.x, p.z);
      if (W.surfaceBetween(c, r, this.vy + 0.05, this.vy + R + 0.05)) { this.emit('bonk'); this.h.onToast?.('💥 頭頂被擋住了，彈不起來！'); return; }
    }
    this.air = true; this.bouncing = true; this.bounceFrom = this.vy;
    this.vv = Math.sqrt(2 * GAME.gravity * Math.max(0.5, h));
    this.emit('bounce');
    this.h.onToast?.(`🍄 彈起來了！約 ${h} 公尺`);
  }

  // 跳、蹲、舉手：看玩家站在什麼物件上
  _onMotion(type) {
    if (!this.world || (this.phase !== 'run' && this.phase !== 'design')) return;
    if (this.transit || this.air) return;
    const p = this.lastPlayer; if (!p) return;
    const W = this.world, t = this.time;
    const { c, r } = W.cellOf(p.x, p.z);
    const here = W.surfaceAt(c, r, this.vy);
    const L = Math.round(this.vy);
    const vineHere = W.vineAt(c, r, this.vy);
    // 藤蔓：舉手（或跳）往上爬一格，蹲下往下爬一格
    if (vineHere && (type === 'reach' || type === 'jump')) {
      if (t - (this.lastClimbT ?? -9) < 0.6) return;
      this.lastClimbT = t;
      if (W.volumeAt(c, r, L)?.t === 'vine') return this._transit(L + 1, GAME.climbSeconds, 'climb');
      this.h.onToast?.('🌿 已經爬到藤蔓最上面了');
      return;
    }
    if (type === 'crouch' && (vineHere || W.vineAt(c, r, this.vy - 1)) && here?.t !== 'stairsDown') {
      if (W.vineAt(c, r, L - 1) || W.surfaceAt(c, r, L - 1)) { this.lastClimbT = t; return this._transit(L - 1, GAME.climbSeconds, 'climb'); }
    }
    if (here?.t === 'stairsUp' && type === 'jump') {
      if (!W.surfaceBelow(c, r, L + STOREY, 0.05) || W.surfaceBelow(c, r, L + STOREY, 0.05).y < L + 1) this.h.onToast?.('⚠️ 樓上這一格沒有地板，會掉下來喔！');
      return this._transit(L + STOREY, GAME.stairsSeconds, 'stairsUp');
    }
    if (here?.t === 'stairsDown' && type === 'crouch') return this._transit(L - STOREY, GAME.stairsSeconds, 'stairsDown');
    if (here?.t === 'mushroom' && type === 'jump') return this._bounce(GAME.mushroomBounce);
    // 自訂物件
    for (const o of [here, W.volumeAt(c, r, L)]) {
      const d = o && W.def(o.t);
      if (d && !d.builtin) this._runOps(d, type, t);
    }
  }

  // 自訂物件的效果（只能用登記好的幾種，安全）
  _runOps(d, on, t, filter = null) {
    for (const tg of d.triggers || []) {
      if (tg.on !== on || (filter && !filter(tg))) continue;
      const v = tg.value ?? 1;
      switch (tg.do) {
        case 'bounce': this._bounce(v); return;
        case 'up': this._transit(Math.round(this.vy) + Math.round(v) * STOREY, GAME.stairsSeconds, 'stairsUp'); return;
        case 'down': this._transit(Math.round(this.vy) - Math.round(v) * STOREY, GAME.stairsSeconds, 'stairsDown'); return;
        case 'climb': this._transit(Math.round(this.vy) + Math.round(v), GAME.climbSeconds * Math.max(1, Math.abs(v)), 'climb'); return;
        case 'teleport': { const dy = Math.round(tg.to?.[1] ?? v); if (dy) this._transit(Math.round(this.vy) + dy, GAME.stairsSeconds, dy > 0 ? 'stairsUp' : 'stairsDown'); return; }
        case 'damage': this._hurt(t, Math.max(1, Math.round(v)), tg.msg || `碰到${d.name}了！`); break;
        case 'kill': this._instantDeath(t, tg.msg || `碰到${d.name}，闖關失敗！`); return;
        case 'heal': this.hearts = Math.min(GAME.maxHearts, this.hearts + Math.max(1, Math.round(v))); this.h.onHearts?.(this.hearts, null); this.h.onToast?.(tg.msg || `❤️ 補了 ${v} 顆心`); break;
        case 'message': this.h.onToast?.(tg.msg || d.name); break;
      }
    }
  }

  _land(s, t, p, how = 'fall') {
    this.air = false; this.vv = 0; this.vy = s.y; this.bouncing = false;
    const lost = storeyOf(this.lastStandH) - storeyOf(this.vy);
    this.emit('land', { hard: lost > 0 });
    this.lastStandH = this.vy;
    this.lastSafe = { x: p.x, z: p.z };
    this.lastCell = null;
    if (how === 'ledge') this.h.onToast?.('🧗 攀上去了！');
    if (lost > 0) this._hurt(t, lost, lost > 1 ? `從 ${lost} 層樓高摔下來了！` : '掉下一層樓，摔痛了！');
  }

  _vertical(dt, t, p) {
    const W = this.world;
    if (this.transit) {
      const tr = this.transit;
      const k = Math.min(1, (t - tr.t0) / tr.dur);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      this.vy = tr.from + (tr.to - tr.from) * e;
      if (k >= 1) {
        this.vy = tr.to; this.transit = null;
        this.lastCell = null; this.lastSafe = { x: p.x, z: p.z };
        const { c, r } = W.cellOf(p.x, p.z);
        if (W.isSafe(W.surfaceAt(c, r, this.vy)) || W.vineAt(c, r, this.vy)) this.lastStandH = this.vy;
      }
      return;
    }
    if (!this.air) return;
    const prev = this.vy;
    const g = this.design && !this.bouncing ? 0 : GAME.gravity;
    this.vv -= g * dt;
    this.vy += this.vv * dt;
    const { c, r } = W.cellOf(p.x, p.z);
    if (W.inGrid(c, r)) {
      const R = GAME.ledgeReach || 1.2;
      // 往上飛的時候，頭頂（腳 + 伸手高度）碰到這一欄的物件就被擋住，不能穿過樓上的地板。
      // 要先移到頭頂沒有東西的地方再往上飛，掉下來之前再走到有地板的地方，才會站上去。
      if (this.vv > 0) {
        const ceil = W.surfaceBetween(c, r, prev + R - 1e-6, this.vy + R);
        if (ceil) {
          this.vy = ceil.y - R - 0.02; this.vv = 0;
          this.emit('bonk');
          if (this.rt - (this.lastBonkT ?? -9) > 1.5) { this.lastBonkT = this.rt; this.h.onToast?.('💥 頭頂被上面的物件擋住了！先移到上方沒有東西的地方'); }
        }
      }
      // 往旁邊移到有地板的那一欄、地板在伸手範圍內：伸手攀上去（從正下方往上穿不會走到這裡，會先被上面擋住）
      if (this.vv < 2.5) {
        const ledge = W.surfaceBetween(c, r, this.vy, this.vy + (GAME.ledgeReach || 1.2));
        if (ledge && W.isSafe(ledge) && ledge.y > this.vy) return this._land(ledge, t, p, 'ledge');
      }
      if (this.vv <= 0) {
        const s = W.surfaceBetween(c, r, this.vy - 1e-6, prev + 1e-6);
        if (s) return this._land(s, t, p);
        if (W.vineAt(c, r, this.vy) && !this.bouncing) { this.air = false; this.vv = 0; this.vy = Math.round(this.vy); return; }
      }
    }
    if (this.design && this.bouncing && this.vv <= 0 && this.vy <= this.bounceFrom) {
      // 設計模式：彈完回到起跳高度，g 回到 0
      this.vy = this.bounceFrom; this.air = false; this.vv = 0; this.bouncing = false;
      return;
    }
    if (this.vy < W.minY - STOREY) {
      if (this.design) { this.air = false; this.vv = 0; this.vy = W.start?.y ?? 0; this.h.onToast?.('🛠️ 掉出關卡了，回到入口的高度'); }
      else this._instantDeath(t, '掉進無底洞了！');
    }
  }

  // 站著時：腳下是什麼？沒有東西就開始往下掉
  _standing(p, consider) {
    const W = this.world;
    const res = W.resolve(p.x, p.z, this.vy, GAME.edgeTolerance);
    const vine = res.kind !== 'outside' && W.vineAt(res.c, res.r, this.vy);
    res.vine = vine;
    if (res.kind === 'empty' && !vine) {
      if (this.design) { consider({ text: '🛠️ 設計模式 g = 0：腳下沒有地板，飄在空中', pri: 1 }); res.hover = true; }
      else {
        this.air = true; this.vv = 0; this.bouncing = false;
        this.emit('fall');
        return null;
      }
    }
    if (res.kind === 'safe' || vine) this.lastStandH = this.vy;
    return res;
  }

  // 離開地板的判定：走到關卡外、踩進岩漿
  _ground(t, dt, p, res, consider) {
    const W = this.world;
    const lim = GAME.offPathDeathDist || 2;
    const bad = !res.vine && (res.kind === 'lava' || res.kind === 'outside');
    if (bad) {
      if (!this.off) {
        this.off = { x: this.lastSafe?.x ?? p.x, z: this.lastSafe?.z ?? p.z, kind: res.kind };
        this.lavaT = 0; this.h.onLava?.(true); this.emit('lava');
      }
      if (res.kind === 'outside') this.off.kind = 'outside';
      const d = Math.hypot(p.x - this.off.x, p.z - this.off.z);
      if (d >= lim) {
        const msg = this.off.kind === 'outside' ? `走出運動場外 ${lim} 格，判定為作弊，闖關失敗！` : `在岩漿裡移動 ${lim} 格，想穿越岩漿，被岩漿吞沒了！`;
        if (this.design) {
          if (!this.off.warned) { this.off.warned = true; this._instantDeath(t, msg); }
        } else { this._instantDeath(t, msg); return; }
      }
      this.lavaT += dt;
      const left = Math.max(0, lim - d).toFixed(1);
      consider({ text: res.kind === 'outside' ? `🚫 你走出運動場了！快回去（再走 ${left} 公尺就失敗）` : `🔥 你踩進岩漿了！快回到原本的步道（再走 ${left} 公尺就失敗）`, pri: 6 });
      if (this.lavaT >= GAME.lavaBurnSeconds) { this.lavaT = 0; this._damage(t, res.kind === 'outside' ? '在運動場外待太久了！' : '在岩漿裡待太久，被燙傷了！', true); }
      return;
    }
    if (this.off) {
      this.off = null; this.h.onLava?.(false);
      const lc = this.lastCell;
      if (res.kind === 'safe' && lc && lc.h === this.vy && W.graphDist(lc, res, this.vy, 3) > 2) {
        this._instantDeath(t, '從岩漿直接穿越到別條路，被岩漿吞沒了！');
        if (!this.design) return;
      }
    }
    if (res.kind === 'safe' || res.vine || res.hover) {
      this.lastCell = { c: res.c, r: res.r, h: this.vy };
      this.lastSafe = { x: p.x, z: p.z };
    }
  }

  // 自訂物件：走進來／站著觸發
  _cellTriggers(t, dt, p) {
    const W = this.world;
    const { c, r } = W.cellOf(p.x, p.z);
    const L = Math.round(this.vy);
    const key = `${c},${L},${r}`;
    const objs = [W.surfaceAt(c, r, this.vy), W.volumeAt(c, r, L)].filter(Boolean);
    const entered = key !== this.curCell;
    if (entered) { this.curCell = key; this.standT = {}; }
    for (const o of objs) {
      const d = W.def(o.t);
      if (!d || d.builtin) continue;
      if (entered) this._runOps(d, 'enter', t);
      for (const [i, tg] of (d.triggers || []).entries()) {
        if (tg.on !== 'stand') continue;
        this.standT[i] = (this.standT[i] || 0) + dt;
        if (this.standT[i] >= (tg.every || 2)) { this.standT[i] = 0; this._runOps(d, 'stand', t, (x) => x === tg); }
      }
    }
  }

  _updateGame(dt, t) {
    const p = this._player();
    this.tracker.update(t, p.x, p.eye, p.z);
    p.standEye = this.tracker.standEye ?? 1.5;
    p.airborne = this.tracker.airborne;
    p.lastTakeoff = this.tracker.lastTakeoff;
    p.air = this.air || !!this.transit;
    this.lastPlayer = p;

    let hint = null;
    const consider = (h) => { if (h && (!hint || h.pri > hint.pri)) hint = h; };
    const active = this.phase === 'run' || this.phase === 'design';
    if (['ready', 'armed', 'run', 'design'].includes(this.phase)) {
      for (const tr of this.traps) {
        const r = tr.update(dt, t, p, active);
        if (!r) continue;
        if (r.hit && active) this._damage(t, r.msg);
        if (r.hint) consider({ text: r.hint, pri: r.pri || 1 });
      }
    }
    if (this.phase === 'armed') {
      const c = this.world.cellOf(p.x, p.z), st = this.world.start;
      if (st && c.c === st.x && c.r === st.z) this._startRun(t);
      else consider({ text: '🎪 走進入口拱門，開始計時！', pri: 0 });
    }
    if (active) {
      this._vertical(dt, t, p);
      if (this.phase === 'run' || this.phase === 'design') {
        if (this.transit) consider({ text: { stairsUp: '⬆️ 上樓中…', stairsDown: '⬇️ 下樓中…', climb: '🌿 爬藤蔓中…' }[this.transit.kind] || '…', pri: 8 });
        else if (this.air) consider({ text: this.bouncing ? (this.vv > 0 ? '🍄 飛起來了！往要降落的地方走' : '🍄 降落中…') : '😱 腳下沒有地板，往下掉了！', pri: 8 });
        else {
          const res = this._standing(p, consider);
          if (res) this._ground(t, dt, p, res, consider);
          if ((this.phase === 'run' || this.phase === 'design') && res && !this.air && !this.transit) {
            this._cellTriggers(t, dt, p);
            if (res.vine && !this.design) consider({ text: '🌿 抓著藤蔓：手機舉高再放下往上爬，蹲下往下爬', pri: 2 });
            const W = this.world, here = res.kind === 'safe' ? res.obj : null;
            if (here?.t === 'stairsUp') consider({ text: '🔼 上樓樓梯：跳一下就上樓！', pri: 2 });
            if (here?.t === 'stairsDown') consider({ text: '🔽 下樓樓梯：蹲下就下樓！', pri: 2 });
            if (here?.t === 'mushroom') consider({ text: '🍄 彈跳蘑菇：跳一下彈起來！', pri: 2 });
            const g = W.goal;
            const c = W.cellOf(p.x, p.z);
            if (this.phase === 'run' && g && c.c === g.x && c.r === g.z && Math.abs(this.vy - g.y) < 0.1) this._win(t);
          }
        }
      }
    }
    // 整個關卡跟著虛擬高度上下移動
    this.levelShift.position.y = -this.vy;
    this._focus(storeyOf(this.vy + 0.01));
    if (this.phase === 'design') this._updateGhost();
    const text = ['run', 'armed', 'design'].includes(this.phase) ? hint?.text || '' : '';
    if (text !== this.lastHint) { this.lastHint = text; this.h.onHint?.(text); }
    if (this.phase === 'run') this.h.onTick?.(this._stats(t));
    if (this.phase === 'design' && this.rt - (this.lastDesignUi || 0) > 0.15) { this.lastDesignUi = this.rt; this.h.onDesignTick?.(this.designTarget(), this.vy); }
    this.h.onFrame?.(p, this.traps.flatMap((tr) => tr.markers(p)));
  }

  // ---------------- 設計模式（沙盒） ----------------
  // 設計者自己在場地裡走，對著「腳下」或「前方一格」放物件；g = 0，可以用飄浮鍵上下移動
  startDesign() {
    this.edit = this.edit || { where: 'front', dy: 0 };
    this.phase = 'design';
    this.tracker.reset();
    this.tracker.start();
    this.runStart = this.time || 0;
    this.hearts = GAME.maxHearts; this.h.onHearts?.(this.hearts, null);
  }

  // 設計模式的運動量（結束設計時記錄）
  designStats() { return this.phase === 'design' ? this._stats(this.time || 0) : null; }

  designTarget() {
    const p = this.lastPlayer; if (!p || !this.world) return null;
    const { c, r } = this.world.cellOf(p.x, p.z);
    let tc = c, tr = r;
    if (this.edit?.where === 'front') {
      const fx = Math.sin(p.heading), fz = -Math.cos(p.heading);
      if (Math.abs(fx) > Math.abs(fz)) tc += Math.sign(fx); else tr += Math.sign(-fz);
    }
    const y = Math.round(this.vy) + (this.edit?.dy || 0);
    const inGrid = this.world.inGrid(tc, tr) && y >= LIMITS.minStorey * STOREY && y < (LIMITS.maxStorey + 1) * STOREY;
    const cell = this.world.cell(tc, y, tr);
    return { c: tc, r: tr, y, inGrid, surface: cell?.surface || null, volume: cell?.volume || null };
  }

  _updateGhost() {
    const tg = this.designTarget();
    if (!tg) { this.ghost.visible = false; return; }
    const p = this.world.toLocal(tg.c, tg.r);
    this.ghost.visible = true;
    this.ghost.position.set(p.x, tg.y + 0.5, p.z);
    const col = tg.inGrid ? '#00e5ff' : '#ff3d5a';
    this.ghost.children[0].material.color.set(col); this.ghost.children[1].material.color.set(col);
    this.ghost.children[1].material.opacity = 0.1 + 0.08 * Math.abs(Math.sin(this.rt * 4));
  }

  _pushUndo() { this.undoStack.push(JSON.stringify(this.def.objects)); if (this.undoStack.length > 60) this.undoStack.shift(); }
  _edited() { this.world.rebuild(); this._buildLevel(); this.h.onLevelChange?.(this.def); }

  designPlace(type, rot = 0) {
    const tg = this.designTarget();
    if (!tg || !tg.inGrid) return '這裡超出關卡範圍了';
    const d = this.world.def(type);
    if (!d) return '找不到這種物件';
    this._pushUndo();
    const objs = this.def.objects;
    const keep = objs.filter((o) => {
      if (d.unique && o.t === type) return false;
      if (o.x === tg.c && o.z === tg.r && o.y === tg.y && (this.world.def(o.t)?.slot || 'surface') === d.slot) return false;
      return true;
    });
    const o = { t: type, x: tg.c, y: tg.y, z: tg.r };
    if (d.rotatable && rot) o.r = rot;
    keep.push(o);
    // 樓梯成對：樓上（或樓下）同一格自動放另一半
    const q = stairPartner(o);
    let note = null;
    if (q) {
      if (q.y < LIMITS.minStorey * STOREY || q.y > (LIMITS.maxStorey + 1) * STOREY - 1) note = '已經是最高（最低）層，另一半樓梯放不下';
      else {
        const blocker = keep.find((v) => v.x === q.x && v.y === q.y && v.z === q.z && (this.world.def(v.t)?.slot || 'surface') === 'surface');
        if (blocker && (blocker.t === 'start' || blocker.t === 'goal')) note = `另一半樓梯的位置是${blocker.t === 'start' ? '入口' : '終點'}，沒有自動放`;
        else {
          if (blocker) keep.splice(keep.indexOf(blocker), 1);
          if (o.r) q.r = o.r;
          keep.push(q);
          this.h.onToast?.(type === 'stairsUp' ? '🔼 樓上同一格也放好下樓樓梯了' : '🔽 樓下同一格也放好上樓樓梯了');
        }
      }
    }
    this.def.objects = keep;
    this._edited();
    this.emit('edit');
    if (note) this.h.onToast?.('⚠️ ' + note);
    return null;
  }

  _partnerOf(o) {
    const q = stairPartner(o);
    return q ? this.def.objects.find((v) => v.t === q.t && v.x === q.x && v.y === q.y && v.z === q.z) : null;
  }

  designErase() {
    const tg = this.designTarget();
    if (!tg) return '沒有目標';
    const victim = tg.volume || tg.surface;
    if (!victim) return '這一格是空的';
    this._pushUndo();
    const mate = this._partnerOf(victim);
    this.def.objects = this.def.objects.filter((o) => o !== victim && o !== mate);
    if (mate) this.h.onToast?.('🧽 同一座樓梯的另一半也一起刪掉了');
    this._edited();
    this.emit('erase');
    return null;
  }

  designRotate() {
    const tg = this.designTarget();
    const o = tg && (tg.surface && this.world.def(tg.surface.t)?.rotatable ? tg.surface : tg.volume && this.world.def(tg.volume.t)?.rotatable ? tg.volume : null);
    if (!o) return '這一格沒有可以旋轉的物件';
    this._pushUndo();
    const mate = this._partnerOf(o);
    o.r = ((o.r || 0) + 1) % 4; if (!o.r) delete o.r;
    if (mate) { if (o.r) mate.r = o.r; else delete mate.r; }
    this.h.onToast?.(`🔄 方向：${['往右 →', '往前 ↑', '往左 ←', '往後 ↓'][o.r || 0]}`);
    this._edited();
    this.emit('edit');
    return null;
  }

  designUndo() {
    const prev = this.undoStack.pop();
    if (!prev) return '沒有可以復原的步驟';
    this.def.objects = JSON.parse(prev);
    this._edited();
    return null;
  }

  designFloat(dy) {
    if (this.phase !== 'design' || this.transit) return;
    const lo = LIMITS.minStorey * STOREY, hi = (LIMITS.maxStorey + 1) * STOREY - 1;
    const to = Math.max(lo, Math.min(hi, Math.round(this.vy) + dy));
    this.air = false; this.vv = 0; this.bouncing = false;
    this._transit(to, 0.35, 'climb');
  }

  // ---------------- 每一幀 ----------------
  _loop(frame) {
    try { this._frame(frame); this.errCount = 0; }
    catch (e) {
      // 偶發錯誤略過這一幀；連續出錯才停止並提示玩家，避免畫面無聲無息地卡死
      console.error(e);
      if (++this.errCount > 30) this._crash(e);
    }
  }

  _frame(frame) {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    this.rt += dt;
    if (!this.frozen) this.time = (this.time || 0) + dt; // 遊戲時間（暫停時停止）
    const t = this.time;
    if (this.mode === 'preview') this._updatePreview(dt);
    if (this.mode === 'ar' && frame) this._processXRFrame(frame);
    // AR 追蹤中斷太久（鏡頭被遮住、太暗、晃太快）→ 自動暫停，避免玩家在看不到正確畫面時繼續跑
    this.trackingLost = this.mode === 'ar' && this.lostSince >= 0 && this.rt - this.lostSince > 0.3;
    if (this.phase === 'run' && this.mode === 'ar' && this.lostSince >= 0 && this.rt - this.lostSince > (GAME.autoPauseLostSeconds || 0.8)) this.pause('lost');

    if (this.phase === 'place') {
      if (this.mode === 'ar' && this.hit) { this.reticle.visible = true; this.reticle.position.copy(this.hit); }
      else this.reticle.visible = false;
    }
    if (this.phase === 'place') this._updatePlace();
    else if (this.phase === 'paused' || this.phase === 'resuming') this._updatePaused(dt);
    else if (this.courseRoot && this.courseRoot.visible) this._updateGame(dt, t);

    if (this.built) this.built.update(this.rt);
    this.renderer.render(this.scene, this.camera);
  }

  _processXRFrame(frame) {
    const ref = this.renderer.xr.getReferenceSpace();
    const vp = frame.getViewerPose(ref);
    if (!vp || vp.emulatedPosition) { if (this.lostSince < 0) this.lostSince = this.rt; }
    else this.lostSince = -1;
    if (vp) {
      const p = vp.transform.position, o = vp.transform.orientation;
      this.viewerPos.set(p.x, p.y, p.z); this.viewerQuat.set(o.x, o.y, o.z, o.w);
    }
    this.hit = null;
    if (!vp) return; // 追蹤暫時遺失（鏡頭被遮住、太暗），這一幀不做偵測
    if (this.hitSource && this.phase === 'place') {
      const res = frame.getHitTestResults(this.hitSource);
      if (res.length) {
        const pose = res[0].getPose(ref);
        if (pose) {
          tmpM.fromArray(pose.transform.matrix);
          const e = tmpM.elements;
          // 法向量接近正上方（傾斜 < 約 14°）才算地板
          if (e[5] > 0.97) this.hit = this.hitPos.set(e[12], e[13], e[14]);
        }
      }
    }
  }

  _setGray(on) {
    this.renderer.domElement.style.filter = on && this.mode === 'preview' ? 'grayscale(1) brightness(0.8)' : '';
    this.scene.traverse((o) => {
      if (!o.material) return;
      (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
        if (m.uniforms?.uGray) { m.uniforms.uGray.value = on ? 1 : 0; return; }
        for (const key of ['color', 'emissive']) {
          const c = m[key]; if (!c) continue;
          const store = '_orig_' + key;
          if (on) {
            if (m.userData[store] === undefined) m.userData[store] = c.getHex();
            const l = c.r * 0.3 + c.g * 0.59 + c.b * 0.11;
            c.setRGB(l * 0.7, l * 0.7, l * 0.7);
          } else if (m.userData[store] !== undefined) {
            c.setHex(m.userData[store]); delete m.userData[store];
          }
        }
      });
    });
  }

  // ---------------- 預覽模式操作（無 AR 裝置時用鍵盤/觸控模擬） ----------------
  _bindPreviewInput() {
    const pv = this.preview;
    const map = { KeyW: 'f', ArrowUp: 'f', KeyS: 'b', ArrowDown: 'b', KeyA: 'l', KeyD: 'r', ArrowLeft: 'tl', ArrowRight: 'tr', KeyQ: 'tl', KeyE: 'tr' };
    window.addEventListener('keydown', (e) => {
      if (this.mode !== 'preview') return;
      if (map[e.code]) { pv.keys[map[e.code]] = true; e.preventDefault(); }
      if (e.code === 'Space') { this.previewJump(); e.preventDefault(); }
      if (e.code === 'KeyC' || e.code === 'ShiftLeft') pv.crouchHeld = true;
      if (e.code === 'KeyR') this.previewReach();
    });
    window.addEventListener('keyup', (e) => {
      if (map[e.code]) pv.keys[map[e.code]] = false;
      if (e.code === 'KeyC' || e.code === 'ShiftLeft') pv.crouchHeld = false;
    });
    const el = this.renderer.domElement;
    let drag = null;
    el.addEventListener('pointerdown', (e) => { if (this.mode === 'preview') { drag = { x: e.clientX, y: e.clientY }; el.setPointerCapture(e.pointerId); } });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      pv.yaw -= (e.clientX - drag.x) * 0.005;
      pv.pitch = Math.max(-1.2, Math.min(1.2, pv.pitch - (e.clientY - drag.y) * 0.004));
      drag = { x: e.clientX, y: e.clientY };
    });
    el.addEventListener('pointerup', () => (drag = null));
    el.addEventListener('pointercancel', () => (drag = null));
  }

  setJoystick(x, y) { this.preview.joy.x = x; this.preview.joy.y = y; }
  setCrouch(on) { this.preview.crouchHeld = on; }
  // 模擬「手機舉高再放下」（爬藤蔓），1.4 秒，比跳躍慢，不會被當成跳
  previewReach() { const pv = this.preview; if (pv.reach == null && pv.jumpY === 0) pv.reach = 0; }
  previewJump() { const pv = this.preview; if (pv.jumpY === 0 && pv.crouch < 0.1) pv.jumpV = 2.4; }

  _updatePreview(dt) {
    const pv = this.preview, k = pv.keys;
    if (k.tl) pv.yaw += dt * 1.8;
    if (k.tr) pv.yaw -= dt * 1.8;
    const fwd = (k.f ? 1 : 0) - (k.b ? 1 : 0) - pv.joy.y;
    const str = (k.r ? 1 : 0) - (k.l ? 1 : 0) + pv.joy.x;
    const sp = 1.5;
    const fx = -Math.sin(pv.yaw), fz = -Math.cos(pv.yaw);
    const rx = Math.cos(pv.yaw), rz = -Math.sin(pv.yaw);
    const cam = this.camera;
    cam.position.x += (fx * fwd + rx * str) * sp * dt;
    cam.position.z += (fz * fwd + rz * str) * sp * dt;
    const target = pv.crouchHeld ? 0.55 : 0;
    pv.crouch += (target - pv.crouch) * Math.min(1, dt * 10);
    if (pv.jumpV !== 0 || pv.jumpY > 0) {
      pv.jumpV -= 9.81 * dt; pv.jumpY += pv.jumpV * dt;
      if (pv.jumpY <= 0) { pv.jumpY = 0; pv.jumpV = 0; }
    }
    let reachY = 0;
    if (pv.reach != null) { pv.reach += dt; const k = pv.reach / 1.4; reachY = 0.38 * Math.sin(Math.PI * Math.min(1, k)); if (k >= 1) pv.reach = null; }
    cam.position.y = pv.baseEye - pv.crouch + pv.jumpY + reachY;
    cam.rotation.set(pv.pitch, pv.yaw, 0, 'YXZ');
  }

  _resize() {
    if (this.renderer.xr.isPresenting) return;
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }
}

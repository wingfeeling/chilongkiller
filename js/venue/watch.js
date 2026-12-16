// 觀眾端：掃場地 QR 就能看到玩家正在玩的 AR 運動場（iPhone、沒有 AR 功能的手機都可以）
// 流程：開始 → 相機＋動作感測權限 → 鏡頭對準任一張場地 QR → 用 QR 的四個角算出手機在場地的位置與方向
//       → QR 離開畫面後用陀螺儀維持方向 → 即時收到玩家的運動場、位置、闖關狀態，疊在相機畫面上
import * as THREE from 'three';
import jsQR from 'jsqr';
import { intrinsicsFromFov, cameraPoseFromQr, qrWorldMatrix, mat4Multiply } from './venue-math.js';
import { GyroTracker } from './gyro.js';
import { createPerformerOccluder } from './occluder.js';
import { VenueLive } from './live.js';
import { LevelWorld } from '../level/world.js';
import { storeyOf, storeyLabel } from '../level/spec.js';
import { buildCourseScene } from '../game/course-builder.js';
import { createTraps } from '../game/traps.js';

const params = new URLSearchParams(location.search);
const venueId = (params.get('v') || params.get('venue') || '').toLowerCase();
const debug = params.has('debug');

const CFG = {
  scanIntervalMs: 120,       // 找 QR 的頻率（約每秒 8 次）
  scanMaxSide: 960,          // 找 QR 時把畫面縮小到這個大小
  minQrPx: 40,               // QR 在畫面上太小就不用（誤差太大）
  maxReprojPx: 12,
  maxDistanceInSizes: 25,    // 離 QR 超過 25 倍邊長就不用
  smoothing: 0.25,
  hfovDefault: 67,           // 相機長邊的視角（度），各手機不同，可在 ?debug 調整
};
const FOV_KEY = 'arpark.venue.hfov';
let hfov = Number(safeGet(FOV_KEY)) || CFG.hfovDefault;
function safeGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function safeSet(k, v) { try { localStorage.setItem(k, v); } catch {} }

const $ = (id) => document.getElementById(id);
const video = $('cam'), canvas = $('gl');
const setStatus = (t, frame = false) => { $('status').textContent = t; $('status').hidden = !t; $('frame').hidden = !frame; };
let toastT = 0;
function toast(t) { const el = $('toast'); el.textContent = t; el.hidden = false; el.style.opacity = 1; clearTimeout(toastT); toastT = setTimeout(() => { el.style.opacity = 0; setTimeout(() => (el.hidden = true), 300); }, 2600); }

// ---------------- 3D 場景 ----------------
const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setClearColor(0x000000, 0);
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 200);
scene.add(new THREE.HemisphereLight(0xffffff, 0x9977cc, 1.7));
const dl = new THREE.DirectionalLight(0xffffff, 1.4); dl.position.set(3, 8, 4); scene.add(dl);
const world = new THREE.Group(); world.visible = false; scene.add(world);   // 場地座標
const occluder = createPerformerOccluder({ debug });
world.add(occluder.mesh);
const courseRoot = new THREE.Group(); courseRoot.matrixAutoUpdate = false; courseRoot.visible = false; world.add(courseRoot);
const levelShift = new THREE.Group(); courseRoot.add(levelShift);
const nameTag = makeNameTag(); nameTag.visible = false; world.add(nameTag);

function makeNameTag() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 128;
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sp.scale.set(1.0, 0.25, 1); sp.renderOrder = 20;
  sp.userData.set = (text) => {
    const g = c.getContext('2d'); g.clearRect(0, 0, 512, 128);
    g.font = 'bold 60px "Noto Sans TC", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    const w = Math.min(500, g.measureText(text).width + 60);
    g.fillStyle = 'rgba(255,95,162,.92)'; g.beginPath(); g.roundRect((512 - w) / 2, 14, w, 100, 50); g.fill();
    g.fillStyle = '#fff'; g.fillText(text, 256, 66); tex.needsUpdate = true;
  };
  return sp;
}

let C = null; // 目前的運動場 { world, built, traps, trapRoot, inv }
function setCourse(def, anchor, placement) {
  if (C) { levelShift.remove(C.built.root); levelShift.remove(C.trapRoot); C.built.dispose(); C = null; }
  courseRoot.visible = false;
  if (!def || !placement) return;
  try {
    const W = new LevelWorld(def, anchor || null);
    const built = buildCourseScene(W);
    const trapRoot = new THREE.Group();
    levelShift.add(built.root, trapRoot);
    const traps = createTraps(W, trapRoot, () => {});
    courseRoot.matrix.fromArray(placement); courseRoot.matrixWorldNeedsUpdate = true;
    C = { world: W, built, traps, trapRoot, inv: courseRoot.matrix.clone().invert(), focus: null };
    courseRoot.visible = true;
    focusStorey(storeyOf(live.vy + 0.01));
  } catch (e) { console.error('運動場載入失敗', e); toast('運動場載入失敗'); }
}
function focusStorey(s) {
  if (!C || C.focus === s) return;
  C.focus = s;
  C.built.setFocus(s);
  C.traps.forEach((tr) => { if (tr.g) tr.g.visible = storeyOf(tr.y) === s; });
}

// ---------------- 即時狀態 ----------------
const live = { active: false, name: '', course: null, pose: null, poseT: 0, status: null, statusT: 0, vy: 0, vyTarget: 0, viewers: 0 };
const PHASE = { place: ['準備中', ''], ready: ['準備開始', ''], armed: ['走向入口', ''], run: ['闖關中', 'run'], paused: ['暫停', ''], resuming: ['即將繼續', ''], win: ['🎉 過關！', 'win'], fail: ['💥 失敗', 'fail'], design: ['🛠️ 設計中', 'design'] };
let lastPhase = null;

function applyState(m) {
  live.active = !!m.active && !m.left;
  live.name = m.name || '';
  live.course = m.course || null;
  setCourse(m.course, m.anchor, m.placement);
  if (m.pose) onPose(m.pose);
  live.status = m.status || null; live.statusT = performance.now();
  renderHud();
}
function onPose(m) {
  live.pose = m; live.poseT = performance.now(); live.active = true;
  live.vyTarget = m.vy || 0;
  if (Math.abs(live.vyTarget - live.vy) > 8) live.vy = live.vyTarget;
  occluder.setPose(m);
}
function onStatus(m) {
  live.status = m; live.statusT = performance.now();
  if (m.phase !== lastPhase) {
    if (m.phase === 'win') toast(`🎉 ${live.name || '玩家'} 過關了！`);
    if (m.phase === 'fail') toast(`💥 ${live.name || '玩家'} 闖關失敗`);
    if (m.phase === 'run' && lastPhase && lastPhase !== 'paused' && lastPhase !== 'resuming') toast('🏁 開始計時！');
    lastPhase = m.phase;
  }
  renderHud();
}

const fmt = (s) => { s = Math.max(0, s || 0); const m = Math.floor(s / 60); return `${String(m).padStart(2, '0')}:${(s - m * 60).toFixed(1).padStart(4, '0')}`; };
function renderHud() {
  const s = live.status;
  $('p-name').textContent = live.active || live.course ? live.name || '玩家' : '—';
  $('p-course').textContent = live.course ? `${live.course.emoji || '🎪'} ${live.course.name || ''}` : '';
  const ph = !live.course ? ['等待玩家', ''] : PHASE[s?.phase] || ['準備中', ''];
  $('p-phase').textContent = ph[0]; $('p-phase').className = 'phase ' + ph[1];
  $('p-viewers').textContent = '';
  $('p-stats').hidden = !s || !live.course || !['run', 'paused', 'resuming', 'win', 'fail', 'design'].includes(s.phase);
  if (s) {
    const max = s.maxHearts || 5;
    $('p-hearts').textContent = s.design ? '' : '❤️'.repeat(Math.max(0, s.hearts || 0)) + '🤍'.repeat(Math.max(0, max - (s.hearts || 0)));
    $('p-jumps').textContent = s.jumps || 0; $('p-crouches').textContent = s.crouches || 0; $('p-reaches').textContent = s.reaches || 0;
  }
}
function tickTimer() {
  const s = live.status; if (!s) return;
  const t = s.timeS + (s.phase === 'run' || s.phase === 'design' ? (performance.now() - live.statusT) / 1000 : 0);
  $('p-time').textContent = fmt(t);
}

// ---------------- 相機位置：QR ＋ 陀螺儀 ----------------
function fitCamera() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  const vw = video.videoWidth, vh = video.videoHeight;
  if (vw && vh) {
    const K = intrinsicsFromFov(vw, vh, hfov);
    const s = Math.max(w / vw, h / vh);  // 影片用 object-fit: cover
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan((h / s) / 2 / K.fy));
  }
  camera.updateProjectionMatrix();
}
addEventListener('resize', fitCamera);
video.addEventListener('loadedmetadata', fitCamera);

class PoseFusion {
  constructor() { this.offset = new THREE.Quaternion(); this.qMeas = new THREE.Quaternion(); this.pos = new THREE.Vector3(); this.ready = false; this.lastFix = 0; }
  reset() { this.ready = false; }
  measure(m, qDev) {
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    new THREE.Matrix4().fromArray(m).decompose(p, q, s);
    const k = this.ready ? CFG.smoothing : 1;
    if (qDev) { const off = q.clone().multiply(qDev.clone().invert()); if (this.ready) this.offset.slerp(off, k); else this.offset.copy(off); }
    if (this.ready) { this.qMeas.slerp(q, k); this.pos.lerp(p, k); } else { this.qMeas.copy(q); this.pos.copy(p); }
    this.ready = true; this.lastFix = performance.now();
  }
  apply(cam, gyro) {
    cam.position.copy(this.pos);
    if (gyro.has) cam.quaternion.copy(this.offset).multiply(gyro.quaternion); else cam.quaternion.copy(this.qMeas);
  }
}
const fusion = new PoseFusion();
const gyro = new GyroTracker();

const scanCanvas = document.createElement('canvas');
const sctx = scanCanvas.getContext('2d', { willReadFrequently: true });
function qrIdFromData(data) {
  try { const u = new URL(data); return { venue: (u.searchParams.get('v') || '').toLowerCase(), id: u.searchParams.get('q') || '' }; }
  catch { return { venue: '', id: String(data).trim() }; }
}
function detectQr() {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return null;
  const sc = Math.min(1, CFG.scanMaxSide / Math.max(vw, vh));
  const w = Math.round(vw * sc), h = Math.round(vh * sc);
  if (scanCanvas.width !== w) { scanCanvas.width = w; scanCanvas.height = h; }
  sctx.drawImage(video, 0, 0, w, h);
  const code = jsQR(sctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
  if (!code) return null;
  const L = code.location;
  return { ...qrIdFromData(code.data), corners: [L.topLeftCorner, L.topRightCorner, L.bottomRightCorner, L.bottomLeftCorner].map((p) => [p.x / sc, p.y / sc]) };
}

let qrById = new Map(), lastDebug = {};
function handleDetection(det, qDev) {
  if (det.venue && det.venue !== venueId) { if (!fusion.ready) setStatus('這張 QR 是別的場地的，請對準這個場地的 QR 立牌', true); return; }
  const qr = qrById.get(det.id);
  if (!qr) { if (!fusion.ready) setStatus('這張 QR 還沒在後台量過位置，請換一張 QR 立牌', true); return; }
  const c = det.corners;
  if (Math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]) < CFG.minQrPx) { if (!fusion.ready) setStatus('再靠近 QR 立牌一點', true); return; }
  const K = intrinsicsFromFov(video.videoWidth, video.videoHeight, hfov);
  const r = cameraPoseFromQr(c, qr.size, K);
  if (!r || r.reprojErrorPx > CFG.maxReprojPx || r.distance > CFG.maxDistanceInSizes * qr.size) return;
  const wasReady = fusion.ready;
  fusion.measure(mat4Multiply(qrWorldMatrix(qr), r.camInQr), qDev);
  if (!wasReady) {
    world.visible = true;
    navigator.vibrate?.(60);
    setStatus(live.course ? '' : '✅ 對準了！目前沒有人在玩，玩家放好運動場後就會出現在這裡。');
    toast(`✅ 對準了（${qr.id} 號 QR）！轉向場地看看`);
    if (!live.course) setTimeout(() => { if (!live.course && fusion.ready) setStatus(''); }, 4000);
  }
  lastDebug = { qr: qr.id, dist: r.distance.toFixed(2), err: r.reprojErrorPx.toFixed(1) };
}

// ---------------- 每一幀 ----------------
const tmpV = new THREE.Vector3();
let lastScan = 0, lastT = performance.now(), rt = 0;
function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min(0.1, (now - lastT) / 1000); lastT = now; rt += dt;
  if (started && now - lastScan > CFG.scanIntervalMs && video.readyState >= 2) {
    lastScan = now;
    const qDev = gyro.has ? gyro.quaternion.clone() : null;
    const det = detectQr();
    if (det) handleDetection(det, qDev);
  }
  if (fusion.ready) fusion.apply(camera, gyro);
  // 玩家在第幾層：關卡跟著玩家的虛擬高度上下移（和玩家自己看到的一樣）
  live.vy += (live.vyTarget - live.vy) * (1 - Math.exp(-dt * 10));
  levelShift.position.y = -live.vy;
  const fresh = live.pose && now - live.poseT < 2500;
  if (C) {
    focusStorey(storeyOf(live.vy + 0.01));
    C.built.update(rt);
    const ph = live.status?.phase || live.pose?.ph;
    if (fresh) {
      const m = live.pose;
      const l = tmpV.fromArray(m.p).applyMatrix4(C.inv);
      const p = { x: l.x, z: l.z, eye: m.eye, y: live.vy, standEye: m.se, airborne: m.ab, air: m.air, lastTakeoff: rt - (m.tk ?? 99), heading: 0 };
      const active = ph === 'run' || ph === 'design';
      if (['ready', 'armed', 'run', 'design'].includes(ph)) for (const tr of C.traps) { try { tr.update(dt, rt, p, active); } catch {} }
    }
  }
  if (fresh) { nameTag.visible = true; nameTag.position.set(live.pose.p[0], Math.max(1.2, live.pose.p[1]) + 0.55, live.pose.p[2]); }
  else nameTag.visible = false;
  occluder.update(dt);
  tickTimer();
  renderer.render(scene, camera);
  if (debug) $('debug').textContent = `fov ${hfov.toFixed(1)}°  qr ${lastDebug.qr || '-'}  dist ${lastDebug.dist || '-'}m  err ${lastDebug.err || '-'}px  gyro ${gyro.has ? 'on' : 'off'}  live ${sync?.connected ? 'on' : 'off'}  fix ${fusion.ready ? ((now - fusion.lastFix) / 1000).toFixed(1) + 's' : '-'}`;
}

// ---------------- 開始 ----------------
let started = false, sync = null, venue = null;
async function loadVenue() {
  if (!/^[a-z0-9]{6,24}$/.test(venueId)) throw new Error('網址裡沒有場地編號，請重新掃描場地的 QR 立牌');
  const res = await fetch(`/api/venues/${venueId}`);
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || '找不到這個場地');
  venue = j.venue;
  qrById = new Map((venue.map?.qrs || []).map((q) => [String(q.id), q]));
}

async function start() {
  $('start').disabled = true; $('intro-err').hidden = true;
  try {
    if (!venue.map) throw new Error('這個場地還沒量好 QR 的位置，請管理員先到後台「測量場地」');
    try { await gyro.start(); } catch { toast('沒有取得動作感測權限：只有鏡頭對著 QR 的時候畫面才對得準'); }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
    video.srcObject = stream;
    await video.play();
    started = true;
    $('intro').hidden = true; $('top').hidden = false; $('bottom').hidden = false;
    setStatus('把鏡頭對準 QR 立牌', true);
    fitCamera();
  } catch (e) {
    console.error(e);
    $('start').disabled = false;
    const msg = e?.name === 'NotAllowedError' ? '沒有相機權限。請到瀏覽器設定允許這個網站使用相機，再按一次。' : e?.message || String(e);
    $('intro-err').textContent = msg; $('intro-err').hidden = false;
  }
}

function connectLive() {
  sync = new VenueLive(venueId, 'spectator')
    .on('state', applyState)
    .on('pose', onPose)
    .on('status', onStatus)
    .on('course', (m) => { live.course = m.course; setCourse(m.course, m.anchor, m.placement); renderHud(); if (fusion.ready) setStatus(''); })
    .on('left', () => { live.active = false; toast('玩家離開了'); });
}

$('start').addEventListener('click', start);
$('recal').addEventListener('click', () => { fusion.reset(); world.visible = false; setStatus('把鏡頭對準 QR 立牌', true); });
if (debug) {
  const f = $('fov'); f.hidden = false; f.value = hfov; $('debug').hidden = false;
  f.addEventListener('input', () => { hfov = Number(f.value); safeSet(FOV_KEY, String(hfov)); fitCamera(); });
}
$('as-player').href = `./?venue=${encodeURIComponent(venueId)}${params.get('q') ? '&qr=' + encodeURIComponent(params.get('q')) : ''}`;

(async () => {
  try {
    await loadVenue();
    $('venue-name').textContent = `📍 ${venue.name}${params.get('q') ? `（${params.get('q')} 號 QR）` : ''}`;
    $('start').disabled = false;
    connectLive();
  } catch (e) {
    $('venue-name').textContent = '';
    $('intro-err').textContent = e.message; $('intro-err').hidden = false;
    $('as-player').hidden = true;
  }
})();
fitCamera();
requestAnimationFrame(tick);

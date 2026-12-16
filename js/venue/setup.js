// 測量場地：在 AR 裡把手機貼在每一張 QR 立牌上記錄位置，存成場地配置（只有管理員可以儲存）
import * as THREE from 'three';
import { initAuth, getIdToken } from '../auth.js';
import { qrFromPhone, averageQr, buildMap } from './align.js';
import { vec } from './venue-math.js';

const $ = (id) => document.getElementById(id);
const venueId = (new URLSearchParams(location.search).get('venue') || '').toLowerCase();
let venue = null, user = null;
const marks = new Map();   // id → QR（AR 空間）
let sel = '1';

function err(t) { $('err').textContent = t; $('err').hidden = !t; }
const msg = (t) => { $('ov-msg').textContent = t; };

async function load() {
  if (!/^[a-z0-9]{6,24}$/.test(venueId)) throw new Error('網址裡沒有場地編號，請從後台的「測量場地」按鈕進來');
  const res = await fetch(`/api/venues/${venueId}`);
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || '找不到這個場地');
  venue = j.venue;
  $('v-info').innerHTML = `場地：<b>${esc(venue.name)}</b>｜QR ${venue.qrCount} 張｜邊長 ${venue.qrSizeCm} 公分｜中心離地 ${venue.qrHeightCm} 公分` +
    (venue.map ? `<br>上次測量：${new Date(venue.map.surveyedAt || venue.updatedAt).toLocaleString('zh-TW')}（重新測量會取代舊的）` : '<br>還沒測量過');
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------- AR ----------------
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local');
renderer.domElement.style.display = 'none';
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.01, 100);
scene.add(new THREE.HemisphereLight(0xffffff, 0x8866cc, 1.8));
const posts = new THREE.Group(); scene.add(posts);
const viewerM = new THREE.Matrix4();
let tracking = false, sampling = null;

function label(text) {
  const c = document.createElement('canvas'); c.width = 128; c.height = 128;
  const g = c.getContext('2d'); g.fillStyle = '#7b3cff'; g.beginPath(); g.arc(64, 64, 60, 0, 7); g.fill();
  g.fillStyle = '#fff'; g.font = 'bold 72px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 64, 68);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
  sp.scale.set(0.25, 0.25, 1); return sp;
}
function drawPosts() {
  posts.clear();
  const h = venue.qrHeightCm / 100;
  for (const [id, q] of marks) {
    const g = new THREE.Group();
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, h + 0.6, 12), new THREE.MeshBasicMaterial({ color: 0x00c8ff, transparent: true, opacity: 0.7 }));
    post.position.set(q.center[0], q.center[1] - h + (h + 0.6) / 2, q.center[2]);
    const face = new THREE.Mesh(new THREE.PlaneGeometry(venue.qrSizeCm / 100, venue.qrSizeCm / 100), new THREE.MeshBasicMaterial({ color: 0x00c8ff, transparent: true, opacity: 0.35, side: THREE.DoubleSide }));
    face.matrixAutoUpdate = false;
    const r = vec.normalize(vec.cross(q.up, q.normal));
    face.matrix.makeBasis(new THREE.Vector3(...r), new THREE.Vector3(...q.up), new THREE.Vector3(...q.normal)).setPosition(...vec.add(q.center, vec.scale(q.normal, 0.01)));
    const lb = label(id); lb.position.set(q.center[0], q.center[1] + 0.45, q.center[2]);
    g.add(post, face, lb); posts.add(g);
  }
}

function renderChips() {
  const el = $('chips'); el.innerHTML = '';
  for (let i = 1; i <= venue.qrCount; i++) {
    const id = String(i);
    const b = document.createElement('button');
    b.className = 'chip' + (id === sel ? ' sel' : '') + (marks.has(id) ? ' done' : '');
    b.textContent = `${i} 號`;
    b.onclick = () => { sel = id; renderChips(); updateTop(); };
    el.appendChild(b);
  }
  $('rec').textContent = `📍 記錄 ${sel} 號 QR`;
  $('save').disabled = marks.size < venue.qrCount;
  const ids = [...marks.keys()].sort((a, b) => a - b);
  $('ov-dist').textContent = ids.length > 1 ? '距離：' + ids.slice(1).map((id, i) => { const a = marks.get(ids[i]).center, b = marks.get(id).center; return `${ids[i]}↔${id} ${Math.hypot(a[0] - b[0], a[2] - b[2]).toFixed(2)} m`; }).join('，') : '';
}
function updateTop() {
  $('ov-top').innerHTML = !tracking ? '⏳ 手機正在認識環境，請拿著手機慢慢左右移動…'
    : marks.size >= venue.qrCount ? '✅ 全部記錄完了！確認藍色柱子都在 QR 立牌的位置，按「💾 儲存場地」。'
    : `走到 <b>${sel} 號</b> QR 立牌，<b>手機背面鏡頭對準 QR 中央、平貼上去</b>（螢幕朝自己、手機直拿），按「記錄」，保持不動 1 秒。`;
}

$('rec').addEventListener('click', () => {
  if (!tracking) { msg('手機還在認識環境，請稍等'); return; }
  sampling = { id: sel, list: [] };
  msg('記錄中…保持不動');
  $('rec').disabled = true;
});
$('save').addEventListener('click', async () => {
  const list = [...marks.entries()].sort((a, b) => a[0] - b[0]).map(([id, q]) => ({ id, ...q }));
  const map = buildMap(list, { sizeM: venue.qrSizeCm / 100, heightM: venue.qrHeightCm / 100 });
  $('save').disabled = true; msg('儲存中…');
  try {
    const token = await getIdToken();
    if (!token) throw new Error('請先用管理員帳號登入網站，再回來測量');
    const res = await fetch(`/api/admin/venues/${venueId}/map`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ map }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || '儲存失敗');
    msg('✅ 已儲存！觀眾掃 QR 就能看了。可以按「離開」。');
    navigator.vibrate?.(120);
  } catch (e) { msg('❌ ' + e.message); $('save').disabled = false; }
});
$('quit').addEventListener('click', () => renderer.xr.getSession()?.end());

$('go').addEventListener('click', async () => {
  err('');
  try {
    const session = await navigator.xr.requestSession('immersive-ar', { optionalFeatures: ['dom-overlay'], domOverlay: { root: $('ov') } });
    $('ov').hidden = false;
    await renderer.xr.setSession(session);
    session.addEventListener('end', () => { $('ov').hidden = true; renderer.setAnimationLoop(null); });
    tracking = false; renderChips(); updateTop(); msg('');
    renderer.setAnimationLoop((t, frame) => {
      const vp = frame?.getViewerPose(renderer.xr.getReferenceSpace());
      const ok = !!vp && !vp.emulatedPosition;
      if (ok !== tracking) { tracking = ok; updateTop(); }
      if (vp && sampling) {
        viewerM.fromArray(vp.transform.matrix);
        sampling.list.push(qrFromPhone(viewerM.elements));
        if (sampling.list.length >= 20) {
          const a = averageQr(sampling.list), id = sampling.id; sampling = null;
          $('rec').disabled = false;
          if (a.spread > 0.03) msg('手晃得有點大，請貼穩再記錄一次');
          else {
            marks.set(id, a); drawPosts();
            msg(`✅ ${id} 號記錄好了`);
            navigator.vibrate?.(80);
            const next = [...Array(venue.qrCount)].map((_, i) => String(i + 1)).find((x) => !marks.has(x));
            if (next) sel = next;
            renderChips(); updateTop();
          }
        }
      }
      renderer.render(scene, camera);
    });
  } catch (e) { err('無法開始 AR：' + (e.message || e)); }
});

(async () => {
  try {
    await load();
    await new Promise((resolve) => initAuth((u) => { user = u; resolve(); }));
    const ok = !!(navigator.xr && await navigator.xr.isSessionSupported('immersive-ar').catch(() => false));
    if (!ok) err('這支手機或瀏覽器不能用 AR。請用 Android 手機的 Chrome 打開這一頁。');
    else if (!user || user.guest) err('請先用管理員的 Google 帳號登入網站，再回來這一頁。');
    $('go').disabled = !ok;
  } catch (e) { err(e.message); }
})();

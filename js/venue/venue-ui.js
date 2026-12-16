// 場地 QR（現場觀看）：後台的場地設定、玩家的「場地模式」（記錄 QR 位置 → 放運動場 → 即時轉播給觀眾）
import { api } from '../store.js';
import { API_BASE } from '../config.js';
import { qrFromPhone, averageQr, alignToVenue } from './align.js';
import { qrWorldMatrix } from './venue-math.js';
// three.js 和轉播程式在開始 AR 時才載入（選單畫面不用多下載）
let THREE = null;

const KEY = 'arpark_venue';
// 場地模式只在這個分頁有效（關掉分頁就結束）
const mem = new Map();
const safeSession = {
  get: (k) => { try { return sessionStorage.getItem(k); } catch { return mem.get(k) ?? null; } },
  set: (k, v) => { try { sessionStorage.setItem(k, v); } catch { mem.set(k, v); } },
  remove: (k) => { try { sessionStorage.removeItem(k); } catch {} mem.delete(k); },
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function initVenue(ctx) {
  const { $, toast, getName } = ctx;
  const V = { venue: null, qr: null, marks: new Map(), align: null, link: null, posts: null, engine: null, sel: '1', sampler: null };

  // ---------------- 進入場地模式（掃了場地 QR 進來的玩家） ----------------
  async function load() {
    const p = new URLSearchParams(location.search);
    let id = (p.get('venue') || '').toLowerCase(), qr = p.get('qr');
    if (id) { safeSession.set(KEY, JSON.stringify({ id, qr })); history.replaceState(null, '', location.pathname + location.hash); }
    else { try { ({ id, qr } = JSON.parse(safeSession.get(KEY) || '{}')); } catch {} }
    if (!id || !/^[a-z0-9]{6,24}$/.test(id)) return renderBanner();
    try {
      const res = await fetch(`${API_BASE}/api/venues/${id}`);
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || '找不到這個場地');
      V.venue = j.venue; V.qr = qr && +qr >= 1 && +qr <= j.venue.qrCount ? String(qr) : '1';
    } catch (e) { toast('場地模式：' + e.message); V.venue = null; safeSession.remove(KEY); }
    renderBanner();
  }
  function leave() { V.venue = null; safeSession.remove(KEY); renderBanner(); toast('已離開場地模式'); }
  const ready = () => !!V.venue?.map;

  function renderBanner() {
    const el = $('#venue-banner'); if (!el) return;
    const v = V.venue;
    el.classList.toggle('hidden', !v);
    if (!v) { $('#intro-venue')?.classList.add('hidden'); return; }
    el.innerHTML = `<div><b>📍 場地模式：${esc(v.name)}</b><p class="muted small">${v.map
      ? '開始玩之前，先把手機貼在 QR 立牌上記錄位置，再到空地放運動場。現場觀眾掃 QR 就看得到你的運動場和你的動作。'
      : '⚠️ 這個場地還沒測量好 QR 位置，這次不能開放觀看（請管理員到後台「測量場地」）。'}</p></div><button class="chip" id="btn-venue-leave">離開場地模式</button>`;
    el.querySelector('#btn-venue-leave').addEventListener('click', leave);
    const iv = $('#intro-venue');
    if (iv) { iv.textContent = v.map ? `📍 場地模式（${v.name}）：按「開始」後，先到 QR 立牌記錄位置，再放運動場。預覽模式不會轉播。` : ''; iv.classList.toggle('hidden', !v.map); }
  }

  // ---------------- AR 裡記錄 QR 立牌 ----------------
  function beginAnchor(engine, onDone) {
    if (!THREE) import('three').then((m) => { THREE = m; });
    V.engine = engine; V.onDone = onDone;
    V.marks.clear(); V.align = null; V.sel = V.qr || '1';
    $('#anchor-venue').textContent = V.venue.name;
    $('#anchor-msg').textContent = '';
    $('#btn-anchor-done').disabled = true;
    renderAnchorChips();
  }
  function renderAnchorChips() {
    const el = $('#anchor-chips'); el.innerHTML = '';
    const ids = (V.venue.map?.qrs || []).map((q) => String(q.id)).sort((a, b) => a - b);
    for (const id of ids) {
      const b = document.createElement('button');
      b.className = 'chip' + (id === V.sel ? ' active' : '') + (V.marks.has(id) ? ' done' : '');
      b.textContent = `${id} 號${V.marks.has(id) ? ' ✓' : ''}`;
      b.addEventListener('click', () => { V.sel = id; renderAnchorChips(); });
      el.appendChild(b);
    }
    $('#btn-anchor-rec').textContent = `📍 記錄 ${V.sel} 號 QR`;
  }
  function record() {
    if (V.sampler) return;
    const e = V.engine;
    if (!e?.viewerMatrix()) { $('#anchor-msg').textContent = '手機還在認識環境，請拿著手機慢慢移動一下再試'; return; }
    const id = V.sel, list = [];
    $('#anchor-msg').textContent = '記錄中…保持不動';
    $('#btn-anchor-rec').disabled = true;
    V.sampler = setInterval(() => {
      const m = e.viewerMatrix();
      if (m) list.push(qrFromPhone(m));
      if (list.length < 20) return;
      clearInterval(V.sampler); V.sampler = null;
      $('#btn-anchor-rec').disabled = false;
      const a = averageQr(list);
      if (a.spread > 0.03) { $('#anchor-msg').textContent = '手晃得有點大，請貼穩再記錄一次'; return; }
      V.marks.set(id, { id, ...a });
      const al = alignToVenue([...V.marks.values()], V.venue.map);
      if (!al) { $('#anchor-msg').textContent = '這張 QR 不在場地資料裡，請換一張'; return; }
      V.align = al;
      navigator.vibrate?.(80);
      const cm = Math.round(al.residual * 100);
      $('#anchor-msg').innerHTML = V.marks.size === 1
        ? `✅ ${id} 號記錄好了！其他立牌的位置會出現藍色柱子，對得上就可以去放運動場。<br>想更準，可以再記錄一張離比較遠的 QR。`
        : cm > 15 ? `⚠️ 記錄了 ${V.marks.size} 張，位置差了約 ${cm} 公分，有點大。可能立牌被移動過或手機沒貼平，可以再記錄一次；一直對不上請管理員重新測量場地。`
          : `✅ 記錄了 ${V.marks.size} 張，誤差約 ${cm} 公分，很準！`;
      $('#btn-anchor-done').disabled = false;
      drawPosts();
      const next = (V.venue.map.qrs || []).map((q) => String(q.id)).find((x) => !V.marks.has(x));
      if (next) V.sel = next;
      renderAnchorChips();
    }, 30);
  }
  // 在 AR 裡顯示每張 QR 立牌的位置（藍色柱子），確認定位對不對
  function drawPosts() {
    const e = V.engine; if (!e || !THREE) return;
    if (!V.posts) { V.posts = new THREE.Group(); e.scene.add(V.posts); }
    V.posts.clear(); V.posts.visible = true;
    const toXR = new THREE.Matrix4().fromArray(V.align.m).invert();
    V.posts.matrixAutoUpdate = false; V.posts.matrix.copy(toXR);
    for (const q of V.venue.map.qrs) {
      const h = q.center[1];
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, h + 0.5, 12), new THREE.MeshBasicMaterial({ color: V.marks.has(String(q.id)) ? 0x00e676 : 0x00c8ff, transparent: true, opacity: 0.75 }));
      post.position.set(q.center[0], (h + 0.5) / 2, q.center[2]);
      const face = new THREE.Mesh(new THREE.PlaneGeometry(q.size, q.size), new THREE.MeshBasicMaterial({ color: 0x00c8ff, transparent: true, opacity: 0.35, side: THREE.DoubleSide }));
      face.matrixAutoUpdate = false; face.matrix.fromArray(qrWorldMatrix({ ...q, center: [q.center[0] + q.normal[0] * 0.01, q.center[1] + q.normal[1] * 0.01, q.center[2] + q.normal[2] * 0.01] }));
      V.posts.add(post, face);
    }
  }
  function hidePosts() { if (V.posts) { V.engine?.scene.remove(V.posts); V.posts = null; } }
  function finishAnchor(skip = false) {
    clearInterval(V.sampler); V.sampler = null;
    if (skip) { V.align = null; hidePosts(); }
    V.onDone?.();
  }

  // ---------------- 即時轉播 ----------------
  async function started(engine) {
    if (!V.venue || !V.align || engine.mode !== 'ar') return;
    hidePosts();
    if (!V.link) {
      const { PerformerLink } = await import('./performer.js');
      if (!V.align) return;
      if (!V.link) V.link = new PerformerLink(V.venue, engine, {
        name: getName(),
        onViewers: (n) => { const el = $('#venue-live'); if (el) el.textContent = `📡 直播中・👀 ${n}`; },
        onReplaced: () => { toast('📡 另一位玩家開始在這個場地玩，觀眾現在看的是他'); $('#venue-live')?.classList.add('hidden'); },
      });
    }
    V.link.name = getName();
    V.link.setAlignment(V.align.m);
    V.link.start();
    const el = $('#venue-live'); if (el) { el.classList.remove('hidden'); el.textContent = `📡 直播中・👀 ${V.link.viewers}`; }
  }
  function stopLive() {
    clearInterval(V.sampler); V.sampler = null;
    hidePosts();
    V.link?.close(); V.link = null; V.align = null; V.marks.clear();
    $('#venue-live')?.classList.add('hidden');
  }

  $('#btn-anchor-rec')?.addEventListener('click', record);
  $('#btn-anchor-done')?.addEventListener('click', () => finishAnchor(false));
  $('#btn-anchor-skip')?.addEventListener('click', () => { if (confirm('這次不開放觀看，直接放運動場嗎？')) finishAnchor(true); });

  // ---------------- 後台：場地 QR ----------------
  async function renderAdminVenues() {
    const list = $('#venue-list');
    list.innerHTML = '<p class="muted">載入中…</p>';
    let venues;
    try { venues = (await api('/api/admin/venues')).venues; }
    catch (e) { list.innerHTML = `<div class="card"><p class="muted">${API_BASE ? '載入失敗：' + esc(e.message) : '場地 QR 要在正式網站上才能使用（本機測試模式沒有伺服器）'}</p></div>`; return; }
    list.innerHTML = venues.length ? '' : '<div class="card"><p class="muted">還沒有場地，用上面的表單建立第一個。</p></div>';
    for (const v of venues) {
      const el = document.createElement('div'); el.className = 'item card venue-item';
      const surveyed = v.map ? `✅ 已測量（${new Date(v.map.surveyedAt || v.updatedAt).toLocaleDateString('zh-TW')}）` : '⚠️ 還沒測量';
      el.innerHTML = `<div class="emo">📍</div><div><b>${esc(v.name)}</b><div class="sub">QR ${v.qrCount} 張・邊長 ${v.qrSizeCm} 公分・中心離地 ${v.qrHeightCm} 公分・${surveyed}</div></div>
        <div class="acts">
          <a class="chip strong" href="venue-qr.html?venue=${v.id}" target="_blank" rel="noopener">🖨️ 列印 QR</a>
          <a class="chip strong" href="venue-setup.html?venue=${v.id}">📐 測量場地</a>
          <a class="chip" href="watch.html?v=${v.id}&q=1" target="_blank" rel="noopener">👀 觀看頁</a>
          <a class="chip" href="./?venue=${v.id}">🎮 用這個場地玩</a>
          <button class="chip" data-a="edit">✏️ 修改</button>
          <button class="chip danger" data-a="del">🗑️ 刪除</button>
        </div>`;
      el.querySelector('[data-a=edit]').addEventListener('click', () => editVenue(v));
      el.querySelector('[data-a=del]').addEventListener('click', async () => {
        const t = prompt(`刪除後，這個場地的 QR 立牌都不能再用（要重新建立、重新印）。\n確定要刪除，請輸入場地名稱「${v.name}」：`);
        if (t == null) return;
        if (t.trim() !== v.name) return alert('場地名稱不對，沒有刪除');
        try { await api(`/api/admin/venues/${v.id}/delete`, { method: 'POST' }); toast('已刪除'); renderAdminVenues(); }
        catch (e) { alert('刪除失敗：' + e.message); }
      });
      list.appendChild(el);
    }
  }
  async function editVenue(v) {
    const name = prompt('場地名稱：', v.name); if (name == null) return;
    const qrCount = prompt('QR 立牌幾張（1～12）：', v.qrCount); if (qrCount == null) return;
    const qrSizeCm = prompt('QR 黑色方塊邊長（公分）：', v.qrSizeCm); if (qrSizeCm == null) return;
    const qrHeightCm = prompt('QR 中心離地高度（公分）：', v.qrHeightCm); if (qrHeightCm == null) return;
    try {
      const r = await api(`/api/admin/venues/${v.id}`, { method: 'POST', body: JSON.stringify({ name, qrCount: +qrCount, qrSizeCm: +qrSizeCm, qrHeightCm: +qrHeightCm }) });
      toast(r.resurvey ? '已修改。QR 的張數、大小或高度改了，請重新列印並重新測量場地' : '已修改');
      renderAdminVenues();
    } catch (e) { alert('修改失敗：' + e.message); }
  }
  const nvMsg = (t, ok) => { $('#new-venue-msg').textContent = t; $('#new-venue-msg').classList.toggle('ok', !!ok); };
  $('#new-venue-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const body = { name: f.vname.value.trim(), qrCount: +f.qrCount.value, qrSizeCm: +f.qrSizeCm.value, qrHeightCm: +f.qrHeightCm.value };
    if (!body.name) return nvMsg('請輸入場地名稱');
    nvMsg('建立中…', true);
    try {
      await api('/api/admin/venues', { method: 'POST', body: JSON.stringify(body) });
      f.vname.value = '';
      nvMsg(`✅ 已建立「${body.name}」。下一步：按「🖨️ 列印 QR」印出來，立好之後按「📐 測量場地」。`, true);
      renderAdminVenues();
    } catch (err) { nvMsg(err.message); }
  });

  load();
  return { ready, beginAnchor, started, stopLive, renderAdminVenues, courseChanged: () => V.link?.courseChanged(), finish: (s) => V.link?.finish(s), get venue() { return V.venue; } };
}

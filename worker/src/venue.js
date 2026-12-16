// 場地 QR：固定在場地周圍的 QR 立牌，讓現場觀眾用手機掃 QR，看到玩家正在玩的 AR 運動場
//
// D1 venues 資料表：場地名稱、QR 數量、QR 邊長、QR 中心離地高度、量好的 QR 位置（map_json）
// 即時連線：每個場地一個 Durable Object（VenueRoom），玩家的手機位置、運動場、闖關狀態都經過這裡轉給觀眾
//
// 路由（★ = 不用登入）：
// ★ GET  /api/venues/:id                場地資料（觀眾頁、玩家定位用）
// ★ GET  /api/venues/:id/live?role=…    即時連線（WebSocket），role = performer（玩家）或 spectator（觀眾）
//   GET  /api/admin/venues              後台：場地列表（管理員）
//   POST /api/admin/venues              後台：新增場地
//   POST /api/admin/venues/:id          後台：修改名稱、QR 數量、邊長、高度
//   POST /api/admin/venues/:id/map      後台：儲存量好的 QR 位置
//   POST /api/admin/venues/:id/delete   後台：刪除場地

export const VENUE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS venues ( id TEXT PRIMARY KEY, name TEXT NOT NULL, qr_count INTEGER NOT NULL, qr_size_cm REAL NOT NULL, qr_height_cm REAL NOT NULL, map_json TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL )`,
];

const ID_RE = /^[a-z0-9]{6,24}$/;
const clean = (s, n) => String(s ?? '').trim().slice(0, n);
const numIn = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };

function rowToVenue(r) {
  let map = null; try { map = r.map_json ? JSON.parse(r.map_json) : null; } catch {}
  return { id: r.id, name: r.name, qrCount: r.qr_count, qrSizeCm: r.qr_size_cm, qrHeightCm: r.qr_height_cm, map, surveyedAt: map?.surveyedAt || null, createdAt: r.created_at, updatedAt: r.updated_at };
}

function checkFields(b) {
  const name = clean(b.name, 40);
  const qrCount = numIn(b.qrCount, 1, 12);
  const qrSizeCm = numIn(b.qrSizeCm, 8, 80);
  const qrHeightCm = numIn(b.qrHeightCm, 0, 300);
  if (!name) return { error: '請輸入場地名稱' };
  if (!qrCount || !Number.isInteger(qrCount)) return { error: 'QR 數量要是 1～12 張' };
  if (!qrSizeCm) return { error: 'QR 邊長要在 8～80 公分之間' };
  if (qrHeightCm == null) return { error: 'QR 中心離地高度要在 0～300 公分之間' };
  return { name, qrCount, qrSizeCm, qrHeightCm };
}

const vec3 = (a) => Array.isArray(a) && a.length === 3 && a.every((x) => Number.isFinite(x) && Math.abs(x) < 1000);
function checkMap(m, v) {
  if (!m || !Array.isArray(m.qrs) || !m.qrs.length || m.qrs.length > 12) return '場地資料不對';
  for (const q of m.qrs) {
    if (typeof q.id !== 'string' || !/^\d{1,2}$/.test(q.id) || +q.id < 1 || +q.id > v.qr_count) return 'QR 編號不對';
    if (!vec3(q.center) || !vec3(q.normal) || (q.up && !vec3(q.up))) return 'QR 位置資料不對';
  }
  return null;
}

export const isPublicVenue = (req, path) => req.method === 'GET' && /^\/api\/venues\/[a-z0-9]{6,24}$/.test(path);

export async function handleVenue(env, { req, path, json, isAdmin }) {
  const M = req.method;
  const body = async () => { try { return await req.json(); } catch { return {}; } };

  let m = path.match(/^\/api\/venues\/([a-z0-9]{6,24})$/);
  if (m && M === 'GET') {
    const r = await env.DB.prepare(`SELECT * FROM venues WHERE id = ?`).bind(m[1]).first();
    return r ? json({ venue: rowToVenue(r) }) : json({ error: '找不到這個場地' }, 404);
  }
  if (!path.startsWith('/api/admin/venues')) return null;
  if (!isAdmin) return json({ error: '只有管理員可以設定場地' }, 403);

  if (path === '/api/admin/venues' && M === 'GET') {
    const { results } = await env.DB.prepare(`SELECT * FROM venues ORDER BY created_at DESC`).all();
    return json({ venues: results.map(rowToVenue) });
  }
  if (path === '/api/admin/venues' && M === 'POST') {
    const f = checkFields(await body());
    if (f.error) return json(f, 400);
    const id = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 10).replace(/[^a-z0-9]/g, 'x');
    const now = Date.now();
    await env.DB.prepare(`INSERT INTO venues (id, name, qr_count, qr_size_cm, qr_height_cm, map_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`)
      .bind(id, f.name, f.qrCount, f.qrSizeCm, f.qrHeightCm, now, now).run();
    return json({ venue: rowToVenue(await env.DB.prepare(`SELECT * FROM venues WHERE id = ?`).bind(id).first()) });
  }
  m = path.match(/^\/api\/admin\/venues\/([a-z0-9]{6,24})(?:\/(map|delete))?$/);
  if (!m || M !== 'POST') return json({ error: 'not found' }, 404);
  const v = await env.DB.prepare(`SELECT * FROM venues WHERE id = ?`).bind(m[1]).first();
  if (!v) return json({ error: '找不到這個場地' }, 404);
  const now = Date.now();
  if (m[2] === 'delete') {
    await env.DB.prepare(`DELETE FROM venues WHERE id = ?`).bind(v.id).run();
    return json({ ok: true });
  }
  if (m[2] === 'map') {
    const b = await body();
    const err = checkMap(b.map, v);
    if (err) return json({ error: err }, 400);
    const map = { version: 1, surveyedAt: now, qrs: b.map.qrs.map((q) => ({ id: q.id, size: v.qr_size_cm / 100, center: q.center, normal: q.normal, up: q.up || [0, 1, 0] })) };
    await env.DB.prepare(`UPDATE venues SET map_json = ?, updated_at = ? WHERE id = ?`).bind(JSON.stringify(map), now, v.id).run();
    return json({ venue: rowToVenue({ ...v, map_json: JSON.stringify(map), updated_at: now }) });
  }
  // 修改設定。QR 數量、邊長、高度改了，之前量的位置就不準了，要重新測量
  const f = checkFields(await body());
  if (f.error) return json(f, 400);
  const resurvey = f.qrCount !== v.qr_count || f.qrSizeCm !== v.qr_size_cm || f.qrHeightCm !== v.qr_height_cm;
  await env.DB.prepare(`UPDATE venues SET name = ?, qr_count = ?, qr_size_cm = ?, qr_height_cm = ?, map_json = ?, updated_at = ? WHERE id = ?`)
    .bind(f.name, f.qrCount, f.qrSizeCm, f.qrHeightCm, resurvey ? null : v.map_json, now, v.id).run();
  return json({ venue: rowToVenue(await env.DB.prepare(`SELECT * FROM venues WHERE id = ?`).bind(v.id).first()), resurvey });
}

// 即時連線：/api/venues/:id/live 交給那個場地的 Durable Object
export async function venueLive(env, req, id) {
  if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
  if (!env.VENUE_ROOM) return new Response('live not configured', { status: 503 });
  return env.VENUE_ROOM.get(env.VENUE_ROOM.idFromName(id)).fetch(req);
}

// ---------------- Durable Object：一個場地一間「直播間」 ----------------
// 同一時間只轉播一位玩家：最後開始的玩家會接手，前一位會收到 replaced。
// 玩家 → 伺服器：hello（運動場、放置位置、玩家名稱）、pose（手機位置，約每秒 12 次）、status（愛心、時間、次數）、course（設計時改了物件）、bye
// 伺服器 → 觀眾：state（目前的完整狀態）、pose、status、course、left（玩家離開）
// 伺服器 → 玩家：viewers（目前幾位觀眾）、replaced（被別人接手）
const MAX_MSG = 900 * 1024;
const STALE_MS = 30 * 60 * 1000;

export class VenueRoom {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; this.live = null; this.lastPosePersist = 0; }

  async _live() {
    if (!this.live) this.live = (await this.ctx.storage.get('live')) || {};
    if (this.live.t && Date.now() - this.live.t > STALE_MS) this.live = {};
    return this.live;
  }
  async _save() { this.live.t = Date.now(); await this.ctx.storage.put('live', this.live); }

  _sockets(role) {
    return this.ctx.getWebSockets().filter((ws) => { try { return ws.deserializeAttachment()?.role === role; } catch { return false; } });
  }
  _send(ws, msg) { try { ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)); } catch {} }
  _toSpectators(msg) { const s = JSON.stringify(msg); for (const ws of this._sockets('spectator')) this._send(ws, s); }
  _viewers(except) { const n = this._sockets('spectator').filter((w) => w !== except).length; for (const ws of this._sockets('performer')) this._send(ws, { type: 'viewers', n }); }
  _publicState(L) {
    return { type: 'state', active: !!L.performer, left: !!L.left, name: L.name || '', course: L.course || null, anchor: L.anchor || null, placement: L.placement || null, design: !!L.design, pose: L.pose || null, status: L.status || null };
  }

  async fetch(req) {
    const url = new URL(req.url);
    const role = url.searchParams.get('role') === 'performer' ? 'performer' : 'spectator';
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ role, id: crypto.randomUUID() });
    if (role === 'spectator') this._send(server, this._publicState(await this._live()));
    this._viewers();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    const a = ws.deserializeAttachment() || {};
    if (a.role !== 'performer') return; // 觀眾只接收
    if (typeof raw !== 'string' || raw.length > MAX_MSG) return;
    let m; try { m = JSON.parse(raw); } catch { return; }
    const L = await this._live();
    if (m.type === 'hello') {
      if (L.performer && L.performer !== a.id) for (const o of this._sockets('performer')) if (o !== ws) { try { if (o.deserializeAttachment()?.id === L.performer) this._send(o, { type: 'replaced' }); } catch {} }
      this.live = { performer: a.id, name: String(m.name || '玩家').slice(0, 20), course: m.course || null, anchor: m.anchor || null, placement: Array.isArray(m.placement) ? m.placement.slice(0, 16) : null, design: !!m.design, pose: null, status: m.status || null };
      await this._save();
      this._toSpectators(this._publicState(this.live));
      this._send(ws, { type: 'viewers', n: this._sockets('spectator').length });
      return;
    }
    if (L.performer !== a.id) { this._send(ws, { type: 'replaced' }); return; }
    if (m.type === 'pose') {
      L.pose = m; L.left = false;
      this._toSpectators(m);
      const now = Date.now();
      if (now - this.lastPosePersist > 2000) { this.lastPosePersist = now; await this._save(); }
    } else if (m.type === 'status') {
      L.status = m; await this._save(); this._toSpectators(m);
    } else if (m.type === 'course') {
      L.course = m.course || L.course; L.anchor = m.anchor || L.anchor;
      if (Array.isArray(m.placement)) L.placement = m.placement.slice(0, 16);
      await this._save();
      this._toSpectators({ type: 'course', course: L.course, anchor: L.anchor, placement: L.placement });
    } else if (m.type === 'bye') {
      this.live = {}; await this._save();
      this._toSpectators(this._publicState(this.live));
    }
  }

  async webSocketClose(ws) {
    let a = {}; try { a = ws.deserializeAttachment() || {}; } catch {}
    try { ws.close(); } catch {}
    const L = await this._live();
    if (a.role === 'performer' && L.performer === a.id) { L.left = true; await this._save(); this._toSpectators({ type: 'left' }); }
    this._viewers(ws);
  }
  async webSocketError(ws) { return this.webSocketClose(ws); }
}

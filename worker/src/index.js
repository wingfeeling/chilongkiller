// Cloudflare Worker：驗證 Firebase 登入 Token，並把資料存到 D1 資料庫
// 路由（★ = 不用登入也能用）：
//   GET  /api/profile                    取得個人資料
//   PUT  /api/profile                    更新個人資料
//   POST /api/runs                       新增一筆闖關紀錄
//   GET  /api/runs?days=180              取得最近的闖關紀錄
//   GET  /api/me                         我是不是管理員
// ★ GET  /api/leaderboard?course=ID      排行榜前 10 名（有登入會附上自己的名次）
// ★ GET  /api/levels?q=&by=&minArea=&maxArea=&sort=&limit=&offset=  搜尋已通過審核的投稿關卡
//   POST /api/levels                     投稿關卡（進入審核）
//   GET  /api/levels/mine                我的投稿與審核狀態
//   GET  /api/admin/levels?status=pending  後台：投稿列表（管理員）
//   POST /api/admin/levels/:id/review    後台：通過 / 退回（管理員）
// ★ GET  /api/schools                    學校清單（學生登入選學校用）
// ★ POST /api/school/login               學生／學校管理者登入
//   POST /api/school/password            自己改密碼；/api/school/bind、/unbind 學生綁定 Gmail
//   GET/POST /api/admin/schools          後台：學校帳號（管理員）
//   /api/school/:id/...                  學校後台：學生名單、統計、報表（學校管理者或管理員）
//   （學校相關的程式在 worker/src/school.js）
// ★ GET  /api/venues/:id、/api/venues/:id/live  場地 QR 與現場觀看（程式在 worker/src/venue.js）
//   /api/admin/venues…                  後台：場地 QR 設定（管理員）
//
// 環境變數：FIREBASE_PROJECT_ID、ALLOWED_ORIGINS、ADMIN_EMAILS（管理員的 Google 信箱，多個用逗號分隔）
// 這些變數和 D1 資料庫都寫在專案根目錄的 wrangler.toml，推上 GitHub 後 Cloudflare 會自動部署、自動建立資料庫。

import { SCHOOL_SCHEMA, handleSchool, verifySession, aliasFor } from './school.js';
import { VENUE_SCHEMA, handleVenue, isPublicVenue, venueLive, VenueRoom } from './venue.js';
export { VenueRoom }; // Durable Object：場地即時連線（wrangler.toml 的 durable_objects 會用到）

const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let jwksCache = { keys: null, exp: 0 };

function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
const b64urlJSON = (s) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

async function getKeys() {
  if (jwksCache.keys && Date.now() < jwksCache.exp) return jwksCache.keys;
  const res = await fetch(JWKS_URL);
  const { keys } = await res.json();
  const maxAge = +(/max-age=(\d+)/.exec(res.headers.get('cache-control') || '')?.[1] || 3600);
  jwksCache = { keys, exp: Date.now() + maxAge * 1000 };
  return keys;
}

async function verifyFirebaseToken(token, projectId) {
  const [h, p, sig] = token.split('.');
  if (!h || !p || !sig) throw new Error('bad token');
  const header = b64urlJSON(h), payload = b64urlJSON(p);
  if (header.alg !== 'RS256') throw new Error('bad alg');
  const jwk = (await getKeys()).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('unknown kid');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(sig), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error('bad signature');
  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId || payload.iss !== `https://securetoken.google.com/${projectId}`) throw new Error('bad audience');
  if (payload.exp < now || payload.iat > now + 300 || !payload.sub) throw new Error('expired');
  return payload;
}

function cors(env, req) {
  const origin = req.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const ok = allowed.includes(origin) || allowed.includes('*');
  return {
    'Access-Control-Allow-Origin': ok ? origin : allowed[0] || '',
    'Access-Control-Allow-Methods': 'GET,PUT,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

// 第一次收到請求時自動建立資料表（都是 IF NOT EXISTS，舊資料不會動），不用再到 D1 Console 貼 schema.sql
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users ( uid         TEXT PRIMARY KEY, email       TEXT, nickname    TEXT NOT NULL, gender      TEXT, height_cm   REAL, weight_kg   REAL, created_at  INTEGER NOT NULL, updated_at  INTEGER NOT NULL )`,
  `CREATE TABLE IF NOT EXISTS runs ( id           INTEGER PRIMARY KEY AUTOINCREMENT, uid          TEXT NOT NULL, course_id    TEXT NOT NULL, success      INTEGER NOT NULL, duration_s   REAL, distance_m   REAL, crouches     INTEGER, jumps        INTEGER, climb_m      REAL, calories     REAL, hearts_left  INTEGER, mode         TEXT, created_at   INTEGER NOT NULL )`,
  `CREATE INDEX IF NOT EXISTS idx_runs_uid_time ON runs (uid, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_runs_course ON runs (course_id, success, mode, duration_s)`,
  `CREATE TABLE IF NOT EXISTS levels ( id           TEXT PRIMARY KEY, uid          TEXT NOT NULL, author       TEXT, name         TEXT NOT NULL, status       TEXT NOT NULL, note         TEXT, level_json   TEXT NOT NULL, created_at   INTEGER NOT NULL, reviewed_at  INTEGER, reviewer     TEXT )`,
  `CREATE INDEX IF NOT EXISTS idx_levels_status ON levels (status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_levels_uid ON levels (uid, created_at)`,
  ...SCHOOL_SCHEMA,
  ...VENUE_SCHEMA,
];
// 之後新增的欄位（舊資料庫要補上；已經有了會出錯，忽略就好）
const MIGRATIONS = [`ALTER TABLE runs ADD COLUMN reaches INTEGER`];
let schemaReady = null;
function ensureSchema(env) {
  if (!schemaReady) schemaReady = (async () => {
    await env.DB.batch(SCHEMA.map((q) => env.DB.prepare(q)));
    for (const q of MIGRATIONS) { try { await env.DB.prepare(q).run(); } catch {} }
  })().catch((e) => { schemaReady = null; throw e; });
  return schemaReady;
}

const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null; };
const isAdmin = (env, user) => !!user?.email && user.email_verified !== false &&
  (env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).includes(user.email.toLowerCase());

// 投稿關卡的基本檢查（完整規格見 docs/level-spec.md；前端還會再算一次標準時間）
function checkLevel(L) {
  if (!L || L.format !== 'ar-park-level' || L.version !== 2) return '關卡格式不對（必須是 ar-park-level v2）';
  if (!L.size || !(L.size.w >= 4 && L.size.w <= 20 && L.size.d >= 4 && L.size.d <= 20)) return '場地大小必須在 4～20 格之間';
  if (!Array.isArray(L.objects) || L.objects.length < 2 || L.objects.length > 4000) return '物件數量不對';
  if (L.objects.filter((o) => o.t === 'start').length !== 1) return '必須剛好有一個入口';
  if (L.objects.filter((o) => o.t === 'goal').length !== 1) return '必須剛好有一個終點';
  if ((L.customObjects || []).length > 30) return '自訂物件最多 30 種';
  for (const p of L.customObjects || []) if (p.format !== 'ar-park-object' || !/^[a-z0-9][a-z0-9-]{1,39}$/.test(p.id || '')) return '自訂物件格式不對';
  return null;
}

export default {
  async fetch(req, env) {
    const url0 = new URL(req.url);
    // 網站和 API 在同一個 Worker：/api/* 由這裡處理，其他路徑交給靜態檔案；伺服器設定檔不對外公開
    if (/^\/(worker\/|\.git\/|\.wrangler\/|wrangler\.toml$|\.assetsignore$)/.test(url0.pathname)) return new Response('Not found', { status: 404 });
    // Google 登入用的頁面（/__/auth/*）轉送到 Firebase，讓登入流程留在網站自己的網址，
    // iPhone Safari、LINE 等會分隔儲存空間的瀏覽器才不會出現「missing initial state」
    if (url0.pathname.startsWith('/__/auth/') || url0.pathname.startsWith('/__/firebase/')) {
      const target = 'https://' + env.FIREBASE_PROJECT_ID + '.firebaseapp.com' + url0.pathname + url0.search;
      return fetch(new Request(target, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : req.body, redirect: 'manual' }));
    }
    const live = url0.pathname.match(/^\/api\/venues\/([a-z0-9]{6,24})\/live$/);
    if (live) return venueLive(env, req, live[1]);
    if (!url0.pathname.startsWith('/api/')) return env.ASSETS ? env.ASSETS.fetch(req) : new Response('Not found', { status: 404 });
    const headers = cors(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { headers });
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
    const url = new URL(req.url);
    const path = url.pathname;

    try {
      await ensureSchema(env);
      // 登入是選擇性的：公開路由沒登入也能用
      // 兩種登入：Firebase（Google、Email）或學校帳號（學生、學校管理者，ap1. 開頭的 Token）
      let user = null, acct = null;
      const auth = req.headers.get('Authorization') || '';
      const token = auth.replace(/^Bearer\s+/i, '').trim();
      if (token.startsWith('ap1.')) {
        acct = await verifySession(env, token);
        if (acct) user = { sub: acct.uid, email: null };
      } else if (/^\S+\.\S+\.\S+$/.test(token)) {
        try { user = await verifyFirebaseToken(token, env.FIREBASE_PROJECT_ID); } catch { user = null; }
        // 綁定到學生帳號的 Gmail：用學生帳號的身分
        if (user) { acct = await aliasFor(env, user.sub); if (acct) user = { ...user, sub: acct.uid }; }
      }
      const uid = user?.sub;
      const admin = !acct && isAdmin(env, user);
      const isPublic = (req.method === 'GET' && ['/api/leaderboard', '/api/levels', '/api/schools'].includes(path)) || (req.method === 'POST' && path === '/api/school/login') || isPublicVenue(req, path);
      if (!user && !isPublic) return json({ error: 'unauthorized' }, 401);

      const sch = await handleSchool(env, { req, url, path, json, user, acct, isAdmin: admin, verifyFirebase: (t) => verifyFirebaseToken(t, env.FIREBASE_PROJECT_ID) });
      if (sch) return sch;
      const ven = await handleVenue(env, { req, path, json, isAdmin: admin });
      if (ven) return ven;
      if (path === '/api/profile' && req.method === 'GET') {
        const row = await env.DB.prepare('SELECT nickname, gender, height_cm, weight_kg FROM users WHERE uid = ?').bind(uid).first();
        return json({ profile: row ? { nickname: row.nickname, gender: row.gender, heightCm: row.height_cm, weightKg: row.weight_kg } : null });
      }
      if (path === '/api/profile' && req.method === 'PUT') {
        const b = await req.json();
        const nickname = String(b.nickname || '').trim().slice(0, 20);
        const gender = ['male', 'female', 'other'].includes(b.gender) ? b.gender : 'other';
        let h = num(b.heightCm, 50, 260), w = num(b.weightKg, 10, 400);
        if (acct?.role === 'student') { h = acct.heightCm; w = acct.weightKg; } // 學生的身高體重由學校設定，不能自己改
        if (!nickname) return json({ error: 'nickname required' }, 400);
        const now = Date.now();
        await env.DB.prepare(`INSERT INTO users (uid, email, nickname, gender, height_cm, weight_kg, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(uid) DO UPDATE SET email=excluded.email, nickname=excluded.nickname, gender=excluded.gender,
          height_cm=excluded.height_cm, weight_kg=excluded.weight_kg, updated_at=excluded.updated_at`)
          .bind(uid, user.email || null, nickname, gender, h, w, now, now).run();
        return json({ ok: true });
      }
      if (path === '/api/runs' && req.method === 'POST') {
        const b = await req.json();
        await env.DB.prepare(`INSERT INTO runs (uid, course_id, success, duration_s, distance_m, crouches, jumps, reaches, climb_m, calories, hearts_left, mode, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(uid, String(b.courseId || '').slice(0, 60), b.success ? 1 : 0, num(b.durationS, 0, 86400), num(b.distanceM, 0, 100000),
            num(b.crouches, 0, 100000), num(b.jumps, 0, 100000), num(b.reaches, 0, 100000) ?? 0, num(b.climbM, 0, 10000), num(b.calories, 0, 100000),
            num(b.heartsLeft, 0, 99), String(b.mode || 'ar').slice(0, 10), Date.now()).run();
        return json({ ok: true });
      }
      if (path === '/api/runs' && req.method === 'GET') {
        const days = num(url.searchParams.get('days') || 180, 1, 3650);
        const since = Date.now() - days * 864e5;
        const { results } = await env.DB.prepare(`SELECT course_id, success, duration_s, distance_m, crouches, jumps, reaches, climb_m, calories, hearts_left, mode, created_at
          FROM runs WHERE uid = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 2000`).bind(uid, since).all();
        return json({ runs: results.map((r) => ({
          courseId: r.course_id, success: !!r.success, durationS: r.duration_s, distanceM: r.distance_m, crouches: r.crouches,
          jumps: r.jumps, reaches: r.reaches || 0, climbM: r.climb_m, calories: r.calories, heartsLeft: r.hearts_left, mode: r.mode, createdAt: r.created_at,
        })) });
      }
      if (path === '/api/me' && req.method === 'GET') return json({ isAdmin: admin, email: user.email || null, school: acct });

      // ---------- 排行榜：每人只取最快的一次，只算 AR 正式闖關（預覽模式不列入），3 秒以下視為異常不列入 ----------
      if (path === '/api/leaderboard' && req.method === 'GET') {
        const course = String(url.searchParams.get('course') || '').slice(0, 60);
        const best = `SELECT uid, MIN(duration_s) AS t FROM runs WHERE course_id = ? AND success = 1 AND mode = 'ar' AND duration_s >= 3 GROUP BY uid`;
        const { results } = await env.DB.prepare(`SELECT b.uid, b.t, u.nickname FROM (${best}) b LEFT JOIN users u ON u.uid = b.uid ORDER BY b.t ASC LIMIT 10`).bind(course).all();
        const top = results.map((r, i) => ({ rank: i + 1, nickname: r.nickname || '玩家', timeS: r.t, isMe: r.uid === uid }));
        let me = null;
        if (uid) {
          const mine = await env.DB.prepare(`SELECT MIN(duration_s) AS t FROM runs WHERE uid = ? AND course_id = ? AND success = 1 AND mode = 'ar' AND duration_s >= 3`).bind(uid, course).first();
          if (mine?.t != null) {
            const ahead = await env.DB.prepare(`SELECT COUNT(*) AS n FROM (${best}) WHERE t < ?`).bind(course, mine.t).first();
            me = { rank: (ahead?.n || 0) + 1, timeS: mine.t };
          }
        }
        const total = await env.DB.prepare(`SELECT COUNT(*) AS n FROM (${best})`).bind(course).first();
        return json({ top, me, total: total?.n || 0 });
      }

      // ---------- 投稿關卡 ----------
      // 搜尋：q 關鍵字、by = all / name / author、minArea / maxArea（平方公尺）、sort = new / area_asc / area_desc / name、limit / offset 分頁
      if (path === '/api/levels' && req.method === 'GET') {
        const sp = url.searchParams;
        const q = String(sp.get('q') || '').trim().slice(0, 40);
        const by = ['name', 'author'].includes(sp.get('by')) ? sp.get('by') : 'all';
        const minA = sp.get('minArea') ? num(sp.get('minArea'), 0, 100000) : null;
        const maxA = sp.get('maxArea') ? num(sp.get('maxArea'), 0, 100000) : null;
        const limit = Math.floor(num(sp.get('limit') || 60, 1, 100));
        const offset = Math.floor(num(sp.get('offset') || 0, 0, 1e6));
        const AREA = `(CAST(json_extract(level_json, '$.size.w') AS REAL) * CAST(json_extract(level_json, '$.size.d') AS REAL))`;
        const where = [`status = 'approved'`], binds = [];
        if (q) {
          const like = '%' + q.replace(/[\\%_]/g, (m) => '\\' + m) + '%';
          const conds = [];
          if (by !== 'author') { conds.push(`name LIKE ? ESCAPE '\\'`); binds.push(like); }
          if (by !== 'name') { conds.push(`author LIKE ? ESCAPE '\\'`); binds.push(like); }
          where.push('(' + conds.join(' OR ') + ')');
        }
        if (minA != null) { where.push(`${AREA} >= ?`); binds.push(minA); }
        if (maxA != null) { where.push(`${AREA} <= ?`); binds.push(maxA); }
        const order = { area_asc: `${AREA} ASC, reviewed_at DESC`, area_desc: `${AREA} DESC, reviewed_at DESC`, name: `name COLLATE NOCASE ASC, reviewed_at DESC` }[sp.get('sort')] || 'reviewed_at DESC';
        const W = where.join(' AND ');
        const { results } = await env.DB.prepare(`SELECT id, author, level_json FROM levels WHERE ${W} ORDER BY ${order} LIMIT ? OFFSET ?`).bind(...binds, limit, offset).all();
        const total = await env.DB.prepare(`SELECT COUNT(*) AS n FROM levels WHERE ${W}`).bind(...binds).first();
        return json({
          total: total?.n || 0,
          levels: results.map((r) => { const L = JSON.parse(r.level_json); return { ...L, id: 'u-' + r.id, author: r.author, submissionId: r.id }; }),
        });
      }
      if (path === '/api/levels' && req.method === 'POST') {
        const text = await req.text();
        if (text.length > 400000) return json({ error: '關卡檔案太大（上限 400 KB）' }, 400);
        const L = JSON.parse(text).level;
        const bad = checkLevel(L);
        if (bad) return json({ error: bad }, 400);
        const pending = await env.DB.prepare(`SELECT COUNT(*) AS n FROM levels WHERE uid = ? AND status = 'pending'`).bind(uid).first();
        if ((pending?.n || 0) >= 5) return json({ error: '審核中的投稿最多 5 個，請等審核完再投' }, 429);
        const prof = await env.DB.prepare('SELECT nickname FROM users WHERE uid = ?').bind(uid).first();
        const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        const author = prof?.nickname || '玩家';
        await env.DB.prepare(`INSERT INTO levels (id, uid, author, name, status, note, level_json, created_at) VALUES (?, ?, ?, ?, 'pending', '', ?, ?)`)
          .bind(id, uid, author, String(L.name || '未命名').slice(0, 40), JSON.stringify({ ...L, author }), Date.now()).run();
        return json({ submission: { id, status: 'pending' } });
      }
      if (path === '/api/levels/mine' && req.method === 'GET') {
        const { results } = await env.DB.prepare(`SELECT id, author, status, note, level_json, created_at, reviewed_at FROM levels WHERE uid = ? ORDER BY created_at DESC LIMIT 50`).bind(uid).all();
        return json({ submissions: results.map(rowToSub) });
      }
      if (path === '/api/admin/levels' && req.method === 'GET') {
        if (!admin) return json({ error: 'forbidden' }, 403);
        const status = url.searchParams.get('status') || 'pending';
        const q = status === 'all'
          ? env.DB.prepare(`SELECT id, uid, author, status, note, level_json, created_at, reviewed_at FROM levels ORDER BY created_at DESC LIMIT 200`)
          : env.DB.prepare(`SELECT id, uid, author, status, note, level_json, created_at, reviewed_at FROM levels WHERE status = ? ORDER BY created_at DESC LIMIT 200`).bind(status);
        const { results } = await q.all();
        return json({ submissions: results.map(rowToSub) });
      }
      const m = /^\/api\/admin\/levels\/([\w-]+)\/review$/.exec(path);
      if (m && req.method === 'POST') {
        if (!admin) return json({ error: 'forbidden' }, 403);
        const b = await req.json();
        const status = b.action === 'approve' ? 'approved' : b.action === 'reject' ? 'rejected' : null;
        if (!status) return json({ error: 'bad action' }, 400);
        await env.DB.prepare(`UPDATE levels SET status = ?, note = ?, reviewed_at = ?, reviewer = ? WHERE id = ?`)
          .bind(status, String(b.note || '').slice(0, 300), Date.now(), user.email || uid, m[1]).run();
        return json({ ok: true });
      }
      return json({ error: 'not found' }, 404);
    } catch (e) {
      console.error(e);
      return json({ error: 'server error' }, 500);
    }
  },
};

function rowToSub(r) {
  const level = JSON.parse(r.level_json);
  return { id: r.id, uid: r.uid, author: r.author, status: r.status, note: r.note, level, createdAt: r.created_at, reviewedAt: r.reviewed_at };
}

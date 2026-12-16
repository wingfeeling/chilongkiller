// 學校帳號：學校管理者、學生帳號、登入 Token、Gmail 綁定、學校統計
//
// 密碼不會用明碼傳到伺服器：瀏覽器先用 PBKDF2（60000 次）把密碼變成一把「登入金鑰」，
// 伺服器只存「金鑰 + 隨機鹽」的 SHA-256。這樣大量匯入學生時伺服器也不會算太久。
// 鹽 = ar-park|學校編號|角色|帳號（前端 js/school.js 的 deriveKey 要用一樣的規則）
//
// 登入 Token 是自己簽的（HMAC-SHA256），格式 ap1.<內容>.<簽章>，簽章用的密鑰第一次使用時自動產生，存在資料庫。

export const SCHOOL_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS schools ( id TEXT PRIMARY KEY, name TEXT NOT NULL, mgr_account TEXT NOT NULL, mgr_pw TEXT, mgr_tv INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL )`,
  `CREATE TABLE IF NOT EXISTS students ( uid TEXT PRIMARY KEY, school_id TEXT NOT NULL, student_no TEXT NOT NULL, name TEXT NOT NULL, pw TEXT, tv INTEGER NOT NULL DEFAULT 0, gender TEXT, height_cm REAL, weight_kg REAL, google_uid TEXT, google_email TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, last_login INTEGER )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_students_no ON students (school_id, student_no)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_students_google ON students (google_uid)`,
  `CREATE TABLE IF NOT EXISTS kv ( k TEXT PRIMARY KEY, v TEXT NOT NULL )`,
  `CREATE TABLE IF NOT EXISTS login_fail ( k TEXT PRIMARY KEY, n INTEGER NOT NULL, since INTEGER NOT NULL )`,
];

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); };
const rand = (n = 16) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const SESSION_DAYS = 30;

// ---- 登入金鑰 ----
const isKey = (k) => typeof k === 'string' && /^[0-9a-f]{64}$/.test(k);
export async function hashKey(key) { const salt = rand(12); return `${salt}$${await sha256(salt + '|' + key)}`; }
async function checkKey(stored, key) {
  if (!stored || !isKey(key)) return false;
  const [salt, h] = stored.split('$');
  const got = await sha256(salt + '|' + key);
  let diff = got.length ^ h.length;
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ (h.charCodeAt(i) || 0);
  return diff === 0;
}

// ---- 自己簽的登入 Token ----
let secretCache = null;
async function secret(env) {
  if (secretCache) return secretCache;
  await env.DB.prepare(`INSERT OR IGNORE INTO kv (k, v) VALUES ('session_secret', ?)`).bind(rand(32)).run();
  const row = await env.DB.prepare(`SELECT v FROM kv WHERE k = 'session_secret'`).first();
  secretCache = await crypto.subtle.importKey('raw', enc.encode(row.v), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  return secretCache;
}
async function signSession(env, payload) {
  const body = b64u(enc.encode(JSON.stringify({ ...payload, exp: Date.now() + SESSION_DAYS * 864e5 })));
  const sig = await crypto.subtle.sign('HMAC', await secret(env), enc.encode('ap1.' + body));
  return `ap1.${body}.${b64u(sig)}`;
}
// 驗證 Token，回傳帳號資料（學生／學校管理者），失敗回傳 null
export async function verifySession(env, token) {
  const [v, body, sig] = token.split('.');
  if (v !== 'ap1' || !body || !sig) return null;
  const ok = await crypto.subtle.verify('HMAC', await secret(env), unb64u(sig), enc.encode('ap1.' + body)).catch(() => false);
  if (!ok) return null;
  let p; try { p = JSON.parse(new TextDecoder().decode(unb64u(body))); } catch { return null; }
  if (!(p.exp > Date.now())) return null;
  if (p.role === 'student') {
    const s = await env.DB.prepare(`SELECT s.*, c.name AS school_name FROM students s JOIN schools c ON c.id = s.school_id WHERE s.uid = ?`).bind(p.uid).first();
    if (!s || s.tv !== p.tv) return null;          // 密碼被重設、帳號被刪掉 → 舊 Token 失效
    return studentAcct(s);
  }
  if (p.role === 'manager') {
    const c = await env.DB.prepare(`SELECT * FROM schools WHERE id = ?`).bind(p.sid).first();
    if (!c || c.mgr_tv !== p.tv) return null;
    return { role: 'manager', uid: 'mgr_' + c.id, schoolId: c.id, schoolName: c.name, account: c.mgr_account };
  }
  return null;
}
const studentAcct = (s) => ({
  role: 'student', uid: s.uid, schoolId: s.school_id, schoolName: s.school_name, studentNo: s.student_no, name: s.name,
  heightCm: s.height_cm, weightKg: s.weight_kg, gender: s.gender, googleEmail: s.google_email || null,
});

// 綁定過的 Google 帳號登入時，改用學生帳號的身分
export async function aliasFor(env, firebaseUid) {
  const s = await env.DB.prepare(`SELECT s.*, c.name AS school_name FROM students s JOIN schools c ON c.id = s.school_id WHERE s.google_uid = ?`).bind(firebaseUid).first();
  return s ? studentAcct(s) : null;
}

const clean = (v, n) => String(v ?? '').trim().slice(0, n);
const num = (v, lo, hi) => { if (v === '' || v == null) return null; const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null; };
const GENDER = (g) => (['male', 'female', 'other'].includes(g) ? g : 'other');

// 統計欄位：所有遊玩模式（AR、預覽、設計）都算運動量；成功／失敗只算闖關（不含設計）
const STATS_COLS = `COUNT(r.id) AS plays,
  SUM(CASE WHEN r.mode != 'design' AND r.success = 1 THEN 1 ELSE 0 END) AS success,
  SUM(CASE WHEN r.mode != 'design' AND r.success = 0 THEN 1 ELSE 0 END) AS fail,
  SUM(CASE WHEN r.mode = 'design' THEN 1 ELSE 0 END) AS designs,
  COALESCE(SUM(r.duration_s), 0) AS duration_s, COALESCE(SUM(r.distance_m), 0) AS distance_m,
  COALESCE(SUM(r.crouches), 0) AS crouches, COALESCE(SUM(r.jumps), 0) AS jumps, COALESCE(SUM(r.reaches), 0) AS reaches,
  COALESCE(SUM(r.climb_m), 0) AS climb_m, COALESCE(SUM(r.calories), 0) AS calories,
  COUNT(DISTINCT CASE WHEN r.id IS NOT NULL THEN date(r.created_at / 1000, 'unixepoch', '+8 hours') END) AS days,
  MIN(CASE WHEN r.success = 1 AND r.mode = 'ar' THEN r.duration_s END) AS best_s,
  MAX(r.created_at) AS last_play`;

async function tooManyFails(env, k) {
  const r = await env.DB.prepare(`SELECT n, since FROM login_fail WHERE k = ?`).bind(k).first();
  return r && r.n >= 8 && Date.now() - r.since < 10 * 60e3;
}
async function noteFail(env, k) {
  const now = Date.now();
  await env.DB.prepare(`INSERT INTO login_fail (k, n, since) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET
    n = CASE WHEN ? - login_fail.since > 600000 THEN 1 ELSE login_fail.n + 1 END,
    since = CASE WHEN ? - login_fail.since > 600000 THEN ? ELSE login_fail.since END`).bind(k, now, now, now, now).run();
}

// 處理 /api/school*、/api/schools*、/api/admin/schools* 路由；不是這些路由就回傳 null
// ctx = { req, url, path, json, user, acct, isAdmin, verifyFirebase }
export async function handleSchool(env, ctx) {
  const { req, url, path, json, acct } = ctx;
  const M = req.method;
  const body = async () => { try { return await req.json(); } catch { return {}; } };

  // ★ 學校清單（登入畫面選學校用）
  if (path === '/api/schools' && M === 'GET') {
    const { results } = await env.DB.prepare(`SELECT id, name FROM schools ORDER BY name COLLATE NOCASE`).all();
    return json({ schools: results });
  }

  // ★ 學生／學校管理者登入
  if (path === '/api/school/login' && M === 'POST') {
    const b = await body();
    const sid = clean(b.schoolId, 40), account = clean(b.account, 40).toLowerCase();
    if (!sid || !account || !isKey(b.key)) return json({ error: '請選擇學校，並輸入帳號和密碼' }, 400);
    const failKey = `${sid}|${b.role}|${account}`;
    if (await tooManyFails(env, failKey)) return json({ error: '密碼錯太多次了，請 10 分鐘後再試' }, 429);
    const school = await env.DB.prepare(`SELECT * FROM schools WHERE id = ?`).bind(sid).first();
    if (!school) return json({ error: '找不到這所學校' }, 404);
    if (b.role === 'manager') {
      if (school.mgr_account.toLowerCase() !== account || !(await checkKey(school.mgr_pw, b.key))) { await noteFail(env, failKey); return json({ error: '學校管理帳號或密碼不正確' }, 401); }
      const token = await signSession(env, { role: 'manager', sid, tv: school.mgr_tv });
      return json({ token, account: { role: 'manager', uid: 'mgr_' + sid, schoolId: sid, schoolName: school.name, account: school.mgr_account } });
    }
    const s = await env.DB.prepare(`SELECT * FROM students WHERE school_id = ? AND lower(student_no) = ?`).bind(sid, account).first();
    if (!s || !(await checkKey(s.pw, b.key))) { await noteFail(env, failKey); return json({ error: '學號或密碼不正確' }, 401); }
    await env.DB.prepare(`UPDATE students SET last_login = ? WHERE uid = ?`).bind(Date.now(), s.uid).run();
    const token = await signSession(env, { role: 'student', uid: s.uid, tv: s.tv });
    return json({ token, account: studentAcct({ ...s, school_name: school.name }) });
  }

  if (!path.startsWith('/api/school') && !path.startsWith('/api/admin/schools')) return null;
  if (!ctx.user) return json({ error: 'unauthorized' }, 401);

  // 自己改密碼（學生、學校管理者）
  if (path === '/api/school/password' && M === 'POST') {
    const b = await body();
    if (!acct) return json({ error: '這個帳號不是學校帳號' }, 400);
    if (!isKey(b.oldKey) || !isKey(b.newKey)) return json({ error: '請輸入舊密碼和新密碼' }, 400);
    if (acct.role === 'student') {
      const s = await env.DB.prepare(`SELECT pw FROM students WHERE uid = ?`).bind(acct.uid).first();
      if (!(await checkKey(s?.pw, b.oldKey))) return json({ error: '舊密碼不正確' }, 401);
      await env.DB.prepare(`UPDATE students SET pw = ?, tv = tv + 1, updated_at = ? WHERE uid = ?`).bind(await hashKey(b.newKey), Date.now(), acct.uid).run();
      const s2 = await env.DB.prepare(`SELECT tv FROM students WHERE uid = ?`).bind(acct.uid).first();
      return json({ ok: true, token: await signSession(env, { role: 'student', uid: acct.uid, tv: s2.tv }) });
    }
    const c = await env.DB.prepare(`SELECT mgr_pw FROM schools WHERE id = ?`).bind(acct.schoolId).first();
    if (!(await checkKey(c?.mgr_pw, b.oldKey))) return json({ error: '舊密碼不正確' }, 401);
    await env.DB.prepare(`UPDATE schools SET mgr_pw = ?, mgr_tv = mgr_tv + 1, updated_at = ? WHERE id = ?`).bind(await hashKey(b.newKey), Date.now(), acct.schoolId).run();
    const c2 = await env.DB.prepare(`SELECT mgr_tv FROM schools WHERE id = ?`).bind(acct.schoolId).first();
    return json({ ok: true, token: await signSession(env, { role: 'manager', sid: acct.schoolId, tv: c2.mgr_tv }) });
  }

  // 學生綁定 Gmail：要先在瀏覽器登入那個 Google 帳號（證明是本人），把它的 Token 送來
  if (path === '/api/school/bind' && M === 'POST') {
    if (acct?.role !== 'student') return json({ error: '只有學生帳號可以綁定' }, 400);
    const b = await body();
    let g;
    try { g = await ctx.verifyFirebase(String(b.idToken || '')); } catch { return json({ error: 'Google 帳號驗證失敗，請再試一次' }, 401); }
    if (!g.email || g.email_verified === false) return json({ error: '這個帳號的 Email 還沒驗證，請先到信箱點驗證信' }, 400);
    const cur = await env.DB.prepare(`SELECT google_uid FROM students WHERE uid = ?`).bind(acct.uid).first();
    if (cur?.google_uid && cur.google_uid !== g.sub) return json({ error: '這個學生帳號已經綁定別的 Gmail，請先解除綁定' }, 409);
    const other = await env.DB.prepare(`SELECT uid FROM students WHERE google_uid = ? AND uid != ?`).bind(g.sub, acct.uid).first();
    if (other) return json({ error: '這個 Gmail 已經綁定在別的學生帳號上了' }, 409);
    // 把這個 Gmail 以前玩的紀錄、投稿都併到學生帳號
    const moved = await env.DB.prepare(`SELECT COUNT(*) AS n FROM runs WHERE uid = ?`).bind(g.sub).first();
    await env.DB.batch([
      env.DB.prepare(`UPDATE runs SET uid = ? WHERE uid = ?`).bind(acct.uid, g.sub),
      env.DB.prepare(`UPDATE levels SET uid = ? WHERE uid = ?`).bind(acct.uid, g.sub),
      env.DB.prepare(`DELETE FROM users WHERE uid = ?`).bind(g.sub),
      env.DB.prepare(`UPDATE students SET google_uid = ?, google_email = ?, updated_at = ? WHERE uid = ?`).bind(g.sub, g.email, Date.now(), acct.uid),
    ]);
    return json({ ok: true, email: g.email, movedRuns: moved?.n || 0 });
  }
  if (path === '/api/school/unbind' && M === 'POST') {
    if (acct?.role !== 'student') return json({ error: '只有學生帳號可以解除綁定' }, 400);
    await env.DB.prepare(`UPDATE students SET google_uid = NULL, google_email = NULL, updated_at = ? WHERE uid = ?`).bind(Date.now(), acct.uid).run();
    return json({ ok: true });
  }

  // ---------- 平台管理員：學校帳號管理 ----------
  if (path === '/api/admin/schools') {
    if (!ctx.isAdmin) return json({ error: 'forbidden' }, 403);
    if (M === 'GET') {
      const { results } = await env.DB.prepare(`SELECT c.id, c.name, c.mgr_account, c.created_at, (SELECT COUNT(*) FROM students s WHERE s.school_id = c.id) AS students
        FROM schools c ORDER BY c.created_at DESC`).all();
      return json({ schools: results.map((r) => ({ id: r.id, name: r.name, account: r.mgr_account, students: r.students, createdAt: r.created_at })) });
    }
    if (M === 'POST') {
      const b = await body();
      const name = clean(b.name, 40), account = clean(b.account, 40);
      if (!name) return json({ error: '請輸入學校名稱' }, 400);
      if (!/^[A-Za-z0-9._-]{3,40}$/.test(account)) return json({ error: '管理帳號要 3～40 個英文字母、數字或 . _ -' }, 400);
      const dup = await env.DB.prepare(`SELECT id FROM schools WHERE name = ?`).bind(name).first();
      if (dup) return json({ error: '已經有同名的學校了' }, 409);
      const id = 's' + Date.now().toString(36) + rand(2);
      const now = Date.now();
      await env.DB.prepare(`INSERT INTO schools (id, name, mgr_account, mgr_pw, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)`).bind(id, name, account, now, now).run();
      return json({ school: { id, name, account } });
    }
  }
  let m = /^\/api\/admin\/schools\/([\w-]+)\/delete$/.exec(path);
  if (m && M === 'POST') {
    if (!ctx.isAdmin) return json({ error: 'forbidden' }, 403);
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM students WHERE school_id = ?`).bind(m[1]),
      env.DB.prepare(`DELETE FROM schools WHERE id = ?`).bind(m[1]),
    ]);
    return json({ ok: true });
  }

  // ---------- 學校後台（學校管理者，或平台管理員） ----------
  m = /^\/api\/school\/([\w-]+)(\/.*)?$/.exec(path);
  if (!m) return json({ error: 'not found' }, 404);
  const sid = m[1], sub = m[2] || '';
  const canManage = ctx.isAdmin || (acct?.role === 'manager' && acct.schoolId === sid);
  if (!canManage) return json({ error: 'forbidden' }, 403);
  const school = await env.DB.prepare(`SELECT * FROM schools WHERE id = ?`).bind(sid).first();
  if (!school) return json({ error: '找不到這所學校' }, 404);

  // 學校資料＋每個學生的統計（from / to：毫秒時間，可省略）
  if (sub === '' && M === 'GET') {
    const from = num(url.searchParams.get('from'), 0, 1e15) ?? 0, to = num(url.searchParams.get('to'), 0, 1e15) ?? 1e15;
    const { results } = await env.DB.prepare(`SELECT s.uid, s.student_no, s.name, s.gender, s.height_cm, s.weight_kg, s.google_email, s.last_login, s.created_at, ${STATS_COLS}
      FROM students s LEFT JOIN runs r ON r.uid = s.uid AND r.created_at >= ? AND r.created_at < ?
      WHERE s.school_id = ? GROUP BY s.uid ORDER BY s.student_no`).bind(from, to, sid).all();
    return json({
      school: { id: school.id, name: school.name, account: school.mgr_account, hasPassword: !!school.mgr_pw },
      students: results.map((r) => ({
        uid: r.uid, studentNo: r.student_no, name: r.name, gender: r.gender, heightCm: r.height_cm, weightKg: r.weight_kg,
        googleEmail: r.google_email, lastLogin: r.last_login, createdAt: r.created_at,
        stats: {
          plays: r.plays, success: r.success || 0, fail: r.fail || 0, designs: r.designs || 0, durationS: r.duration_s, distanceM: r.distance_m,
          crouches: r.crouches, jumps: r.jumps, reaches: r.reaches, climbM: r.climb_m, calories: r.calories, days: r.days, bestS: r.best_s, lastPlay: r.last_play,
        },
      })),
    });
  }
  // 改學校名稱
  if (sub === '' && M === 'PUT') {
    const b = await body();
    const name = clean(b.name, 40);
    if (!name) return json({ error: '請輸入學校名稱' }, 400);
    const dup = await env.DB.prepare(`SELECT id FROM schools WHERE name = ? AND id != ?`).bind(name, sid).first();
    if (dup) return json({ error: '已經有同名的學校了' }, 409);
    await env.DB.prepare(`UPDATE schools SET name = ?, updated_at = ? WHERE id = ?`).bind(name, Date.now(), sid).run();
    return json({ ok: true });
  }
  // 平台管理員設定／重設學校管理密碼
  if (sub === '/manager-password' && M === 'POST') {
    if (!ctx.isAdmin) return json({ error: 'forbidden' }, 403);
    const b = await body();
    if (!isKey(b.key)) return json({ error: '請輸入密碼' }, 400);
    await env.DB.prepare(`UPDATE schools SET mgr_pw = ?, mgr_tv = mgr_tv + 1, updated_at = ? WHERE id = ?`).bind(await hashKey(b.key), Date.now(), sid).run();
    return json({ ok: true });
  }
  // 遊玩明細（報表、學生詳細資料用）；uid 可只看一位學生
  if (sub === '/runs' && M === 'GET') {
    const from = num(url.searchParams.get('from'), 0, 1e15) ?? 0, to = num(url.searchParams.get('to'), 0, 1e15) ?? 1e15;
    const one = url.searchParams.get('uid');
    const { results } = await env.DB.prepare(`SELECT r.uid, s.student_no, s.name, r.course_id, r.success, r.duration_s, r.distance_m, r.crouches, r.jumps, r.reaches, r.climb_m, r.calories, r.hearts_left, r.mode, r.created_at
      FROM runs r JOIN students s ON s.uid = r.uid WHERE s.school_id = ? AND r.created_at >= ? AND r.created_at < ? ${one ? 'AND r.uid = ?' : ''}
      ORDER BY r.created_at DESC LIMIT 20000`).bind(...[sid, from, to, ...(one ? [one] : [])]).all();
    return json({ runs: results.map((r) => ({
      uid: r.uid, studentNo: r.student_no, name: r.name, courseId: r.course_id, success: !!r.success, durationS: r.duration_s, distanceM: r.distance_m,
      crouches: r.crouches, jumps: r.jumps, reaches: r.reaches, climbM: r.climb_m, calories: r.calories, heartsLeft: r.hearts_left, mode: r.mode, createdAt: r.created_at,
    })) });
  }
  // 匯入／新增學生（一次最多 300 位，前端會分批送）
  // 學號已經存在：更新姓名、身高、體重、性別；有給密碼才改密碼
  if (sub === '/students' && M === 'POST') {
    const b = await body();
    const list = Array.isArray(b.students) ? b.students.slice(0, 300) : [];
    if (!list.length) return json({ error: '沒有學生資料' }, 400);
    const { results: existing } = await env.DB.prepare(`SELECT uid, student_no FROM students WHERE school_id = ?`).bind(sid).all();
    const byNo = new Map(existing.map((r) => [r.student_no.toLowerCase(), r.uid]));
    const now = Date.now(), stmts = [], errors = [];
    let added = 0, updated = 0;
    for (const [i, s] of list.entries()) {
      const no = clean(s.studentNo, 40), name = clean(s.name, 30);
      if (!/^[A-Za-z0-9._-]{1,40}$/.test(no)) { errors.push({ row: i, error: '學號只能有英文字母、數字或 . _ -' }); continue; }
      if (!name) { errors.push({ row: i, error: '沒有姓名' }); continue; }
      const h = num(s.heightCm, 50, 260), w = num(s.weightKg, 10, 400), g = GENDER(s.gender);
      const uid0 = byNo.get(no.toLowerCase());
      if (uid0) {
        stmts.push(env.DB.prepare(`UPDATE students SET name = ?, gender = ?, height_cm = COALESCE(?, height_cm), weight_kg = COALESCE(?, weight_kg), updated_at = ? WHERE uid = ?`).bind(name, g, h, w, now, uid0));
        if (isKey(s.key)) stmts.push(env.DB.prepare(`UPDATE students SET pw = ?, tv = tv + 1 WHERE uid = ?`).bind(await hashKey(s.key), uid0));
        stmts.push(env.DB.prepare(`UPDATE users SET height_cm = COALESCE(?, height_cm), weight_kg = COALESCE(?, weight_kg), gender = ?, updated_at = ? WHERE uid = ?`).bind(h, w, g, now, uid0));
        updated++;
      } else {
        if (!isKey(s.key)) { errors.push({ row: i, error: '新學生要有初始密碼' }); continue; }
        const uid = 'stu_' + rand(10);
        byNo.set(no.toLowerCase(), uid);
        stmts.push(env.DB.prepare(`INSERT INTO students (uid, school_id, student_no, name, pw, gender, height_cm, weight_kg, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(uid, sid, no, name, await hashKey(s.key), g, h, w, now, now));
        // 玩家資料（暱稱預設是姓名，學生登入後可以改暱稱；身高體重由學校設定）
        stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO users (uid, email, nickname, gender, height_cm, weight_kg, created_at, updated_at) VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`)
          .bind(uid, name.slice(0, 20), g, h, w, now, now));
        added++;
      }
    }
    if (stmts.length) await env.DB.batch(stmts);
    return json({ added, updated, errors });
  }
  m = /^\/students\/([\w-]+)(\/delete|\/unbind)?$/.exec(sub);
  if (m && M === 'POST') {
    const st = await env.DB.prepare(`SELECT uid FROM students WHERE uid = ? AND school_id = ?`).bind(m[1], sid).first();
    if (!st) return json({ error: '找不到這位學生' }, 404);
    if (m[2] === '/delete') {
      await env.DB.batch([
        env.DB.prepare(`DELETE FROM students WHERE uid = ?`).bind(st.uid),
        env.DB.prepare(`DELETE FROM users WHERE uid = ?`).bind(st.uid),
      ]);
      return json({ ok: true });
    }
    if (m[2] === '/unbind') {
      await env.DB.prepare(`UPDATE students SET google_uid = NULL, google_email = NULL, updated_at = ? WHERE uid = ?`).bind(Date.now(), st.uid).run();
      return json({ ok: true });
    }
    // 修改學生資料／重設密碼
    const b = await body();
    const name = clean(b.name, 30);
    if (!name) return json({ error: '請輸入姓名' }, 400);
    const h = num(b.heightCm, 50, 260), w = num(b.weightKg, 10, 400), g = GENDER(b.gender), now = Date.now();
    const stmts = [
      env.DB.prepare(`UPDATE students SET name = ?, gender = ?, height_cm = ?, weight_kg = ?, updated_at = ? WHERE uid = ?`).bind(name, g, h, w, now, st.uid),
      env.DB.prepare(`UPDATE users SET height_cm = ?, weight_kg = ?, gender = ?, updated_at = ? WHERE uid = ?`).bind(h, w, g, now, st.uid),
    ];
    if (isKey(b.key)) stmts.push(env.DB.prepare(`UPDATE students SET pw = ?, tv = tv + 1 WHERE uid = ?`).bind(await hashKey(b.key), st.uid));
    await env.DB.batch(stmts);
    return json({ ok: true });
  }
  return json({ error: 'not found' }, 404);
}

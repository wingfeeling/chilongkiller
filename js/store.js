// 資料存取：有設定 API_BASE（Cloudflare Worker + D1）就存雲端，否則存在本機 localStorage。
import { API_BASE } from './config.js';
import { getIdToken, clearSchoolSession } from './auth.js';
import { storage } from './safe-storage.js';

const remote = (user) => !!API_BASE && user && !user.guest;
const cloud = () => !!API_BASE;
const lk = (user, k) => `arpark_${k}_${user.uid}`;
const lget = (user, k, d) => { try { return JSON.parse(storage.getItem(lk(user, k))) ?? d; } catch { return d; } };
const lset = (user, k, v) => storage.setItem(lk(user, k), JSON.stringify(v));
// 本機的「全站」資料（沒有雲端時，排行榜和投稿都存在這台裝置）
const gget = (k, d) => { try { return JSON.parse(storage.getItem('arpark_g_' + k)) ?? d; } catch { return d; } };
const gset = (k, v) => storage.setItem('arpark_g_' + k, JSON.stringify(v));

export async function api(path, opts = {}) {
  const token = await getIdToken().catch(() => null);
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API_BASE.replace(/\/$/, '') + path, { ...opts, headers });
  if (!res.ok) {
    // 學校帳號的登入過期，或密碼被學校重設：回到登入畫面
    if (res.status === 401 && token?.startsWith('ap1.') && path !== '/api/school/password') { clearSchoolSession(); location.reload(); }
    let msg = `API ${res.status}`;
    try { const j = await res.json(); if (j.error) msg = j.error; } catch {}
    throw new Error(msg);
  }
  return res.json();
}

// ---------------- 個人資料 ----------------
export async function getProfile(user) {
  if (remote(user)) {
    try { const p = (await api('/api/profile')).profile; if (p) lset(user, 'profile', p); return p; }
    catch (e) { console.warn(e); }
  }
  return lget(user, 'profile', null);
}

export async function saveProfile(user, profile) {
  lset(user, 'profile', profile);
  if (remote(user)) await api('/api/profile', { method: 'PUT', body: JSON.stringify(profile) });
  return profile;
}

// ---------------- 闖關紀錄 ----------------
export async function addRun(user, run, nickname) {
  const runs = lget(user, 'runs', []);
  runs.push(run);
  lset(user, 'runs', runs.slice(-500));
  // 本機排行榜（只算 AR 正式闖關成功的成績）
  if (run.success && run.mode === 'ar') {
    const lb = gget('lb_' + run.courseId, []);
    const me = lb.find((e) => e.uid === user.uid);
    if (!me) lb.push({ uid: user.uid, nickname: nickname || '玩家', timeS: run.durationS });
    else if (run.durationS < me.timeS) { me.timeS = run.durationS; me.nickname = nickname || me.nickname; }
    gset('lb_' + run.courseId, lb);
  }
  if (remote(user)) {
    try { await api('/api/runs', { method: 'POST', body: JSON.stringify(run) }); }
    catch (e) { console.warn('上傳紀錄失敗，已先存在本機', e); }
  }
}

export async function listRuns(user) {
  if (remote(user)) {
    try { const r = (await api('/api/runs?days=3650')).runs; lset(user, 'runs', r); return r; }
    catch (e) { console.warn(e); }
  }
  return lget(user, 'runs', []);
}

// 每個關卡的個人最快紀錄（只算 AR 正式闖關成功；預覽模式不列入）
export function bestByCourse(runs) {
  const best = {};
  for (const r of runs) {
    if (!r.success || r.mode !== 'ar') continue;
    if (best[r.courseId] == null || r.durationS < best[r.courseId]) best[r.courseId] = r.durationS;
  }
  return best;
}

// 排行榜：前 10 名＋自己的名次
export async function leaderboard(user, courseId) {
  if (cloud()) {
    try { return await api('/api/leaderboard?course=' + encodeURIComponent(courseId)); }
    catch (e) { console.warn(e); }
  }
  const lb = gget('lb_' + courseId, []).sort((a, b) => a.timeS - b.timeS);
  const top = lb.slice(0, 10).map((e, i) => ({ rank: i + 1, nickname: e.nickname, timeS: e.timeS, isMe: e.uid === user?.uid }));
  const idx = lb.findIndex((e) => e.uid === user?.uid);
  return { top, me: idx >= 0 ? { rank: idx + 1, timeS: lb[idx].timeS } : null, total: lb.length, local: true };
}

// ---------------- 帳號身分 ----------------
// 有雲端時由 Worker 判斷是不是管理員（ADMIN_EMAILS）；沒雲端時網址加 ?admin 可以進後台測試
export async function getMe(user) {
  if (remote(user)) {
    try { return await api('/api/me'); } catch (e) { console.warn(e); }
  }
  return { isAdmin: !cloud() && new URLSearchParams(location.search).has('admin') };
}

// ---------------- 關卡投稿 ----------------
// 投稿紀錄：{ id, uid, author, status: pending/approved/rejected, note, level, createdAt, reviewedAt }
// 搜尋已通過的投稿關卡：opts = { q, by: all/name/author, minArea, maxArea, sort: new/area_asc/area_desc/name, limit, offset }
// 回傳 { levels, total }
export const levelArea = (L) => (+L?.size?.w || 0) * (+L?.size?.d || 0);
export function matchLevel(L, author, { q = '', by = 'all', minArea = null, maxArea = null } = {}) {
  const k = q.trim().toLowerCase();
  if (k) {
    const inName = String(L.name || '').toLowerCase().includes(k), inAuthor = String(author || '').toLowerCase().includes(k);
    if (by === 'name' ? !inName : by === 'author' ? !inAuthor : !(inName || inAuthor)) return false;
  }
  const a = levelArea(L);
  if (minArea != null && a < minArea) return false;
  if (maxArea != null && a > maxArea) return false;
  return true;
}
export function sortLevels(list, sort) {
  const by = { area_asc: (a, b) => levelArea(a) - levelArea(b), area_desc: (a, b) => levelArea(b) - levelArea(a), name: (a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hant') }[sort];
  return by ? [...list].sort(by) : list;
}
export async function listApprovedLevels(opts = {}) {
  const { limit = 30, offset = 0 } = opts;
  if (cloud()) {
    const p = new URLSearchParams();
    for (const k of ['q', 'by', 'minArea', 'maxArea', 'sort']) if (opts[k] != null && opts[k] !== '') p.set(k, opts[k]);
    p.set('limit', limit); p.set('offset', offset);
    const r = await api('/api/levels?' + p);
    return { levels: r.levels || [], total: r.total ?? (r.levels || []).length };
  }
  const all = gget('levels', []).filter((s) => s.status === 'approved')
    .sort((a, b) => (b.reviewedAt || 0) - (a.reviewedAt || 0))
    .map((s) => ({ ...s.level, author: s.author, submissionId: s.id }))
    .filter((L) => matchLevel(L, L.author, opts));
  const sorted = sortLevels(all, opts.sort);
  return { levels: sorted.slice(offset, offset + limit), total: sorted.length };
}

export async function submitLevel(user, level, author) {
  if (cloud()) {
    if (!remote(user)) throw new Error('要先用 Google 帳號登入才能投稿');
    return (await api('/api/levels', { method: 'POST', body: JSON.stringify({ level }) })).submission;
  }
  const db = gget('levels', []);
  const sub = { id: 'sub-' + Date.now().toString(36), uid: user.uid, author, status: 'pending', note: '', level: { ...level, author }, createdAt: Date.now() };
  db.push(sub); gset('levels', db);
  return sub;
}

export async function myLevels(user) {
  if (cloud()) {
    if (!remote(user)) return [];
    try { return (await api('/api/levels/mine')).submissions; } catch (e) { console.warn(e); return []; }
  }
  return gget('levels', []).filter((s) => s.uid === user.uid);
}

export async function adminLevels(user, status = 'pending') {
  if (cloud()) return (await api('/api/admin/levels?status=' + status)).submissions;
  return gget('levels', []).filter((s) => status === 'all' || s.status === status).sort((a, b) => b.createdAt - a.createdAt);
}

export async function reviewLevel(user, id, action, note = '') {
  if (cloud()) return api(`/api/admin/levels/${encodeURIComponent(id)}/review`, { method: 'POST', body: JSON.stringify({ action, note }) });
  const db = gget('levels', []);
  const s = db.find((x) => x.id === id);
  if (s) { s.status = action === 'approve' ? 'approved' : 'rejected'; s.note = note; s.reviewedAt = Date.now(); if (s.status === 'approved') s.level.id = 'u-' + s.id; }
  gset('levels', db);
  return { ok: true };
}

// ---------------- 設計中的關卡（草稿，存在這台裝置） ----------------
export const listDrafts = (user) => lget(user, 'drafts', []);
export function saveDraft(user, level) {
  const list = lget(user, 'drafts', []).filter((d) => d.id !== level.id);
  list.unshift({ ...level, updatedAt: Date.now() });
  lset(user, 'drafts', list.slice(0, 30));
}
export function deleteDraft(user, id) { lset(user, 'drafts', lget(user, 'drafts', []).filter((d) => d.id !== id)); }

// ---------------- 自訂物件庫（上傳的 .arobj.json） ----------------
export const listObjects = (user) => lget(user, 'objlib', []);
export function saveObject(user, pack) {
  const list = lget(user, 'objlib', []).filter((p) => p.id !== pack.id);
  list.push(pack); lset(user, 'objlib', list.slice(-30));
}
export function deleteObject(user, id) { lset(user, 'objlib', lget(user, 'objlib', []).filter((p) => p.id !== id)); }

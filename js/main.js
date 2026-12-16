import { GAME, GUEST_PROFILE, API_BASE } from './config.js';
import { BUILTIN_LEVELS, prepareLevel } from './levels.js';
import { initAuth, signInWithGoogle, signInGuest, signOut, firebaseReady, currentGuest, clearGuest, signInWithEmail, signUpWithEmail, resetPassword, authErrorText, inAppBrowser, takeRedirectError, schoolSession, updateSchoolAccount } from './auth.js';
import {
  getProfile, saveProfile, addRun, listRuns, bestByCourse, leaderboard, getMe,
  listApprovedLevels, levelArea, matchLevel, sortLevels, submitLevel, myLevels, adminLevels, reviewLevel,
  listDrafts, saveDraft, deleteDraft, listObjects, saveObject, deleteObject,
} from './store.js';
import { bmi, bmiCategory, adviceFor, computeStats, fmtTime } from './profile.js';
import { estimateCalories } from './calories.js';
import { celebrate } from './fx.js';
import { audio } from './audio.js';
import { normalizeLevel, sizeLabel, storeyText, storeyLabel, storeyOf, STOREY, LEVEL_FORMAT, LEVEL_VERSION, DIR_LABEL } from './level/spec.js';
import { BUILTIN, CATEGORY_ORDER, slotOf, normalizeCustom, customType, getDef, triggerText, CUSTOM_PREFIX } from './level/objects.js';
import { estimateTime, medalOf, MEDAL } from './level/timing.js';
import { initSchool } from './school-ui.js';
import { initVenue } from './venue/venue-ui.js';

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const HEART_SVG = '<svg viewBox="0 0 24 22" width="1em" height="1em"><path d="M12 21.3l-1.5-1.3C5.4 15.4 2 12.3 2 8.5 2 5.4 4.4 3 7.5 3c1.7 0 3.4.8 4.5 2.1C13.1 3.8 14.8 3 16.5 3 19.6 3 22 5.4 22 8.5c0 3.8-3.4 6.9-8.5 11.5L12 21.3z" fill="#ff2d6f" stroke="#fff" stroke-width="1.6"/></svg>';
const state = {
  user: null, profile: null, course: null, engine: null, mode: null, stopFx: null, lastStats: null,
  isAdmin: false, school: null, levels: [...BUILTIN_LEVELS], best: {}, runs: [],
  design: null,   // 設計模式：{ level, sel, rot }
  test: false,    // 試玩設計稿（不記錄成績）
};
const allLevels = () => state.levels;
const findLevel = (id) => allLevels().find((l) => l.id === id);
const stdText = (std) => std?.ok ? `🥇 ≤ ${fmtTime(std.gold)}　🥈 ≤ ${fmtTime(std.silver)}　🥉 過關即得` : '';


// ---------------- 畫面切換 ----------------
function show(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
  window.scrollTo(0, 0);
}
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
}

// ---------------- 聲音 ----------------
// 瀏覽器規定使用者點過畫面才能出聲，所以第一次點擊時啟動音訊
['pointerdown', 'keydown', 'touchend'].forEach((ev) => document.addEventListener(ev, () => audio.unlock(), { capture: true, passive: true }));
document.addEventListener('click', (e) => {
  const b = e.target.closest('button, .course .btn');
  if (b && !b.disabled && !b.dataset.nosfx) audio.play('click');
}, true);
document.addEventListener('change', (e) => { if (e.target.matches('input[type=checkbox], input[type=radio]')) audio.play('tick'); }, true);
function refreshSoundButtons() { document.querySelectorAll('.btn-sound').forEach((b) => { b.textContent = audio.modeIcon(); b.title = audio.modeLabel(); }); }
document.querySelectorAll('.btn-sound').forEach((b) => {
  b.dataset.nosfx = '1';
  b.addEventListener('click', () => { audio.unlock(); audio.cycleMode(); refreshSoundButtons(); audio.play('toggle'); toast(audio.modeIcon() + ' ' + audio.modeLabel()); });
});
refreshSoundButtons();

// ---------------- 學校帳號 ----------------
// 運動場名稱（學校報表用）
function courseName(r) {
  if (r.mode === 'design') return '（設計中的運動場）';
  const L = findLevel(r.courseId);
  return L ? L.name : String(r.courseId || '').startsWith('u-') ? '玩家投稿的運動場' : r.courseId;
}
const school = initSchool({
  state, show, toast, courseName, logout: () => logout(),
  onUser: (u) => onUser(u), renderAdmin: (p) => renderAdmin(p), afterBind: () => renderProfile(),
});

// 場地 QR：掃場地 QR 進來的玩家（場地模式）、後台的場地設定
const venue = initVenue({ $, toast, getName: () => state.profile?.nickname || state.user?.name || '玩家' });

// ---------------- 登入 ----------------
const loginMsg = (t) => { $('#login-msg').textContent = t; };
const inAppMsg = (app) => `${app} 裡的瀏覽器不能用 Google 登入。請點右上角「⋯」選「用瀏覽器開啟」（或複製網址到 Safari／Chrome 開啟），再登入一次。也可以先用 Email 或訪客身分。`;
$('#btn-google').addEventListener('click', async () => {
  loginMsg('');
  const app = inAppBrowser();
  if (app) { loginMsg(inAppMsg(app)); return; }
  try { await signInWithGoogle(); }
  catch (e) { loginMsg('登入失敗：' + authErrorText(e)); }
});
// Email＋密碼登入 / 註冊 / 忘記密碼
const emailVal = () => $('#email-input').value.trim();
const pwVal = () => $('#pw-input').value;
async function emailAction(fn, busyText) {
  if (!firebaseReady()) { loginMsg('網站還沒開放帳號註冊，請先用訪客身分試玩'); return; }
  if (!emailVal()) { loginMsg('請輸入 Email'); return; }
  const btns = document.querySelectorAll('#email-form button');
  btns.forEach((b) => (b.disabled = true));
  loginMsg(busyText);
  try { await fn(); }
  catch (e) { loginMsg(authErrorText(e)); }
  finally { btns.forEach((b) => (b.disabled = false)); }
}
$('#email-form').addEventListener('submit', (e) => {
  e.preventDefault();
  emailAction(async () => { await signInWithEmail(emailVal(), pwVal()); loginMsg(''); }, '登入中…');
});
$('#btn-email-signup').addEventListener('click', () => {
  if (pwVal().length < 6) { loginMsg('密碼至少要 6 個字'); return; }
  emailAction(async () => { await signUpWithEmail(emailVal(), pwVal()); toast('註冊成功！驗證信已寄到你的信箱'); loginMsg(''); }, '註冊中…');
});
$('#btn-forgot').addEventListener('click', () => {
  emailAction(async () => { await resetPassword(emailVal()); loginMsg('重設密碼的信已寄出，請到信箱收信（也看一下垃圾郵件）'); }, '寄送中…');
});
// 訪客繼續用原本的訪客身分，紀錄才不會不見
$('#btn-guest').addEventListener('click', () => onUser(currentGuest() || signInGuest()));
// 訪客 → 註冊：到登入畫面選 Google 或 Email，登入後訪客紀錄會自動搬過去
async function upgradeFromGuest() {
  if (!firebaseReady()) { toast('網站還沒開放帳號註冊，請先繼續試玩'); return; }
  loginMsg('登入或註冊後，訪客時期的紀錄會自動存到你的帳號');
  show('screen-login');
}
document.querySelectorAll('[data-signup]').forEach((b) => b.addEventListener('click', upgradeFromGuest));
async function logout() { await signOut(); state.school = null; state.isAdmin = false; onUser(null); }
$('#btn-logout').addEventListener('click', logout);


async function onUser(user) {
  state.user = user;
  audio.music('menu');
  if (!user) {
    show('screen-login');
    if (!firebaseReady()) {
      $('#btn-google').disabled = true;
      $('#login-msg').textContent = '（網站管理者尚未設定 Firebase，目前可先用訪客身分試玩）';
    } else if (location.hash === '#admin') {
      loginMsg('🛡️ 請用管理員帳號登入後台');
    }
    const re = takeRedirectError();
    if (re) loginMsg('登入失敗：' + authErrorText(re));
    return;
  }
  state.school = user.school || null;
  // 學校管理者：直接進學校後台
  if (state.school?.role === 'manager') { state.isAdmin = false; school.openDashboard(state.school.schoolId); return; }
  // 訪客升級成正式帳號：把訪客時期的闖關紀錄搬到新帳號
  const guest = !user.guest && currentGuest();
  if (guest) {
    try {
      const old = await listRuns(guest);
      for (const r of old) await addRun(user, r);
      if (old.length) toast(`已把訪客時的 ${old.length} 筆紀錄存到你的帳號`);
    } catch (e) { console.warn('搬移訪客紀錄失敗', e); }
    clearGuest();
  }
  state.profile = await getProfile(user);
  if (user.guest && !state.profile?.nickname) state.profile = { ...GUEST_PROFILE };
  const wantAdmin = location.hash === '#admin';
  const me = getMe(user).then((m) => {
    state.isAdmin = !!m?.isAdmin; $('#btn-to-admin').classList.toggle('hidden', !state.isAdmin);
    // 用綁定的 Gmail 登入的學生：伺服器會告訴我們這是學生帳號
    if (m?.school && state.user === user) { state.school = m.school; if (schoolSession()) updateSchoolAccount(m.school); if (m.school.role === 'student') lockStudentProfile(); }
  }).catch(() => {});
  if (state.school?.role === 'student') lockStudentProfile();
  if (!state.profile || !state.profile.nickname) {
    // 學生帳號的資料由學校建立；第一次登入時直接用學校的資料
    if (state.school?.role === 'student') { await me; }
    if (state.school?.role === 'student' && !state.profile?.nickname) {
      state.profile = { nickname: state.school.name.slice(0, 20), gender: state.school.gender || 'other', heightCm: state.school.heightCm, weightKg: state.school.weightKg };
      saveProfile(user, state.profile).catch(() => {});
      renderMenu();
    } else openSetup(true);
  } else renderMenu();
  // 後台網址：網站網址後面加 #admin
  if (wantAdmin) me.then(() => { if (state.isAdmin) renderAdmin(); else if (!user.guest) toast('這個帳號不是管理員，不能進後台'); });
}


// ---------------- 個人資料設定 ----------------
const form = $('#profile-form');
// 學生的身高體重由學校設定，玩家不能改：一律用學校的數值
function lockStudentProfile() {
  const a = state.school;
  if (a?.role !== 'student' || !state.profile) return;
  if (a.heightCm != null) state.profile.heightCm = a.heightCm;
  if (a.weightKg != null) state.profile.weightKg = a.weightKg;
}
function updateBmiLive() {
  const v = bmi(+form.heightCm.value, +form.weightKg.value);
  const c = bmiCategory(v);
  $('#bmi-live').innerHTML = v ? `BMI：<b style="color:${c.color}">${v.toFixed(1)}</b>（${c.label}）` : 'BMI：—';
}
form.addEventListener('input', updateBmiLive);
function openSetup(first) {
  const p = state.profile || {};
  form.nickname.value = p.nickname || state.user?.name || '';
  form.heightCm.value = p.heightCm || '';
  form.weightKg.value = p.weightKg || '';
  const g = form.querySelector(`input[name=gender][value="${p.gender || 'other'}"]`); if (g) g.checked = true;
  const locked = state.school?.role === 'student';
  if (locked) { form.heightCm.value = state.school.heightCm ?? ''; form.weightKg.value = state.school.weightKg ?? ''; }
  form.heightCm.readOnly = form.weightKg.readOnly = locked;
  form.heightCm.required = form.weightKg.required = !locked;
  $('#lock-note').classList.toggle('hidden', !locked);
  $('#btn-setup-cancel').classList.toggle('hidden', !!first);
  updateBmiLive();
  show('screen-setup');
}
$('#btn-setup-cancel').addEventListener('click', () => renderProfile());
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const p = {
    nickname: form.nickname.value.trim().slice(0, 20),
    gender: form.gender.value,
    heightCm: +(+form.heightCm.value).toFixed(1),
    weightKg: +(+form.weightKg.value).toFixed(1),
  };
  if (state.school?.role === 'student') { p.heightCm = state.school.heightCm; p.weightKg = state.school.weightKg; }
  if (!p.nickname) return;
  try { state.profile = await saveProfile(state.user, p); }
  catch (err) { alert('儲存到雲端失敗，已先存在這台裝置：' + err.message); state.profile = p; }
  renderMenu();
});


// ---------------- 運動場選單 ----------------
function setAvatar(el) {
  if (state.user?.photo) { el.style.backgroundImage = `url("${state.user.photo}")`; el.textContent = ''; }
  else { el.style.backgroundImage = ''; el.textContent = '🙂'; }
}
// 已載入過的投稿關卡（findLevel 用：個人紀錄要顯示關卡名稱）
const OFFICIAL = '官方';
function rememberLevels(list) {
  const known = new Map(state.levels.map((l) => [l.id, l]));
  for (const L of list) known.set(L.id, L);
  state.levels = [...known.values()];
}
function prepUserLevel(raw) {
  const L = prepareLevel(raw);
  L.author = raw.author; L.id = raw.id || L.id; L.userMade = true;
  return L;
}
// 搜尋條件（切換頁籤回來時保留）
const search = { q: '', by: 'all', area: '', minArea: null, maxArea: null, sort: 'new', offset: 0, total: 0, items: [], seq: 0, loading: false };
const PAGE = 20;
async function refreshLevels() { await runSearch(true); }

async function renderMenu() {
  setAvatar($('#menu-avatar'));
  $('#menu-name').textContent = state.profile?.nickname || '玩家';
  $('#menu-sub').textContent = state.user?.guest ? '訪客模式' : state.school?.role === 'student' ? `🏫 ${state.school.schoolName}・${state.school.studentNo}` : state.user?.email || '';
  document.querySelectorAll('.guest-only').forEach((el) => el.classList.toggle('hidden', !state.user?.guest));
  show('screen-menu');
  drawCourseList();
  await Promise.all([runSearch(true), listRuns(state.user).then((r) => { state.runs = r; state.best = bestByCourse(r); }).catch(() => {})]);
  drawCourseList();
}

function searchOpts() {
  return { q: search.q, by: search.by, minArea: search.minArea, maxArea: search.maxArea, sort: search.sort };
}
async function runSearch(reset) {
  const my = ++search.seq;
  // 重新搜尋時先保留舊結果，等新結果回來再換掉，畫面不會閃
  search.loading = true; search.error = null;
  drawUserLevels();
  try {
    const r = await listApprovedLevels({ ...searchOpts(), limit: PAGE, offset: reset ? 0 : search.items.length });
    if (my !== search.seq) return;              // 已經有更新的搜尋，丟掉舊結果
    const got = r.levels.map(prepUserLevel);
    rememberLevels(got);
    search.items = reset ? got : [...search.items, ...got];
    search.offset = search.items.length;
    search.total = r.total;
  } catch (e) {
    if (my !== search.seq) return;
    console.warn(e); search.error = e.message;
  }
  search.loading = false;
  drawUserLevels();
}

function courseCard(c) {
  const el = document.createElement('div');
  el.className = 'course' + (c.available ? '' : ' locked');
  el.style.background = c.color;
  const best = state.best[c.id];
  const md = best != null ? MEDAL[medalOf(best, c.standard)] : null;
  el.innerHTML = `<div class="emo">${esc(c.emoji)}</div><h3>${esc(c.name)}</h3>
    <div class="meta">📐 ${sizeLabel(c)}（${levelArea(c)} m²）　🏢 ${storeyText(c)}　難度 ${'★'.repeat(c.difficulty)}${'☆'.repeat(5 - c.difficulty)}</div>
    <div class="meta2">✏️ 設計者：${esc(c.author || OFFICIAL)}</div>
    <p>${esc(c.desc)}</p>
    ${c.standard?.ok ? `<div class="medals"><span>⏱️ 標準 ${fmtTime(c.standard.timeS)}</span><span>🥇 ≤ ${fmtTime(c.standard.gold)}</span><span>🥈 ≤ ${fmtTime(c.standard.silver)}</span><span>🥉 過關即得</span></div>` : ''}
    <p class="best">${best != null ? `${md ? md.icon : '🏅'} 你的最快紀錄：${fmtTime(best)}` : '還沒有過關紀錄'}</p>
    <div class="btn-row"><button class="btn go">${c.available ? '進入運動場 ▶' : '🔒 即將推出'}</button><button class="btn lb" title="排行榜">🏆</button></div>`;
  if (c.available) el.querySelector('.go').addEventListener('click', () => openGame(c));
  el.querySelector('.lb').addEventListener('click', () => openLeaderboard(c));
  return el;
}
function drawCourseList() {
  // 官方關卡：在這台裝置上直接篩選
  const official = sortLevels(BUILTIN_LEVELS.filter((L) => matchLevel(L, OFFICIAL, searchOpts())), search.sort);
  const list = $('#course-list');
  list.innerHTML = '';
  official.forEach((c) => list.appendChild(courseCard(c)));
  $('#grp-official').classList.toggle('hidden', !official.length);
  drawUserLevels();
}
function drawUserLevels() {
  const list = $('#user-course-list');
  list.innerHTML = '';
  search.items.forEach((c) => list.appendChild(courseCard(c)));
  const filtered = !!(search.q || search.minArea != null || search.maxArea != null);
  const empty = $('#user-course-empty');
  let msg = '';
  if (search.error) msg = `玩家投稿載入失敗：${search.error}`;
  else if (search.loading && !search.items.length) msg = '載入中…';
  else if (!search.items.length) msg = filtered ? '找不到符合條件的玩家投稿，換個關鍵字或面積試試看。' : '還沒有玩家投稿的運動場，到「🛠️ 設計區」設計第一個吧！';
  empty.textContent = msg;
  empty.classList.toggle('hidden', !msg);
  const more = $('#btn-more-levels');
  more.classList.toggle('hidden', !(search.items.length < search.total) || !!search.error);
  more.disabled = search.loading;
  more.textContent = search.loading ? '載入中…' : `載入更多（還有 ${search.total - search.items.length} 個）▾`;
  const nOfficial = $('#course-list').children.length;
  $('#lv-count').textContent = search.loading && !search.items.length ? '' : `找到 ${nOfficial + search.total} 個運動場`;
}

// ---- 搜尋列 ----
let searchTimer;
const reSearch = (delay = 0) => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { drawCourseList(); runSearch(true); }, delay); };
$('#lv-q').addEventListener('input', (e) => { search.q = e.target.value.trim(); reSearch(350); });
$('#lv-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.target.blur(); reSearch(); } });
$('#lv-by').addEventListener('change', (e) => { search.by = e.target.value; if (search.q) reSearch(); });
$('#lv-sort').addEventListener('change', (e) => { search.sort = e.target.value; reSearch(); });
function readCustomArea() {
  const v = (id) => { const x = $(id).value.trim(); return x === '' ? null : Math.max(0, +x); };
  let a = v('#lv-amin'), b = v('#lv-amax');
  if (a != null && b != null && a > b) [a, b] = [b, a];
  search.minArea = a; search.maxArea = b;
}
$('#lv-area').addEventListener('click', (e) => {
  const b = e.target.closest('[data-area]'); if (!b) return;
  search.area = b.dataset.area;
  document.querySelectorAll('#lv-area [data-area]').forEach((c) => c.classList.toggle('active', c === b));
  $('#lv-area-custom').classList.toggle('hidden', search.area !== 'custom');
  if (search.area === 'custom') { readCustomArea(); $('#lv-amin').focus(); }
  else { const [lo, hi] = search.area ? search.area.split('-') : ['', '']; search.minArea = lo ? +lo : null; search.maxArea = hi ? +hi : null; }
  reSearch();
});
['#lv-amin', '#lv-amax'].forEach((id) => $(id).addEventListener('input', () => { readCustomArea(); reSearch(400); }));
$('#btn-more-levels').addEventListener('click', () => { if (!search.loading) runSearch(false); });

// ---- 最上方的頁籤：運動場／設計區 ----
document.querySelectorAll('.main-tabs:not(.admin-main-tabs)').forEach((nav) => nav.addEventListener('click', (e) => {
  const b = e.target.closest('.mtab'); if (!b || b.classList.contains('active')) return;
  if (b.dataset.tab === 'design') renderDesignList(); else renderMenu();
}));

$('#btn-to-profile').addEventListener('click', () => renderProfile());
$('#btn-profile-back').addEventListener('click', () => renderMenu());
$('#btn-edit-profile').addEventListener('click', () => openSetup(false));
$('#btn-to-admin').addEventListener('click', () => renderAdmin());

// ---------------- 排行榜 ----------------
async function openLeaderboard(level) {
  $('#lb-title').textContent = `🏆 ${level.emoji} ${level.name}`;
  $('#lb-std').textContent = stdText(level.standard);
  $('#lb-list').innerHTML = '<li><span></span><span>載入中…</span><span></span></li>';
  $('#lb-me').innerHTML = '';
  $('#lb-modal').classList.remove('hidden');
  let data;
  try { data = await leaderboard(state.user, level.id); }
  catch (e) { $('#lb-list').innerHTML = `<li><span></span><span>排行榜載入失敗：${esc(e.message)}</span><span></span></li>`; return; }
  const medalIcon = (t) => MEDAL[medalOf(t, level.standard)]?.icon || '';
  $('#lb-list').innerHTML = data.top.length ? data.top.map((r) => `<li class="${r.isMe ? 'me' : ''}"><span class="rk">${r.rank <= 3 ? ['🥇', '🥈', '🥉'][r.rank - 1] : r.rank}</span>
      <span>${esc(r.nickname)}${r.isMe ? '（你）' : ''}</span><span class="tm">${medalIcon(r.timeS)} ${fmtTime(r.timeS)}</span></li>`).join('')
    : '<li><span></span><span>還沒有人過關，搶下第一名吧！</span><span></span></li>';
  const me = data.me;
  const inTop = data.top.some((r) => r.isMe);
  if (me && !inTop) $('#lb-me').outerHTML = `<div id="lb-me" class="lb-me"><span class="rk">${me.rank}</span><span>你：<b>未進前十名</b></span><span class="tm">${medalIcon(me.timeS)} ${fmtTime(me.timeS)}</span></div>`;
  else if (!me) $('#lb-me').outerHTML = `<div id="lb-me" class="lb-me none">你：${state.user?.guest && data.local !== true ? '訪客的成績不會上排行榜，註冊後就會列入' : '還沒有 AR 正式闖關的過關紀錄'}</div>`;
  else $('#lb-me').outerHTML = '<div id="lb-me" class="lb-me none">🎉 你在前十名裡！</div>';
  if (data.local) $('#lb-std').textContent += '（目前是這台裝置的本機排行榜）';
}
$('#btn-lb-close').addEventListener('click', () => $('#lb-modal').classList.add('hidden'));
$('#lb-modal').addEventListener('click', (e) => { if (e.target.id === 'lb-modal') $('#lb-modal').classList.add('hidden'); });


// ---------------- 個人資料／統計頁 ----------------
function chartSVG(weeks) {
  const W = 640, H = 220, pad = 30, bw = (W - pad * 2) / weeks.length;
  const max = Math.max(5, ...weeks.map((w) => w.kcal)) * 1.1;
  const cols = ['#ff5fa2', '#ffd23f', '#3ee0cf', '#7b8cff', '#ff8c42', '#9bf06b', '#c77dff', '#ff5fa2'];
  let s = `<svg viewBox="0 0 ${W} ${H + 30}" role="img" aria-label="每週卡路里">`;
  weeks.forEach((w, i) => {
    const h = ((H - pad) * w.kcal) / max, x = pad + i * bw + 8, y = H - h;
    const d = new Date(w.start);
    s += `<rect x="${x}" y="${y}" width="${bw - 16}" height="${Math.max(h, 2)}" rx="10" fill="${cols[i]}"/>`;
    s += `<text x="${x + (bw - 16) / 2}" y="${y - 6}" text-anchor="middle" font-size="15" font-weight="700" fill="#2b1748">${Math.round(w.kcal)}</text>`;
    s += `<text x="${x + (bw - 16) / 2}" y="${H + 20}" text-anchor="middle" font-size="13" fill="#7a6a93">${i === weeks.length - 1 ? '本週' : `${d.getMonth() + 1}/${d.getDate()}`}</text>`;
  });
  return s + `<line x1="${pad}" y1="${H}" x2="${W - pad}" y2="${H}" stroke="#eadcff" stroke-width="2"/></svg>`;
}

async function renderProfile() {
  const p = state.profile || {};
  setAvatar($('#pf-avatar'));
  $('#pf-name').textContent = p.nickname || '玩家';
  const gl = { male: '男', female: '女', other: '不透露' }[p.gender] || '—';
  $('#pf-meta').textContent = `性別：${gl}　身高 ${p.heightCm || '—'} 公分　體重 ${p.weightKg || '—'} 公斤`;
  const v = bmi(p.heightCm, p.weightKg), c = bmiCategory(v);
  $('#pf-bmi').innerHTML = `<b>${v ? v.toFixed(1) : '—'}</b><span>BMI${c ? '・' + c.label : ''}</span>`;
  $('#pf-bmi').style.background = c ? c.color : '#aaa';
  $('#pf-advice').innerHTML = adviceFor(c).map((a) => `<li>${a}</li>`).join('');
  school.renderStudentCard();
  show('screen-profile');
  const runs = (await listRuns(state.user)).sort((a, b) => b.createdAt - a.createdAt);
  const st = computeStats(runs);
  $('#pf-stats').innerHTML = [
    ['🏆 闖關成功', `${st.success}<small> 次</small>`],
    ['💔 闖關失敗', `${st.fail}<small> 次</small>`],
    ['🎯 成功率', `${Math.round(st.rate * 100)}<small> %</small>`],
    ['📅 闖關頻率', `${st.perWeek.toFixed(1)}<small> 次/週</small>`],
    ['🗓️ 近 30 天運動', `${st.activeDays30}<small> 天</small>`],
    ['🔥 本週消耗', `${Math.round(st.thisWeekKcal)}<small> kcal</small>`],
    ['⚡ 最佳過關時間', st.bestTime != null ? fmtTime(st.bestTime) : '—'],
    ['🕒 最近一次', st.last ? new Date(st.last).toLocaleDateString('zh-TW') : '—'],
  ].map(([k, v]) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div></div>`).join('');
  $('#pf-chart').className = 'chart';
  $('#pf-chart').innerHTML = chartSVG(st.weeks);
  $('#pf-runs').innerHTML = runs.length ? runs.slice(0, 12).map((r) => {
    const course = findLevel(r.courseId);
    const design = r.mode === 'design';
    const name = course?.name || listDrafts(state.user).find((d) => d.id === r.courseId)?.name || (design ? '我的設計稿' : r.courseId);
    return `<div class="run"><span><span class="tag ${design ? 'design' : r.success ? 'ok' : 'no'}">${design ? '設計' : r.success ? '成功' : '失敗'}</span> ${esc(name)}${r.mode === 'preview' ? '（預覽）' : ''}</span>
      <span>${fmtTime(r.durationS)}・${Math.round(r.calories)} kcal・${new Date(r.createdAt).toLocaleDateString('zh-TW')}</span></div>`;
  }).join('') : '<p class="muted">還沒有紀錄，快去挑戰第一個運動場吧！</p>';
}


// ---------------- 遊戲 ----------------
const panels = ['#panel-pause', '#panel-safety', '#panel-error', '#panel-intro', '#panel-anchor', '#panel-place', '#panel-ready', '#overlay-fail', '#overlay-win', '#panel-results'];
function panel(id) {
  panels.forEach((p) => $(p).classList.toggle('hidden', p !== id));
  $('#preview-controls').classList.toggle('hidden', !(state.mode === 'preview' && (!id || id === '#panel-pause')));
  $('#btn-pause').classList.toggle('hidden', id !== null || !state.running);
}

// 每次進入關卡（含再挑戰）前都要看安全注意事項，並逐項勾選確認
let afterSafety = null;
function askSafety(next) {
  afterSafety = next;
  document.querySelectorAll('#safety-checks input').forEach((c) => (c.checked = false));
  $('#btn-safety-ok').disabled = true;
  $('#panel-safety').scrollTop = 0;
  panel('#panel-safety');
}
$('#safety-checks').addEventListener('change', () => {
  $('#btn-safety-ok').disabled = ![...document.querySelectorAll('#safety-checks input')].every((c) => c.checked);
});
$('#btn-safety-ok').addEventListener('click', () => { const f = afterSafety; afterSafety = null; f?.(); });
$('#btn-safety-back').addEventListener('click', () => closeGame());

function renderHearts(el, n, popIndex = -1) {
  el.innerHTML = '';
  for (let i = 0; i < GAME.maxHearts; i++) {
    const s = document.createElement('span');
    s.className = 'h' + (i >= n ? ' lost' : '') + (i === popIndex ? ' pop' : '');
    s.innerHTML = HEART_SVG;
    el.appendChild(s);
  }
}


async function ensureEngine() {
  if (state.engine) return state.engine;
  const { GameEngine } = await import('./game/engine.js');
  state.engine = new GameEngine($('#game-canvas'), $('#game'), {
    onPlaceUpdate: ({ aimed }) => {
      $('#btn-place').disabled = false;
 $('#place-info').innerHTML = aimed == null ? '藍色框就是運動場的位置，按下放置就可以開始。'
        : aimed
        ? '🎯 準星對到地面了，運動場會放在準星的位置。'
        : '📍 運動場會放在你前方約 1.5 公尺。想放到別的地方，把手機往下對著那裡的地面就好；對不到也沒關係，可以直接放。';
    },
    onError: (err) => {
      $('#error-msg').textContent = err?.message || String(err);
      $('#hud').classList.add('hidden');
      $('#design-hud').classList.add('hidden');
      panel('#panel-error');
    },
    onPlaced: () => {
      venue.started(state.engine);
      panel('#panel-ready');
      $('#hud').classList.remove('hidden');
      $('#timer').textContent = '00:00.0';
      updateCounters({ distanceM: 0, crouches: 0, jumps: 0 });
      $('#lava-vignette').classList.remove('on');
    },
    onDesignStart: () => {
      venue.started(state.engine);
      panel(null);
      $('#hud').classList.remove('hidden');
      $('#timer').textContent = '🛠️ 設計中';
      updateCounters({ distanceM: 0, crouches: 0, jumps: 0 });
      $('#design-hud').classList.remove('hidden');
      $('#game').classList.add('designing');
      $('#preview-controls').classList.toggle('hidden', state.mode !== 'preview');
      drawPalette(); updateDesignStat();
      setWhere(state.engine.edit.where); setDy(state.engine.edit.dy || 0);
      toast('🛠️ 走進場地，對著目標格放物件！');
    },
    onDesignTick: (tg, vy) => {
      if (!tg) return;
      const where = state.engine.edit.where === 'front' ? '前方一格' : '腳下';
      const has = [tg.surface, tg.volume].filter(Boolean).map((o) => getDef(o.t, state.design.level)?.name || o.t).join('＋');
      { const ms = storeyOf(vy); $('#d-myh').textContent = `${storeyLabel(ms)}・離地 ${Math.round(vy) - ms * STOREY} 格`; }
      $('#design-target').textContent = tg.inGrid ? `🎯 ${where}（欄 ${tg.c + 1}、列 ${tg.r + 1}、高度 ${tg.y}）${has ? '：' + has : '：空的'}` : '🎯 目標在場地外，不能放';
    },
    onLevelChange: () => { scheduleDraftSave(); updateDesignStat(); venue.courseChanged(); },
    onStorey: (s) => {
      const el = $('#storey');
      el.textContent = `🏢 ${storeyLabel(s)}`;
      el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
    },
    onToast: (msg) => toast(msg),
    onRunStart: () => {
      toast('⏱️ 開始計時！衝啊！');
      state.running = true; $('#btn-pause').classList.remove('hidden');
      audio.setTempo(1); audio.music('game');
    },
    onSfx: (type, d) => {
      if (type === 'jump' || type === 'crouch' || type === 'reach') return; // 由 onMotion 處理
      audio.play(type, d);
      if (type === 'hit' && d.hearts > 0 && d.hearts <= 2) audio.setTempo(1.12);
    },
    onMotion: (type, info) => {
      const ph = state.engine?.phase;
      if (!['ready', 'armed', 'run', 'design'].includes(ph)) return;
      if (type === 'reach') { audio.play('reach'); motionPop('🙌 舉手偵測到了！'); return; }
      audio.play(type, info);
      const label = type === 'jump' ? '🦘 跳躍' : '🙇 蹲下';
      motionPop(info.counted && ph !== 'design' ? `${label} +1` : `${label}偵測到了！`);
    },
    onPause: (reason) => {
      state.running = false;
      $('#pause-reason').textContent = reason === 'lost' ? '📷 鏡頭追蹤中斷，已自動暫停（可能是鏡頭被擋住、太暗或晃太快）'
        : reason === 'hidden' ? '📱 離開了遊戲畫面，已自動暫停' : '計時和機關都停住了，先處理好狀況再繼續。';
      $('#resume-count').classList.add('hidden');
      $('#hint').classList.remove('show');
      panel('#panel-pause');
      audio.setDuck(0.25);
    },
    onPauseUpdate: (u) => updatePauseGuide(u),
    onResume: () => {
      state.running = true;
      panel(null);
      $('#resume-count').classList.add('hidden');
      toast('▶️ 繼續闖關！');
      audio.setDuck(1);
    },
    onTick: (s) => { $('#timer').textContent = fmtTime(s.durationS); updateCounters(s); },
    onHearts: (n, msg) => {
      renderHearts($('#hearts'), n, msg ? n : -1);
      if (msg) {
        toast(`💥 ${msg}`);
        const f = $('#hit-flash'); f.classList.add('on'); setTimeout(() => f.classList.remove('on'), 120);
      }
    },
    onHint: (text) => { const h = $('#hint'); h.textContent = text; h.classList.toggle('show', !!text); },
    onLava: (on) => $('#lava-vignette').classList.toggle('on', on),
    onFrame: (p, markers) => drawMinimap(p, markers),
    onFail: (stats, msg) => { venue.finish(stats); state.running = false; $('#btn-pause').classList.add('hidden'); audio.music(null); setTimeout(() => { if (state.engine?.phase === 'fail') audio.music('menu'); }, 2600); finishRun(false, stats, msg); },
    onWin: (stats) => {
      venue.finish(stats);
      state.running = false; $('#btn-pause').classList.add('hidden');
      audio.music(null); setTimeout(() => { if (state.engine?.phase === 'win') audio.music('win'); }, 1500);
      finishRun(true, stats);
    },
    onSessionEnd: () => closeGame(),
  });
  return state.engine;
}


// 跳躍／蹲下偵測到時的小提示（讓玩家知道動作有被算到）
let popTimer;
function motionPop(text) {
  const el = $('#motion-pop');
  el.textContent = text; el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  clearTimeout(popTimer); popTimer = setTimeout(() => el.classList.remove('show'), 1100);
}

// 暫停時引導玩家站回原位
function updatePauseGuide({ dist, fwd, right, ok, cd, cancelled, lost }) {
  const cm = (v) => Math.max(5, Math.round(Math.abs(v) * 100 / 5) * 5);
  let txt;
  if (lost) txt = '📷 正在重新定位…請把鏡頭對著地面慢慢移動';
  else if (ok) txt = '✅ 位置正確，可以繼續了！';
  else {
    const parts = [];
    if (Math.abs(fwd) >= 0.05) parts.push(`往${fwd > 0 ? '前' : '後'} ${cm(fwd)} 公分`);
    if (Math.abs(right) >= 0.05) parts.push(`往${right > 0 ? '右' : '左'} ${cm(right)} 公分`);
    txt = parts.join('、') || '再靠近一點';
  }
  $('#pause-guide').textContent = txt;
  $('#pause-guide').className = 'guide ' + (ok ? 'ok' : 'no');
  $('#pause-dist').textContent = `離原位 ${Math.round(dist * 100)} 公分（要在 ${Math.round((GAME.resumeTolerance || 0.15) * 100)} 公分內）`;
  $('#btn-resume').disabled = !ok || cd > 0;
  // 小雷達：中心是玩家（朝上是面對的方向），綠點是要回去的位置
  const r = 46, scale = r / Math.max(0.6, Math.min(3, dist * 1.3));
  const x = Math.max(-r, Math.min(r, right * scale)), y = Math.max(-r, Math.min(r, -fwd * scale));
  $('#radar-dot').setAttribute('cx', 60 + x); $('#radar-dot').setAttribute('cy', 60 + y);
  $('#radar-dot').setAttribute('fill', ok ? '#00e676' : '#ffb300');
  $('#radar-tol').setAttribute('r', Math.max(3, (GAME.resumeTolerance || 0.15) * scale));
  $('#radar-tol').setAttribute('cx', 60 + x); $('#radar-tol').setAttribute('cy', 60 + y);
  const rc = $('#resume-count');
  if (cd > 0) { rc.classList.remove('hidden'); if (rc.textContent !== String(cd)) { rc.textContent = cd; rc.classList.remove('pulse'); void rc.offsetWidth; rc.classList.add('pulse'); } }
  else rc.classList.add('hidden');
  if (cancelled) toast('⚠️ 離開原位了，請站回去再按繼續');
}

function updateCounters(s) {
  $('#c-dist').textContent = `🚶 ${s.distanceM.toFixed(1)} m`;
  $('#c-crouch').textContent = `⬇️ ${s.crouches}`;
  $('#c-jump').textContent = `⬆️ ${s.jumps}`;
}


// 小地圖：只畫目前所在的樓層
const MINI = { floor: 'rgba(255,255,255,.85)', start: '#2ee86b', goal: '#ffd23f', jump: '#ff9f1c', ball: '#d7b9a8', roller: '#cbb8f2', fire: '#ffb59a', stairsUp: '#00e676', stairsDown: '#40a0ff', mushroom: '#2f7bff' };
function drawMinimap(p, markers) {
  const cv = $('#minimap'), g = cv.getContext('2d'), m = state.engine.world;
  const n = Math.max(m.rows, m.cols), s = cv.width / n;
  g.clearRect(0, 0, cv.width, cv.height);
  const toPx = (x, z) => [((x / m.cs + m.sc) + 0.5) * s, (m.rows - 1 - (-z / m.cs + m.sr) + 0.5) * s];
  const vy = state.engine.vy || 0;
  for (let r = 0; r < m.rows; r++) for (let c = 0; c < m.cols; c++) {
    const o = m.topInStorey(c, r, vy);
    const X = c * s + 0.5, Y = (m.rows - 1 - r) * s + 0.5;
    if (o) {
      const lower = o.y < Math.round(vy) - 0.01;
      g.fillStyle = o.t === 'lava' || m.isLava(o) ? 'rgba(255,90,20,.75)' : MINI[o.t] || (m.def(o.t)?.look?.color ?? '#fff');
      g.globalAlpha = lower ? 0.45 : 1;
      g.fillRect(X, Y, s - 1, s - 1);
      g.globalAlpha = 1;
    }
    if (m.vineAt(c, r, vy) || m.volumeAt(c, r, Math.round(vy))) { g.fillStyle = '#2f8f3a'; g.fillRect(X + s * 0.3, Y + s * 0.1, s * 0.4, s * 0.8); }
  }
  for (const k of markers) {
    const [x, y] = toPx(k.x, k.z);
    g.beginPath(); g.arc(x, y, s * 0.35, 0, Math.PI * 2);
    if (k.ring) { g.strokeStyle = k.color; g.lineWidth = 2; g.stroke(); } else { g.fillStyle = k.color; g.fill(); }
  }
  if (state.engine.phase === 'design') {
    const tg = state.engine.designTarget();
    if (tg) { const q = m.toLocal(tg.c, tg.r); const [x, y] = toPx(q.x, q.z); g.strokeStyle = tg.inGrid ? '#00e5ff' : '#ff3d5a'; g.lineWidth = 2; g.strokeRect(x - s / 2 + 1, y - s / 2 + 1, s - 2, s - 2); }
  }
  const [px, py] = toPx(p.x, p.z);
  g.save(); g.translate(px, py); g.rotate(p.heading);
  g.fillStyle = '#7b3cff'; g.strokeStyle = '#fff'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(0, -s * 0.6); g.lineTo(s * 0.4, s * 0.4); g.lineTo(-s * 0.4, s * 0.4); g.closePath(); g.fill(); g.stroke();
  g.restore();
}

// 這個關卡用到哪些立體物件／機關，開始前提示玩法
function howToText(level) {
  const types = [...new Set(level.objects.map((o) => o.t))];
  return types.map((t) => getDef(t, level)).filter((d) => d && !['floor', 'start', 'goal', 'lava'].includes(d.type))
    .map((d) => `${d.icon} <b>${esc(d.name)}</b>：${esc(d.builtin ? d.how : (d.triggers || []).map(triggerText).join('；') || d.desc)}`).join('<br>');
}

async function openGame(course, opts = {}) {
  state.course = course;
  state.test = !!opts.test;
  state.design = opts.design ? { level: course, sel: 'floor', rot: 0 } : null;
  state.mode = null;
  state.running = false;
  audio.music('menu');
  $('#app').classList.add('hidden');
  $('#game').classList.remove('hidden');
  $('#game').classList.remove('designing');
  $('#hud').classList.add('hidden');
  $('#design-hud').classList.add('hidden');
  $('#preview-controls').classList.add('hidden');
  $('#intro-title').textContent = `${opts.design ? '🛠️ 設計：' : opts.test ? '▶ 試玩：' : ''}${course.emoji} ${course.name}`;
  $('#intro-size').textContent = sizeLabel(course);
  $('#safety-size').textContent = sizeLabel(course);
  const std = course.standard;
  $('#intro-std').innerHTML = opts.design
    ? '<span>🛠️ 設計模式</span><span>g = 0</span><span>血扣光不會被踢出</span><div class="std-objs">放好場地後，走進場地擺物件。下方常用的「放置、刪除、旋轉、復原」一直都在；其他功能分成「物件、目標位置、自己上下移動、其他」四個分頁，點目前的分頁或「▼ 收合」可以把操作列收起來。設計時的運動量也會記錄下來。</div>'
    : (std?.ok ? `<span>⏱️ 標準 ${fmtTime(std.timeS)}</span><span>🥇 ≤ ${fmtTime(std.gold)}</span><span>🥈 ≤ ${fmtTime(std.silver)}</span><span>🥉 過關即得</span>` : '') +
      (state.best[course.id] != null && !opts.test ? `<span>🏅 你的紀錄 ${fmtTime(state.best[course.id])}</span>` : '') +
      `<div class="std-objs">${howToText(course)}${opts.test ? '<br>（試玩不會記錄成績）' : ''}</div>`;
  askSafety(() => panel('#panel-intro'));
  const engine = await ensureEngine();
  engine.loadCourse(course, { design: !!opts.design });
  renderHearts($('#hearts'), GAME.maxHearts);
  const { GameEngine } = await import('./game/engine.js');
  const ok = await GameEngine.arSupported();
  $('#btn-start-scan').disabled = !ok;
  $('#intro-ar-msg').textContent = ok ? '' : '這個瀏覽器不支援 WebXR AR（例如 iPhone Safari 或電腦）。可以先用預覽模式體驗；正式遊玩請用 Android 的 Chrome。';
}

$('#btn-start-scan').addEventListener('click', async () => {
  try {
    state.mode = 'ar';
    const anchor = venue.ready();
    panel(anchor ? '#panel-anchor' : '#panel-place');
    if (anchor) venue.beginAnchor(state.engine, () => { state.engine.finishAnchor(); panel('#panel-place'); });
    await state.engine.startAR({ anchor });
  } catch (e) {
    console.error(e);
    panel('#panel-intro');
    $('#intro-ar-msg').textContent = '無法啟動 AR：' + (e.message || e) + '。請確認已允許相機權限。';
  }
});
$('#btn-preview').addEventListener('click', () => {
  state.mode = 'preview';
  panel('#panel-place');
  state.engine.startPreview();
});
$('#btn-place').addEventListener('click', () => state.engine.confirmPlace());
$('#btn-go').addEventListener('click', () => { panel(null); state.engine.arm(); });
$('#btn-pause').addEventListener('click', () => state.engine?.pause('user'));
$('#btn-resume').addEventListener('click', () => {
  if (state.engine?.requestResume()) { $('#btn-resume').disabled = true; }
  else toast('📍 請先站回原位（15 公分內）');
});
$('#btn-pause-quit').addEventListener('click', () => { if (confirm('要結束這次闖關、回運動場選單嗎？這次的進度不會保存。')) closeGame(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && state.engine?.phase === 'run') state.engine.pause('hidden'); });
$('#btn-exit-game').addEventListener('click', () => {
  if (state.design) { quitDesign(); return; }
  if (confirm('要離開運動場嗎？這次的進度不會保存。')) closeGame();
});

function closeGame() {
  state.stopFx?.(); state.stopFx = null;
  state.running = false;
  const wasDesign = !!state.design || state.test;
  let designRun = null;
  if (state.design) { flushDraftSave(); designRun = recordDesignExercise(); }
  state.design = null; state.test = false;
  $('#btn-pause').classList.add('hidden');
  $('#design-hud').classList.add('hidden');
  $('#game').classList.remove('designing');
  audio.setDuck(1); audio.setTempo(1); audio.music('menu');
  venue.stopLive();
  state.engine?.stop();
  $('#game').classList.add('hidden');
  $('#app').classList.remove('hidden');
  if (wasDesign) renderDesignList(); else renderMenu();
  if (designRun) showDesignSummary(designRun);
}

// 設計模式：結束或跳出時，記錄這次的運動量（不是過關成績，沒有結算畫面）
function recordDesignExercise() {
  const st = state.engine?.designStats?.();
  if (!st || st.durationS < 5) return null;
  if (st.distanceM < 0.5 && !st.jumps && !st.crouches) return null;
  const cal = estimateCalories({ ...st, weightKg: state.profile?.weightKg });
  const L = state.design.level;
  const run = {
    courseId: L.id, success: false, durationS: +st.durationS.toFixed(2), distanceM: +st.distanceM.toFixed(2),
    crouches: st.crouches, jumps: st.jumps, reaches: st.reaches || 0, climbM: +st.climbM.toFixed(2), calories: +cal.total.toFixed(2),
    heartsLeft: st.hearts, mode: 'design', createdAt: Date.now(),
  };
  addRun(state.user, run, state.profile?.nickname);
  return { ...run, name: L.name };
}
function showDesignSummary(r) {
  $('#ds-grid').innerHTML = [
    ['⏱️ 設計時間', fmtTime(r.durationS)],
    ['🚶 走了多遠', `${r.distanceM.toFixed(1)} m`],
    ['⬆️ 跳躍', `${r.jumps} 次`],
    ['⬇️ 蹲下', `${r.crouches} 次`],
    ['🙌 舉手', `${r.reaches || 0} 次`],
  ].map(([k, v]) => `<div><small>${k}</small><b>${v}</b></div>`).join('') +
    `<div class="wide"><small>🔥 估計消耗</small><b>${r.calories.toFixed(1)} kcal</b></div>`;
  $('#design-summary').classList.remove('hidden');
}
$('#ds-ok').addEventListener('click', () => $('#design-summary').classList.add('hidden'));

async function finishRun(success, stats, msg) {
  $('#hint').classList.remove('show');
  $('#lava-vignette').classList.remove('on');
  const cal = estimateCalories({ ...stats, weightKg: state.profile?.weightKg });
  const course = state.course;
  const prevBest = state.best[course.id];
  const counts = success && state.mode === 'ar' && !state.test;
  const medal = success ? medalOf(stats.durationS, course.standard) : null;
  const newRecord = counts && (prevBest == null || stats.durationS < prevBest);
  if (newRecord) state.best[course.id] = stats.durationS;
  state.lastStats = { ...stats, cal, medal, newRecord, prevBest, counts };
  const run = {
    courseId: course.id, success, durationS: +stats.durationS.toFixed(2), distanceM: +stats.distanceM.toFixed(2),
    crouches: stats.crouches, jumps: stats.jumps, reaches: stats.reaches || 0, climbM: +stats.climbM.toFixed(2), calories: +cal.total.toFixed(2),
    heartsLeft: stats.hearts, mode: state.mode, createdAt: Date.now(),
  };
  if (!state.test) addRun(state.user, run, state.profile?.nickname); // 預覽模式也會記錄（mode 欄位標示 preview），但不列入最快紀錄和排行榜
  if (success) {
    panel('#overlay-win');
    state.stopFx = celebrate($('#fx-canvas'));
  } else {
    setTimeout(() => {
      $('#fail-msg').textContent = msg || '愛心用完了！';
      $('#fail-stats').textContent = `用時 ${fmtTime(stats.durationS)}・走了 ${stats.distanceM.toFixed(1)} 公尺・約消耗 ${cal.total.toFixed(1)} kcal`;
      panel('#overlay-fail');
    }, 500);
  }
}

function showResults() {
  state.stopFx?.(); state.stopFx = null;
  const s = state.lastStats, std = state.course.standard;
  const md = s.medal && MEDAL[s.medal];
  $('#res-medal').innerHTML = md ? `<span class="big">${md.icon}</span>${md.label}！<small>${stdText(std)}</small>
      ${s.newRecord ? `<span class="rec">🎉 新紀錄！${s.prevBest != null ? `（之前 ${fmtTime(s.prevBest)}）` : ''}</span>` : s.counts && s.prevBest != null ? `<small>你的最快紀錄：${fmtTime(Math.min(s.prevBest, s.durationS))}</small>` : ''}
      ${!s.counts ? `<small>${state.test ? '試玩不記錄成績' : '預覽模式的成績不列入最快紀錄和排行榜'}</small>` : ''}` : '';
  renderHearts($('#res-hearts'), s.hearts);
  $('#res-grid').innerHTML = [
    ['⏱️ 闖關時間', fmtTime(s.durationS)],
    ['🚶 走了多遠', `${s.distanceM.toFixed(1)} m`],
    ['⬇️ 蹲下次數', `${s.crouches} 次`],
    ['⬆️ 跳躍次數', `${s.jumps} 次`],
    ['🙌 舉手次數', `${s.reaches || 0} 次`],
    ['🧗 爬升高度', `${s.climbM.toFixed(2)} m`],
    ['❤️ 剩餘愛心', `${s.hearts} / ${s.maxHearts}`],
  ].map(([k, v]) => `<div><small>${k}</small><b>${v}</b></div>`).join('') +
    `<div class="wide"><small>🔥 估計消耗卡路里</small><b>${s.cal.total.toFixed(1)} kcal</b></div>`;
  const P = s.cal.parts;
  $('#res-formula').innerHTML = `
    <p>總消耗 = 基礎代謝 + 走路 + 跳躍 + 蹲下 + 爬升</p>
    <ul>
      <li>基礎代謝 1 MET × 體重 × 時間(小時)：${P.base.toFixed(2)} kcal</li>
      <li>走路 0.5 × 體重 × 距離(公里)：${P.walk.toFixed(2)} kcal</li>
      <li>跳躍 次數 × 體重 × 9.81 × (跳高+0.15m) ÷ 25% 效率 ÷ 4184：${P.jump.toFixed(2)} kcal</li>
      <li>蹲下 次數 × 0.0045 × 體重：${P.squat.toFixed(2)} kcal</li>
      <li>爬升 體重 × 9.81 × 高度 ÷ 20% 效率 ÷ 4184：${P.climb.toFixed(2)} kcal</li>
    </ul>
    ${s.cal.usedDefaultWeight ? '<p>（尚未填寫體重，以 60 公斤估算）</p>' : ''}
    <p>此為依動作量的粗略估計，僅供參考。上下樓、爬藤蔓是虛擬的，不算進爬升高度。</p>`;
  $('#btn-res-lb').classList.toggle('hidden', state.test);
  panel('#panel-results');
}

$('#btn-to-results').addEventListener('click', showResults);
const retry = () => { state.stopFx?.(); state.stopFx = null; audio.setTempo(1); audio.music('menu'); askSafety(() => state.engine.retry()); };
$('#btn-fail-retry').addEventListener('click', retry);
$('#btn-res-retry').addEventListener('click', retry);
$('#btn-res-lb').addEventListener('click', () => openLeaderboard(state.course));
$('#btn-fail-menu').addEventListener('click', closeGame);
$('#btn-res-menu').addEventListener('click', closeGame);
$('#btn-error-menu').addEventListener('click', closeGame);
$('#btn-error-retry').addEventListener('click', () => { const c = state.course, d = !!state.design, t = state.test; closeGame(); if (c) openGame(c, { design: d, test: t }); });
$('#btn-res-profile').addEventListener('click', () => { closeGame(); renderProfile(); });


// ================= 運動場設計區 =================
const statusBadge = (s) => `<span class="badge ${s}">${{ pending: '審核中', approved: '已通過', rejected: '已退回' }[s] || s}</span>`;
function levelSummary(L) {
  const std = estimateTime(L);
  return { std, text: `${sizeLabel(L)}・${storeyText(L)}・${L.objects.length} 個物件・${std.ok ? `標準時間 ${fmtTime(std.timeS)}` : '⚠️ ' + std.reason}` };
}
async function renderDesignList() {
  show('screen-design');
  const drafts = listDrafts(state.user);
  $('#draft-list').innerHTML = drafts.length ? '' : '<p class="muted small">還沒有設計稿，從上面開始設計第一個關卡吧！</p>';
  for (const d of drafts) {
    const L = normalizeLevel(d, slotOf);
    const sum = levelSummary(L);
    const el = document.createElement('div'); el.className = 'item';
    el.innerHTML = `<div class="emo">${esc(L.emoji)}</div><div><b>${esc(L.name)}</b><div class="sub">${esc(sum.text)}</div></div>
      <div class="acts"><button class="chip" data-a="edit">✏️ 進入設計</button><button class="chip" data-a="test">▶ 試玩</button><button class="chip" data-a="rename">🏷️ 改名</button><button class="chip" data-a="submit">📤 投稿</button><button class="chip" data-a="export">💾 下載檔案</button><button class="chip" data-a="del">🗑️ 刪除</button></div>`;
    el.querySelector('.acts').addEventListener('click', (e) => {
      const a = e.target.closest('button')?.dataset.a; if (!a) return;
      if (a === 'edit') openGame(L, { design: true });
      if (a === 'test') { if (!sum.std.ok) return toast('⚠️ ' + sum.std.reason); L.standard = sum.std; openGame(L, { test: true }); }
      if (a === 'rename') { const n = prompt('關卡名稱', L.name); if (n && n.trim()) { L.name = n.trim().slice(0, 40); const e2 = prompt('代表圖示（一個表情符號）', L.emoji); if (e2) L.emoji = [...e2.trim()][0] || L.emoji; const ds = prompt('一句話介紹這個關卡', L.desc || ''); if (ds != null) L.desc = ds.slice(0, 200); saveDraft(state.user, L); renderDesignList(); } }
      if (a === 'submit') doSubmit(L, sum.std);
      if (a === 'export') downloadJSON(L, `${L.name}.arlevel.json`);
      if (a === 'del' && confirm(`要刪除「${L.name}」嗎？`)) { deleteDraft(state.user, L.id); renderDesignList(); }
    });
    $('#draft-list').appendChild(el);
  }
  // 自訂物件
  const objs = listObjects(state.user);
  $('#obj-list').innerHTML = objs.length ? '' : '<p class="muted small">還沒有上傳自訂物件。</p>';
  for (const o of objs) {
    const el = document.createElement('div'); el.className = 'item';
    el.innerHTML = `<div class="emo">${esc(o.icon)}</div><div><b>${esc(o.name)}</b><div class="sub">${esc(o.desc || '')}<br>${esc((o.triggers || []).map(triggerText).join('；') || '沒有觸發效果')}</div></div>
      <div class="acts"><button class="chip" data-a="del">🗑️ 移除</button></div>`;
    el.querySelector('[data-a=del]').addEventListener('click', () => { if (confirm(`移除「${o.name}」？已經放進設計稿的不受影響。`)) { deleteObject(state.user, o.id); renderDesignList(); } });
    $('#obj-list').appendChild(el);
  }
  // 我的投稿
  $('#sub-list').innerHTML = '<p class="muted small">載入中…</p>';
  try {
    const subs = await myLevels(state.user);
    $('#sub-list').innerHTML = subs.length ? subs.map((s) => `<div class="item"><div class="emo">${esc(s.level?.emoji || '🎪')}</div><div><b>${esc(s.level?.name || '關卡')} ${statusBadge(s.status)}</b>
      <div class="sub">投稿於 ${new Date(s.createdAt).toLocaleDateString('zh-TW')}${s.note ? `・審核備註：${esc(s.note)}` : ''}</div></div></div>`).join('')
      : `<p class="muted small">${state.user?.guest && API_ON() ? '要先用 Google 帳號登入才能投稿。' : '還沒有投稿。'}</p>`;
  } catch (e) { $('#sub-list').innerHTML = `<p class="muted small">載入失敗：${esc(e.message)}</p>`; }
}
const API_ON = () => !!API_BASE;
$('#btn-new-level').addEventListener('click', () => {
  const n = +$('#new-size').value;
  const name = $('#new-name').value.trim() || `我的關卡 ${listDrafts(state.user).length + 1}`;
  const sx = Math.floor(n / 2);
  const L = normalizeLevel({
    id: 'draft-' + Date.now().toString(36), name, emoji: '🎪', desc: '', size: { w: n, d: n },
    color: 'linear-gradient(135deg,#7b8cff,#ff5fa2)',
    objects: [{ t: 'start', x: sx, y: 0, z: 0, r: 1 }, { t: 'floor', x: sx, y: 0, z: 1 }],
  }, slotOf);
  saveDraft(state.user, L);
  $('#new-name').value = '';
  openGame(L, { design: true });
});
function downloadJSON(obj, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 1)], { type: 'application/json' }));
  a.download = filename.replace(/[\\/:*?"<>|#%]/g, '_');
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
async function doSubmit(L, std) {
  if (!std.ok) return alert('還不能投稿：' + std.reason);
  if (!confirm(`要投稿「${L.name}」嗎？\n\n標準時間 ${fmtTime(std.timeS)}（🥇 ≤ ${fmtTime(std.gold)}、🥈 ≤ ${fmtTime(std.silver)}）\n送出後由管理員審核，通過後所有人都可以玩。`)) return;
  const used = new Set(L.objects.map((o) => o.t));
  const level = { ...L, customObjects: (L.customObjects || []).filter((p) => used.has(customType(p))), standard: std, builtin: false };
  try { await submitLevel(state.user, level, state.profile?.nickname || '玩家'); toast('📤 已送出，等待審核！'); renderDesignList(); }
  catch (e) { alert('投稿失敗：' + e.message); }
}
$('#obj-upload').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    if (f.size > 100000) throw new Error('檔案太大（上限 100 KB）');
    const pack = normalizeCustom(JSON.parse(await f.text()));
    saveObject(state.user, pack);
    toast(`📦 已加入「${pack.name}」`);
    renderDesignList();
  } catch (err) { alert('這個物件檔不能用：' + (err.message || err)); }
});

// ---------------- 設計模式操作 ----------------
let draftTimer = null;
function scheduleDraftSave() { clearTimeout(draftTimer); draftTimer = setTimeout(flushDraftSave, 800); }
function flushDraftSave() { clearTimeout(draftTimer); if (state.design) saveDraft(state.user, state.design.level); }
function updateDesignStat() {
  if (!state.design) return;
  const std = estimateTime(state.design.level);
  $('#design-stat').textContent = `${state.design.level.objects.length} 個物件・${std.ok ? `標準 ${fmtTime(std.timeS)}` : std.reason}`;
}
function paletteItems() {
  const items = Object.entries(BUILTIN).map(([type, d]) => ({ type, ...d }));
  for (const p of listObjects(state.user)) items.push({ type: customType(p), ...p, cat: '自訂', pack: p });
  for (const p of state.design.level.customObjects || []) if (!items.some((i) => i.type === customType(p))) items.push({ type: customType(p), ...p, cat: '自訂', pack: p });
  return items.sort((a, b) => CATEGORY_ORDER.indexOf(a.cat) - CATEGORY_ORDER.indexOf(b.cat));
}
function drawPalette() {
  const el = $('#palette'); el.innerHTML = '';
  for (const it of paletteItems()) {
    const b = document.createElement('button');
    b.className = state.design.sel === it.type ? 'sel' : '';
    b.innerHTML = `<i>${esc(it.icon)}</i>${esc(it.name)}`;
    b.title = it.how || it.desc || '';
    b.addEventListener('click', () => {
      state.design.sel = it.type;
      if (it.pack) {
        const L = state.design.level;
        L.customObjects = L.customObjects || [];
        if (!L.customObjects.some((p) => p.id === it.pack.id)) { L.customObjects.push(it.pack); state.engine.world.defs.clear(); }
      }
      drawPalette();
      toast(`${it.icon} ${it.name}${it.rotatable ? `（方向：${DIR_LABEL[state.design.rot]}）` : ''}`);
      $('#d-sel-note').textContent = `${it.icon} ${it.name}：${it.how || it.desc || ''}`;
    });
    el.appendChild(b);
  }
}
const designMsg = (err) => { if (err) toast('⚠️ ' + err); };
$('#d-place').addEventListener('click', () => designMsg(state.engine.designPlace(state.design.sel, state.design.rot)));
$('#d-erase').addEventListener('click', () => designMsg(state.engine.designErase()));
$('#d-rotate').addEventListener('click', () => {
  const err = state.engine.designRotate();
  if (err) { state.design.rot = (state.design.rot + 1) % 4; toast(`🔄 下一個放的物件方向：${DIR_LABEL[state.design.rot]}`); }
});
const setWhere = (w) => {
  state.engine.edit.where = w;
  $('#d-where-front').classList.toggle('on', w === 'front');
  $('#d-where-feet').classList.toggle('on', w === 'feet');
};
$('#d-where-front').addEventListener('click', () => setWhere('front'));
$('#d-where-feet').addEventListener('click', () => setWhere('feet'));
const setDy = (v) => { const e = state.engine.edit; e.dy = Math.max(-6, Math.min(6, v)); $('#d-dy').textContent = `${e.dy >= 0 ? '+' : ''}${e.dy}`; };
$('#d-dy-up').addEventListener('click', () => setDy(state.engine.edit.dy + 1));
$('#d-dy-down').addEventListener('click', () => setDy(state.engine.edit.dy - 1));
$('#d-float-up').addEventListener('click', () => state.engine.designFloat(1));
$('#d-float-down').addEventListener('click', () => state.engine.designFloat(-1));
$('#d-storey-up').addEventListener('click', () => state.engine.designFloat(STOREY));
$('#d-storey-down').addEventListener('click', () => state.engine.designFloat(-STOREY));
// 分頁：點目前的分頁＝收合；收合狀態記在這台裝置
function setDesignTab(tab) {
  document.querySelectorAll('#design-tabs .dtab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('#design-pane .dpane').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== tab));
  setDesignFold(false);
}
function setDesignFold(folded) {
  $('#design-hud').classList.toggle('folded', folded);
  $('#d-fold').textContent = folded ? '▲ 展開' : '▼ 收合';
  $('#d-fold').setAttribute('aria-expanded', String(!folded));
  try { localStorage.setItem('arpark_design_folded', folded ? '1' : '0'); } catch {}
}
document.querySelectorAll('#design-tabs .dtab').forEach((b) => b.addEventListener('click', () => {
  if (b.classList.contains('active') && !$('#design-hud').classList.contains('folded')) setDesignFold(true); else setDesignTab(b.dataset.tab);
}));
$('#d-fold').addEventListener('click', () => setDesignFold(!$('#design-hud').classList.contains('folded')));
try { if (localStorage.getItem('arpark_design_folded') === '1') setDesignFold(true); } catch {}
// 操作列高度變了，搖桿和提示跟著上下移
new ResizeObserver(() => { $('#game').style.setProperty('--dh', $('#design-hud').offsetHeight + 'px'); }).observe($('#design-hud'));
$('#d-undo').addEventListener('click', () => designMsg(state.engine.designUndo()));
$('#d-save').addEventListener('click', () => { flushDraftSave(); toast('💾 已儲存在這台裝置'); });
$('#d-quit').addEventListener('click', () => quitDesign());
function quitDesign() { flushDraftSave(); if (confirm('結束設計，回到設計區嗎？（已自動儲存）')) closeGame(); }

// ================= 後台：投稿審核 =================
let adminStatus = 'pending', viewer = null, reviewing = null, adminPane = 'levels';
async function renderAdmin(pane) {
  if (!state.isAdmin) return toast('只有管理員可以進後台');
  if (typeof pane === 'string') adminPane = pane;
  show('screen-admin');
  document.querySelectorAll('#admin-main-tabs .mtab').forEach((b) => b.classList.toggle('active', b.dataset.pane === adminPane));
  $('#admin-pane-levels').classList.toggle('hidden', adminPane !== 'levels');
  $('#admin-pane-schools').classList.toggle('hidden', adminPane !== 'schools');
  $('#admin-pane-venues').classList.toggle('hidden', adminPane !== 'venues');
  if (adminPane === 'schools') return school.renderAdminSchools();
  if (adminPane === 'venues') return venue.renderAdminVenues();
  document.querySelectorAll('#admin-tabs .chip').forEach((c) => c.classList.toggle('active', c.dataset.status === adminStatus));
  $('#admin-list').innerHTML = '<p class="muted">載入中…</p>';
  let subs;
  try { subs = await adminLevels(state.user, adminStatus); }
  catch (e) { $('#admin-list').innerHTML = `<p class="muted">載入失敗：${esc(e.message)}</p>`; return; }
  $('#admin-list').innerHTML = subs.length ? '' : '<div class="card"><p class="muted">這裡目前沒有投稿。</p></div>';
  for (const s of subs) {
    const L = normalizeLevel(s.level, slotOf);
    const el = document.createElement('div'); el.className = 'item clickable card';
    el.innerHTML = `<div class="emo">${esc(L.emoji)}</div><div><b>${esc(L.name)} ${statusBadge(s.status)}</b>
      <div class="sub">✏️ ${esc(s.author || '玩家')}・${sizeLabel(L)}・${storeyText(L)}・${L.objects.length} 個物件${L.customObjects.length ? `・📦 自訂物件 ${L.customObjects.length} 種` : ''}・${new Date(s.createdAt).toLocaleString('zh-TW')}</div></div>`;
    el.addEventListener('click', () => openReview(s));
    $('#admin-list').appendChild(el);
  }
}
$('#admin-main-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-pane]'); if (b) renderAdmin(b.dataset.pane); });
$('#admin-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-status]'); if (b) { adminStatus = b.dataset.status; renderAdmin(); } });
$('#btn-admin-back').addEventListener('click', () => renderMenu());
$('#btn-review-back').addEventListener('click', () => { viewer?.dispose(); viewer = null; renderAdmin(); });

async function openReview(sub) {
  reviewing = sub;
  const L = normalizeLevel(sub.level, slotOf);
  show('screen-review');
  $('#review-title').textContent = `${L.emoji} ${L.name}`;
  $('#review-meta').textContent = `設計者：${sub.author || '玩家'}・${sizeLabel(L)}・${storeyText(L)}・投稿於 ${new Date(sub.createdAt).toLocaleString('zh-TW')}${L.desc ? `・「${L.desc}」` : ''}`;
  const st = $('#review-status'); st.className = 'badge ' + sub.status; st.textContent = { pending: '審核中', approved: '已通過', rejected: '已退回' }[sub.status];
  $('#review-note').value = sub.note || '';
  // 自動檢查
  const std = estimateTime(L);
  const starts = L.objects.filter((o) => o.t === 'start').length, goals = L.objects.filter((o) => o.t === 'goal').length;
  const unknown = [...new Set(L.objects.map((o) => o.t))].filter((t) => !getDef(t, L));
  const checks = [
    [starts === 1, `入口 ${starts} 個`], [goals === 1, `終點 ${goals} 個`],
    [std.ok, std.ok ? `走得到終點，標準時間 ${fmtTime(std.timeS)}（🥇 ≤ ${fmtTime(std.gold)}、🥈 ≤ ${fmtTime(std.silver)}）` : std.reason],
    [!unknown.length, unknown.length ? `有不認得的物件：${unknown.join('、')}` : '所有物件都認得'],
    [L.size.w <= 15 && L.size.d <= 15, `場地 ${sizeLabel(L)}${L.size.w > 15 || L.size.d > 15 ? '（超過 15 公尺，玩家需要很大的空地）' : ''}`],
  ];
  $('#review-check').innerHTML = checks.map(([ok, t]) => `<div class="${ok ? 'check-ok' : 'check-bad'}">${ok ? '✅' : '⚠️'} ${esc(t)}</div>`).join('');
  // 物件統計
  const count = {};
  L.objects.forEach((o) => { count[o.t] = (count[o.t] || 0) + 1; });
  $('#review-objects').innerHTML = `<table class="obj-table">${Object.entries(count).map(([t, n]) => { const d = getDef(t, L); return `<tr><td>${esc(d?.icon || '❓')} ${esc(d?.name || t)}</td><td>${n} 個</td><td class="muted small">${esc(d?.builtin ? d.how : '')}</td></tr>`; }).join('')}</table>`;
  // 自訂物件
  $('#review-custom-card').classList.toggle('hidden', !L.customObjects.length);
  $('#review-custom').innerHTML = L.customObjects.map((p) => `<div class="item"><div class="emo">${esc(p.icon)}</div><div><b>${esc(p.name)}</b>
      <div class="sub">${esc(p.desc || '')}${p.author ? `・作者 ${esc(p.author)}` : ''}<br>${esc((p.triggers || []).map(triggerText).join('；') || '沒有觸發效果')}</div></div>
      <details class="acts"><summary class="small">看物件檔內容</summary><pre class="json">${esc(JSON.stringify(p, null, 1))}</pre></details></div>`).join('');
  viewer?.dispose();
  const { LevelViewer } = await import('./admin-viewer.js');
  viewer = new LevelViewer($('#review-canvas'));
  viewer.show(L, $('#review-storeys'));
}
async function doReview(action) {
  if (!reviewing) return;
  const note = $('#review-note').value.trim();
  if (action === 'reject' && !note && !confirm('沒有寫備註，確定直接退回嗎？')) return;
  try {
    await reviewLevel(state.user, reviewing.id, action, note);
    toast(action === 'approve' ? '✅ 已通過，所有人都可以玩了！' : '已退回');
    viewer?.dispose(); viewer = null;
    await refreshLevels();
    renderAdmin();
  } catch (e) { alert('操作失敗：' + e.message); }
}
$('#btn-approve').addEventListener('click', () => doReview('approve'));
$('#btn-reject').addEventListener('click', () => doReview('reject'));


// 預覽模式：虛擬搖桿與按鈕
(() => {
  const joy = $('#joystick'), knob = $('#joy-knob');
  let id = null;
  const move = (e) => {
    const r = joy.getBoundingClientRect();
    let x = (e.clientX - r.left - r.width / 2) / (r.width / 2), y = (e.clientY - r.top - r.height / 2) / (r.height / 2);
    const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; }
    knob.style.transform = `translate(${x * 34}px, ${y * 34}px)`;
    state.engine?.setJoystick(x, y);
  };
  joy.addEventListener('pointerdown', (e) => { id = e.pointerId; joy.setPointerCapture(id); move(e); });
  joy.addEventListener('pointermove', (e) => { if (e.pointerId === id) move(e); });
  const end = () => { id = null; knob.style.transform = ''; state.engine?.setJoystick(0, 0); };
  joy.addEventListener('pointerup', end); joy.addEventListener('pointercancel', end);
  $('#pv-jump').addEventListener('pointerdown', (e) => { e.preventDefault(); state.engine?.previewJump(); });
  $('#pv-reach').addEventListener('pointerdown', (e) => { e.preventDefault(); state.engine?.previewReach(); });
  const c = $('#pv-crouch');
  c.addEventListener('pointerdown', (e) => { e.preventDefault(); state.engine?.setCrouch(true); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => c.addEventListener(ev, () => state.engine?.setCrouch(false)));
})();

if (new URLSearchParams(location.search).has('debug')) {
  window.arpark = state; window.arparkAudio = audio;
  const d = document.createElement('pre'); d.id = 'debug'; $('#game').appendChild(d);
  setInterval(() => {
    const e = state.engine; if (!e || $('#game').classList.contains('hidden')) return;
    const tr = e.tracker, lp = e.lastPlayer, c = tr.lastCheck;
    d.textContent = [
      `phase ${e.phase}  高度 ${(e.vy ?? 0).toFixed(2)} ${e.air ? '空中' : ''}${e.transit ? '移動中' : ''}`,
      lp ? `眼高 ${lp.eye.toFixed(3)} 站姿 ${(tr.standEye ?? 0).toFixed(3)} 差 ${((lp.eye - (tr.standEye ?? 0)) * 100).toFixed(1)}cm` : '',
      `速度 ${tr.vel.toFixed(2)} m/s  加速度 ${tr.accSeen ? tr.acc.g.toFixed(2) + 'g' : '無'}`,
      `跳 ${tr.jumps} 蹲 ${tr.crouches} 舉手 ${tr.reaches}`,
      c ? `上次判斷(${c.src}) ${c.why} 高${(c.peak * 100).toFixed(1)}cm T${c.T.toFixed(2)}s` + (c.ratio ? ` 比${c.ratio.toFixed(2)} 升${c.up.toFixed(2)} 降${c.down.toFixed(2)}` : '') : '',
    ].join('\n');
  }, 150);
}

// 啟動
initAuth(onUser).catch((e) => {
  console.error(e);
  show('screen-login');
  $('#login-msg').textContent = '登入服務載入失敗：' + e.message;
});

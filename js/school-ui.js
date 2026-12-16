// 學校帳號：學校登入、後台的學校帳號管理、學校後台（學生名單、統計、匯入、報表）、學生的 Gmail 綁定
import { api } from './store.js';
import { setSchoolSession, schoolSession, schoolUser, updateSchoolAccount, signOutFirebase, getBindToken, authErrorText, inAppBrowser } from './auth.js';
import { API_BASE } from './config.js';
import { bmi, fmtTime } from './profile.js';
import { storage } from './safe-storage.js';

const XLSX_URL = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs';
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const enc = (s) => new TextEncoder().encode(s);
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const MIN_PW = 4;          // 學校設定的密碼至少 4 個字（國小學生常用生日之類的初始密碼）
const MIN_MGR_PW = 6;      // 學校管理密碼至少 6 個字
const NO_RE = /^[A-Za-z0-9._-]{1,40}$/;

// 密碼 → 登入金鑰（伺服器只看得到金鑰，看不到密碼）。鹽的規則要和 worker/src/school.js 一樣
export async function deriveKey(schoolId, role, account, password) {
  if (!crypto?.subtle) throw new Error('這個瀏覽器不支援安全加密，請改用 https 網址或其他瀏覽器');
  const base = await crypto.subtle.importKey('raw', enc(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc(`ar-park|${schoolId}|${role}|${String(account).trim().toLowerCase()}`), iterations: 60000 }, base, 256);
  return hex(bits);
}

// ---- 共用格式 ----
const fmtDur = (s) => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h} 小時 ${m} 分` : m ? `${m} 分 ${x} 秒` : `${x} 秒`; };
const fmtDurShort = (s) => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}`; };
const fmtDate = (t) => (t ? new Date(t).toLocaleDateString('zh-TW') : '—');
const fmtDateTime = (t) => (t ? new Date(t).toLocaleString('zh-TW', { hour12: false }) : '—');
const n1 = (v) => (v == null ? '—' : (+v).toFixed(1));
const int = (v) => Math.round(v || 0).toLocaleString('zh-TW');
const GENDER_TEXT = { male: '男', female: '女', other: '' };
const MODE_TEXT = { ar: 'AR 闖關', preview: '預覽模式', design: '設計模式' };
const resultText = (r) => (r.mode === 'design' ? '設計' : r.success ? '成功' : '失敗');
const parseGender = (v) => { const s = String(v || '').trim().toLowerCase(); return ['男', 'm', 'male', '男生', 'boy'].includes(s) ? 'male' : ['女', 'f', 'female', '女生', 'girl'].includes(s) ? 'female' : 'other'; };

let XLSX = null;
async function loadXlsx() {
  if (!XLSX) XLSX = await import(XLSX_URL);
  return XLSX;
}
function download(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const csvCell = (v) => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const toCsv = (rows) => '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
// 下載 Excel；載入 Excel 元件失敗時改下載 CSV（Excel 也打得開）
async function saveWorkbook(fileBase, sheets, toast) {
  try {
    const X = await loadXlsx();
    const wb = X.utils.book_new();
    for (const { name, rows, widths } of sheets) {
      const ws = X.utils.aoa_to_sheet(rows);
      if (widths) ws['!cols'] = widths.map((w) => ({ wch: w }));
      X.utils.book_append_sheet(wb, ws, name.slice(0, 31));
    }
    X.writeFile(wb, fileBase + '.xlsx');
  } catch (e) {
    console.warn('Excel 元件載入失敗，改用 CSV', e);
    sheets.forEach((s, i) => download(`${fileBase}${sheets.length > 1 ? '_' + s.name : ''}.csv`, new Blob([toCsv(s.rows)], { type: 'text/csv;charset=utf-8' })));
    toast?.('已改用 CSV 格式下載（Excel 也打得開）');
  }
}

// CSV／貼上的文字 → 二維陣列（支援逗號、Tab、引號）
function parseDelimited(text) {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/).find((l) => l.trim()) || '';
  const sep = first.includes('\t') ? '\t' : first.includes(',') ? ',' : first.includes(';') ? ';' : /\s{2,}| /.test(first.trim()) ? 'ws' : ',';
  if (sep === 'ws') return text.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.trim().split(/\s+/));
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell === '') q = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim()));
}
async function readFileRows(file) {
  if (/\.xlsx?$/i.test(file.name)) {
    const X = await loadXlsx();
    const wb = X.read(await file.arrayBuffer());
    const ws = wb.Sheets[wb.SheetNames[0]];
    return X.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' }).filter((r) => r.some((c) => String(c).trim()));
  }
  const buf = await file.arrayBuffer();
  let text = new TextDecoder('utf-8').decode(buf);
  if (text.includes('�')) { try { text = new TextDecoder('big5').decode(buf); } catch {} }   // 舊版 Excel 存的中文 CSV
  return parseDelimited(text);
}
// 欄位對應：有標題列就照標題，沒有就照「學號、姓名、密碼、身高、體重、性別」的順序
const HEAD = {
  studentNo: /學號|帳號|座號|account|student.?(id|no)|^id$/i, name: /姓名|名字|name/i, password: /密碼|password|pw/i,
  heightCm: /身高|height/i, weightKg: /體重|weight/i, gender: /性別|gender|sex/i,
};
function rowsToStudents(rows) {
  if (!rows.length) return [];
  const head = rows[0].map((c) => String(c).trim());
  const map = {};
  for (const [k, re] of Object.entries(HEAD)) { const i = head.findIndex((h) => re.test(h)); if (i >= 0) map[k] = i; }
  const hasHead = map.studentNo != null && map.name != null;
  const idx = hasHead ? map : { studentNo: 0, name: 1, password: 2, heightCm: 3, weightKg: 4, gender: 5 };
  return (hasHead ? rows.slice(1) : rows).map((r, i) => {
    const g = (k) => (idx[k] == null ? '' : String(r[idx[k]] ?? '').trim());
    return { line: i + (hasHead ? 2 : 1), studentNo: g('studentNo'), name: g('name'), password: g('password'), heightCm: g('heightCm'), weightKg: g('weightKg'), gender: parseGender(g('gender')) };
  });
}

export function initSchool(ctx) {
  const { state, show, toast } = ctx;

  // ================= 學校帳號登入 =================
  const slMsg = (t, ok) => { $('#sl-msg').textContent = t; $('#sl-msg').classList.toggle('ok', !!ok); };
  const slRole = () => document.querySelector('input[name=sl-role]:checked').value;
  const LAST_SCHOOL = 'arpark_last_school';
  async function openLogin() {
    show('screen-school-login');
    slMsg('');
    const sel = $('#sl-school');
    if (!API_BASE) { sel.innerHTML = '<option value="">（本機測試模式沒有學校帳號）</option>'; slMsg('學校帳號要在正式網站上才能使用'); return; }
    sel.innerHTML = '<option value="">載入中…</option>';
    try {
      const { schools } = await api('/api/schools');
      sel.innerHTML = `<option value="">請選擇學校</option>` + schools.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
      const last = storage.getItem(LAST_SCHOOL);
      if (last && schools.some((s) => s.id === last)) sel.value = last;
      if (!schools.length) slMsg('目前還沒有學校帳號');
    } catch (e) { sel.innerHTML = '<option value="">載入失敗</option>'; slMsg('學校清單載入失敗：' + e.message); }
  }
  $('#btn-school-login').addEventListener('click', openLogin);
  $('#btn-sl-back').addEventListener('click', () => show('screen-login'));
  $('#sl-role').addEventListener('change', () => {
    const m = slRole() === 'manager';
    $('#sl-acc-label').textContent = m ? '學校管理帳號' : '學號';
    $('#sl-account').placeholder = m ? '' : '例如：S001';
  });
  $('#school-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const schoolId = $('#sl-school').value, role = slRole(), account = $('#sl-account').value.trim(), pw = $('#sl-pw').value;
    if (!schoolId) return slMsg('請選擇學校');
    if (!account || !pw) return slMsg(role === 'manager' ? '請輸入管理帳號和密碼' : '請輸入學號和密碼');
    const btn = $('#btn-sl-go'); btn.disabled = true; slMsg('登入中…', true);
    try {
      const key = await deriveKey(schoolId, role, account, pw);
      const r = await api('/api/school/login', { method: 'POST', body: JSON.stringify({ schoolId, role, account, key }) });
      storage.setItem(LAST_SCHOOL, schoolId);
      await signOutFirebase().catch(() => {});
      setSchoolSession(r.token, r.account);
      $('#sl-pw').value = '';
      slMsg('');
      ctx.onUser(schoolUser());
    } catch (err) { slMsg(err.message); }
    finally { btn.disabled = false; }
  });

  // ================= 修改密碼（學生、學校管理者） =================
  let pwFor = null;
  const pwMsg = (t, ok) => { $('#pw-msg').textContent = t; $('#pw-msg').classList.toggle('ok', !!ok); };
  function openPassword(acct) {
    pwFor = acct; $('#pw-form').reset(); pwMsg('');
    $('#pw-new-label').textContent = `新密碼（至少 ${acct.role === 'manager' ? MIN_MGR_PW : MIN_PW} 個字）`;
    $('#pw-modal').classList.remove('hidden');
  }
  $('#btn-pw-cancel').addEventListener('click', () => $('#pw-modal').classList.add('hidden'));
  $('#pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target, a = pwFor;
    const min = a.role === 'manager' ? MIN_MGR_PW : MIN_PW;
    if (!f.old.value) return pwMsg('請輸入目前的密碼');
    if (f.new1.value.length < min) return pwMsg(`新密碼至少要 ${min} 個字`);
    if (f.new1.value !== f.new2.value) return pwMsg('兩次輸入的新密碼不一樣');
    pwMsg('修改中…', true);
    try {
      const account = a.role === 'manager' ? a.account : a.studentNo;
      const [oldKey, newKey] = await Promise.all([deriveKey(a.schoolId, a.role, account, f.old.value), deriveKey(a.schoolId, a.role, account, f.new1.value)]);
      const r = await api('/api/school/password', { method: 'POST', body: JSON.stringify({ oldKey, newKey }) });
      if (schoolSession()) setSchoolSession(r.token, schoolSession().account);
      $('#pw-modal').classList.add('hidden');
      toast('🔑 密碼改好了');
    } catch (err) { pwMsg(err.message); }
  });

  // ================= 學生：個人資料頁的學校卡片、綁定 Gmail =================
  function renderStudentCard() {
    const a = state.school, el = $('#pf-school');
    el.classList.toggle('hidden', a?.role !== 'student');
    if (a?.role !== 'student') return;
    el.innerHTML = `<h3>🏫 學校帳號</h3>
      <div class="kv"><span>學校</span><b>${esc(a.schoolName)}</b><span>學號</span><b>${esc(a.studentNo)}</b><span>姓名</span><b>${esc(a.name)}</b>
        <span>Gmail</span><b>${a.googleEmail ? '✅ ' + esc(a.googleEmail) : '還沒綁定'}</b></div>
      <p class="muted small">身高、體重由學校設定，要修改請找學校老師。${a.googleEmail ? '用這個 Gmail 登入也會進到學生帳號。' : '綁定 Gmail 後，那個 Gmail 以前玩的紀錄會併進來，之後用 Google 登入也會進到學生帳號。'}</p>
      <div class="acts">
        ${a.googleEmail ? '<button class="chip" id="btn-unbind">🔗 解除 Gmail 綁定</button>' : '<button class="chip strong" id="btn-bind">🔗 綁定 Gmail</button>'}
        <button class="chip" id="btn-stu-pw">🔑 修改密碼</button>
      </div>`;
    $('#btn-bind')?.addEventListener('click', () => { bindMsg(''); $('#bind-email-form').reset(); $('#bind-modal').classList.remove('hidden'); });
    $('#btn-unbind')?.addEventListener('click', async () => {
      if (!confirm(`解除綁定 ${a.googleEmail} 嗎？\n已經併進來的紀錄會留在學生帳號；之後用這個 Gmail 登入，會變成另一個一般帳號。`)) return;
      try { await api('/api/school/unbind', { method: 'POST' }); setSchoolAcct({ googleEmail: null }); toast('已解除綁定'); }
      catch (e) { alert('解除失敗：' + e.message); }
    });
    $('#btn-stu-pw').addEventListener('click', () => openPassword(a));
  }
  function setSchoolAcct(patch) {
    state.school = { ...state.school, ...patch };
    updateSchoolAccount(patch);
    renderStudentCard();
  }
  const bindMsg = (t, ok) => { $('#bind-msg').textContent = t; $('#bind-msg').classList.toggle('ok', !!ok); };
  async function doBind(method) {
    bindMsg('確認中…', true);
    try {
      const idToken = await getBindToken(method);
      bindMsg('合併紀錄中…', true);
      const r = await api('/api/school/bind', { method: 'POST', body: JSON.stringify({ idToken }) });
      $('#bind-modal').classList.add('hidden');
      setSchoolAcct({ googleEmail: r.email });
      toast(r.movedRuns ? `✅ 綁定好了，併入 ${r.movedRuns} 筆紀錄` : '✅ 綁定好了');
      ctx.afterBind?.();
    } catch (e) { bindMsg(e.code ? authErrorText(e) : e.message); }
  }
  $('#btn-bind-google').addEventListener('click', () => {
    const app = inAppBrowser();
    if (app) { bindMsg(`${app} 裡的瀏覽器不能用 Google 確認。請點右上角「⋯」選「用瀏覽器開啟」，在 Safari／Chrome 登入學生帳號後再綁定；也可以用下方的 Email＋密碼確認。`); return; }
    doBind('google');
  });
  $('#bind-email-form').addEventListener('submit', (e) => { e.preventDefault(); doBind({ email: e.target.email.value, password: e.target.password.value }); });
  $('#btn-bind-cancel').addEventListener('click', () => $('#bind-modal').classList.add('hidden'));

  // ================= 後台：學校帳號管理（平台管理員） =================
  async function renderAdminSchools() {
    const list = $('#school-list');
    list.innerHTML = '<p class="muted">載入中…</p>';
    let schools;
    try { schools = (await api('/api/admin/schools')).schools; }
    catch (e) { list.innerHTML = `<div class="card"><p class="muted">${API_BASE ? '載入失敗：' + esc(e.message) : '學校帳號要在正式網站上才能使用（本機測試模式沒有伺服器）'}</p></div>`; return; }
    list.innerHTML = schools.length ? '' : '<div class="card"><p class="muted">還沒有學校帳號，用上面的表單建立第一個。</p></div>';
    for (const s of schools) {
      const el = document.createElement('div'); el.className = 'item card';
      el.innerHTML = `<div class="emo">🏫</div><div><b>${esc(s.name)}</b><div class="sub">管理帳號：${esc(s.account)}・學生 ${s.students} 位・建立於 ${fmtDate(s.createdAt)}</div></div>
        <div class="acts"><button class="chip strong" data-a="open">📊 進入學校後台</button><button class="chip" data-a="pw">🔑 重設管理密碼</button><button class="chip danger" data-a="del">🗑️ 刪除</button></div>`;
      el.querySelector('[data-a=open]').addEventListener('click', () => openDashboard(s.id, { admin: true }));
      el.querySelector('[data-a=pw]').addEventListener('click', async () => {
        const pw = prompt(`幫「${s.name}」設定新的管理密碼（至少 ${MIN_MGR_PW} 個字）：`);
        if (pw == null) return;
        if (pw.length < MIN_MGR_PW) return alert(`密碼至少要 ${MIN_MGR_PW} 個字`);
        try { await api(`/api/school/${s.id}/manager-password`, { method: 'POST', body: JSON.stringify({ key: await deriveKey(s.id, 'manager', s.account, pw) }) }); alert(`已重設。\n學校：${s.name}\n管理帳號：${s.account}\n新密碼：${pw}`); }
        catch (e) { alert('重設失敗：' + e.message); }
      });
      el.querySelector('[data-a=del]').addEventListener('click', async () => {
        const t = prompt(`刪除後，這所學校的管理帳號和 ${s.students} 位學生帳號都不能再登入（學生已綁定的 Gmail 會變回一般帳號）。\n確定要刪除，請輸入學校名稱「${s.name}」：`);
        if (t == null) return;
        if (t.trim() !== s.name) return alert('學校名稱不對，沒有刪除');
        try { await api(`/api/admin/schools/${s.id}/delete`, { method: 'POST' }); toast('已刪除'); renderAdminSchools(); }
        catch (e) { alert('刪除失敗：' + e.message); }
      });
      list.appendChild(el);
    }
  }
  const nsMsg = (t, ok) => { $('#new-school-msg').textContent = t; $('#new-school-msg').classList.toggle('ok', !!ok); };
  $('#new-school-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target, name = f.name.value.trim(), account = f.account.value.trim(), pw = f.password.value;
    if (!name) return nsMsg('請輸入學校名稱');
    if (!/^[A-Za-z0-9._-]{3,40}$/.test(account)) return nsMsg('管理帳號要 3～40 個英文字母、數字或 . _ -');
    if (pw.length < MIN_MGR_PW) return nsMsg(`管理密碼至少要 ${MIN_MGR_PW} 個字`);
    nsMsg('建立中…', true);
    try {
      const { school } = await api('/api/admin/schools', { method: 'POST', body: JSON.stringify({ name, account }) });
      await api(`/api/school/${school.id}/manager-password`, { method: 'POST', body: JSON.stringify({ key: await deriveKey(school.id, 'manager', account, pw) }) });
      f.reset();
      nsMsg(`✅ 已建立「${name}」。管理帳號：${account}，密碼：${pw}（請記下來交給學校）`, true);
      renderAdminSchools();
    } catch (err) { nsMsg(err.message); }
  });

  // ================= 學校後台 =================
  const sc = { id: null, admin: false, data: null, period: 'all', from: null, to: null, q: '', sort: { key: 'studentNo', asc: true } };
  const scUrl = (p = '') => `/api/school/${sc.id}${p}`;
  function periodRange() {
    const d = new Date(); d.setHours(0, 0, 0, 0);
    if (sc.period === 'today') return [d.getTime(), null];
    if (sc.period === 'week') { d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return [d.getTime(), null]; }
    if (sc.period === 'month') { d.setDate(1); return [d.getTime(), null]; }
    if (sc.period === 'custom') {
      const f = $('#sc-from').value, t = $('#sc-to').value;
      const from = f ? new Date(f + 'T00:00:00').getTime() : null, to = t ? new Date(t + 'T00:00:00').getTime() + 864e5 : null;
      return [from, to];
    }
    return [null, null];
  }
  const periodText = () => {
    const [f, t] = periodRange();
    if (f == null && t == null) return '全部期間';
    return `${f != null ? fmtDate(f) : '最早'} ～ ${t != null ? fmtDate(t - 1) : fmtDate(Date.now())}`;
  };
  const rangeQuery = () => { const [f, t] = periodRange(); const p = new URLSearchParams(); if (f != null) p.set('from', f); if (t != null) p.set('to', t); return p; };

  async function openDashboard(schoolId, { admin = false } = {}) {
    Object.assign(sc, { id: schoolId, admin, data: null, q: '' });
    $('#sc-q').value = '';
    $('#btn-sc-back').classList.toggle('hidden', !admin);
    $('#btn-sc-logout').classList.toggle('hidden', admin);
    $('#btn-sc-pw').classList.toggle('hidden', admin);
    show('screen-school');
    await loadDashboard();
  }
  async function loadDashboard() {
    $('#sc-table').innerHTML = '<tbody><tr><td class="l">載入中…</td></tr></tbody>';
    try { sc.data = await api(scUrl('?' + rangeQuery())); }
    catch (e) { $('#sc-table').innerHTML = `<tbody><tr><td class="l">載入失敗：${esc(e.message)}</td></tr></tbody>`; return; }
    const s = sc.data.school;
    $('#sc-name').textContent = s.name;
    $('#sc-meta').textContent = `學校管理帳號：${s.account}・學生 ${sc.data.students.length} 位${sc.admin ? '・（你是平台管理員）' : ''}`;
    if (!sc.admin && state.school?.role === 'manager' && state.school.schoolName !== s.name) { state.school.schoolName = s.name; updateSchoolAccount({ schoolName: s.name }); }
    renderSummary(); renderTable();
  }
  function renderSummary() {
    const st = sc.data.students, act = st.filter((x) => x.stats.plays > 0);
    const sum = (k) => st.reduce((a, x) => a + (x.stats[k] || 0), 0);
    const kcal = sum('calories');
    $('#sc-summary').innerHTML = [
      ['🎒 學生人數', `${st.length}<small> 位</small>`],
      ['🏃 有運動的學生', `${act.length}<small> 位</small>`],
      ['🎮 遊玩次數', `${int(sum('plays'))}<small> 次</small>`],
      ['⏱️ 總運動時間', sum('durationS') >= 3600 ? `${n1(sum('durationS') / 3600)}<small> 小時</small>` : `${Math.round(sum('durationS') / 60)}<small> 分鐘</small>`],
      ['🔥 總消耗', `${int(kcal)}<small> kcal</small>`],
      ['📊 平均每人消耗', `${act.length ? n1(kcal / act.length) : '—'}<small> kcal</small>`],
      ['⬇️ 蹲下', `${int(sum('crouches'))}<small> 次</small>`],
      ['⬆️ 跳躍', `${int(sum('jumps'))}<small> 次</small>`],
      ['🙌 舉手', `${int(sum('reaches'))}<small> 次</small>`],
      ['🚶 走路距離', `${n1(sum('distanceM') / 1000)}<small> 公里</small>`],
    ].map(([k, v]) => `<div class="stat"><div class="k">${k}</div><div class="v">${v}</div></div>`).join('');
  }
  // 表格欄位：[key, 標題, 取值, 顯示, 靠左]
  const COLS = [
    ['studentNo', '學號', (x) => x.studentNo, esc, true],
    ['name', '姓名', (x) => x.name, esc, true],
    ['heightCm', '身高', (x) => x.heightCm, n1],
    ['weightKg', '體重', (x) => x.weightKg, n1],
    ['bmi', 'BMI', (x) => bmi(x.heightCm, x.weightKg), n1],
    ['plays', '遊玩次數', (x) => x.stats.plays, int],
    ['success', '闖關成功', (x) => x.stats.success, int],
    ['fail', '闖關失敗', (x) => x.stats.fail, int],
    ['durationS', '運動時間', (x) => x.stats.durationS, fmtDurShort],
    ['distanceM', '走路(m)', (x) => x.stats.distanceM, int],
    ['crouches', '蹲下', (x) => x.stats.crouches, int],
    ['jumps', '跳躍', (x) => x.stats.jumps, int],
    ['reaches', '舉手', (x) => x.stats.reaches, int],
    ['climbM', '爬升(m)', (x) => x.stats.climbM, n1],
    ['calories', '消耗(kcal)', (x) => x.stats.calories, n1],
    ['days', '運動天數', (x) => x.stats.days, int],
    ['bestS', '最快過關', (x) => x.stats.bestS, (v) => (v == null ? '—' : fmtTime(v))],
    ['lastPlay', '最近運動', (x) => x.stats.lastPlay, fmtDate],
    ['googleEmail', 'Gmail', (x) => x.googleEmail || '', (v) => (v ? esc(v) : '<span class="muted">未綁定</span>'), true],
  ];
  function visibleStudents() {
    const q = sc.q.toLowerCase();
    let list = sc.data.students.filter((x) => !q || x.studentNo.toLowerCase().includes(q) || x.name.toLowerCase().includes(q));
    const col = COLS.find((c) => c[0] === sc.sort.key) || COLS[0];
    const dir = sc.sort.asc ? 1 : -1;
    list = [...list].sort((a, b) => {
      const va = col[2](a), vb = col[2](b);
      if (va == null || va === '') return 1; if (vb == null || vb === '') return -1;
      return (typeof va === 'number' ? va - vb : String(va).localeCompare(String(vb), 'zh-Hant', { numeric: true })) * dir;
    });
    return list;
  }
  function renderTable() {
    const list = visibleStudents();
    const th = COLS.map(([k, label, , , l], i) => `<th data-k="${k}" class="${l ? 'l' : ''}${i === 0 ? ' sticky' : ''}${sc.sort.key === k ? ' sorted' + (sc.sort.asc ? ' asc' : '') : ''}">${label}</th>`).join('');
    const rows = list.map((x) => `<tr data-uid="${esc(x.uid)}" class="${x.stats.plays ? '' : 'idle'}">${COLS.map(([, , get, fmt, l], i) => `<td class="${l ? 'l' : ''}${i === 0 ? ' sticky' : ''}">${fmt(get(x))}</td>`).join('')}</tr>`).join('');
    $('#sc-table').innerHTML = `<thead><tr>${th}</tr></thead><tbody>${rows || `<tr><td class="l" colspan="${COLS.length}">${sc.data.students.length ? '找不到符合的學生' : '還沒有學生，按「📤 匯入學生名單」或「➕ 新增學生」。'}</td></tr>`}</tbody>`;
  }
  $('#sc-table').addEventListener('click', (e) => {
    const h = e.target.closest('th[data-k]');
    if (h) { const k = h.dataset.k; sc.sort = { key: k, asc: sc.sort.key === k ? !sc.sort.asc : ['studentNo', 'name', 'googleEmail'].includes(k) }; renderTable(); return; }
    const tr = e.target.closest('tr[data-uid]');
    if (tr) openStudent(sc.data.students.find((x) => x.uid === tr.dataset.uid));
  });
  $('#sc-q').addEventListener('input', (e) => { sc.q = e.target.value.trim(); if (sc.data) renderTable(); });
  $('#sc-period').addEventListener('click', (e) => {
    const b = e.target.closest('[data-period]'); if (!b) return;
    sc.period = b.dataset.period;
    document.querySelectorAll('#sc-period .chip').forEach((c) => c.classList.toggle('active', c === b));
    $('#sc-custom').classList.toggle('hidden', sc.period !== 'custom');
    if (sc.period === 'custom' && !$('#sc-from').value) {
      const d = new Date(); d.setDate(1);
      $('#sc-from').value = d.toLocaleDateString('sv-SE'); $('#sc-to').value = new Date().toLocaleDateString('sv-SE');
    }
    loadDashboard();
  });
  ['#sc-from', '#sc-to'].forEach((id) => $(id).addEventListener('change', () => loadDashboard()));
  $('#btn-sc-back').addEventListener('click', () => ctx.renderAdmin('schools'));
  $('#btn-sc-logout').addEventListener('click', () => ctx.logout());
  $('#btn-sc-pw').addEventListener('click', () => openPassword(state.school));
  $('#btn-sc-rename').addEventListener('click', async () => {
    const name = prompt('新的學校名稱（學生登入時選的就是這個名稱）：', sc.data?.school.name || '');
    if (name == null || !name.trim() || name.trim() === sc.data?.school.name) return;
    try { await api(scUrl(), { method: 'PUT', body: JSON.stringify({ name: name.trim() }) }); toast('✅ 學校名稱改好了'); loadDashboard(); }
    catch (e) { alert('修改失敗：' + e.message); }
  });

  // ---- 學生資料視窗 ----
  let editing = null;
  const stMsg = (t, ok) => { $('#st-msg').textContent = t; $('#st-msg').classList.toggle('ok', !!ok); };
  async function openStudent(stu) {
    editing = stu;
    const f = $('#st-form'); f.reset(); stMsg('');
    const isNew = !stu;
    $('#st-title').textContent = isNew ? '➕ 新增學生' : `🎒 ${stu.name}（${stu.studentNo}）`;
    f.studentNo.readOnly = !isNew;
    f.studentNo.title = isNew ? '' : '學號是登入帳號，不能修改；要換學號請刪除後重新新增';
    $('#st-pw-label').textContent = isNew ? `初始密碼（至少 ${MIN_PW} 個字）` : '重設密碼（不改就留空）';
    f.password.required = isNew;
    if (!isNew) {
      f.studentNo.value = stu.studentNo; f.name.value = stu.name;
      f.heightCm.value = stu.heightCm ?? ''; f.weightKg.value = stu.weightKg ?? ''; f.gender.value = stu.gender || 'other';
    }
    $('#st-gmail').textContent = isNew ? '' : stu.googleEmail ? `🔗 已綁定 Gmail：${stu.googleEmail}` : '還沒綁定 Gmail';
    $('#btn-st-unbind').classList.toggle('hidden', isNew || !stu.googleEmail);
    $('#btn-st-delete').classList.toggle('hidden', isNew);
    $('#st-stats').classList.toggle('hidden', isNew);
    $('#st-runs-wrap').classList.toggle('hidden', isNew);
    $('#sc-student').classList.remove('hidden');
    $('#sc-student .modal-box').scrollTop = 0;
    if (isNew) { f.studentNo.focus(); return; }
    const s = stu.stats;
    $('#st-stats').innerHTML = [
      ['統計期間', periodText()], ['遊玩次數', `${s.plays} 次`], ['闖關成功／失敗', `${s.success}／${s.fail}`], ['運動時間', fmtDur(s.durationS)],
      ['消耗', `${n1(s.calories)} kcal`], ['蹲下', `${s.crouches} 次`], ['跳躍', `${s.jumps} 次`], ['舉手', `${s.reaches} 次`],
      ['走路', `${int(s.distanceM)} m`], ['爬升', `${n1(s.climbM)} m`], ['運動天數', `${s.days} 天`], ['最近登入', fmtDate(stu.lastLogin)],
    ].map(([k, v]) => `<div><small>${k}</small><b>${v}</b></div>`).join('');
    $('#st-runs').innerHTML = '<tbody><tr><td class="l">載入中…</td></tr></tbody>';
    try {
      const p = rangeQuery(); p.set('uid', stu.uid);
      const { runs } = await api(scUrl('/runs?' + p));
      if (editing !== stu) return;
      $('#st-runs').innerHTML = `<thead><tr><th class="l">時間</th><th class="l">運動場</th><th class="l">模式</th><th class="l">結果</th><th>用時</th><th>走路(m)</th><th>蹲下</th><th>跳躍</th><th>舉手</th><th>爬升(m)</th><th>kcal</th></tr></thead><tbody>${
        runs.length ? runs.map((r) => `<tr><td class="l">${fmtDateTime(r.createdAt)}</td><td class="l">${esc(ctx.courseName(r))}</td><td class="l">${MODE_TEXT[r.mode] || esc(r.mode)}</td>
          <td class="l"><span class="tag ${r.mode === 'design' ? 'design' : r.success ? 'ok' : 'no'}">${resultText(r)}</span></td><td>${fmtTime(r.durationS || 0)}</td><td>${n1(r.distanceM)}</td>
          <td>${r.crouches ?? 0}</td><td>${r.jumps ?? 0}</td><td>${r.reaches ?? 0}</td><td>${n1(r.climbM)}</td><td>${n1(r.calories)}</td></tr>`).join('')
          : '<tr><td class="l" colspan="11">這段期間沒有遊玩紀錄</td></tr>'}</tbody>`;
    } catch (e) { $('#st-runs').innerHTML = `<tbody><tr><td class="l">載入失敗：${esc(e.message)}</td></tr></tbody>`; }
  }
  const closeStudent = () => { editing = null; $('#sc-student').classList.add('hidden'); };
  $('#btn-st-close').addEventListener('click', closeStudent);
  $('#btn-sc-add').addEventListener('click', () => openStudent(null));
  $('#st-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target, isNew = !editing;
    const d = { studentNo: f.studentNo.value.trim(), name: f.name.value.trim(), heightCm: f.heightCm.value, weightKg: f.weightKg.value, gender: f.gender.value };
    const pw = f.password.value;
    if (!NO_RE.test(d.studentNo)) return stMsg('學號只能有英文字母、數字或 . _ -');
    if (!d.name) return stMsg('請輸入姓名');
    if ((isNew || pw) && pw.length < MIN_PW) return stMsg(`密碼至少要 ${MIN_PW} 個字`);
    if (isNew && sc.data.students.some((x) => x.studentNo.toLowerCase() === d.studentNo.toLowerCase())) return stMsg('這個學號已經有了');
    stMsg('儲存中…', true);
    try {
      const key = pw ? await deriveKey(sc.id, 'student', d.studentNo, pw) : undefined;
      if (isNew) {
        const r = await api(scUrl('/students'), { method: 'POST', body: JSON.stringify({ students: [{ ...d, key }] }) });
        if (r.errors?.length) return stMsg(r.errors[0].error);
      } else await api(scUrl(`/students/${editing.uid}`), { method: 'POST', body: JSON.stringify({ ...d, key }) });
      closeStudent();
      toast(isNew ? `✅ 已新增 ${d.name}` : pw ? '✅ 已儲存，密碼也重設了' : '✅ 已儲存');
      loadDashboard();
    } catch (err) { stMsg(err.message); }
  });
  $('#btn-st-unbind').addEventListener('click', async () => {
    if (!editing || !confirm(`解除 ${editing.name} 的 Gmail 綁定（${editing.googleEmail}）嗎？`)) return;
    try { await api(scUrl(`/students/${editing.uid}/unbind`), { method: 'POST' }); closeStudent(); toast('已解除綁定'); loadDashboard(); }
    catch (e) { stMsg(e.message); }
  });
  $('#btn-st-delete').addEventListener('click', async () => {
    if (!editing || !confirm(`刪除學生 ${editing.name}（${editing.studentNo}）嗎？\n刪除後這個學號就不能登入，統計裡也不會再出現。`)) return;
    try { await api(scUrl(`/students/${editing.uid}/delete`), { method: 'POST' }); closeStudent(); toast('已刪除'); loadDashboard(); }
    catch (e) { stMsg(e.message); }
  });

  // ---- 匯入學生名單 ----
  let impRows = [];
  const impMsg = (t, ok) => { $('#imp-msg').textContent = t; $('#imp-msg').classList.toggle('ok', !!ok); };
  $('#btn-sc-import').addEventListener('click', () => {
    impRows = []; $('#imp-file').value = ''; $('#imp-paste').value = ''; $('#imp-overwrite-pw').checked = false;
    $('#imp-preview').innerHTML = ''; $('#imp-bar').classList.add('hidden'); impMsg(''); $('#btn-imp-go').disabled = true;
    $('#sc-import').classList.remove('hidden');
  });
  $('#btn-imp-cancel').addEventListener('click', () => $('#sc-import').classList.add('hidden'));
  $('#btn-imp-template').addEventListener('click', () => saveWorkbook('學生名單範本', [{
    name: '學生名單', widths: [12, 12, 12, 12, 12, 8],
    rows: [['學號', '姓名', '初始密碼', '身高', '體重', '性別'], ['S001', '王小明', 'abc123', 135, 32, '男'], ['S002', '陳小美', 'xyz789', 130.5, 28, '女']],
  }], toast));
  $('#imp-file').addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    impMsg('讀取中…', true);
    try { setImport(rowsToStudents(await readFileRows(file))); }
    catch (err) { impMsg('讀不到這個檔案：' + err.message + '（可以改存成 CSV，或直接複製貼上）'); }
  });
  let pasteTimer;
  $('#imp-paste').addEventListener('input', (e) => { clearTimeout(pasteTimer); pasteTimer = setTimeout(() => setImport(rowsToStudents(parseDelimited(e.target.value))), 300); });
  $('#imp-overwrite-pw').addEventListener('change', () => setImport(impRows));
  function setImport(rows) {
    const exist = new Map(sc.data.students.map((x) => [x.studentNo.toLowerCase(), x]));
    const seen = new Set(), overwrite = $('#imp-overwrite-pw').checked;
    for (const r of rows) {
      const k = r.studentNo.toLowerCase(), h = +r.heightCm, w = +r.weightKg;
      r.update = exist.has(k);
      r.error = !r.studentNo ? '沒有學號' : !NO_RE.test(r.studentNo) ? '學號只能有英文字母、數字或 . _ -' : seen.has(k) ? '學號重複' : !r.name ? '沒有姓名'
        : !r.update && !r.password ? '新學生要有初始密碼' : r.password && r.password.length < MIN_PW && (!r.update || overwrite) ? `密碼至少 ${MIN_PW} 個字`
        : r.heightCm && !(h >= 50 && h <= 260) ? '身高要在 50～260 公分' : r.weightKg && !(w >= 10 && w <= 400) ? '體重要在 10～400 公斤' : '';
      r.warn = !r.error && (!r.heightCm || !r.weightKg) ? '沒有身高或體重（卡路里會用 60 公斤估算）' : '';
      seen.add(k);
    }
    impRows = rows;
    const ok = rows.filter((r) => !r.error), bad = rows.length - ok.length;
    const nNew = ok.filter((r) => !r.update).length, nUpd = ok.length - nNew;
    $('#imp-preview').innerHTML = rows.length ? `<table><thead><tr><th>列</th><th>學號</th><th>姓名</th><th>密碼</th><th>身高</th><th>體重</th><th>性別</th><th>狀態</th></tr></thead><tbody>${
      rows.slice(0, 300).map((r) => `<tr class="${r.error ? 'bad' : r.update ? 'upd' : ''}"><td>${r.line}</td><td>${esc(r.studentNo)}</td><td>${esc(r.name)}</td><td>${r.password ? '●'.repeat(Math.min(r.password.length, 8)) : ''}</td>
        <td>${esc(r.heightCm)}</td><td>${esc(r.weightKg)}</td><td>${GENDER_TEXT[r.gender]}</td><td>${r.error ? '❌ ' + r.error : (r.update ? '🔄 更新' + (overwrite && r.password ? '＋改密碼' : '') : '🆕 新增') + (r.warn ? '・⚠️ ' + r.warn : '')}</td></tr>`).join('')
    }</tbody></table>${rows.length > 300 ? `<p class="muted small">（只顯示前 300 列，共 ${rows.length} 列）</p>` : ''}` : '';
    impMsg(rows.length ? `共 ${rows.length} 位：新增 ${nNew} 位、更新 ${nUpd} 位${bad ? `，${bad} 位有問題不會匯入（紅色那幾列）` : ''}` : '沒有讀到學生資料', !bad && rows.length);
    $('#btn-imp-go').disabled = !ok.length;
    $('#btn-imp-go').textContent = ok.length ? `匯入 ${ok.length} 位` : '匯入';
  }
  $('#btn-imp-go').addEventListener('click', async () => {
    const overwrite = $('#imp-overwrite-pw').checked;
    const rows = impRows.filter((r) => !r.error);
    if (!rows.length) return;
    const go = $('#btn-imp-go'); go.disabled = true;
    const bar = $('#imp-bar'); bar.classList.remove('hidden');
    const setBar = (p) => { bar.querySelector('i').style.width = Math.round(p * 100) + '%'; };
    try {
      // 1) 在這台電腦把密碼變成登入金鑰（學生多的話要幾秒鐘）
      const out = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const needKey = r.password && (!r.update || overwrite);
        out.push({ studentNo: r.studentNo, name: r.name, heightCm: r.heightCm, weightKg: r.weightKg, gender: r.gender, key: needKey ? await deriveKey(sc.id, 'student', r.studentNo, r.password) : undefined });
        if (i % 5 === 0) { setBar((i / rows.length) * 0.8); impMsg(`處理密碼中… ${i + 1} / ${rows.length}`, true); }
      }
      // 2) 分批上傳
      let added = 0, updated = 0; const errors = [];
      for (let i = 0; i < out.length; i += 200) {
        impMsg(`上傳中… ${Math.min(i + 200, out.length)} / ${out.length}`, true);
        const r = await api(scUrl('/students'), { method: 'POST', body: JSON.stringify({ students: out.slice(i, i + 200) }) });
        added += r.added; updated += r.updated; errors.push(...(r.errors || []));
        setBar(0.8 + 0.2 * Math.min(1, (i + 200) / out.length));
      }
      impMsg(`✅ 匯入完成：新增 ${added} 位、更新 ${updated} 位${errors.length ? `，${errors.length} 位失敗` : ''}`, !errors.length);
      toast(`✅ 新增 ${added} 位、更新 ${updated} 位`);
      await loadDashboard();
      if (!errors.length) setTimeout(() => $('#sc-import').classList.add('hidden'), 1200);
    } catch (e) { impMsg('匯入失敗：' + e.message); }
    finally { go.disabled = false; }
  });

  // ---- 匯出報表 ----
  $('#btn-sc-export').addEventListener('click', async () => {
    if (!sc.data) return;
    const btn = $('#btn-sc-export'); btn.disabled = true; btn.textContent = '準備報表中…';
    try {
      const { runs } = await api(scUrl('/runs?' + rangeQuery()));
      const S = sc.data.school, per = periodText();
      const list = [...sc.data.students].sort((a, b) => a.studentNo.localeCompare(b.studentNo, 'zh-Hant', { numeric: true }));
      const head = ['學號', '姓名', '性別', '身高(公分)', '體重(公斤)', 'BMI', '遊玩次數', '闖關成功', '闖關失敗', '設計模式次數', '運動時間(分鐘)', '走路距離(公尺)',
        '蹲下次數', '跳躍次數', '舉手次數', '爬升高度(公尺)', '消耗卡路里(kcal)', '運動天數', '最快過關(秒)', '最近運動', '最近登入', '綁定Gmail'];
      const r1 = (v) => (v == null ? '' : Math.round(v * 10) / 10);
      const summary = [
        [`${S.name}　AR 遊樂運動場　學生運動報表`], [`統計期間：${per}`], [`匯出時間：${fmtDateTime(Date.now())}`], [], head,
        ...list.map((x) => { const s = x.stats; return [x.studentNo, x.name, GENDER_TEXT[x.gender] || '', r1(x.heightCm), r1(x.weightKg), r1(bmi(x.heightCm, x.weightKg)), s.plays, s.success, s.fail, s.designs,
          r1((s.durationS || 0) / 60), r1(s.distanceM), s.crouches, s.jumps, s.reaches, r1(s.climbM), r1(s.calories), s.days, r1(s.bestS), s.lastPlay ? fmtDateTime(s.lastPlay) : '', x.lastLogin ? fmtDateTime(x.lastLogin) : '', x.googleEmail || '']; }),
      ];
      const tot = (k) => list.reduce((a, x) => a + (x.stats[k] || 0), 0);
      summary.push([], ['合計', `${list.length} 位`, '', '', '', '', tot('plays'), tot('success'), tot('fail'), tot('designs'), r1(tot('durationS') / 60), r1(tot('distanceM')), tot('crouches'), tot('jumps'), tot('reaches'), r1(tot('climbM')), r1(tot('calories'))]);
      const detail = [['學號', '姓名', '日期時間', '運動場', '模式', '結果', '用時(秒)', '走路距離(公尺)', '蹲下', '跳躍', '舉手', '爬升(公尺)', '消耗(kcal)', '剩餘愛心'],
        ...runs.map((r) => [r.studentNo, r.name, fmtDateTime(r.createdAt), ctx.courseName(r), MODE_TEXT[r.mode] || r.mode, resultText(r), r1(r.durationS), r1(r.distanceM), r.crouches ?? 0, r.jumps ?? 0, r.reaches ?? 0, r1(r.climbM), r1(r.calories), r.mode === 'design' ? '' : r.heartsLeft ?? ''])];
      const day = new Date().toLocaleDateString('sv-SE');
      await saveWorkbook(`${S.name}_運動報表_${day}`.replace(/[\\/:*?"<>|#%]/g, '-'), [
        { name: '學生統計', rows: summary, widths: [10, 10, 6, 10, 10, 7, 9, 9, 9, 11, 13, 13, 9, 9, 9, 13, 15, 9, 12, 18, 18, 24] },
        { name: '遊玩明細', rows: detail, widths: [10, 10, 18, 18, 10, 6, 9, 13, 7, 7, 7, 10, 11, 9] },
      ], toast);
    } catch (e) { alert('匯出失敗：' + e.message); }
    finally { btn.disabled = false; btn.textContent = '📊 匯出報表（Excel）'; }
  });

  return { openLogin, openDashboard, renderAdminSchools, renderStudentCard, openPassword };
}

// 登入（Firebase Authentication）：Google 帳號，或 Email＋密碼。Google 第一次登入即自動註冊。
import { FIREBASE_CONFIG } from './config.js';
import { storage } from './safe-storage.js';

const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
let fb = null;
const GUEST_KEY = 'arpark_guest';
const SCHOOL_KEY = 'arpark_school';   // 學校帳號（學生、學校管理者）的登入狀態

// ---- 學校帳號登入狀態 ----
export function schoolSession() {
  try {
    const s = JSON.parse(storage.getItem(SCHOOL_KEY) || 'null');
    if (!s?.token || !(s.exp > Date.now())) return null;
    return s;
  } catch { return null; }
}
export function schoolUser(s = schoolSession()) {
  if (!s) return null;
  const a = s.account;
  return { uid: a.uid, email: null, name: a.role === 'student' ? a.name : a.schoolName, photo: null, guest: false, school: a };
}
export function setSchoolSession(token, account) {
  let exp = Date.now() + 29 * 864e5;
  try { exp = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp || exp; } catch {}
  storage.setItem(SCHOOL_KEY, JSON.stringify({ token, account, exp }));
}
export function updateSchoolAccount(patch) {
  const s = schoolSession(); if (!s) return;
  setSchoolSession(s.token, { ...s.account, ...patch });
}
export function clearSchoolSession() { storage.removeItem(SCHOOL_KEY); }

export const firebaseReady = () => !!(FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.projectId);

export function currentGuest() {
  try { return JSON.parse(storage.getItem(GUEST_KEY) || 'null'); } catch { return null; }
}

// LINE、Facebook、Instagram 等 App 內建的瀏覽器：Google 不允許在裡面登入
export function inAppBrowser() {
  const ua = navigator.userAgent || '';
  if (/\bLine\//i.test(ua)) return 'LINE';
  if (/FBAN|FBAV|FB_IAB/i.test(ua)) return 'Facebook';
  if (/Instagram/i.test(ua)) return 'Instagram';
  if (/MicroMessenger/i.test(ua)) return '微信';
  if (/; wv\)/.test(ua)) return 'App';
  return null;
}
let redirectError = null;
export const takeRedirectError = () => { const e = redirectError; redirectError = null; return e; };

export async function initAuth(onChange) {
  if (!firebaseReady()) { onChange(schoolUser() || currentGuest()); return; }
  const appMod = await import(SDK + 'firebase-app.js');
  const authMod = await import(SDK + 'firebase-auth.js');
  const app = appMod.initializeApp(FIREBASE_CONFIG);
  const auth = authMod.getAuth(app);
  auth.languageCode = 'zh-TW';
  fb = { auth, m: authMod };
  try { await authMod.getRedirectResult(auth); } catch (e) { console.warn('redirect result', e); redirectError = e; }
  authMod.onAuthStateChanged(auth, (u) => {
    if (schoolSession()) onChange(schoolUser());   // 用學校帳號登入中
    else if (u) onChange({ uid: u.uid, email: u.email, name: u.displayName, photo: u.photoURL, guest: false });
    else onChange(currentGuest());
  });
}

export async function signInWithGoogle() {
  if (!fb) throw new Error('尚未設定 Firebase');
  const { m, auth } = fb;
  const provider = new m.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  // 只用彈出視窗登入：整頁跳轉在 iPhone Safari 等瀏覽器會出現「missing initial state」
  await m.signInWithPopup(auth, provider);
}

// ---- Email＋密碼 ----
const AUTH_MSG = {
  'auth/invalid-email': 'Email 格式不正確',
  'auth/missing-email': '請輸入 Email',
  'auth/missing-password': '請輸入密碼',
  'auth/weak-password': '密碼至少要 6 個字',
  'auth/email-already-in-use': '這個 Email 已經註冊過了，請直接登入（忘記密碼可以按「忘記密碼」）',
  'auth/invalid-credential': 'Email 或密碼不正確',
  'auth/wrong-password': 'Email 或密碼不正確',
  'auth/user-not-found': '找不到這個帳號，請先註冊',
  'auth/user-disabled': '這個帳號已被停用',
  'auth/too-many-requests': '嘗試太多次了，請過幾分鐘再試',
  'auth/network-request-failed': '網路連線失敗，請檢查網路後再試',
  'auth/operation-not-allowed': '網站還沒開啟 Email 登入（管理者要到 Firebase 啟用 Email/Password）',
  'auth/popup-closed-by-user': '登入視窗被關掉了，請再試一次',
  'auth/unauthorized-domain': '這個網址還沒加到 Firebase 的授權網域',
  'auth/popup-blocked': '登入視窗被瀏覽器擋住了，請再按一次 Google 登入（或在瀏覽器設定允許彈出式視窗）',
  'auth/cancelled-popup-request': '登入視窗被關掉了，請再試一次',
  'auth/operation-not-supported-in-this-environment': '這個瀏覽器不能用 Google 登入，請改用 Safari 或 Chrome 開啟網站',
  'auth/web-storage-unsupported': '這個瀏覽器不能用 Google 登入，請改用 Safari 或 Chrome 開啟網站',
  'auth/missing-initial-state': 'Google 登入沒有完成，請用 Safari 或 Chrome 開啟網站再試一次',
  'auth/missing-or-invalid-nonce': 'Google 登入沒有完成，請再試一次',
};
export const authErrorText = (e) => AUTH_MSG[e?.code] || (e?.message || String(e));

export async function signInWithEmail(email, password) {
  if (!fb) throw new Error('尚未設定 Firebase');
  await fb.m.signInWithEmailAndPassword(fb.auth, email.trim(), password);
}

export async function signUpWithEmail(email, password) {
  if (!fb) throw new Error('尚未設定 Firebase');
  const cred = await fb.m.createUserWithEmailAndPassword(fb.auth, email.trim(), password);
  try { await fb.m.sendEmailVerification(cred.user); } catch (e) { console.warn('驗證信寄送失敗', e); }
}

export async function resetPassword(email) {
  if (!fb) throw new Error('尚未設定 Firebase');
  await fb.m.sendPasswordResetEmail(fb.auth, email.trim());
}

export function signInGuest() {
  const g = { uid: 'guest-' + Math.random().toString(36).slice(2, 10), guest: true, name: '訪客' };
  storage.setItem(GUEST_KEY, JSON.stringify(g));
  return g;
}

export function clearGuest() { storage.removeItem(GUEST_KEY); }

export async function getIdToken() {
  const s = schoolSession();
  if (s) return s.token;
  return fb?.auth.currentUser ? fb.auth.currentUser.getIdToken() : null;
}

export async function signOut() {
  storage.removeItem(GUEST_KEY);
  clearSchoolSession();
  if (fb?.auth.currentUser) await fb.m.signOut(fb.auth);
}

// 用學校帳號登入前，先登出 Google／Email 帳號
export async function signOutFirebase() {
  if (fb?.auth.currentUser) await fb.m.signOut(fb.auth);
}

// 學生綁定 Gmail：用另一個獨立的登入視窗確認 Google 帳號是本人，拿到驗證用的 Token 後馬上登出，
// 不會影響目前登入中的學生帳號。method = 'google' 或 { email, password }
let bindApp = null;
export async function getBindToken(method) {
  if (!fb) throw new Error('網站還沒設定 Google 登入');
  const appMod = await import(SDK + 'firebase-app.js');
  if (!bindApp) bindApp = appMod.initializeApp(FIREBASE_CONFIG, 'bind');
  const m = fb.m, auth = m.getAuth(bindApp);
  auth.languageCode = 'zh-TW';
  let cred;
  if (method === 'google') {
    const provider = new m.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    cred = await m.signInWithPopup(auth, provider);
  } else {
    cred = await m.signInWithEmailAndPassword(auth, method.email.trim(), method.password);
  }
  const token = await cred.user.getIdToken();
  await m.signOut(auth);
  return token;
}

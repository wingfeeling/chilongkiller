// ============================================================
//  AR 遊樂運動場 — 設定檔（部署前請填寫 Firebase 與 API 設定）
// ============================================================

// 1) Firebase 專案設定：Firebase Console → 專案設定 → 一般 → 你的應用程式 → SDK 設定
//    留空時網站會以「訪客模式」運作（資料只存在本機瀏覽器）。
//    authDomain 用 Firebase 預設網址。Google 登入只用彈出視窗，不用整頁跳轉，
//    iPhone Safari 才不會出現「missing initial state」。
//    （進階：如果在 Google Cloud 的 OAuth 用戶端加了 https://網站網域/__/auth/handler，
//     可以把這裡改成 location.host，登入頁會走網站自己的網址。）
export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyDdMavlKcu3GuxrCp2nVi6ZWwuLIfue44g',
  authDomain: 'ar-park-42dc3.firebaseapp.com',
  projectId: 'ar-park-42dc3',
  appId: '1:600594692449:web:f41ec1d6b2e76e7fba2d20',
};

// 2) 資料庫 API 網址。網站和 API 在同一個 Cloudflare Worker，所以直接用網站自己的網址。
//    在自己電腦測試（localhost）時留空，資料會存在瀏覽器 localStorage。
const LOCAL = ['localhost', '127.0.0.1', ''].includes(location.hostname);
export const API_BASE = LOCAL ? '' : location.origin;

// 3) 遊戲參數（之後想調難度就改這裡）
export const GAME = {
  maxHearts: 5,            // 起始愛心數
  trapOpacity: 0.8,        // 機關物件不透明度：透明度 20% = 不透明度 0.8（若要 20% 不透明，改成 0.2）
  invulnSeconds: 1.5,      // 被打中後的無敵時間（秒），避免同一個機關連續扣血
  lavaBurnSeconds: 2.5,    // 站在岩漿裡超過幾秒扣 1 顆心
  edgeTolerance: 0.2,      // 步道邊緣容錯（公尺），追蹤誤差不會誤判踩岩漿
  assumedPhoneHeight: 1.4, // 沒偵測到地面時，假設手機離地多高（公尺）來估計地面
  placeAhead: 1.5,         // 沒偵測到地面時，運動場入口放在玩家前方幾公尺
  trapCountdown: 3,        // 大石球、刺刺滾輪出發前在場外倒數幾秒
  resumeTolerance: 0.15,   // 暫停後要站回原位的容許誤差（公尺）
  resumeCountdown: 3,      // 站回原位按「繼續」後倒數幾秒才恢復
  autoPauseLostSeconds: 0.8, // AR 追蹤中斷超過幾秒自動暫停
  // ---- 立體關卡 ----
  storeyHeight: 6,         // 一層樓幾公尺（= 6 格；改這個要一起改 js/level/spec.js 的 STOREY）
  gravity: 9.81 / 3,       // 虛擬重力：1/3 g，像在月球上（彈跳蘑菇、往下掉都用這個）
  mushroomBounce: 6.5,     // 彈跳蘑菇彈起高度（公尺）：比一層樓（6）高一點，飛到最高點時有時間移到旁邊的地板上方
  ledgeReach: 1.2,         // 彈起時伸手可以攀上的高度（公尺）；頭頂（腳 + 1.2）碰到上面的物件會被擋住
  stairsSeconds: 1.2,      // 上樓、下樓的動畫秒數
  climbSeconds: 0.45,      // 藤蔓每爬 1 格的動畫秒數
  offPathDeathDist: 2,     // 正式闖關時，離開地板（走到關卡外或踩進岩漿）後移動幾格就直接失敗
  // 跳躍判斷參數（一般不用改；偵測太嚴可以把 minPeak、minUpV 調小）
  jump: { minPeak: 0.06, minUpV: 0.55, minDownV: 0.35, ratioMin: 0.4, ratioMax: 3.0 },
};

// 4) 訪客預設資料：訪客不用填任何資料就能直接玩，卡路里用這組數值估算
export const GUEST_PROFILE = { nickname: '訪客玩家', gender: 'other', heightCm: 165, weightKg: 60 };

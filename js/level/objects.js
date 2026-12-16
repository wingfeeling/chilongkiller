// ============================================================
//  物件登錄表：所有能放進關卡的物件都在這裡登記
// ============================================================
//  每個物件的標準欄位：
//    name     名稱              icon   圖示（設計區的按鈕）
//    slot     'surface' 地面類（一格只能一個，可以踩）／ 'volume' 空間類（藤蔓這種佔空間、不能踩）
//    surface  'solid' 可以站 ／ 'lava' 會燙傷 ／ 'none' 不能站
//    rotatable 有沒有方向（設計區可以按「旋轉」）
//    unique   整個關卡只能有一個（入口、終點）
//    time     標準時間：走過這一格要多花的秒數（算金銀銅牌用）
//    how      玩家要做什麼動作
//    params   可調參數的預設值
//
//  自訂物件（使用者投稿、由 TAVA 產生的 .arobj.json）只能用「宣告式」的欄位組合，
//  不能夾帶程式碼，所以審核和遊玩都是安全的。格式見 docs/object-guide.md。

export const BUILTIN = {
  floor:      { name: '地板',         icon: '🟪', slot: 'surface', surface: 'solid', cat: '地形', time: 0,   how: '可以走的步道' },
  lava:       { name: '岩漿',         icon: '🌋', slot: 'surface', surface: 'lava',  cat: '地形', time: 0,   how: '踩到會燙傷；在岩漿或關卡外移動 2 格直接失敗' },
  start:      { name: '入口',         icon: '🟢', slot: 'surface', surface: 'solid', cat: '地形', unique: true, rotatable: true, time: 0, how: '走進入口開始計時' },
  goal:       { name: '終點',         icon: '🏁', slot: 'surface', surface: 'solid', cat: '地形', unique: true, time: 0, how: '走到終點就過關' },
  jump:       { name: '岩漿縫',       icon: '⬆️', slot: 'surface', surface: 'solid', cat: '機關', rotatable: true, time: 1.2, how: '跳過去，沒跳會燙傷' },
  ball:       { name: '大石球軌道',   icon: '🪨', slot: 'surface', surface: 'solid', cat: '機關', rotatable: true, time: 0.9, how: '並排兩條以上就會隨機挑一條滾，閃到另一條',
                params: { speed: 1.6, every: 4.5 } },
  roller:     { name: '刺刺滾輪軌道', icon: '⚙️', slot: 'surface', surface: 'solid', cat: '機關', rotatable: true, time: 0.7, how: '滾輪從上半身高度滾來，要蹲下',
                params: { speed: 1.0, every: 5.5 } },
  fire:       { name: '火球區',       icon: '☄️', slot: 'surface', surface: 'solid', cat: '機關', time: 0.7, how: '地上紅圈 1.6 秒後火球落下，要跑開',
                params: { every: 1.1 } },
  stairsUp:   { name: '上樓樓梯',     icon: '🔼', slot: 'surface', surface: 'solid', cat: '立體', rotatable: true, time: 2.6, how: '站上去跳一下，上一層樓（6 格）。樓上同一格會自動出現下樓樓梯（同一座樓梯）' },
  stairsDown: { name: '下樓樓梯',     icon: '🔽', slot: 'surface', surface: 'solid', cat: '立體', rotatable: true, time: 2.2, how: '站上去蹲下，下一層樓（6 格）。樓下同一格會自動出現上樓樓梯（同一座樓梯）' },
  vine:       { name: '藤蔓',         icon: '🌿', slot: 'volume',  surface: 'none',  cat: '立體', time: 1.4, how: '把手機舉高再放下往上爬 1 格，蹲下往下爬 1 格；疊 6 格才能爬上一層樓' },
  mushroom:   { name: '彈跳蘑菇(藍)', icon: '🍄', slot: 'surface', surface: 'solid', cat: '立體', time: 4.5, how: '站上去跳一下，彈起約 6.5 公尺（月球重力 1/3 g）。頭頂有物件會被擋住：要先移到上方沒東西的地方，掉下來前再走到地板上方才會站上去' },
};

export const CATEGORY_ORDER = ['地形', '機關', '立體', '自訂'];

// ---------------- 自訂物件（宣告式） ----------------
export const CUSTOM_PREFIX = 'x:';
const SHAPES = ['box', 'pad', 'cylinder', 'sphere', 'cone', 'pillar', 'ring', 'arch'];
const TRIGGER_ON = ['jump', 'crouch', 'reach', 'enter', 'stand'];
const TRIGGER_DO = ['bounce', 'up', 'down', 'climb', 'damage', 'kill', 'heal', 'teleport', 'message'];
const color = (c, d) => (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : d);
const num = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
const str = (v, n, d = '') => (typeof v === 'string' ? v.replace(/[<>]/g, '').slice(0, n) : d);

// 檢查並整理自訂物件檔。格式錯誤時丟出中文錯誤訊息。
export function normalizeCustom(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('檔案內容不是物件格式');
  if (raw.format !== 'ar-park-object') throw new Error('這不是運動場物件檔（format 必須是 "ar-park-object"）');
  const id = str(raw.id, 40).toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(id)) throw new Error('id 只能用小寫英文、數字和 -，長度 2～40');
  const look = raw.look || {};
  const slot = raw.slot === 'volume' ? 'volume' : 'surface';
  const surface = slot === 'volume' ? 'none' : ['solid', 'lava', 'none'].includes(raw.surface) ? raw.surface : 'solid';
  const triggers = (Array.isArray(raw.triggers) ? raw.triggers : []).slice(0, 6).map((t) => {
    if (!TRIGGER_ON.includes(t?.on)) throw new Error(`觸發時機 on 只能是 ${TRIGGER_ON.join('/')}`);
    if (!TRIGGER_DO.includes(t?.do)) throw new Error(`效果 do 只能是 ${TRIGGER_DO.join('/')}`);
    const o = { on: t.on, do: t.do };
    if (t.value != null) o.value = num(t.value, -12, 12, 1);
    if (t.every != null) o.every = num(t.every, 0.3, 30, 2);
    if (Array.isArray(t.to)) o.to = t.to.slice(0, 3).map((v) => Math.round(num(v, -20, 20, 0)));
    if (t.msg) o.msg = str(t.msg, 60);
    return o;
  });
  return {
    format: 'ar-park-object', version: 1, id,
    name: str(raw.name, 16, id) || id,
    icon: str(raw.icon, 4, '✨') || '✨',
    author: str(raw.author, 30),
    desc: str(raw.desc, 160),
    slot, surface,
    rotatable: !!raw.rotatable,
    time: num(raw.time, 0, 20, 1),
    look: {
      shape: SHAPES.includes(look.shape) ? look.shape : 'box',
      color: color(look.color, '#7b8cff'),
      emissive: color(look.emissive, '#000000'),
      opacity: num(look.opacity, 0.15, 1, 0.85),
      size: Array.isArray(look.size) ? look.size.slice(0, 3).map((v) => num(v, 0.05, 1, 0.8)) : null,
      lift: num(look.lift, 0, 0.95, 0),
      spin: num(look.spin, -6, 6, 0),
      bob: num(look.bob, 0, 0.4, 0),
      label: str(look.label, 10),
    },
    triggers,
  };
}

export function customType(pack) { return CUSTOM_PREFIX + pack.id; }

// 取得某種物件的定義（內建或關卡內附的自訂物件）
export function getDef(type, level) {
  if (BUILTIN[type]) return { type, ...BUILTIN[type], builtin: true };
  if (type.startsWith(CUSTOM_PREFIX)) {
    const pack = (level?.customObjects || []).find((p) => CUSTOM_PREFIX + p.id === type);
    if (pack) return { type, ...pack, cat: '自訂', builtin: false };
  }
  return null;
}

export function slotOf(type, level) { return getDef(type, level)?.slot || 'surface'; }

// 動作說明（遊戲中的提示、設計區用）
export function triggerText(t) {
  const on = { jump: '跳一下', crouch: '蹲下', reach: '舉高手機', enter: '走進來', stand: '站著' }[t.on];
  const v = t.value ?? 1;
  const d = {
    bounce: `彈起 ${v} 公尺`, up: `上 ${v} 層樓`, down: `下 ${v} 層樓`, climb: `${v >= 0 ? '往上' : '往下'}爬 ${Math.abs(v)} 格`,
    damage: `扣 ${v} 顆心`, kill: '直接失敗', heal: `補 ${v} 顆心`, teleport: `傳送 (${(t.to || [0, 0, 0]).join(', ')})`, message: `顯示「${t.msg || ''}」`,
  }[t.do];
  return `${on}${t.every ? `（每 ${t.every} 秒）` : ''} → ${d}`;
}

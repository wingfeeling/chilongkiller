// 安全的本機儲存：某些預覽環境（沙盒頁面、無痕模式）禁止使用 localStorage，
// 這時改存在記憶體裡，讓遊戲仍可正常遊玩（重新整理後資料會消失）。
const mem = new Map();
let ls = null;
try { ls = window.localStorage; const t = '__arpark_test__'; ls.setItem(t, '1'); ls.removeItem(t); } catch { ls = null; }
export const persistent = !!ls;
export const storage = {
  getItem: (k) => { try { return ls ? ls.getItem(k) : (mem.has(k) ? mem.get(k) : null); } catch { return mem.has(k) ? mem.get(k) : null; } },
  setItem: (k, v) => { try { if (ls) return ls.setItem(k, String(v)); } catch {} mem.set(k, String(v)); },
  removeItem: (k) => { try { ls?.removeItem(k); } catch {} mem.delete(k); },
};

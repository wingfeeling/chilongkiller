// 內建關卡。關卡格式（ar-park-level v2）見 docs/level-spec.md。
// 舊版的 grid 字串寫法仍然可以用，載入時會自動轉成 v2 物件。
import { normalizeLevel, STOREY } from './level/spec.js';
import { slotOf } from './level/objects.js';
import { estimateTime } from './level/timing.js';

// ---------- 關卡 1：糖果岩漿大冒險（舊版格式，自動轉換） ----------
const candy = {
  id: 'candy-lava-10', name: '糖果岩漿大冒險', difficulty: 3, emoji: '🌋', builtin: true,
  color: 'linear-gradient(135deg,#ff5fa2,#ffb43f)',
  desc: '滾滾大石球、刺刺滾輪、岩漿縫、火球雨！穿過彩色迷宮抵達終點。',
  grid: [
    '####S#####', // r0  入口
    '####.#####', // r1
    '#....#####', // r2  大石球通道（兩條線道）
    '#....#####', // r3
    '#J########', // r4  岩漿縫
    '#........#', // r5  刺刺滾輪通道
    '#.######.#', // r6
    '#.###....#', // r7  火球區
    '#.###....#', // r8
    '#####...G#', // r9  終點
  ],
  traps: [
    { type: 'ball', lanes: [2, 3], cols: [1, 4], dir: 1, speed: 1.6, every: 4.5 },
    { type: 'roller', row: 5, cols: [1, 8], dir: -1, speed: 1.0, every: 5.5 },
    { type: 'fire', every: 1.1, cells: [[5, 7], [6, 7], [7, 7], [8, 7], [5, 8], [6, 8], [7, 8], [8, 8], [5, 9], [6, 9], [7, 9]] },
  ],
};

// ---------- 關卡 2：三層樓藤蔓塔（v2 立體關卡示範） ----------
// 每一層、每個物件都在唯一的路線上，不會一進場走 1F 就到終點：
//   1F 入口 → 上樓樓梯到 2F → 跳過岩漿縫 → 2F 下樓樓梯回 1F（另一個角落）→
//   1F 下樓樓梯到 B1 → 穿過火球區 → 彈跳蘑菇（頭頂 1F 留了一個洞）彈回 1F →
//   爬藤蔓上 2F → 終點
// 上樓樓梯和下樓樓梯是同一座樓梯，載入時會自動在另一層補上另一半（見 level/spec.js 的 pairStairs）。
function tower() {
  const O = [];
  const F2 = STOREY, B1 = -STOREY;
  const used = { [F2]: new Set(), 0: new Set(), [B1]: new Set() };
  const add = (t, x, y, z, r) => { O.push(r ? { t, x, y, z, r } : { t, x, y, z }); if (used[y]) used[y].add(x + ',' + z); };
  const hole = (x, y, z) => used[y].add(x + ',' + z); // 留空（看得到下一層、可以掉下去）
  // ---- 1F ----
  add('start', 1, 0, 0, 1); add('floor', 1, 0, 1); add('floor', 1, 0, 2);
  add('stairsUp', 1, 0, 3, 1);                 // ① 往上 → 2F (1,3)
  add('floor', 3, 0, 5);                       // ③ 從 2F 下來的樓梯在 (3,6)，往前走一格
  add('stairsDown', 3, 0, 4, 1);               // ④ 往下 → B1 (3,4)
  hole(7, 0, 1);                               // ⑥ 蘑菇正上方的洞
  add('floor', 7, 0, 2); add('floor', 7, 0, 3); // 從洞旁邊攀上來
  for (let y = 0; y < 6; y++) add('vine', 7, y, 4); // ⑦ 藤蔓爬 6 格上 2F
  add('floor', 7, 0, 4);
  // ---- 2F（沒放地板的地方是空的，走出去會掉下一層樓、扣 1 顆心）----
  add('floor', 1, F2, 4); add('jump', 1, F2, 5, 1); add('floor', 1, F2, 6);
  add('floor', 2, F2, 6); add('stairsDown', 3, F2, 6, 2);  // ② 往下 → 1F (3,6)
  add('floor', 7, F2, 5); add('floor', 7, F2, 6); add('goal', 6, F2, 6); // ⑧ 終點
  add('floor', 7, F2, 4);                      // 藤蔓頂端
  // ---- B1 ----
  add('floor', 3, B1, 3); add('fire', 3, B1, 2); add('fire', 4, B1, 2); add('fire', 5, B1, 2); // ⑤ 火球區
  add('floor', 6, B1, 2); add('floor', 6, B1, 1); add('mushroom', 7, B1, 1); // ⑥ 彈跳蘑菇
  // 樓梯的另一半會自動補上，先把位置佔住，不要被岩漿蓋掉
  used[F2].add('1,3'); used[0].add('3,6'); used[B1].add('3,4');
  // 1F、B1 其餘都是岩漿（2F 是空中，不鋪）
  for (let z = 0; z < 8; z++) for (let x = 0; x < 8; x++) {
    if (!used[0].has(x + ',' + z)) add('lava', x, 0, z);
    if (!used[B1].has(x + ',' + z)) add('lava', x, B1, z);
  }
  return {
    id: 'vine-tower-8', name: '三層樓藤蔓塔', difficulty: 4, emoji: '🌿', builtin: true,
    color: 'linear-gradient(135deg,#2ec46b,#3ea6ff)',
    desc: '立體關卡！上樓跳岩漿縫、下樓再下到地下室、閃火球雨、踩蘑菇從洞口彈回 1F、爬藤蔓上 2F 才到得了終點。',
    size: { w: 8, d: 8 }, objects: O,
  };
}

function prepare(raw) {
  const L = normalizeLevel(raw, slotOf);
  L.builtin = !!raw.builtin;
  L.standard = estimateTime(L);
  return L;
}

export const BUILTIN_LEVELS = [candy, tower()].map(prepare);
export { prepare as prepareLevel };

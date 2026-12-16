// 運動場清單。之後要做不同大小的運動場，只要在這裡新增一筆設定。
// grid：第一列（row 0）是離玩家最近、入口所在的那一排，往後一列代表往前 1 格。
//   S = 入口   G = 終點   . = 步道   # = 岩漿   J = 要跳過的岩漿縫（屬於步道）
// traps：機關設定，座標用 [欄 col, 列 row]。

export const COURSES = [
  {
    id: 'candy-lava-10',
    name: '糖果岩漿大冒險',
    size: '10 × 10 公尺',
    cell: 1,
    difficulty: 3,
    emoji: '🌋',
    color: 'linear-gradient(135deg,#ff5fa2,#ffb43f)',
    desc: '滾滾大石球、刺刺滾輪、岩漿縫、火球雨！穿過彩色迷宮抵達終點。',
    available: true,
    grid: [
      '####S#####', // r0  入口
      '####.#####', // r1
      '#....#####', // r2  大石球通道（兩條線道）
      '#....#####', // r3
      '#J########', // r4  岩漿縫：要跳過去
      '#........#', // r5  刺刺滾輪通道
      '#.######.#', // r6
      '#.###....#', // r7  火球區
      '#.###....#', // r8
      '#####...G#', // r9  終點
    ],
    traps: [
      { type: 'ball', lanes: [2, 3], cols: [1, 4], dir: 1, speed: 1.6, every: 4.5 },
      { type: 'jump', cell: [1, 4] },
      { type: 'roller', row: 5, cols: [1, 8], dir: -1, speed: 1.0, every: 5.5 },
      {
        type: 'fire', every: 1.1,
        cells: [[5, 7], [6, 7], [7, 7], [8, 7], [5, 8], [6, 8], [7, 8], [8, 8], [5, 9], [6, 9], [7, 9]],
      },
    ],
  },
  {
    id: 'mini-6', name: '迷你練習場', size: '6 × 6 公尺', emoji: '🎠', difficulty: 1,
    color: 'linear-gradient(135deg,#3ee0cf,#7b8cff)', desc: '給小空間的新手練習場。', available: false,
  },
  {
    id: 'mega-15', name: '超級火山城堡', size: '15 × 15 公尺', emoji: '🏰', difficulty: 5,
    color: 'linear-gradient(135deg,#9b5cff,#ff4f6d)', desc: '更長的迷宮與更多機關。', available: false,
  },
];

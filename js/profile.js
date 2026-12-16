// BMI、統計、運動建議
export function bmi(heightCm, weightKg) {
  const h = heightCm / 100;
  if (!(h > 0) || !(weightKg > 0)) return null;
  return weightKg / (h * h);
}

// 依衛福部國民健康署成人 BMI 標準
export function bmiCategory(v) {
  if (v == null) return null;
  if (v < 18.5) return { key: 'under', label: '體重過輕', color: '#3ea6ff' };
  if (v < 24) return { key: 'normal', label: '健康體位', color: '#2ec46b' };
  if (v < 27) return { key: 'over', label: '過重', color: '#ff9f1c' };
  return { key: 'obese', label: '肥胖', color: '#ff4f6d' };
}

const ADVICE = {
  under: [
    '以輕鬆、短時間的闖關為主，一次 10–15 分鐘就很好。',
    '運動前後記得補充水分與適量點心，避免空腹運動。',
    '若體重持續下降或常感到疲倦、頭暈，建議諮詢醫師或營養師。',
  ],
  normal: [
    '一般建議每週累積約 150 分鐘中等強度的身體活動，可以把闖關當成其中一部分。',
    '跳躍與蹲下動作量力而為，關節不適時就改成快走通過。',
    '維持規律作息與均衡飲食，比單次運動量更重要。',
  ],
  over: [
    '建議從低強度開始，一次 10–15 分鐘，再慢慢增加次數。',
    '跳躍動作可以先少做；膝蓋或腳踝不舒服時，請改用走的。',
    '搭配日常多走路、少久坐，循序漸進即可。',
  ],
  obese: [
    '開始新的運動計畫前，建議先諮詢醫師，確認適合的運動強度。',
    '先以走路、慢慢蹲下等低衝擊動作為主，避免連續跳躍。',
    '每次運動時間短一點、休息多一點，以安全與持續為優先。',
  ],
};
const COMMON = ['運動前先暖身、選擇平坦淨空的場地，並穿著防滑的鞋子。', '若出現胸悶、呼吸困難、頭暈或疼痛，請立刻停止並就醫。'];

export function adviceFor(cat) {
  if (!cat) return ['填寫身高與體重後，這裡會顯示簡單的運動建議。'];
  return [...ADVICE[cat.key], ...COMMON];
}

function weekStart(d) {
  const x = new Date(d); x.setHours(0, 0, 0, 0);
  const day = (x.getDay() + 6) % 7; // 週一為一週的開始
  x.setDate(x.getDate() - day);
  return x.getTime();
}

export function computeStats(runs) {
  const now = Date.now();
  // 設計模式的運動量算進卡路里和運動天數，但不算闖關成功／失敗
  const plays = runs.filter((r) => r.mode !== 'design');
  const success = plays.filter((r) => r.success).length;
  const fail = plays.length - success;
  const thisWeek = weekStart(now);
  const WEEK = 7 * 864e5;
  const weeks = [];
  for (let i = 7; i >= 0; i--) {
    const ws = thisWeek - i * WEEK;
    const inWeek = runs.filter((r) => r.createdAt >= ws && r.createdAt < ws + WEEK);
    weeks.push({
      start: ws,
      kcal: inWeek.reduce((a, r) => a + (r.calories || 0), 0),
      count: inWeek.length,
    });
  }
  const last4 = runs.filter((r) => r.createdAt >= thisWeek - 3 * WEEK);
  const days = new Set(runs.filter((r) => r.createdAt >= now - 30 * 864e5).map((r) => new Date(r.createdAt).toDateString()));
  const bestTime = runs.filter((r) => r.success).reduce((m, r) => Math.min(m, r.durationS), Infinity);
  return {
    total: plays.length, success, fail,
    rate: plays.length ? success / plays.length : 0,
    perWeek: last4.filter((r) => r.mode !== 'design').length / 4,
    activeDays30: days.size,
    thisWeekKcal: weeks[weeks.length - 1].kcal,
    weeks,
    bestTime: isFinite(bestTime) ? bestTime : null,
    last: runs.length ? Math.max(...runs.map((r) => r.createdAt)) : null,
  };
}

export function fmtTime(s) {
  const m = Math.floor(s / 60), sec = Math.floor(s % 60), cs = Math.floor((s * 10) % 10);
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${cs}`;
}

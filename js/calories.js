// 卡路里估算公式（kcal）
//
//  總消耗 = 基礎代謝 + 走路 + 跳躍 + 蹲下 + 爬升
//  基礎代謝 = 1.0 MET × 體重(kg) × 時間(小時)               （1 MET ≈ 1 kcal/kg/h）
//  走路     = 0.5 × 體重(kg) × 距離(km)                      （步行淨耗能約 0.5 kcal/kg/km）
//  跳躍     = 次數 × 體重 × g × (平均跳高 + 0.15m) ÷ 0.25 ÷ 4184
//             （0.15m 為起跳蹬地時重心上升；人體肌肉效率約 25%；1 kcal = 4184 J）
//  蹲下     = 次數 × 0.0045 × 體重(kg)                      （70kg 每次深蹲約 0.32 kcal）
//  爬升     = 體重 × g × 爬升高度(m) ÷ 0.20 ÷ 4184           （爬升效率約 20%）
//
//  這是依活動量的粗略估計，僅供參考，實際消耗會因個人體能、動作幅度而不同。
export function estimateCalories({ weightKg, durationS, distanceM, jumps, avgJumpH, crouches, climbM }) {
  const W = weightKg > 0 ? weightKg : 60;
  const g = 9.81;
  const parts = {
    base: 1.0 * W * (durationS / 3600),
    walk: 0.5 * W * (distanceM / 1000),
    jump: (jumps * W * g * ((avgJumpH || 0.15) + 0.15)) / 0.25 / 4184,
    squat: crouches * 0.0045 * W,
    climb: (W * g * climbM) / 0.2 / 4184,
  };
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  return { total, parts, usedDefaultWeight: !(weightKg > 0) };
}

// 過關慶祝動畫：彩色紙片＋星星爆發
const COLORS = ['#ff5fa2', '#ffd23f', '#3ee0cf', '#7b8cff', '#ff8c42', '#9bf06b', '#c77dff', '#ffffff'];

function star(g, r) {
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = (i * Math.PI) / 5 - Math.PI / 2, rr = i % 2 ? r * 0.45 : r;
    g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  g.closePath(); g.fill();
}

export function celebrate(canvas, durationMs = 6000) {
  const dpr = Math.min(window.devicePixelRatio, 2);
  const W = canvas.clientWidth, H = canvas.clientHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const parts = [];
  const rnd = (a, b) => a + Math.random() * (b - a);
  const confetti = (n) => {
    for (let i = 0; i < n; i++) parts.push({
      k: 'c', x: rnd(0, W), y: rnd(-H * 0.6, -10), vx: rnd(-40, 40), vy: rnd(80, 220),
      w: rnd(6, 12), h: rnd(10, 18), rot: rnd(0, 6.28), vr: rnd(-6, 6), sway: rnd(0, 6.28),
      c: COLORS[i % COLORS.length], life: 99,
    });
  };
  const burst = (x, y, n) => {
    for (let i = 0; i < n; i++) {
      const a = rnd(0, Math.PI * 2), s = rnd(150, 520);
      parts.push({ k: 's', x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 120, r: rnd(6, 15), rot: rnd(0, 6), vr: rnd(-4, 4), c: COLORS[i % 7], life: rnd(1.2, 2.2), age: 0 });
    }
  };
  confetti(160);
  burst(W / 2, H * 0.42, 70);
  const schedule = [[600, () => burst(W * 0.25, H * 0.3, 45)], [1100, () => burst(W * 0.75, H * 0.35, 45)], [1600, () => confetti(100)], [2200, () => burst(W / 2, H * 0.25, 60)], [3200, () => confetti(80)]];
  const t0 = performance.now();
  let last = t0, raf = 0, stopped = false;
  const tick = (now) => {
    if (stopped) return;
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    const el = now - t0;
    while (schedule.length && el >= schedule[0][0]) schedule.shift()[1]();
    g.clearRect(0, 0, W, H);
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.rot += p.vr * dt;
      if (p.k === 'c') {
        p.sway += dt * 3; p.x += (p.vx + Math.sin(p.sway) * 40) * dt; p.y += p.vy * dt;
        if (p.y > H + 30) { parts.splice(i, 1); continue; }
        g.save(); g.translate(p.x, p.y); g.rotate(p.rot); g.scale(1, Math.abs(Math.cos(p.sway)) + 0.2);
        g.fillStyle = p.c; g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); g.restore();
      } else {
        p.age += dt; p.vy += 420 * dt; p.vx *= 0.985; p.x += p.vx * dt; p.y += p.vy * dt;
        if (p.age > p.life) { parts.splice(i, 1); continue; }
        g.save(); g.globalAlpha = 1 - p.age / p.life; g.translate(p.x, p.y); g.rotate(p.rot);
        g.fillStyle = p.c; g.shadowColor = p.c; g.shadowBlur = 12; star(g, p.r); g.restore();
      }
    }
    if (el < durationMs || parts.length) raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => { stopped = true; cancelAnimationFrame(raf); g.clearRect(0, 0, W, H); };
}

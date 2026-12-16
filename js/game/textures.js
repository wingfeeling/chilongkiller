import * as THREE from 'three';

export const PALETTE = ['#ff5fa2', '#ffd23f', '#3ee0cf', '#7b8cff', '#ff8c42', '#9bf06b', '#c77dff'];

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

export function stripeTexture(colors = ['#ffffff', '#ff4f8b'], n = 8) {
  const t = canvasTex(64, 256, (g, w, h) => {
    const s = h / n;
    for (let i = 0; i < n; i++) { g.fillStyle = colors[i % colors.length]; g.fillRect(0, i * s, w, s); }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

export function marbleTexture() {
  return canvasTex(512, 256, (g, w, h) => {
    const cols = ['#8d6e63', '#a1887f', '#6d4c41', '#bcaaa4'];
    for (let i = 0; i < 12; i++) { g.fillStyle = cols[i % cols.length]; g.fillRect((i * w) / 12, 0, w / 12 + 1, h); }
    for (let i = 0; i < 60; i++) {
      g.fillStyle = PALETTE[i % PALETTE.length];
      g.beginPath(); g.arc(Math.random() * w, Math.random() * h, 4 + Math.random() * 10, 0, Math.PI * 2); g.fill();
    }
  });
}

export function arrowTexture(color = '#ffe14d') {
  const t = canvasTex(256, 128, (g, w, h) => {
    g.strokeStyle = color; g.lineWidth = 22; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); g.moveTo(70, 22); g.lineTo(170, 64); g.lineTo(70, 106); g.stroke();
  });
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

export function alertTexture() {
  return canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#ff1f3d'; g.beginPath(); g.arc(128, 128, 110, 0, Math.PI * 2); g.fill();
    g.lineWidth = 12; g.strokeStyle = '#fff'; g.stroke();
    g.fillStyle = '#fff'; g.font = 'bold 190px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('!', 128, 138);
  });
}

export function checkerTexture(a = '#ffffff', b = '#222222', n = 8) {
  const t = canvasTex(256, 256, (g, w, h) => {
    const s = w / n;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { g.fillStyle = (i + j) % 2 ? a : b; g.fillRect(i * s, j * s, s, s); }
  });
  return t;
}

export function labelSprite(text, { bg = '#ff4fa3', fg = '#ffffff', width = 1.2, sub = '' } = {}) {
  const W = 512, H = sub ? 200 : 150;
  const tex = canvasTex(W, H, (g) => {
    roundRect(g, 8, 8, W - 16, H - 16, 40);
    g.fillStyle = bg; g.fill();
    g.lineWidth = 10; g.strokeStyle = '#ffffff'; g.stroke();
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '900 72px "Fredoka","Noto Sans TC",sans-serif';
    g.fillText(text, W / 2, sub ? 78 : H / 2 + 4);
    if (sub) { g.font = '700 44px "Fredoka","Noto Sans TC",sans-serif'; g.fillText(sub, W / 2, 148); }
  });
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  sp.scale.set(width, (width * H) / W, 1);
  return sp;
}

export function glowTexture(inner = 'rgba(255,240,150,1)', outer = 'rgba(255,80,0,0)') {
  return canvasTex(128, 128, (g) => {
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, inner); gr.addColorStop(0.35, 'rgba(255,150,20,0.8)'); gr.addColorStop(1, outer);
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  });
}

// 機關倒數用的數字牌（3、2、1）
const _cd = {};
export function countdownTexture(n) {
  if (_cd[n]) return _cd[n];
  const colors = { 3: '#3ee0cf', 2: '#ffd23f', 1: '#ff4f6d' };
  _cd[n] = canvasTex(256, 256, (g) => {
    g.fillStyle = colors[n] || '#7b8cff'; g.beginPath(); g.arc(128, 128, 112, 0, Math.PI * 2); g.fill();
    g.lineWidth = 14; g.strokeStyle = '#fff'; g.stroke();
    g.fillStyle = '#fff'; g.font = '900 170px "Fredoka",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineWidth = 10; g.strokeStyle = 'rgba(43,23,72,.55)'; g.strokeText(String(n), 128, 140); g.fillText(String(n), 128, 140);
  });
  return _cd[n];
}

// 立體關卡 3D 模型：每一層樓一個群組。目前所在的樓層正常顯示，每差一層透明度多 20%（差 5 層以上看不到）。
// 每個物件都先畫一次「深度」，被前面物件擋住的東西就看不到（不會透出來）。
import * as THREE from 'three';
import { PALETTE, stripeTexture, checkerTexture, labelSprite } from './textures.js';
import { storeyOf, STOREY } from '../level/spec.js';

const lavaVert = /* glsl */`
  varying vec3 vPos;
  void main(){ vec4 wp = modelMatrix * vec4(position,1.0); vPos = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`;
const lavaFrag = /* glsl */`
  uniform float uTime; uniform float uGray; uniform float uAlpha; varying vec3 vPos;
  float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
  float noise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
    return mix(mix(hash(i),hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x), f.y); }
  void main(){
    vec2 p = vPos.xz * 2.2;
    float n = noise(p + vec2(uTime*0.3, uTime*0.2))*0.6 + noise(p*2.3 - uTime*0.4)*0.4;
    vec3 col = mix(vec3(0.78,0.05,0.03), vec3(1.0,0.42,0.0), smoothstep(0.3,0.7,n));
    col = mix(col, vec3(1.0,0.92,0.35), smoothstep(0.78,0.95,n));
    float l = dot(col, vec3(0.3,0.59,0.11));
    col = mix(col, vec3(l), uGray);
    gl_FragColor = vec4(col, 0.8 * uAlpha);
  }`;

function arch(width, height, colors, label, mat) {
  const g = new THREE.Group();
  const tex = stripeTexture(colors, 10);
  tex.repeat.set(1, height * 2);
  const postMat = mat(new THREE.MeshStandardMaterial({ map: tex, transparent: true, opacity: 0.85, roughness: 0.4 }));
  const postGeo = new THREE.CylinderGeometry(0.05, 0.05, height, 12);
  for (const sx of [-1, 1]) {
    const p = new THREE.Mesh(postGeo, postMat); p.position.set((sx * width) / 2, height / 2, 0); g.add(p);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 12), mat(new THREE.MeshStandardMaterial({ color: colors[1], emissive: colors[1], emissiveIntensity: 0.3, transparent: true })));
    ball.position.set((sx * width) / 2, height, 0); g.add(ball);
  }
  const top = new THREE.Mesh(new THREE.TorusGeometry(width / 2, 0.05, 10, 32, Math.PI), mat(new THREE.MeshStandardMaterial({ color: colors[1], transparent: true, opacity: 0.85 })));
  top.position.y = height; g.add(top);
  const sp = labelSprite(label.text, { bg: label.bg, width: 1.1 }); mat(sp.material);
  sp.position.y = height + width / 2 + 0.25; g.add(sp);
  return g;
}

// 方向 r → 朝向角度（讓樓梯、箭頭轉向）。r=1（往前）= -z 方向
const yawOf = (r = 0) => [-Math.PI / 2, 0, Math.PI / 2, Math.PI][r] ?? 0;

export function buildCourseScene(world, opts = {}) {
  const root = new THREE.Group();
  const cs = world.cs;
  const animated = [];
  const storeys = new Map(); // 樓層 → { group, mats: [] }
  const level = world.level;

  const storeyGroup = (s) => {
    if (!storeys.has(s)) { const g = new THREE.Group(); g.name = 'storey' + s; root.add(g); storeys.set(s, { group: g, mats: [] }); }
    return storeys.get(s);
  };
  // 每層樓用自己的材質，才能分別調透明度
  const matCache = new Map();
  const matFor = (s) => (m) => {
    const st = storeyGroup(s);
    m.transparent = true;
    if (!m.isSpriteMaterial) m.depthWrite = false; // 深度已經由「深度預畫」寫好了
    m.userData.baseOpacity = m.uniforms?.uAlpha ? 1 : m.opacity;
    st.mats.push(m);
    return m;
  };
  const cached = (s, key, make) => {
    const k = s + '|' + key;
    if (!matCache.has(k)) matCache.set(k, matFor(s)(make()));
    return matCache.get(k);
  };

  const tileGeo = new THREE.BoxGeometry(cs * 0.92, 0.03, cs * 0.92);
  const lavaGeo = new THREE.PlaneGeometry(cs, cs).rotateX(-Math.PI / 2);
  const lavaMats = [];
  const lavaMat = (s) => cached(s, 'lava', () => {
    const m = new THREE.ShaderMaterial({ uniforms: { uTime: { value: 0 }, uGray: { value: 0 }, uAlpha: { value: 1 } }, vertexShader: lavaVert, fragmentShader: lavaFrag, transparent: true, depthWrite: false });
    lavaMats.push(m); return m;
  });
  const tileMat = (s, i) => cached(s, 'tile' + i, () => new THREE.MeshStandardMaterial({ color: PALETTE[i % PALETTE.length], transparent: true, opacity: 0.62, roughness: 0.45 }));
  const tintMat = (s, color, op = 0.7) => cached(s, 'tint' + color + op, () => new THREE.MeshStandardMaterial({ color, transparent: true, opacity: op, roughness: 0.45 }));

  const place = (s, obj, x, y, z) => { obj.position.set(x, y, z); storeyGroup(s).group.add(obj); return obj; };

  for (const o of level.objects) {
    const d = world.def(o.t);
    if (!d) continue;
    const s = storeyOf(o.y);
    const { x, z } = world.toLocal(o.x, o.z);
    const y = o.y;
    const M = matFor(s);
    const tile = (mat) => place(s, new THREE.Mesh(tileGeo, mat), x, y + 0.015, z);
    switch (o.t) {
      case 'floor': tile(tileMat(s, o.x * 3 + o.z)); break;
      case 'lava': place(s, new THREE.Mesh(lavaGeo, lavaMat(s)), x, y + 0.004, z); break;
      case 'start': {
        tile(cached(s, 'start', () => new THREE.MeshStandardMaterial({ map: stripeTexture(['#2ee86b', '#ffffff'], 8), transparent: true, opacity: 0.8 })));
        const a = arch(cs * 0.95, 1.95, ['#ffffff', '#ff3d8b'], { text: '入口 START', bg: '#2ec46b' }, M);
        a.rotation.y = yawOf(o.r || 0); place(s, a, x, y, z);
        const off = new THREE.Vector3(0, 0, cs * 0.45).applyAxisAngle(new THREE.Vector3(0, 1, 0), a.rotation.y);
        a.position.add(off);
        break;
      }
      case 'goal': {
        tile(cached(s, 'goal', () => new THREE.MeshStandardMaterial({ map: checkerTexture('#ffffff', '#ffb400', 6), transparent: true, opacity: 0.85 })));
        place(s, arch(cs * 0.95, 1.95, ['#ffd23f', '#7b3cff'], { text: '終點 GOAL', bg: '#ff9f1c' }, M), x, y, z);
        for (let i = 0; i < 6; i++) {
          const b = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), M(new THREE.MeshStandardMaterial({ color: PALETTE[i % PALETTE.length], roughness: 0.25, opacity: 0.9 })));
          b.scale.y = 1.2;
          const side = i < 3 ? -1 : 1, by = y + 2.15 + (i % 3) * 0.2, phase = i * 1.3;
          place(s, b, x + side * (cs * 0.47 + 0.1 + (i % 3) * 0.07), by, z + ((i % 3) - 1) * 0.12);
          animated.push((tt) => { b.position.y = by + Math.sin(tt * 1.6 + phase) * 0.06; });
        }
        break;
      }
      case 'jump': {
        const g = new THREE.Group();
        const halfGeo = new THREE.BoxGeometry(cs * 0.92, 0.03, cs * 0.26);
        for (const sgn of [-1, 1]) { const m = new THREE.Mesh(halfGeo, tileMat(s, 1)); m.position.set(0, 0.015, sgn * cs * 0.36); g.add(m); }
        const strip = new THREE.Mesh(new THREE.PlaneGeometry(cs, 0.44).rotateX(-Math.PI / 2), lavaMat(s)); strip.position.y = 0.006; g.add(strip);
        g.rotation.y = (o.r || 0) % 2 === 0 ? Math.PI / 2 : 0;
        place(s, g, x, y, z);
        const sign = labelSprite('跳！JUMP', { bg: '#ff7a00', width: 0.8 }); M(sign.material);
        place(s, sign, x, y + 0.75, z);
        animated.push((tt) => { sign.position.y = y + 0.75 + Math.sin(tt * 4) * 0.08; });
        break;
      }
      case 'ball': tile(tintMat(s, '#d7b9a8')); break;
      case 'roller': tile(tintMat(s, '#cbb8f2')); break;
      case 'fire': tile(tintMat(s, '#ffb59a')); break;
      case 'stairsUp': case 'stairsDown': {
        // 同一座樓梯：樓下是往上走的階梯，樓上同一格是有欄杆的樓梯口，往下看得到階梯
        const up = o.t === 'stairsUp';
        const wood = tintMat(s, '#e0a96d', 0.95), edge = tintMat(s, '#fff3d6', 0.95);
        const rail = tintMat(s, up ? '#2ec46b' : '#3e7bff', 0.95);
        const g = new THREE.Group();
        const N = 5, W = cs * 0.72, D = cs * 0.9 / N, H = 1.0;
        const post = new THREE.CylinderGeometry(0.025, 0.025, 1, 8);
        const bar = (x1, y1, z1, x2, y2, z2, m) => {
          const a = new THREE.Vector3(x1, y1, z1), b = new THREE.Vector3(x2, y2, z2);
          const len = a.distanceTo(b);
          const c = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, len, 8), m);
          c.position.copy(a).add(b).multiplyScalar(0.5);
          c.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
          g.add(c);
        };
        const stand = (px, y0, y1, pz, m) => { const p = new THREE.Mesh(post, m); p.scale.y = y1 - y0; p.position.set(px, (y0 + y1) / 2, pz); g.add(p); };
        if (up) {
          tile(tintMat(s, '#7ee8a8'));
          // 往前（-z）一階一階升高，兩側有側板和扶手
          for (let i = 0; i < N; i++) {
            const h = (H * (i + 1)) / N, zc = cs * 0.45 - D * (i + 0.5);
            const st = new THREE.Mesh(new THREE.BoxGeometry(W, h, D * 0.98), wood); st.position.set(0, h / 2, zc); g.add(st);
            const nose = new THREE.Mesh(new THREE.BoxGeometry(W + 0.02, 0.025, 0.05), edge); nose.position.set(0, h + 0.012, zc + D / 2 - 0.025); g.add(nose);
          }
          for (const sx of [-1, 1]) {
            stand(sx * (W / 2 + 0.02), 0, 0.85, cs * 0.42, rail);
            stand(sx * (W / 2 + 0.02), H, H + 0.85, -cs * 0.42, rail);
            bar(sx * (W / 2 + 0.02), 0.85, cs * 0.42, sx * (W / 2 + 0.02), H + 0.85, -cs * 0.42, rail);
          }
        } else {
          // 樓梯口：地板挖一個洞，四邊是框，洞裡的階梯往下（入口在前方 -z，往後 +z 越來越低）
          const frame = tintMat(s, '#8ec5ff');
          const t = 0.08, F = cs * 0.92;
          for (const [w, d, fx, fz] of [[F, t, 0, -F / 2 + t / 2], [F, t, 0, F / 2 - t / 2], [t, F, -F / 2 + t / 2, 0], [t, F, F / 2 - t / 2, 0]]) {
            const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.04, d), frame); m.position.set(fx, 0.02, fz); g.add(m);
          }
          const pit = tintMat(s, '#1f2a4a', 0.9);
          const IN = F - 2 * t, PD = 1.1;
          for (const [w, d, fx, fz] of [[IN, 0.02, 0, IN / 2], [IN, 0.02, 0, -IN / 2], [0.02, IN, IN / 2, 0], [0.02, IN, -IN / 2, 0]]) {
            const m = new THREE.Mesh(new THREE.BoxGeometry(w, PD, d), pit); m.position.set(fx, -PD / 2, fz); g.add(m);
          }
          const Dd = IN / N;
          for (let i = 0; i < N; i++) {
            const top = -(H * (i + 1)) / N, zc = -IN / 2 + Dd * (i + 0.5);
            const hh = PD + top;
            const st = new THREE.Mesh(new THREE.BoxGeometry(IN - 0.04, hh, Dd * 0.98), wood); st.position.set(0, top - hh / 2, zc); g.add(st);
            const nose = new THREE.Mesh(new THREE.BoxGeometry(IN - 0.02, 0.025, 0.05), edge); nose.position.set(0, top + 0.012, zc - Dd / 2 + 0.025); g.add(nose);
          }
          // 欄杆：左右和後面三邊，前面是入口
          const RH = 0.9, ex = F / 2 - t / 2, ez = F / 2 - t / 2;
          for (const [px, pz] of [[-ex, -ez], [ex, -ez], [-ex, ez], [ex, ez], [-ex, 0], [ex, 0], [0, ez]]) stand(px, 0, RH, pz, rail);
          bar(-ex, RH, -ez, -ex, RH, ez, rail); bar(ex, RH, -ez, ex, RH, ez, rail); bar(-ex, RH, ez, ex, RH, ez, rail);
          bar(-ex, RH / 2, -ez, -ex, RH / 2, ez, rail); bar(ex, RH / 2, -ez, ex, RH / 2, ez, rail); bar(-ex, RH / 2, ez, ex, RH / 2, ez, rail);
        }
        g.rotation.y = yawOf(o.r || 0);
        place(s, g, x, y, z);
        const sign = labelSprite(up ? '⬆ 跳一下上樓' : '⬇ 蹲下下樓', { bg: up ? '#2ec46b' : '#3e7bff', width: 0.95 }); M(sign.material);
        const sy = y + (up ? 2.25 : 1.35);
        place(s, sign, x, sy, z);
        animated.push((tt) => { sign.position.y = sy + Math.sin(tt * 3 + o.x) * 0.06; });
        break;
      }
      case 'vine': {
        const g = new THREE.Group();
        const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1, 8), cached(s, 'vstem', () => new THREE.MeshStandardMaterial({ color: '#2f8f3a', opacity: 0.95 })));
        stem.position.y = 0.5; g.add(stem);
        const leafMat = cached(s, 'vleaf', () => new THREE.MeshStandardMaterial({ color: '#52d66b', opacity: 0.9, side: THREE.DoubleSide }));
        for (let i = 0; i < 4; i++) {
          const leaf = new THREE.Mesh(new THREE.CircleGeometry(0.11, 8), leafMat);
          const a = i * 1.7 + o.y;
          leaf.position.set(Math.cos(a) * 0.1, 0.15 + i * 0.23, Math.sin(a) * 0.1);
          leaf.rotation.set(0.6, a, 0.3); g.add(leaf);
        }
        // 藤蔓在格子靠近玩家那一側，像爬牆
        place(s, g, x, y, z);
        if (o.y === Math.min(...level.objects.filter((v) => v.t === 'vine' && v.x === o.x && v.z === o.z).map((v) => v.y))) {
          const sign = labelSprite('🌿 舉手爬', { bg: '#2f8f3a', width: 0.75 }); M(sign.material);
          place(s, sign, x + 0.35, y + 1.3, z);
        }
        break;
      }
      case 'mushroom': {
        tile(tintMat(s, '#9fd0ff'));
        const g = new THREE.Group();
        const stemM = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.15, 0.28, 14), cached(s, 'mstem', () => new THREE.MeshStandardMaterial({ color: '#fff8e7', opacity: 0.95 })));
        stemM.position.y = 0.14; g.add(stemM);
        const cap = new THREE.Mesh(new THREE.SphereGeometry(0.42, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2),
          cached(s, 'mcap', () => new THREE.MeshStandardMaterial({ color: '#2f7bff', emissive: '#1040a0', emissiveIntensity: 0.35, opacity: 0.88 })));
        cap.scale.y = 0.55; cap.position.y = 0.26; g.add(cap);
        const dotMat = cached(s, 'mdot', () => new THREE.MeshStandardMaterial({ color: '#ffffff', opacity: 0.95 }));
        for (let i = 0; i < 6; i++) {
          const dt = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), dotMat);
          const a = (i / 6) * Math.PI * 2;
          dt.position.set(Math.cos(a) * 0.27, 0.43, Math.sin(a) * 0.27); g.add(dt);
        }
        place(s, g, x, y, z);
        animated.push((tt) => { const k = 1 + Math.sin(tt * 5 + o.x) * 0.04; g.scale.set(k, 2 - k, k); });
        const sign = labelSprite('🍄 跳一下彈起', { bg: '#2f7bff', width: 0.9 }); M(sign.material);
        place(s, sign, x, y + 1.05, z);
        break;
      }
      default: if (!d.builtin) buildCustom(d, o, s, x, y, z, { place, tile, M, tileMat, cached, animated, cs });
    }
  }

  // 深度預畫：每個物件先只寫深度、不畫顏色（不透明清單會先畫），
  // 之後半透明的顏色只會畫在「最前面」那一層，被擋住的物件就看不到。
  const depthMat = new THREE.MeshBasicMaterial({ colorWrite: false });
  for (const { group } of storeys.values()) {
    const meshes = [];
    group.traverse((m) => { if (m.isMesh && !m.isSprite && !m.userData.depthOnly) meshes.push(m); });
    for (const m of meshes) { const dm = new THREE.Mesh(m.geometry, depthMat); dm.userData.depthOnly = true; dm.renderOrder = -1; m.add(dm); }
  }

  // 1F 邊界彩色珠串（真實地面上的運動場範圍）
  const bd = world.bounds();
  const beads = [];
  for (let x = bd.minX; x <= bd.maxX + 1e-6; x += 0.5) beads.push([x, bd.minZ], [x, bd.maxZ]);
  for (let z = bd.minZ + 0.5; z < bd.maxZ - 1e-6; z += 0.5) beads.push([bd.minX, z], [bd.maxX, z]);
  const beadMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.045, 10, 8), new THREE.MeshStandardMaterial({ roughness: 0.3 }), beads.length);
  const mtx = new THREE.Matrix4(), col = new THREE.Color();
  beads.forEach(([x, z], i) => { mtx.makeTranslation(x, 0.05, z); beadMesh.setMatrixAt(i, mtx); beadMesh.setColorAt(i, col.set(PALETTE[i % PALETTE.length])); });
  const beadsGroup = new THREE.Group(); beadsGroup.add(beadMesh); root.add(beadsGroup);

  let focus = null;
  return {
    root, storeys, beadsGroup,
    update(t) { lavaMats.forEach((m) => (m.uniforms.uTime.value = t)); animated.forEach((f) => f(t)); },
    // 目前所在樓層正常顯示，每差一層透明度多 step（預設 20%），差到 0 就隱藏（all = true 時全部正常顯示，給後台上帝視角用）
    setFocus(cur, { all = false, step = 0.2 } = {}) {
      focus = cur;
      for (const [s, st] of storeys) {
        const k = all ? 1 : Math.max(0, Math.round((1 - step * Math.abs(s - cur)) * 100) / 100);
        st.group.visible = k > 0;
        for (const m of st.mats) {
          m.userData.fade = k;
          if (m.uniforms?.uAlpha) m.uniforms.uAlpha.value = k;
          else m.opacity = (m.userData.baseOpacity ?? 1) * k;
        }
      }
      // 地面珠串跟著 1F，只在 1F 附近顯示
      beadsGroup.visible = all || Math.abs(cur) <= 1;
      beadMesh.material.transparent = true; beadMesh.material.opacity = all || cur === 0 ? 1 : 0.25;
    },
    get focus() { return focus; },
    setGray(on) { lavaMats.forEach((m) => (m.uniforms.uGray.value = on ? 1 : 0)); },
    dispose() {
      root.traverse((o) => { o.geometry?.dispose?.(); });
      for (const m of matCache.values()) m.dispose?.();
      depthMat.dispose();
    },
  };
}

// 自訂物件：照 look 欄位組出外型
function buildCustom(d, o, s, x, y, z, k) {
  const L = d.look || {};
  const mat = k.cached(s, 'custom' + d.type, () => new THREE.MeshStandardMaterial({ color: L.color, emissive: L.emissive, emissiveIntensity: 0.5, opacity: L.opacity, roughness: 0.4 }));
  const [sx, sy, sz] = L.size || [0.8, d.slot === 'volume' ? 0.9 : 0.15, 0.8];
  let geo;
  switch (L.shape) {
    case 'pad': geo = new THREE.CylinderGeometry(sx / 2, sx / 2, Math.min(sy, 0.2), 24); break;
    case 'cylinder': geo = new THREE.CylinderGeometry(sx / 2, sx / 2, sy, 20); break;
    case 'sphere': geo = new THREE.SphereGeometry(Math.min(sx, sy, sz) / 2, 20, 14); break;
    case 'cone': geo = new THREE.ConeGeometry(sx / 2, sy, 20); break;
    case 'pillar': geo = new THREE.BoxGeometry(sx * 0.4, sy, sz * 0.4); break;
    case 'ring': geo = new THREE.TorusGeometry(sx / 2 - 0.05, 0.05, 10, 32); break;
    case 'arch': geo = new THREE.TorusGeometry(sx / 2, 0.05, 10, 24, Math.PI); break;
    default: geo = new THREE.BoxGeometry(sx, sy, sz);
  }
  if (d.slot === 'surface' && d.surface !== 'none') {
    if (d.surface === 'lava') k.place(s, new THREE.Mesh(new THREE.PlaneGeometry(k.cs, k.cs).rotateX(-Math.PI / 2), mat), x, y + 0.006, z);
    else k.tile(k.tileMat(s, o.x + o.z));
  }
  const m = new THREE.Mesh(geo, mat);
  const h = geo.parameters?.height ?? sy;
  const flat = L.shape === 'ring';
  const baseY = y + (L.lift || 0) + (flat ? 0.05 : L.shape === 'arch' ? 0 : h / 2);
  if (flat) m.rotation.x = -Math.PI / 2;
  else m.rotation.y = d.rotatable ? yawOf(o.r ?? 0) : 0;
  k.place(s, m, x, baseY, z);
  if (L.spin || L.bob) k.animated.push((tt) => { if (flat) m.rotation.z += L.spin * 0.016; else m.rotation.y += L.spin * 0.016; m.position.y = baseY + Math.sin(tt * 2.5) * L.bob; });
  if (L.label) { const sp = labelSprite(L.label, { bg: L.color, width: 0.8 }); k.M(sp.material); k.place(s, sp, x, y + 1.05, z); }
}

// 後台用：上帝視角檢視投稿的關卡（可以旋轉、縮放，一次看全部樓層或單看某一層）
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { LevelWorld } from './level/world.js';
import { buildCourseScene } from './game/course-builder.js';
import { storeyLabel } from './level/spec.js';

export class LevelViewer {
  constructor(container) {
    this.container = container;
    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }));
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(r.domElement);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 400);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x9977cc, 1.8));
    const dl = new THREE.DirectionalLight(0xffffff, 1.3); dl.position.set(5, 12, 6); this.scene.add(dl);
    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.enableDamping = true;
    this.clock = new THREE.Clock();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    const loop = () => {
      if (this.stopped) return;
      this.raf = requestAnimationFrame(loop);
      this.controls.update();
      this.built?.update(this.clock.getElapsedTime());
      this.renderer.render(this.scene, this.camera);
    };
    loop();
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight || 400;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  show(level, tabsEl) {
    if (this.built) { this.scene.remove(this.built.root); this.built.dispose(); }
    if (this.grid) this.scene.remove(this.grid);
    const world = (this.world = new LevelWorld(level));
    this.built = buildCourseScene(world);
    this.scene.add(this.built.root);
    this.built.setFocus(0, { all: true });
    const b = world.bounds(), { min, max } = world.storeyRange();
    const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2, cy = ((min + max) / 2) * 6 + 1;
    const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ, (max - min + 1) * 6);
    this.grid = new THREE.GridHelper(Math.ceil(span * 2), Math.ceil(span * 2), '#9fb7d3', '#cfdcea');
    this.grid.position.set(cx, -0.01, cz); this.scene.add(this.grid);
    this.controls.target.set(cx, cy, cz);
    this.camera.position.set(cx + span * 0.9, cy + span * 0.9, cz + span * 1.1);
    this.resize();
    // 樓層切換按鈕
    if (tabsEl) {
      tabsEl.innerHTML = '';
      const mk = (label, fn) => {
        const btn = document.createElement('button'); btn.className = 'chip'; btn.textContent = label;
        btn.addEventListener('click', () => { tabsEl.querySelectorAll('.chip').forEach((c) => c.classList.remove('active')); btn.classList.add('active'); fn(); });
        tabsEl.appendChild(btn); return btn;
      };
      mk('全部樓層', () => this.built.setFocus(0, { all: true })).classList.add('active');
      for (let s = max; s >= min; s--) mk(storeyLabel(s), () => { this.built.setFocus(s); this.controls.target.y = s * 6 + 1; });
    }
  }

  dispose() {
    this.stopped = true; cancelAnimationFrame(this.raf); this.ro.disconnect();
    if (this.built) this.built.dispose();
    this.renderer.dispose(); this.renderer.domElement.remove();
  }
}

// 音樂與音效：全部用瀏覽器的 Web Audio 即時合成，不用下載任何音檔，也沒有版權問題。
//
// 背景音樂是公有領域（作曲家過世超過 70 年）的古典名曲旋律，由程式自己演奏：
//   ・選單／掃描：《The Entertainer 艾娃娜爵士》— Scott Joplin, 1902
//   ・闖關中：《天堂與地獄序曲・康康舞曲 Galop infernal》— Jacques Offenbach, 1858
//   ・過關：《快樂頌 Ode to Joy》— Beethoven, 1824
// 錄音本身是程式即時合成的，不是別人的錄音檔，所以沒有錄音版權的問題。
import { MUSIC } from './music.js';
import { storage } from './safe-storage.js';

const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export function freq(n) {
  // 'C5'、'D#5'、'Bb4'
  const m = /^([A-G])([#b]?)(-?\d)$/.exec(n);
  if (!m) return 0;
  const semi = NOTE[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + (+m[3] + 1) * 12;
  return 440 * Math.pow(2, (semi - 69) / 12);
}

const MODES = ['all', 'sfx', 'off']; // 音樂＋音效／只有音效／全部關閉

class AudioManager {
  constructor() {
    this.ctx = null;
    this.mode = MODES.includes(storage.getItem('arpark_sound')) ? storage.getItem('arpark_sound') : 'all';
    this.want = null;      // 目前要播的曲子
    this.track = null;     // 正在播的曲子
    this.tempoMul = 1;
    this.lastPing = 0;
    this.loops = new Set();
  }

  // 瀏覽器規定：要使用者點過畫面後才能出聲音
  unlock() {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        const c = this.ctx;
        this.master = c.createGain(); this.master.gain.value = 0.9;
        const comp = c.createDynamicsCompressor();
        comp.threshold.value = -14; comp.ratio.value = 4;
        this.master.connect(comp); comp.connect(c.destination);
        this.musicBus = c.createGain(); this.musicBus.gain.value = this.mode === 'all' ? 0.32 : 0; this.musicBus.connect(this.master);
        this.sfxBus = c.createGain(); this.sfxBus.gain.value = this.mode === 'off' ? 0 : 0.85; this.sfxBus.connect(this.master);
        // 預先做一段白噪音給音效用
        const len = c.sampleRate * 1.5;
        this.noiseBuf = c.createBuffer(1, len, c.sampleRate);
        const d = this.noiseBuf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        this.timer = setInterval(() => this._schedule(), 30);
        document.addEventListener('visibilitychange', () => {
          if (document.hidden) this.ctx.suspend().catch(() => {}); else this.ctx.resume().catch(() => {});
        });
      }
      if (this.ctx.state === 'suspended' && !document.hidden) this.ctx.resume().catch(() => {});
      if (this.want && !this.track) this._startTrack(this.want);
    } catch (e) { console.warn('audio', e); }
  }

  get ready() { return !!this.ctx && this.ctx.state === 'running'; }

  cycleMode() {
    this.mode = MODES[(MODES.indexOf(this.mode) + 1) % MODES.length];
    storage.setItem('arpark_sound', this.mode);
    if (this.ctx) {
      const t = this.ctx.currentTime;
      this.musicBus.gain.setTargetAtTime(this.mode === 'all' ? 0.32 * (this.duck || 1) : 0, t, 0.05);
      this.sfxBus.gain.setTargetAtTime(this.mode === 'off' ? 0 : 0.85, t, 0.05);
    }
    return this.mode;
  }
  modeIcon() { return { all: '🔊', sfx: '🎵', off: '🔇' }[this.mode]; }
  modeLabel() { return { all: '音樂＋音效：開', sfx: '音樂關，只有音效', off: '聲音全部關閉' }[this.mode]; }

  // 暫停時音樂變小聲
  setDuck(v) {
    this.duck = v;
    if (this.ctx && this.mode === 'all') this.musicBus.gain.setTargetAtTime(0.32 * v, this.ctx.currentTime, 0.15);
  }
  setTempo(m) { this.tempoMul = m; }

  // ---------------- 背景音樂（簡易編曲器） ----------------
  music(name) {
    if (this.want === name) return;
    this.want = name;
    if (!this.ctx) return;
    this._stopTrack();
    if (name) this._startTrack(name);
  }

  _stopTrack() {
    if (!this.track) return;
    const g = this.track.gain, t = this.ctx.currentTime;
    g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value, t); g.gain.linearRampToValueAtTime(0, t + 0.25);
    setTimeout(() => g.disconnect(), 400);
    this.track = null;
  }

  _startTrack(name) {
    const song = MUSIC[name];
    if (!song) return;
    const c = this.ctx;
    const gain = c.createGain(); gain.gain.value = 0; gain.connect(this.musicBus);
    gain.gain.linearRampToValueAtTime(1, c.currentTime + 0.3);
    // 每個聲部各自展開成事件列表（拍數）
    const parts = song.parts.map((p) => {
      const ev = []; let beat = 0;
      for (const [n, d] of p.notes) { ev.push({ n, beat, d }); beat += d; }
      return { ...p, ev, len: beat, i: 0, loopStart: 0 };
    });
    this.track = { name, song, gain, parts, start: c.currentTime + 0.08, beat0: 0, once: !!song.once };
  }

  _schedule() {
    const tr = this.track;
    if (!tr || !this.ctx || this.ctx.state !== 'running') return;
    const c = this.ctx;
    const spb = 60 / (tr.song.bpm * (tr.song.once ? 1 : this.tempoMul)); // 每拍秒數
    // 變速時重新對齊時間軸，避免節拍跳動
    if (tr.lastSpb && tr.lastSpb !== spb) {
      const nowBeat = (c.currentTime - tr.start) / tr.lastSpb;
      tr.start = c.currentTime - nowBeat * spb;
    }
    tr.lastSpb = spb;
    const horizon = c.currentTime + 0.2;
    let allDone = true;
    for (const p of tr.parts) {
      for (;;) {
        if (p.i >= p.ev.length) {
          if (tr.once) break;
          p.i = 0; p.loopStart += p.len;
        }
        const e = p.ev[p.i];
        const at = tr.start + (p.loopStart + e.beat) * spb;
        if (at > horizon) { allDone = false; break; }
        if (at > c.currentTime - 0.05 && e.n !== '-') {
          for (const n of e.n.split('+')) this._note(p.inst, freq(n), at, e.d * spb, tr.gain, p.vol ?? 1);
        }
        p.i++;
      }
      if (p.i < p.ev.length) allDone = false;
    }
    if (tr.once && allDone) {
      const end = tr.start + Math.max(...tr.parts.map((p) => p.len)) * spb;
      if (c.currentTime > end + 0.5) { this.track = null; const next = tr.song.then; this.want = null; if (next) this.music(next); }
    }
  }

  // 樂器音色
  _note(inst, f, at, dur, out, vol) {
    if (!f) return;
    const c = this.ctx;
    const o = c.createOscillator(), g = c.createGain();
    let peak = 0.18 * vol, rel = Math.min(dur * 0.9, 0.5), atk = 0.008;
    switch (inst) {
      case 'lead': o.type = 'square'; peak = 0.075 * vol; rel = Math.min(dur * 0.85, 0.3); break;      // 遊樂園風琴感
      case 'bell': o.type = 'triangle'; peak = 0.22 * vol; rel = Math.min(dur * 2, 0.8); break;
      case 'bass': o.type = 'triangle'; peak = 0.28 * vol; rel = Math.min(dur * 0.7, 0.25); break;
      case 'chord': o.type = 'sawtooth'; peak = 0.03 * vol; rel = Math.min(dur * 0.6, 0.18); break;
      case 'brass': o.type = 'sawtooth'; peak = 0.07 * vol; atk = 0.03; rel = dur * 0.95; break;
      case 'kick': this._kick(at, out, vol); return;
      case 'hat': this._hat(at, out, vol); return;
      default: o.type = 'sine';
    }
    o.frequency.value = f;
    let node = o;
    if (inst === 'chord' || inst === 'brass') {
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = inst === 'brass' ? 2200 : 1600;
      o.connect(lp); node = lp;
    }
    node.connect(g); g.connect(out);
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(peak, at + atk);
    g.gain.setValueAtTime(peak, at + Math.max(atk, rel * 0.4));
    g.gain.exponentialRampToValueAtTime(0.0005, at + rel + 0.02);
    o.start(at); o.stop(at + rel + 0.05);
  }
  _kick(at, out, vol = 1) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.frequency.setValueAtTime(140, at); o.frequency.exponentialRampToValueAtTime(45, at + 0.12);
    g.gain.setValueAtTime(0.5 * vol, at); g.gain.exponentialRampToValueAtTime(0.001, at + 0.16);
    o.connect(g); g.connect(out); o.start(at); o.stop(at + 0.2);
  }
  _hat(at, out, vol = 1) {
    const c = this.ctx, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = this.noiseBuf; f.type = 'highpass'; f.frequency.value = 7000;
    g.gain.setValueAtTime(0.09 * vol, at); g.gain.exponentialRampToValueAtTime(0.001, at + 0.05);
    s.connect(f); f.connect(g); g.connect(out); s.start(at, Math.random()); s.stop(at + 0.06);
  }

  // ---------------- 音效 ----------------
  _sfxOk() { return this.ctx && this.ctx.state === 'running' && this.mode !== 'off'; }

  tone(f0, f1, dur, { type = 'sine', vol = 0.3, at = 0, attack = 0.005, curve = 'exp' } = {}) {
    const c = this.ctx, t = c.currentTime + at;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 && f1 !== f0) {
      if (curve === 'exp') o.frequency.exponentialRampToValueAtTime(f1, t + dur);
      else o.frequency.linearRampToValueAtTime(f1, t + dur);
    }
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    o.connect(g); g.connect(this.sfxBus); o.start(t); o.stop(t + dur + 0.02);
    return o;
  }

  noise(dur, { type = 'lowpass', f0 = 1000, f1 = null, q = 1, vol = 0.3, at = 0, attack = 0.005 } = {}) {
    const c = this.ctx, t = c.currentTime + at;
    const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = this.noiseBuf; s.loop = true;
    f.type = type; f.Q.value = q; f.frequency.setValueAtTime(f0, t);
    if (f1) f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0005, t + dur);
    s.connect(f); f.connect(g); g.connect(this.sfxBus);
    s.start(t, Math.random()); s.stop(t + dur + 0.02);
    return { src: s, gain: g, filter: f };
  }

  play(name, d = {}) {
    if (!this._sfxOk()) return;
    try { (SFX[name] || (() => {}))(this, d); } catch (e) { console.warn('sfx', name, e); }
  }
}

const PENTA = [523.25, 587.33, 659.25, 783.99, 880, 1046.5];

// 每個音效的合成配方
const SFX = {
  bonk: (a) => { a.tone(300, 120, 0.18, { type: 'square', vol: 0.18 }); a.noise(0.08, { f0: 900, vol: 0.12 }); },
  click: (a) => { a.tone(880, 1320, 0.07, { type: 'triangle', vol: 0.18 }); },
  tick: (a) => { a.tone(1200, 1500, 0.05, { type: 'square', vol: 0.06 }); },
  toggle: (a) => { a.tone(660, 660, 0.06, { type: 'triangle', vol: 0.15 }); a.tone(990, 990, 0.08, { type: 'triangle', vol: 0.15, at: 0.06 }); },
  scanDot: (a) => {
    const now = a.ctx.currentTime;
    if (now - a.lastPing < 0.12) return;
    a.lastPing = now;
    const f = PENTA[Math.floor(Math.random() * PENTA.length)] * 2;
    a.tone(f, f, 0.12, { type: 'sine', vol: 0.06 });
  },
  scanDone: (a) => { [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => a.tone(f, f, 0.35, { type: 'triangle', vol: 0.2, at: i * 0.08 })); },
  place: (a) => {
    a.tone(160, 50, 0.3, { vol: 0.5 });
    a.noise(0.25, { f0: 400, vol: 0.2 });
    [1046.5, 1318.5, 1568].forEach((f, i) => a.tone(f, f, 0.25, { type: 'triangle', vol: 0.12, at: 0.12 + i * 0.07 }));
  },
  // 裁判哨＋開始
  start: (a) => {
    for (let k = 0; k < 2; k++) {
      const o = a.tone(2300, 2300, k ? 0.45 : 0.15, { type: 'square', vol: 0.09, at: k * 0.22 });
      const lfo = a.ctx.createOscillator(), lg = a.ctx.createGain();
      lfo.frequency.value = 38; lg.gain.value = 120; lfo.connect(lg); lg.connect(o.frequency);
      lfo.start(a.ctx.currentTime + k * 0.22); lfo.stop(a.ctx.currentTime + k * 0.22 + 0.5);
    }
  },
  // 機關倒數：3、2 低音嗶，1 高音嗶
  trapCount: (a, d) => { const f = d.n <= 1 ? 1175 : 784; a.tone(f, f, 0.14, { type: 'square', vol: 0.09 }); a.tone(f * 2, f * 2, 0.1, { type: 'sine', vol: 0.05 }); },
  ballRoll: (a, d) => {
    const dur = Math.min(Math.max(d.dur || 3, 1), 6);
    const n = a.noise(dur, { f0: 180, q: 2, vol: 0.4, attack: 0.3 });
    const lfo = a.ctx.createOscillator(), lg = a.ctx.createGain();
    lfo.frequency.value = 7; lg.gain.value = 60; lfo.connect(lg); lg.connect(n.filter.frequency);
    lfo.start(); lfo.stop(a.ctx.currentTime + dur);
    a.tone(55, 50, dur, { type: 'sine', vol: 0.25, attack: 0.3 });
  },
  rollerRoll: (a, d) => {
    const dur = Math.min(Math.max(d.dur || 4, 1), 12);
    const o = a.tone(140, 160, dur, { type: 'sawtooth', vol: 0.05, attack: 0.3, curve: 'lin' });
    const lfo = a.ctx.createOscillator(), lg = a.ctx.createGain();
    lfo.frequency.value = 11; lg.gain.value = 30; lfo.connect(lg); lg.connect(o.frequency);
    lfo.start(); lfo.stop(a.ctx.currentTime + dur);
    a.noise(dur, { type: 'bandpass', f0: 2500, q: 4, vol: 0.06, attack: 0.3 });
  },
  fireWarn: (a, d) => { a.tone(988, 988, 0.09, { type: 'square', vol: d.near ? 0.08 : 0.04 }); a.tone(740, 740, 0.12, { type: 'square', vol: d.near ? 0.08 : 0.04, at: 0.1 }); },
  fireFall: (a, d) => { const v = d.dist < 1.5 ? 0.12 : 0.05; a.tone(1800, 500, 0.7, { type: 'sine', vol: v, attack: 0.05 }); },
  boom: (a, d) => {
    const v = Math.max(0.12, Math.min(0.7, 0.9 - (d.dist || 0) * 0.15));
    a.noise(0.6, { f0: 1800, f1: 120, vol: v, attack: 0.003 });
    a.tone(110, 35, 0.45, { vol: v });
  },
  hit: (a, d) => {
    a.tone(300, 90, 0.35, { type: 'square', vol: 0.16 });
    a.noise(0.18, { f0: 900, vol: 0.3 });
    if (d.hearts === 1) [880, 880].forEach((f, i) => a.tone(f, f, 0.12, { type: 'square', vol: 0.07, at: 0.4 + i * 0.2 })); // 只剩一顆心：警告
  },
  lava: (a) => { a.noise(0.9, { type: 'highpass', f0: 3000, vol: 0.18, attack: 0.02 }); a.tone(200, 120, 0.4, { type: 'sawtooth', vol: 0.06 }); },
  jump: (a, d) => { if (!d.counted) { a.tone(400, 900, 0.18, { vol: 0.2 }); return; } a.tone(300, 1100, 0.22, { type: 'sine', vol: 0.3 }); a.tone(600, 2200, 0.2, { type: 'triangle', vol: 0.08 }); },
  crouch: (a) => { a.tone(900, 300, 0.2, { type: 'triangle', vol: 0.18 }); },
  reach: (a) => { a.tone(500, 800, 0.12, { type: 'triangle', vol: 0.14 }); },
  stairsUp: (a) => { [392, 494, 587, 784, 988].forEach((f, i) => a.tone(f, f, 0.16, { type: 'triangle', vol: 0.16, at: i * 0.11 })); },
  stairsDown: (a) => { [988, 784, 587, 494, 392].forEach((f, i) => a.tone(f, f, 0.16, { type: 'triangle', vol: 0.16, at: i * 0.11 })); },
  climb: (a) => { a.tone(600, 900, 0.14, { type: 'square', vol: 0.07 }); a.noise(0.08, { type: 'bandpass', f0: 1800, q: 2, vol: 0.12 }); },
  bounce: (a) => { a.tone(180, 1400, 0.55, { type: 'sine', vol: 0.32 }); a.tone(360, 2000, 0.45, { type: 'triangle', vol: 0.08, at: 0.05 }); },
  fall: (a) => { a.tone(1400, 220, 1.2, { type: 'sine', vol: 0.16, attack: 0.05 }); },
  land: (a, d) => { a.noise(0.18, { type: 'lowpass', f0: 500, vol: d.hard ? 0.45 : 0.25 }); a.tone(140, 60, 0.2, { type: 'sine', vol: 0.3 }); },
  edit: (a) => { a.tone(1046, 1568, 0.08, { type: 'triangle', vol: 0.16 }); },
  erase: (a) => { a.tone(700, 300, 0.1, { type: 'square', vol: 0.08 }); },
  pause: (a) => { a.tone(784, 784, 0.12, { type: 'triangle', vol: 0.2 }); a.tone(523, 523, 0.2, { type: 'triangle', vol: 0.2, at: 0.12 }); },
  resumeCount: (a) => { a.tone(880, 880, 0.15, { type: 'square', vol: 0.08 }); },
  resumeCancel: (a) => { a.tone(330, 250, 0.25, { type: 'square', vol: 0.08 }); },
  resume: (a) => { a.tone(1318.5, 1318.5, 0.3, { type: 'square', vol: 0.09 }); a.tone(1760, 1760, 0.25, { type: 'triangle', vol: 0.1, at: 0.05 }); },
  win: (a) => {
    // 號角＋彩帶砰砰
    [[523.25, 0], [659.25, 0.12], [783.99, 0.24], [1046.5, 0.36]].forEach(([f, t]) => a.tone(f, f, 0.3, { type: 'sawtooth', vol: 0.08, at: t }));
    a.tone(1046.5, 1046.5, 0.9, { type: 'sawtooth', vol: 0.09, at: 0.48 });
    a.tone(1318.5, 1318.5, 0.9, { type: 'triangle', vol: 0.1, at: 0.48 });
    for (let i = 0; i < 8; i++) a.noise(0.08, { type: 'bandpass', f0: 1500 + Math.random() * 2500, q: 2, vol: 0.35, at: 0.5 + i * 0.13 + Math.random() * 0.05 });
    for (let i = 0; i < 10; i++) { const f = PENTA[i % PENTA.length] * 2; a.tone(f, f, 0.2, { type: 'sine', vol: 0.06, at: 0.9 + i * 0.07 }); }
  },
  // 哇～哇～哇～哇～～（失敗的長號）
  fail: (a) => {
    [[392, 0, 0.4], [370, 0.45, 0.4], [349.2, 0.9, 0.4], [329.6, 1.35, 1.1]].forEach(([f, t, d], i) => {
      const o = a.tone(f, f * 0.97, d, { type: 'sawtooth', vol: 0.12, at: t, attack: 0.04 });
      if (i === 3) {
        const lfo = a.ctx.createOscillator(), lg = a.ctx.createGain();
        lfo.frequency.value = 6; lg.gain.value = 8; lfo.connect(lg); lg.connect(o.frequency);
        lfo.start(a.ctx.currentTime + t); lfo.stop(a.ctx.currentTime + t + d);
      }
    });
  },
  confetti: (a) => { for (let i = 0; i < 5; i++) a.noise(0.06, { type: 'bandpass', f0: 2000 + Math.random() * 3000, q: 3, vol: 0.25, at: i * 0.09 }); },
};

export const audio = new AudioManager();

// 背景音樂樂譜（公有領域古典名曲的旋律，由 audio.js 即時合成演奏）
// 寫法：'音名:長度'，長度單位見各曲 unit；'-' 是休止符；和弦用 + 連接。

function seq(str, unit) {
  return str.trim().split(/\s+/).filter((x) => x !== '|').map((tok) => {
    const [n, d] = tok.split(':');
    return [n, (d ? parseFloat(d) : 1) * unit];
  });
}

const CH = {
  C: { bass: ['C3', 'G2'], chord: 'C4+E4+G4' },
  F: { bass: ['F2', 'C3'], chord: 'A3+C4+F4' },
  G7: { bass: ['G2', 'D3'], chord: 'B3+F4+G4' },
  G: { bass: ['G2', 'D3'], chord: 'B3+D4+G4' },
  D7: { bass: ['D3', 'A2'], chord: 'C4+F#4+A4' },
  Am: { bass: ['A2', 'E3'], chord: 'A3+C4+E4' },
};

// 2/4 拍的「嗯—啪」伴奏（每小節 2 拍）
function oompah(chords) {
  const bass = [], chord = [];
  for (const k of chords) {
    const c = CH[k];
    bass.push([c.bass[0], 0.5], ['-', 0.5], [c.bass[1], 0.5], ['-', 0.5]);
    chord.push(['-', 0.5], [c.chord, 0.5], ['-', 0.5], [c.chord, 0.5]);
  }
  return { bass, chord };
}
function drums(bars, beatsPerBar = 2) {
  const kick = [], hat = [];
  for (let i = 0; i < bars * beatsPerBar; i++) { kick.push(['C2', 1]); hat.push(['-', 0.5], ['C2', 0.5]); }
  return { kick, hat };
}

// ---------- The Entertainer（Scott Joplin, 1902）：選單、掃描 ----------
const ent = (() => {
  const S = 0.25; // 十六分音符
  const mel = seq(`
    -:6 D5 D#5
    E5 C6:2 E5 C6:2 E5 C6:6 C6 D6 D#6 E6 C6 D6 E6:2 B5 D6:2 C6:6 D5 D#5
    E5 C6:2 E5 C6:2 E5 C6:6 A5 G5 F#5 A5 C6 E6:2 D6 C6 A5 D6:6 -:1 D5 D#5
    E5 C6:2 E5 C6:2 E5 C6:6 C6 D6 D#6 E6 C6 D6 E6:2 B5 D6:2
    C6:3 C6 D6 E6 C6 D6 E6:2 C6 D6 C6 E6 C6 D6 E6:2 C6 D6 C6 E6 C6 D6 E6 B5 D6:2 C6:4 -:6 D5 D#5`, S);
  const harm = ['C', 'C', 'C', 'G7', 'C', 'C', 'D7', 'D7', 'G7', 'C', 'C', 'G7', 'C', 'C', 'C', 'G7', 'G7'];
  const { bass, chord } = oompah(harm);
  return {
    bpm: 88,
    parts: [
      { inst: 'lead', notes: mel, vol: 1 },
      { inst: 'bell', notes: mel.map(([n, d]) => [n === '-' ? n : n.replace(/\d/, (o) => String(+o + 1)), d]), vol: 0.18 },
      { inst: 'bass', notes: bass, vol: 0.9 },
      { inst: 'chord', notes: chord, vol: 1 },
    ],
  };
})();

// ---------- 康康舞曲 Galop infernal（Offenbach, 1858）：闖關中 ----------
const cancan = (() => {
  const E = 0.5; // 八分音符
  const A = `C5:4 D5 F5 E5 D5 G5:2 G5:2 G5 A5 E5 F5 D5:2 D5:2 D5 F5 E5 D5 C5 C6 B5 A5 G5 F5 E5 D5`;
  const B = `C5:4 D5 F5 E5 D5 G5:2 G5:2 G5 A5 E5 F5 D5:2 D5:2 D5 F5 E5 D5 C5 G5 D5 E5 C5:2 -:2`;
  const mel = seq(A + ' ' + B, E);
  const harm = ['C', 'G7', 'C', 'C', 'G7', 'G7', 'C', 'G7', 'C', 'G7', 'C', 'C', 'G7', 'G7', 'C', 'C'];
  const { bass, chord } = oompah(harm);
  const { kick, hat } = drums(harm.length);
  return {
    bpm: 150,
    parts: [
      { inst: 'lead', notes: mel, vol: 1.1 },
      { inst: 'bell', notes: mel.map(([n, d]) => [n === '-' ? n : n.replace(/\d/, (o) => String(+o + 1)), d]), vol: 0.22 },
      { inst: 'bass', notes: bass, vol: 1 },
      { inst: 'chord', notes: chord, vol: 1.2 },
      { inst: 'kick', notes: kick, vol: 0.5 },
      { inst: 'hat', notes: hat, vol: 0.8 },
    ],
  };
})();

// ---------- 快樂頌 Ode to Joy（Beethoven, 1824）：過關 ----------
const ode = (() => {
  const mel = seq(`E5 E5 F5 G5 G5 F5 E5 D5 C5 C5 D5 E5 E5:1.5 D5:0.5 D5:2
                   E5 E5 F5 G5 G5 F5 E5 D5 C5 C5 D5 E5 D5:1.5 C5:0.5 C5:2`, 1);
  const harm = ['C', 'G', 'C', 'G', 'C', 'G', 'C', 'G'];
  const bass = [], chord = [];
  harm.forEach((k, i) => {
    const c = CH[k];
    bass.push([c.bass[0], 2], [c.bass[1], 2]);
    if (i === 7) chord.push([CH.G.chord, 2], [CH.C.chord, 2]);
    else chord.push([c.chord, 1], [c.chord, 1], [c.chord, 1], [c.chord, 1]);
  });
  return {
    bpm: 140, once: true, then: 'menu',
    parts: [
      { inst: 'brass', notes: mel, vol: 1.3 },
      { inst: 'bell', notes: mel.map(([n, d]) => [n === '-' ? n : n.replace(/\d/, (o) => String(+o + 1)), d]), vol: 0.35 },
      { inst: 'bass', notes: [['-', 0], ...bass], vol: 0.9 },
      { inst: 'chord', notes: chord, vol: 1 },
    ],
  };
})();

export const MUSIC = { menu: ent, game: cancan, win: ode };

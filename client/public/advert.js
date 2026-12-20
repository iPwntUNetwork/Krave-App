const $ = (id) => document.getElementById(id);
const canvas = $('background');
const ctx = canvas.getContext('2d');
const W = 720;
const H = 1280;
const scenes = ['s1', 's2', 's3', 's4', 'final'].map($);
let audio;
let master;
let startTime = 0;
let raf = 0;
let muted = false;

const particles = Array.from({ length: 150 }, () => ({
  x: Math.random() * W,
  y: Math.random() * H,
  r: Math.random() * 3 + 0.5,
  v: Math.random() * 90 + 15,
  p: Math.random() * 6.28,
}));
const clamp = (x) => Math.min(1, Math.max(0, x));
const ease = (x) => 1 - Math.pow(1 - clamp(x), 3);

function draw(t) {
  const beat = Math.pow(1 - (t * 2 % 1), 4);
  const power = t >= 6 ? 1 : 0.55;
  ctx.fillStyle = '#07030d';
  ctx.fillRect(0, 0, W, H);

  for (let i = 0; i < 3; i += 1) {
    const x = W * (0.5 + 0.43 * Math.sin(t * 0.74 + i * 2.1));
    const y = H * (0.5 + 0.38 * Math.cos(t * 0.51 + i * 2.5));
    const g = ctx.createRadialGradient(x, y, 0, x, y, 700);
    g.addColorStop(0, i === 1
      ? `rgba(255,0,100,${0.24 + 0.09 * beat})`
      : `rgba(135,0,255,${0.20 + 0.08 * beat})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 9; i += 1) {
    const x = i * 100 - 40;
    const end = x + Math.sin(t * (0.65 + i * 0.04) + i) * 560;
    const g = ctx.createLinearGradient(x, 0, end, H);
    g.addColorStop(0, i % 2 ? '#fa007d44' : '#ac29ff44');
    g.addColorStop(1, '#8400ff00');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x - 3, 0);
    ctx.lineTo(x + 3, 0);
    ctx.lineTo(end + 110, H);
    ctx.lineTo(end - 110, H);
    ctx.closePath();
    ctx.fill();
  }
  for (const p of particles) {
    const y = (p.y - t * p.v % H + H) % H;
    const x = p.x + Math.sin(t + p.p) * 25;
    ctx.globalAlpha = 0.2 + 0.55 * (0.5 + 0.5 * Math.sin(t * 2 + p.p));
    ctx.fillStyle = p.r > 2 ? '#ff61bc' : '#dcafff';
    ctx.beginPath();
    ctx.arc(x, y, p.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.translate(W / 2, H / 2);
  for (let i = 0; i < 4; i += 1) {
    const r = 170 + ((t * 90 + i * 105) % 420);
    ctx.strokeStyle = `rgba(255,30,154,${0.13 * (1 - (r - 170) / 420)})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();

  for (let i = 0; i < 45; i += 1) {
    const h = (12 + Math.pow(0.5 + 0.5 * Math.sin(i * 2.3 + t * 7), 3) * 80 + beat * 45) * power;
    ctx.fillStyle = i % 2 ? '#ff00774a' : '#ae25ff55';
    ctx.fillRect(i * 16, H - h, 9, h);
  }
  const g = ctx.createRadialGradient(W / 2, H / 2, 200, W / 2, H / 2, 800);
  g.addColorStop(0, '#00000000');
  g.addColorStop(1, '#05000caa');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

function music() {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return;
  if (audio) audio.close().catch(() => {});
  audio = new AudioContextClass();
  audio.resume().catch(() => {});
  master = audio.createGain();
  master.gain.value = muted ? 0 : 0.52;
  const limiter = audio.createDynamicsCompressor();
  master.connect(limiter);
  limiter.connect(audio.destination);
  const base = audio.currentTime + 0.03;

  function tone(t, f, d, v, type = 'sine', end = f) {
    if (t >= 15) return;
    d = Math.min(d, 15 - t);
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f, base + t);
    o.frequency.exponentialRampToValueAtTime(end, base + t + d);
    g.gain.setValueAtTime(0.0001, base + t);
    g.gain.exponentialRampToValueAtTime(v, base + t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, base + t + d);
    o.connect(g);
    g.connect(master);
    o.start(base + t);
    o.stop(base + t + d + 0.01);
  }

  function noise(t, d, v, f) {
    const b = audio.createBuffer(1, Math.ceil(audio.sampleRate * d), audio.sampleRate);
    const a = b.getChannelData(0);
    for (let i = 0; i < a.length; i += 1) a[i] = Math.random() * 2 - 1;
    const source = audio.createBufferSource();
    const g = audio.createGain();
    const filter = audio.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = f;
    source.buffer = b;
    source.connect(filter);
    filter.connect(g);
    g.connect(master);
    g.gain.setValueAtTime(v, base + t);
    g.gain.exponentialRampToValueAtTime(0.0001, base + t + d);
    source.start(base + t);
  }

  tone(0.05, 880, 0.27, 0.14);
  tone(0.19, 1318.5, 0.4, 0.12);
  const bass = [55, 55, 65.41, 49, 55, 73.42, 65.41, 49];
  const melody = [440, 523.25, 659.25, 783.99, 659.25, 523.25, 440, 392];
  for (let i = 0; i < 30; i += 1) {
    const t = i * 0.5;
    tone(t, 145, 0.35, t < 3 ? 0.28 : 0.62, 'sine', 42);
    tone(t + 0.06, bass[i % 8], 0.39, t < 6 ? 0.12 : 0.27, 'triangle');
    if (i % 2 === 1) noise(t, 0.14, 0.13, 1500);
    if (t >= 2) noise(t + 0.25, 0.07, 0.07, 7000);
    if (t >= 6) {
      tone(t + 0.25, melody[i % 8], 0.21, 0.055, 'triangle');
      noise(t + 0.375, 0.045, 0.035, 8000);
    }
    if (i % 4 === 0) {
      tone(t, 220, 0.95, 0.055, 'triangle');
      tone(t, 329.63, 0.95, 0.04, 'sine');
    }
  }
  for (let i = 0; i < 8; i += 1) noise(5 + i * 0.125, 0.09, 0.04 + i * 0.009, 2800);
  [3, 6, 9, 12].forEach((t) => {
    noise(t, 0.35, 0.15, 1100);
    tone(t, 180, 0.55, 0.38, 'sine', 36);
  });
  tone(12, 440, 1.6, 0.08);
  tone(12, 659.25, 1.8, 0.07);
  tone(14.5, 110, 0.48, 0.3, 'sine', 44);
}

function render(t) {
  draw(t);
  const index = Math.min(4, Math.floor(t / 3));
  const local = t - index * 3;
  scenes.forEach((scene) => {
    scene.style.opacity = 0;
    scene.classList.remove('active');
  });
  const scene = scenes[index];
  scene.classList.add('active');
  const enter = ease(local / 0.27);
  const leave = index === 4 ? 1 : clamp((3 - local) / 0.18);
  scene.style.opacity = enter * leave;
  const pulse = Math.pow(1 - (t * 2 % 1), 4);
  const scale = 0.78 + 0.22 * enter + 0.015 * pulse;
  const dx = index === 0 && local < 0.5 ? Math.sin(local * 100) * 3 : 0;
  scene.style.transform = `translate(${dx}%,${(1 - enter) * 6}%) scale(${scale})`;

  $('phone').style.transform = `rotate(${-8 + Math.sin(t * 2) * 4}deg) translateY(${Math.sin(t * 3) * 2}%)`;
  $('heart').style.transform = `scale(${1 + pulse * 0.14})`;

  if (index === 3) {
    const n = Math.min(2, Math.floor(local));
    const word = $('word');
    word.textContent = ['FLIRT.', 'MEET.', 'CONNECT.'][n];
    word.style.fontSize = n === 2 ? '13cqw' : '17cqw';
    word.style.color = n === 1 ? 'white' : '#ff197c';
    word.style.transform = `scale(${0.72 + 0.28 * ease((local % 1) / 0.18)})`;
  }

  $('stamp').style.display = index === 4 ? 'none' : 'block';
  $('bar').style.width = `${t / 15 * 100}%`;
  $('time').textContent = `0:${String(Math.floor(t)).padStart(2, '0')} / 0:15`;
}

function tick(now) {
  const t = Math.min(15, (now - startTime) / 1000);
  render(t);
  if (t < 15) raf = requestAnimationFrame(tick);
}

function play() {
  cancelAnimationFrame(raf);
  $('intro').style.display = 'none';
  try { music(); } catch (error) { console.warn('Audio unavailable', error); }
  startTime = performance.now();
  render(0);
  raf = requestAnimationFrame(tick);
}

$('play').onclick = play;
$('replay').onclick = play;
$('mute').onclick = () => {
  muted = !muted;
  if (master && audio && audio.state !== 'closed') {
    master.gain.setTargetAtTime(muted ? 0 : 0.52, audio.currentTime, 0.02);
  }
  $('mute').textContent = muted ? 'SOUND OFF' : 'SOUND ON';
};
draw(0);

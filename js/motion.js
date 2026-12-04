// High-Refresh-Rate (60Hz / 120Hz / 144Hz / 240Hz+) & Low-End/Mobile Adaptive Motion Engine
// Zero DOM layout thrashing, batched Canvas 2D draw calls, zero GC churn, zero compositor flicker.

import { STAGES, stageEndPct } from './scoring.js';

// ============================================================================
// 0. Adaptive Device Capability Detector (Auto-Tunes for Low-End & Mobile)
// ============================================================================

export function detectPerformanceTier() {
  if (typeof window === 'undefined') return 'ultra';
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return 'lite';

  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 8;
  const isCoarse = window.matchMedia?.('(pointer: coarse)').matches || false;
  const isNarrow = window.innerWidth <= 768;

  if (cores <= 4 || mem <= 4 || isCoarse || isNarrow) return 'lite';
  return 'ultra';
}

// ============================================================================
// 1. Frame-Independent Damped Harmonic Spring (Identical feel at 60–360Hz+)
// ============================================================================

export class Spring {
  constructor(initial = 0, { stiffness = 320, damping = 28, precision = 0.001 } = {}) {
    this.value = initial;
    this.target = initial;
    this.velocity = 0;
    this.stiffness = stiffness;
    this.damping = damping;
    this.precision = precision;
  }

  setTarget(val) {
    this.target = val;
  }

  snap(val) {
    this.value = val;
    this.target = val;
    this.velocity = 0;
  }

  step(dtSec) {
    const clamped = Math.min(0.05, Math.max(0.001, dtSec));
    const subSteps = clamped > 0.016 ? 2 : 1;
    const h = clamped / subSteps;

    for (let i = 0; i < subSteps; i++) {
      const disp = this.value - this.target;
      const force = -this.stiffness * disp - this.damping * this.velocity;
      this.velocity += force * h;
      this.value += this.velocity * h;
    }

    if (Math.abs(this.velocity) < this.precision && Math.abs(this.value - this.target) < this.precision) {
      this.value = this.target;
      this.velocity = 0;
      return false;
    }
    return true;
  }
}

// ============================================================================
// 2. Spring-Animated Sliding Pill Indicator (Zero Sub-Pixel Jitter)
// ============================================================================

export class SlidingPill {
  constructor(container, itemSelector = '.active') {
    this.container = container;
    this.itemSelector = itemSelector;
    this.pill = document.createElement('span');
    this.pill.className = 'sliding-pill-glider';
    this.pill.setAttribute('aria-hidden', 'true');
    container.prepend(this.pill);

    this.xSpring = new Spring(0, { stiffness: 420, damping: 34, precision: 0.12 });
    this.wSpring = new Spring(0, { stiffness: 420, damping: 34, precision: 0.2 });
    this.initialized = false;
    this.lastX = -999;
    this.lastW = -999;
  }

  measure(instant = false) {
    const active = this.container.querySelector(this.itemSelector);
    if (!active) {
      this.pill.style.opacity = '0';
      return;
    }
    const cRect = this.container.getBoundingClientRect();
    const aRect = active.getBoundingClientRect();
    if (aRect.width === 0) return;

    const targetX = aRect.left - cRect.left - this.container.clientLeft + this.container.scrollLeft;
    const targetW = aRect.width;

    if (!this.initialized || instant) {
      this.xSpring.snap(targetX);
      this.wSpring.snap(targetW);
      this.initialized = true;
      this.applyTransform(true);
    } else {
      this.xSpring.setTarget(targetX);
      this.wSpring.setTarget(targetW);
    }
    this.pill.style.opacity = '1';
  }

  tick(dtSec) {
    if (!this.initialized) return;
    const m1 = this.xSpring.step(dtSec);
    const m2 = this.wSpring.step(dtSec);
    if (m1 || m2) this.applyTransform(false);
  }

  applyTransform(force = false) {
    const x = Math.round(this.xSpring.value * 4) / 4;
    const w = Math.round(Math.max(0, this.wSpring.value) * 2) / 2;
    if (force || Math.abs(x - this.lastX) >= 0.15) {
      this.lastX = x;
      this.pill.style.transform = `translate3d(${x}px, 0, 0)`;
    }
    if (force || Math.abs(w - this.lastW) >= 0.4) {
      this.lastW = w;
      this.pill.style.width = `${w}px`;
    }
  }
}

// ============================================================================
// 3. Batched High-DPI Canvas Waveform Renderer (3 Draw Calls vs 84!)
// ============================================================================

export class WaveformCanvasRenderer {
  constructor(canvas, tier = 'ultra') {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true });
    this.tier = tier;
    this.barCount = tier === 'lite' ? 64 : 84;
    this.barSprings = Array.from(
      { length: this.barCount },
      () => new Spring(0.28, { stiffness: 220, damping: 22 })
    );
    this.unlockedSpring = new Spring(STAGES[0].pctWidth, { stiffness: 280, damping: 28 });
    this.width = 640;
    this.height = 60;
    this.dpr = 1;
    this.hoverPct = -1;
    this.dirty = true;
    this.lastKey = '';
    this.lastPeaks = null;

    this.resize();
  }

  setQuality(tier) {
    if (this.tier === tier) return;
    this.tier = tier;
    const nextCount = tier === 'lite' ? 64 : 84;
    if (nextCount !== this.barCount) {
      this.barCount = nextCount;
      this.barSprings = Array.from(
        { length: this.barCount },
        () => new Spring(0.28, { stiffness: 220, damping: 22 })
      );
      if (this.lastPeaks) this.setPeaks(this.lastPeaks);
    }
    this.resize(true);
  }

  resize(force = false) {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const maxDpr = this.tier === 'lite' ? 1.5 : 2;
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const nextW = Math.round(rect.width * dpr);
    const nextH = Math.round(rect.height * dpr);
    if (!force && this.canvas.width === nextW && this.canvas.height === nextH) return;
    this.dpr = dpr;
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = nextW;
    this.canvas.height = nextH;
    this.dirty = true;
  }

  setPeaks(peaks) {
    if (!peaks || !peaks.length) return;
    this.lastPeaks = peaks;
    for (let i = 0; i < this.barCount; i++) {
      const srcIdx = Math.min(peaks.length - 1, Math.floor((i / this.barCount) * peaks.length));
      this.barSprings[i].setTarget(peaks[srcIdx]);
    }
    this.dirty = true;
  }

  setUnlockedStage(stageIndex, revealed = false) {
    const pct = revealed ? 100 : stageEndPct(stageIndex);
    this.unlockedSpring.setTarget(pct);
    this.dirty = true;
  }

  render({ dtSec, playheadPct = 0, isPlaying = false, theme = 'dark', style = 'studio', accentRgb = '250, 45, 85', energy = 0 }) {
    const ctx = this.ctx;
    if (!ctx || this.width < 10) return;

    let moving = this.unlockedSpring.step(dtSec);
    for (let i = 0; i < this.barCount; i++) {
      if (this.barSprings[i].step(dtSec)) moving = true;
    }

    const stateKey = `${isPlaying ? 1 : 0}|${theme}|${style}|${accentRgb}|${this.hoverPct.toFixed(1)}`;
    if (!isPlaying && !moving && !this.dirty && stateKey === this.lastKey) {
      return; // Zero GPU/CPU draw work when completely settled & idle!
    }
    this.dirty = false;
    this.lastKey = stateKey;

    const unlockedPct = this.unlockedSpring.value;
    const unlockedX = (unlockedPct / 100) * this.width;
    const playheadX = (playheadPct / 100) * this.width;
    const isLight = theme === 'light';
    const isArcade = style === 'arcade';

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    // Subtle illuminated unlocked runway tint
    const runwayGrad = ctx.createLinearGradient(0, 0, unlockedX, 0);
    runwayGrad.addColorStop(0, `rgba(${accentRgb}, ${isLight ? 0.14 : 0.15})`);
    runwayGrad.addColorStop(1, `rgba(${accentRgb}, 0.04)`);
    ctx.fillStyle = runwayGrad;
    ctx.fillRect(0, 0, unlockedX, this.height);

    // Subtle hover shimmer on unlocked region
    if (this.hoverPct >= 0 && this.hoverPct <= unlockedPct) {
      const hx = (this.hoverPct / 100) * this.width;
      ctx.fillStyle = isLight ? 'rgba(0,0,0,0.06)' : 'rgba(255,255,255,0.08)';
      ctx.fillRect(hx - 1, 4, 2, this.height - 8);
    }

    // Batched bar rendering: ONLY 3 GPU fill calls total (played, unlocked, locked)!
    const padX = 8;
    const usableW = this.width - padX * 2;
    const slotW = usableW / this.barCount;
    const barW = Math.max(1.8, slotW * (isArcade ? 0.68 : 0.56));
    const midY = this.height / 2;
    const maxBarH = this.height - 16;
    const useRound = !isArcade && typeof ctx.roundRect === 'function';

    const drawBucket = (bucket, fill) => {
      ctx.beginPath();
      let count = 0;
      for (let i = 0; i < this.barCount; i++) {
        const x = padX + i * slotW + (slotW - barW) * 0.5;
        const pct = ((x + barW * 0.5) / this.width) * 100;
        const isUnlocked = pct <= unlockedPct;
        const isPlayed = isPlaying && pct <= playheadPct;
        const b = isPlayed ? 0 : isUnlocked ? 1 : 2;
        if (b !== bucket) continue;

        const val = Math.max(0.1, Math.min(1, this.barSprings[i].value));
        let liveBoost = 1;
        if (isPlaying) {
          const dist = Math.abs(pct - playheadPct);
          if (dist < 4.5) liveBoost = 1 + (1 - dist / 4.5) * (0.16 + energy * 0.22);
        }
        const h = Math.max(4, Math.min(maxBarH, val * maxBarH * liveBoost));
        const y = midY - h * 0.5;

        if (useRound) {
          const r = Math.min(barW * 0.5, h * 0.5);
          ctx.roundRect(x, y, barW, h, r);
        } else {
          ctx.rect(x, y, barW, h);
        }
        count++;
      }
      if (count > 0) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
    };

    drawBucket(2, isLight ? 'rgba(15, 23, 42, 0.12)' : 'rgba(241, 245, 249, 0.12)');
    drawBucket(1, isLight ? 'rgba(15, 23, 42, 0.58)' : 'rgba(241, 245, 249, 0.7)');
    if (isPlaying) drawBucket(0, `rgba(${accentRgb}, 1)`);

    // Soft locked veil mask beyond unlocked boundary
    if (unlockedX < this.width) {
      const veilGrad = ctx.createLinearGradient(unlockedX, 0, this.width, 0);
      if (isLight) {
        veilGrad.addColorStop(0, 'rgba(245, 241, 243, 0.42)');
        veilGrad.addColorStop(1, 'rgba(245, 241, 243, 0.78)');
      } else {
        veilGrad.addColorStop(0, 'rgba(10, 10, 13, 0.35)');
        veilGrad.addColorStop(1, 'rgba(10, 10, 13, 0.72)');
      }
      ctx.fillStyle = veilGrad;
      ctx.fillRect(unlockedX, 0, this.width - unlockedX, this.height);
    }

    // Crisp stage milestone dividers (0.1s | 0.5s | 2s | 8s)
    let accPct = 0;
    ctx.fillStyle = isLight ? 'rgba(15, 23, 42, 0.16)' : 'rgba(255, 255, 255, 0.14)';
    for (let s = 0; s < STAGES.length - 1; s++) {
      accPct += STAGES[s].pctWidth;
      const tx = Math.round((accPct / 100) * this.width) + 0.5;
      ctx.fillRect(tx, 0, 1, this.height);
    }

    // Glowing unlocked edge hairline
    if (unlockedPct > 0 && unlockedPct < 100) {
      ctx.fillStyle = `rgba(${accentRgb}, 0.58)`;
      ctx.fillRect(unlockedX - 0.75, 4, 1.5, this.height - 8);
    }

    // Silky Glowing Sub-Pixel Playhead Cursor + Trail (Zero shadowBlur stall!)
    if (isPlaying && playheadX > 0) {
      const trailW = Math.min(playheadX, 34);
      const trailGrad = ctx.createLinearGradient(playheadX - trailW, 0, playheadX, 0);
      trailGrad.addColorStop(0, `rgba(${accentRgb}, 0)`);
      trailGrad.addColorStop(1, `rgba(${accentRgb}, 0.34)`);
      ctx.fillStyle = trailGrad;
      ctx.fillRect(playheadX - trailW, 0, trailW, this.height);

      ctx.fillStyle = `rgba(${accentRgb}, 0.35)`;
      ctx.fillRect(playheadX - 3.5, 2, 7, this.height - 4);
      ctx.fillStyle = isLight ? `rgba(${accentRgb}, 1)` : '#ffffff';
      ctx.fillRect(playheadX - 1.25, 3, 2.5, this.height - 6);
    }

    ctx.restore();
  }
}

// ============================================================================
// 4. Batched High-DPI Sonic Orb Visualizer (Precomputed Trig + Smart Idle!)
// ============================================================================

export class SonicOrbRenderer {
  constructor(canvas, tier = 'ultra') {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true });
    this.size = 300;
    this.tier = tier;
    this.phase = 0;
    this.energySpring = new Spring(0, { stiffness: 180, damping: 18 });
    this.ripples = [];
    this.idleAccum = 0;
    this.lastStateKey = '';
    this.dirty = true;

    this.configureTier(tier);
  }

  configureTier(tier) {
    this.tier = tier;
    this.count = tier === 'lite' ? 48 : 64;
    const maxDpr = tier === 'lite' ? 1.5 : 2;
    this.dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const px = Math.round(this.size * this.dpr);
    if (this.canvas.width !== px || this.canvas.height !== px) {
      this.canvas.width = px;
      this.canvas.height = px;
    }

    // Pre-compute unit circle vectors ONCE — zero Math.cos/Math.sin in rAF!
    this.cosTable = new Float32Array(this.count);
    this.sinTable = new Float32Array(this.count);
    this.binLevels = new Float32Array(this.count);
    for (let i = 0; i < this.count; i++) {
      const theta = (i / this.count) * Math.PI * 2 - Math.PI / 2;
      this.cosTable[i] = Math.cos(theta);
      this.sinTable[i] = Math.sin(theta);
    }
    this.dirty = true;
  }

  setQuality(tier) {
    if (this.tier !== tier) this.configureTier(tier);
  }

  triggerRipple(colorRgb = '250, 45, 85') {
    this.ripples.push({ r: 58, alpha: 0.75, speed: 175, rgb: colorRgb });
    if (this.tier !== 'lite') {
      this.ripples.push({ r: 54, alpha: 0.42, speed: 120, rgb: colorRgb });
    }
    this.dirty = true;
  }

  render({ dtSec, isPlaying, elapsedSec, targetDur, bins, energy, accentRgb = '250, 45, 85', style = 'studio', theme = 'dark' }) {
    const ctx = this.ctx;
    if (!ctx) return;

    this.phase += dtSec * (isPlaying ? 2.6 : 0.85);
    this.energySpring.setTarget(isPlaying ? energy : 0);
    const eMoving = this.energySpring.step(dtSec);
    const e = this.energySpring.value;

    const stateKey = `${isPlaying ? 1 : 0}|${theme}|${style}|${accentRgb}`;
    const isActiveMotion = isPlaying || this.ripples.length > 0 || eMoving || e > 0.005 || this.dirty || stateKey !== this.lastStateKey;

    // Smart Idle Throttle: Full native 60–240Hz+ when playing/rippling; gentle 24fps breathe when completely idle!
    if (!isActiveMotion) {
      this.idleAccum += dtSec;
      const idleInterval = this.tier === 'lite' ? 0.065 : 0.04;
      if (this.idleAccum < idleInterval) return;
      this.idleAccum = 0;
    } else {
      this.idleAccum = 0;
      this.dirty = false;
      this.lastStateKey = stateKey;
    }

    const cx = this.size / 2;
    const cy = this.size / 2;
    const isLight = theme === 'light';
    const isArcade = style === 'arcade';

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.size, this.size);

    // Soft inner acoustic aura behind the disc
    const auraR = 64 + e * 38;
    const aura = ctx.createRadialGradient(cx, cy, 42, cx, cy, auraR + 34);
    aura.addColorStop(0, `rgba(${accentRgb}, ${isPlaying ? 0.24 + e * 0.22 : 0.09})`);
    aura.addColorStop(1, `rgba(${accentRgb}, 0)`);
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(cx, cy, auraR + 34, 0, Math.PI * 2);
    ctx.fill();

    // Expanding shockwave ripples
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rp = this.ripples[i];
      rp.r += rp.speed * dtSec;
      rp.alpha -= 1.35 * dtSec;
      if (rp.alpha <= 0.01) {
        this.ripples.splice(i, 1);
        continue;
      }
      ctx.beginPath();
      ctx.arc(cx, cy, rp.r, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${rp.rgb}, ${rp.alpha.toFixed(3)})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Pre-computed trig + 3-bucket alpha batching (3 GPU strokes vs 64!)
    const count = this.count;
    const innerR = 72;
    const smoothK = Math.min(1, dtSec * 18);
    ctx.lineWidth = isArcade ? 3.2 : 2.2;
    ctx.lineCap = isArcade ? 'butt' : 'round';

    for (let i = 0; i < count; i++) {
      let targetMag = 0.07 + Math.sin(this.phase * 1.4 + i * 0.28) * 0.035;
      if (isPlaying && bins) {
        const bIdx = Math.floor((i / count) * 42) + 2;
        const raw = (bins[bIdx] || 0) / 255;
        targetMag = Math.max(0.09, Math.pow(raw, 1.1));
      } else if (isPlaying) {
        targetMag = 0.24 + Math.abs(Math.sin(this.phase * 3.8 + i * 0.5)) * 0.42;
      }
      this.binLevels[i] += (targetMag - this.binLevels[i]) * smoothK;
    }

    if (!isPlaying) {
      // Single ultra-fast batched stroke while idle!
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        const len = 5 + this.binLevels[i] * 11;
        const cos = this.cosTable[i];
        const sin = this.sinTable[i];
        ctx.moveTo(cx + cos * innerR, cy + sin * innerR);
        ctx.lineTo(cx + cos * (innerR + len), cy + sin * (innerR + len));
      }
      ctx.strokeStyle = `rgba(${accentRgb}, ${isLight ? 0.34 : 0.28})`;
      ctx.stroke();
    } else {
      // 3 intensity buckets while playing (low / mid / peak) -> 3 strokes instead of 64!
      const alphas = [0.42, 0.72, 0.98];
      for (let b = 0; b < 3; b++) {
        ctx.beginPath();
        let hasAny = false;
        for (let i = 0; i < count; i++) {
          const mag = this.binLevels[i];
          const bucket = mag < 0.3 ? 0 : mag < 0.62 ? 1 : 2;
          if (bucket !== b) continue;
          const len = 5 + mag * 46;
          const cos = this.cosTable[i];
          const sin = this.sinTable[i];
          ctx.moveTo(cx + cos * innerR, cy + sin * innerR);
          ctx.lineTo(cx + cos * (innerR + len), cy + sin * (innerR + len));
          hasAny = true;
        }
        if (hasAny) {
          ctx.strokeStyle = `rgba(${accentRgb}, ${alphas[b]})`;
          ctx.stroke();
        }
      }
    }

    // Subtle orbital ring guide
    ctx.beginPath();
    ctx.arc(cx, cy, 65, 0, Math.PI * 2);
    ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.09)';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Precision sweeping circular clip progress arc (2-pass GPU-fast glow!)
    if (isPlaying && targetDur > 0) {
      const frac = Math.min(1, Math.max(0, elapsedSec / targetDur));
      const startA = -Math.PI / 2;
      const endA = startA + frac * Math.PI * 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy, 65, startA, endA);
      ctx.strokeStyle = `rgba(${accentRgb}, 0.28)`;
      ctx.lineWidth = 7.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, cy, 65, startA, endA);
      ctx.strokeStyle = `rgba(${accentRgb}, 1)`;
      ctx.lineWidth = 3.2;
      ctx.stroke();
    }

    ctx.restore();
  }
}

// ============================================================================
// 5. Magnetic Hover Pull & 3D Parallax Artwork Card (Desktop Pointer Only)
// ============================================================================

export function attachMagneticPull(el, maxOffset = 7) {
  if (!el || window.matchMedia('(pointer: coarse)').matches || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return;
  }
  el.addEventListener('pointermove', (e) => {
    const r = el.getBoundingClientRect();
    const nx = ((e.clientX - r.left) / r.width - 0.5) * 2;
    const ny = ((e.clientY - r.top) / r.height - 0.5) * 2;
    el.style.setProperty('--mag-x', `${(nx * maxOffset).toFixed(2)}px`);
    el.style.setProperty('--mag-y', `${(ny * maxOffset).toFixed(2)}px`);
  });
  el.addEventListener('pointerleave', () => {
    el.style.setProperty('--mag-x', '0px');
    el.style.setProperty('--mag-y', '0px');
  });
}

export function attach3dTilt(el, maxDeg = 10) {
  if (!el || window.matchMedia('(pointer: coarse)').matches || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return;
  }
  el.addEventListener('pointermove', (e) => {
    const r = el.getBoundingClientRect();
    const nx = ((e.clientX - r.left) / r.width - 0.5) * 2;
    const ny = ((e.clientY - r.top) / r.height - 0.5) * 2;
    const shiftX = el.classList.contains('show-vinyl') ? (window.innerWidth <= 720 ? '-12px' : '-15px') : '0px';
    el.style.transform = `translate3d(${shiftX}, 0, 0) perspective(700px) rotateY(${(nx * maxDeg).toFixed(2)}deg) rotateX(${(-ny * maxDeg).toFixed(2)}deg) scale3d(1.03, 1.03, 1)`;
  });
  el.addEventListener('pointerleave', () => {
    el.style.transform = '';
  });
}

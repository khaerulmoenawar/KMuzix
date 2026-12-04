// Studio-Grade Web Audio Engine for KMuzix
// - Sample-accurate 0.1s / 0.5s / 2s / 8s / 15s / 30s playback via AudioBufferSourceNode
// - Monotonic playback request token eliminates async overlap & stale-round audio races
// - Real PCM RMS onset detection for "Smart Cue" (zero silent 0.1s intros!)
// - Real decoded 72-bar waveform peaks + live FFT AnalyserNode for radial visualizer & reactive spotlight
// - Raw ArrayBuffer pre-fetching even before first gesture + automatic Apple CDN refresh fallback
// - Synthesized zero-latency Studio & Arcade UI SFX

import { lookupTrackById } from './itunes.js';

class StudioAudioEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.analyser = null;
    this.freqData = null;

    this.volume = 0.82;
    this.sfxEnabled = true;
    this.style = 'studio'; // 'studio' | 'arcade'

    // Decoded buffer cache: trackKey -> { buffer, smartCueOffset, peaks15Smart, peaks15Start, peaksFull, duration }
    this.cache = new Map();
    this.inflight = new Map();
    // Raw ArrayBuffer pre-warm cache before AudioContext unlocks
    this.rawPrefetch = new Map();

    // Active clip playback state
    this.activeSource = null;
    this.activeGain = null;
    this.fallbackAudio = null;
    this.fallbackTimer = null;

    // Monotonic sequence token to cancel stale async playSlice calls cleanly
    this._playSeq = 0;

    this.isPlaying = false;
    this.playStartCtxTime = 0;
    this.playOffsetSec = 0;
    this.playDurationSec = 0;
    this.playMode = 'clue'; // 'clue' | 'preview'
    this.onEndedCallback = null;
  }

  _trackKey(track) {
    if (!track) return '';
    return String(track.id || track.previewUrl || '');
  }

  isTrackCached(track) {
    const key = this._trackKey(track);
    return Boolean(key && this.cache.has(key));
  }

  _putCache(key, entry) {
    if (this.cache.has(key)) this.cache.delete(key);
    while (this.cache.size >= 18) {
      const oldestKey = this.cache.keys().next().value;
      this.cache.delete(oldestKey);
    }
    this.cache.set(key, entry);
  }

  ensureContext() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.78;
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);

      this.masterGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  async _safeResumeContext(ctx, timeoutMs = 450) {
    if (!ctx || ctx.state === 'running') return true;
    try {
      await Promise.race([
        ctx.resume(),
        new Promise((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
    } catch {}
    return ctx.state === 'running';
  }

  setVolume(val) {
    this.volume = Math.max(0, Math.min(1, Number(val)));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
    }
    if (this.fallbackAudio) {
      this.fallbackAudio.volume = this.volume;
    }
  }

  setSfxEnabled(flag) {
    this.sfxEnabled = Boolean(flag);
  }

  setStyle(style) {
    this.style = style === 'arcade' ? 'arcade' : 'studio';
  }

  // Analyze PCM buffer to find exact musical onset (avoids dead silence in 0.1s clips!)
  computeSmartCueOffset(buffer) {
    const data = buffer.getChannelData(0);
    const sr = buffer.sampleRate;
    const winSize = Math.floor(sr * 0.02); // 20ms RMS window
    const maxScanSamples = Math.min(data.length, Math.floor(sr * 8));

    // Find peak RMS in first 8s so threshold scales cleanly to quiet vs loud masters
    let maxRms = 0;
    for (let i = 0; i < maxScanSamples - winSize; i += winSize) {
      let sum = 0;
      for (let j = 0; j < winSize; j++) {
        const s = data[i + j];
        sum += s * s;
      }
      const rms = Math.sqrt(sum / winSize);
      if (rms > maxRms) maxRms = rms;
    }

    const threshold = Math.max(0.035, maxRms * 0.22);
    for (let i = 0; i < maxScanSamples - winSize; i += Math.floor(winSize / 2)) {
      let sum = 0;
      for (let j = 0; j < winSize; j++) {
        const s = data[i + j];
        sum += s * s;
      }
      const rms = Math.sqrt(sum / winSize);
      if (rms >= threshold) {
        // Keep a tiny 10ms pre-roll before transient so attack sounds crisp and natural
        const sec = Math.max(0, i / sr - 0.01);
        return Math.min(sec, Math.max(0, buffer.duration - 15.2));
      }
    }
    return 0;
  }

  computePeaks(buffer, startSec, spanSec, barCount = 72) {
    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
    const sr = buffer.sampleRate;
    const startSample = Math.floor(startSec * sr);
    const totalSamples = Math.min(ch0.length - startSample, Math.floor(spanSec * sr));
    if (totalSamples <= 0) return new Array(barCount).fill(0.2);

    const step = Math.max(1, Math.floor(totalSamples / barCount));
    const raw = new Array(barCount).fill(0);
    let maxVal = 0.001;

    for (let b = 0; b < barCount; b++) {
      const from = startSample + b * step;
      const to = Math.min(ch0.length, from + step);
      const stride = Math.max(1, Math.floor((to - from) / 64));
      let sumSq = 0;
      let n = 0;
      for (let i = from; i < to; i += stride) {
        const v = (Math.abs(ch0[i]) + Math.abs(ch1[i])) * 0.5;
        sumSq += v * v;
        n++;
      }
      const rms = n ? Math.sqrt(sumSq / n) : 0;
      raw[b] = rms;
      if (rms > maxVal) maxVal = rms;
    }

    return raw.map((v) => Math.max(0.1, Math.min(1, Math.pow(v / maxVal, 0.72))));
  }

  async _fetchAudioBytes(targetUrl) {
    if (!targetUrl) return null;
    const res = await fetch(targetUrl, { mode: 'cors' });
    if (!res.ok) return null;
    return res.arrayBuffer();
  }

  async loadTrack(track) {
    if (!track) throw new Error('No track');
    const key = this._trackKey(track);
    if (this.cache.has(key)) return this.cache.get(key);
    if (this.inflight.has(key)) return this.inflight.get(key);

    const promise = (async () => {
      let url = track.previewUrl;
      let arrayBuf = null;

      // Consume pre-warmed ArrayBuffer if already fetched before first gesture
      if (this.rawPrefetch.has(key)) {
        arrayBuf = this.rawPrefetch.get(key);
        this.rawPrefetch.delete(key);
      }

      if (!arrayBuf) {
        try {
          arrayBuf = await this._fetchAudioBytes(url);
        } catch {
          arrayBuf = null;
        }
      }

      // If cached Apple CDN URL failed/expired, auto-refresh live by permanent numeric trackId!
      if (!arrayBuf && track.id && /^\d+$/.test(String(track.id))) {
        const fresh = await lookupTrackById(track.id);
        if (fresh?.previewUrl) {
          url = fresh.previewUrl;
          track.previewUrl = fresh.previewUrl;
          if (!track.artwork && fresh.artwork) track.artwork = fresh.artwork;
          try {
            arrayBuf = await this._fetchAudioBytes(url);
          } catch {
            arrayBuf = null;
          }
        }
      }

      if (!arrayBuf) {
        // Fallback metadata for HTML5 <audio> element mode (do NOT permanently cache transient network error)
        if (!url) throw new Error('No previewUrl available');
        return {
          buffer: null,
          fallbackUrl: url,
          smartCueOffset: 0,
          duration: 30,
          peaks15Smart: this.syntheticPeaks(track.id || 1, 72),
          peaks15Start: this.syntheticPeaks((track.id || 1) + 7, 72),
          peaksFull: this.syntheticPeaks((track.id || 1) + 19, 80),
        };
      }

      const ctx = this.ensureContext();
      try {
        // Decode audio data (clone buffer because decodeAudioData detaches ArrayBuffer)
        const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
        const smartCueOffset = this.computeSmartCueOffset(decoded);
        const entry = {
          buffer: decoded,
          fallbackUrl: url,
          smartCueOffset,
          duration: decoded.duration,
          peaks15Smart: this.computePeaks(decoded, smartCueOffset, 15, 72),
          peaks15Start: this.computePeaks(decoded, 0, 15, 72),
          peaksFull: this.computePeaks(decoded, 0, decoded.duration, 80),
        };
        this._putCache(key, entry);
        return entry;
      } catch {
        const entry = {
          buffer: null,
          fallbackUrl: url,
          smartCueOffset: 0,
          duration: 30,
          peaks15Smart: this.syntheticPeaks(track.id || 1, 72),
          peaks15Start: this.syntheticPeaks((track.id || 1) + 7, 72),
          peaksFull: this.syntheticPeaks((track.id || 1) + 19, 80),
        };
        this._putCache(key, entry);
        return entry;
      }
    })();

    this.inflight.set(key, promise);
    try {
      return await promise;
    } finally {
      this.inflight.delete(key);
    }
  }

  preloadTrack(track) {
    if (!track || !track.previewUrl) return;
    const key = this._trackKey(track);
    if (!key || this.cache.has(key) || this.inflight.has(key)) return;
    if (this.ctx) {
      this.loadTrack(track).catch(() => {});
      return;
    }
    // Pre-warm network bytes even before the user unlocks AudioContext!
    if (this.rawPrefetch.has(key)) return;
    this._fetchAudioBytes(track.previewUrl)
      .then((buf) => {
        if (!buf || this.cache.has(key)) return;
        while (this.rawPrefetch.size >= 6) {
          const oldest = this.rawPrefetch.keys().next().value;
          this.rawPrefetch.delete(oldest);
        }
        this.rawPrefetch.set(key, buf);
      })
      .catch(() => {});
  }

  syntheticPeaks(seed, count) {
    let x = Number(String(seed).replace(/\D/g, '')) || 42;
    const out = [];
    for (let i = 0; i < count; i++) {
      x = (x * 1664525 + 1013904223) >>> 0;
      out.push(0.2 + ((x % 1000) / 1000) * 0.72);
    }
    return out;
  }

  stop() {
    this._playSeq += 1;
    if (this.activeSource) {
      try {
        this.activeSource.onended = null;
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {}
      this.activeSource = null;
    }
    if (this.activeGain) {
      try {
        this.activeGain.disconnect();
      } catch {}
      this.activeGain = null;
    }
    if (this.fallbackTimer) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
    if (this.fallbackAudio) {
      try {
        this.fallbackAudio.onended = null;
        this.fallbackAudio.pause();
      } catch {}
    }
    this.isPlaying = false;
    this.onEndedCallback = null;
  }

  async playSlice(track, { durationSec, cueMode = 'smart', mode = 'clue', startAtSec = null, relativeOffsetSec = 0, onEnded = null } = {}) {
    this.stop();
    const mySeq = this._playSeq;

    const ctx = this.ensureContext();
    const resumed = await this._safeResumeContext(ctx, 450);
    if (mySeq !== this._playSeq) return null;

    const loaded = await this.loadTrack(track);
    if (mySeq !== this._playSeq) return null;

    if (loaded.buffer && resumed) {
      const buf = loaded.buffer;
      const cueOrigin = mode === 'preview' ? 0 : cueMode === 'smart' ? loaded.smartCueOffset : 0;
      const baseOffset =
        startAtSec !== null
          ? Math.max(0, Math.min(buf.duration - 0.08, startAtSec))
          : Math.max(0, Math.min(buf.duration - 0.08, cueOrigin + Math.max(0, relativeOffsetSec || 0)));

      const maxAvail = Math.max(0.08, buf.duration - baseOffset);
      const requestedDur =
        mode === 'clue' && relativeOffsetSec > 0 && durationSec
          ? Math.max(0.08, durationSec - relativeOffsetSec)
          : durationSec || maxAvail;
      const dur = Math.min(requestedDur, maxAvail);

      const src = ctx.createBufferSource();
      src.buffer = buf;

      // Smooth anti-click micro-envelope so 0.1s sounds crystalline
      const env = ctx.createGain();
      const now = ctx.currentTime + 0.008;
      const fadeIn = dur <= 0.15 ? 0.004 : 0.008;
      const fadeOut = dur <= 0.15 ? 0.01 : 0.025;

      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(1.0, now + fadeIn);
      env.gain.setValueAtTime(1.0, Math.max(now + fadeIn, now + dur - fadeOut));
      env.gain.linearRampToValueAtTime(0.0001, now + dur);

      src.connect(env);
      env.connect(this.masterGain);

      this.activeSource = src;
      this.activeGain = env;
      this.isPlaying = true;
      this.playMode = mode;
      this.playStartCtxTime = now;
      this.playOffsetSec = mode === 'preview' ? baseOffset : Math.max(0, relativeOffsetSec || 0);
      this.playDurationSec = dur;
      this.onEndedCallback = onEnded;

      src.onended = () => {
        try {
          src.disconnect();
          env.disconnect();
        } catch {}
        if (this.activeSource === src) {
          this.isPlaying = false;
          this.activeSource = null;
          this.activeGain = null;
          const cb = this.onEndedCallback;
          this.onEndedCallback = null;
          if (cb) cb();
        }
      };

      src.start(now, baseOffset, dur + 0.005);
      return loaded;
    }

    if (loaded.buffer && !resumed) {
      // Autoplay blocked by browser policy (non-gesture call); let UI fall back to idle gracefully
      const err = new Error('AUTOPLAY_BLOCKED');
      err.code = 'AUTOPLAY_BLOCKED';
      throw err;
    }

    // Graceful HTML5 <audio> fallback (metadata-safe seek + accurate remaining duration)
    if (!this.fallbackAudio) {
      this.fallbackAudio = new Audio();
      this.fallbackAudio.preload = 'auto';
    }
    const audio = this.fallbackAudio;
    audio.volume = this.volume;

    const needsSrcChange = audio.src !== loaded.fallbackUrl;
    if (needsSrcChange) {
      audio.src = loaded.fallbackUrl;
      await new Promise((resolve) => {
        if (audio.readyState >= 1) return resolve();
        const done = () => {
          audio.removeEventListener('loadedmetadata', done);
          audio.removeEventListener('error', done);
          resolve();
        };
        audio.addEventListener('loadedmetadata', done, { once: true });
        audio.addEventListener('error', done, { once: true });
        setTimeout(done, 2500);
      });
      if (mySeq !== this._playSeq) return null;
    }

    const mediaDur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : loaded.duration || 30;
    const offset =
      startAtSec !== null
        ? Math.max(0, Math.min(mediaDur - 0.1, startAtSec))
        : Math.max(0, Math.min(mediaDur - 0.1, relativeOffsetSec || 0));
    try {
      audio.currentTime = offset;
    } catch {}

    const maxRemain = Math.max(0.08, mediaDur - offset);
    const requestedDur =
      mode === 'clue' && relativeOffsetSec > 0 && durationSec
        ? Math.max(0.08, durationSec - relativeOffsetSec)
        : durationSec || maxRemain;
    const dur = Math.min(requestedDur, maxRemain);

    this.isPlaying = true;
    this.playMode = mode;
    this.playStartCtxTime = performance.now() / 1000;
    this.playOffsetSec = mode === 'preview' ? offset : Math.max(0, relativeOffsetSec || 0);
    this.playDurationSec = dur;
    this.onEndedCallback = onEnded;

    const finishFallback = () => {
      if (mySeq !== this._playSeq) return;
      if (this.fallbackTimer) {
        clearTimeout(this.fallbackTimer);
        this.fallbackTimer = null;
      }
      if (this.isPlaying) {
        audio.pause();
        this.isPlaying = false;
        const cb = this.onEndedCallback;
        this.onEndedCallback = null;
        if (cb) cb();
      }
    };

    audio.onended = finishFallback;
    await audio.play();
    if (mySeq !== this._playSeq) {
      audio.pause();
      return null;
    }
    this.playStartCtxTime = performance.now() / 1000;
    this.fallbackTimer = setTimeout(finishFallback, Math.round(dur * 1000));

    return loaded;
  }

  // Returns current elapsed playback time in seconds within the playing window
  getElapsedSec() {
    if (!this.isPlaying) return 0;
    if (this.activeSource && this.ctx) {
      const e = Math.max(0, this.ctx.currentTime - this.playStartCtxTime);
      return Math.min(this.playDurationSec, e);
    }
    if (this.fallbackAudio) {
      const e = Math.max(0, performance.now() / 1000 - this.playStartCtxTime);
      return Math.min(this.playDurationSec, e);
    }
    return 0;
  }

  // Live FFT spectrum & RMS energy [0..1] for 60–240Hz ring visualizer + reactive spotlight
  getLiveAudioMetrics() {
    if (!this.isPlaying || !this.analyser || !this.freqData) {
      return { energy: 0, bass: 0, bins: null };
    }
    this.analyser.getByteFrequencyData(this.freqData);
    let total = 0;
    let bass = 0;
    const len = this.freqData.length;
    for (let i = 0; i < len; i++) {
      const v = this.freqData[i] / 255;
      total += v;
      if (i < 12) bass += v;
    }
    return {
      energy: Math.min(1, (total / len) * 2.1),
      bass: Math.min(1, (bass / 12) * 1.3),
      bins: this.freqData,
    };
  }

  // Tactile synthesized UI SFX (zero audio files, ultra crisp!)
  playSfx(type, { streak = 0 } = {}) {
    if (!this.sfxEnabled) return;
    try {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') return;
      const now = ctx.currentTime;
      const isArcade = this.style === 'arcade';
      const vol = Math.min(0.28, this.volume * 0.28);
      if (vol <= 0.005) return;

      const tone = (freq, startOffset, dur, wave = 'sine', gainMult = 1, endFreq = null) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = wave;
        osc.frequency.setValueAtTime(freq, now + startOffset);
        if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, now + startOffset + dur);
        g.gain.setValueAtTime(0.0001, now + startOffset);
        g.gain.linearRampToValueAtTime(vol * gainMult, now + startOffset + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + dur);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(now + startOffset);
        osc.stop(now + startOffset + dur + 0.02);
        osc.onended = () => {
          try {
            osc.disconnect();
            g.disconnect();
          } catch {}
        };
      };

      if (type === 'tick') {
        tone(isArcade ? 880 : 620, 0, 0.045, isArcade ? 'square' : 'triangle', 0.35, isArcade ? 1120 : 420);
      } else if (type === 'skip') {
        tone(isArcade ? 440 : 340, 0, 0.085, isArcade ? 'square' : 'sine', 0.42, isArcade ? 620 : 480);
      } else if (type === 'wrong') {
        tone(isArcade ? 210 : 185, 0, 0.14, isArcade ? 'sawtooth' : 'triangle', 0.56, 130);
        tone(isArcade ? 155 : 145, 0.07, 0.16, isArcade ? 'sawtooth' : 'sine', 0.42, 110);
      } else if (type === 'warm') {
        tone(523.25, 0, 0.11, isArcade ? 'square' : 'triangle', 0.5);
        tone(659.25, 0.085, 0.16, isArcade ? 'square' : 'triangle', 0.55);
      } else if (type === 'win') {
        // Gentle harmonic pitch lift as streak climbs (up to +4 semitones)
        const pitchMult = Math.pow(2, Math.min(streak, 8) * 0.5 / 12);
        const w = isArcade ? 'square' : 'triangle';
        tone(523.25 * pitchMult, 0, 0.14, w, 0.55);
        tone(659.25 * pitchMult, 0.08, 0.16, w, 0.55);
        tone(783.99 * pitchMult, 0.16, 0.22, w, 0.6);
        tone(1046.5 * pitchMult, 0.24, 0.38, 'sine', 0.65);
      } else if (type === 'instant') {
        // Special sparkling studio chord for 0.1s instinct nail!
        const notes = [523.25, 659.25, 783.99, 987.77, 1318.51, 1567.98];
        notes.forEach((f, i) => {
          tone(f, i * 0.055, 0.34, isArcade ? 'square' : 'triangle', 0.52);
        });
      } else if (type === 'lose') {
        tone(311.13, 0, 0.18, 'triangle', 0.48, 277.18);
        tone(246.94, 0.16, 0.32, 'sine', 0.48, 196.0);
      } else if (type === 'countdown') {
        tone(isArcade ? 520 : 440, 0, 0.08, isArcade ? 'square' : 'triangle', 0.48);
      } else if (type === 'go') {
        tone(659.25, 0, 0.1, isArcade ? 'square' : 'triangle', 0.52);
        tone(987.77, 0.06, 0.24, 'sine', 0.6);
      } else if (type === 'alert') {
        tone(740, 0, 0.09, 'triangle', 0.5);
        tone(587.33, 0.09, 0.16, 'triangle', 0.5);
      } else if (type === 'pop') {
        tone(760, 0, 0.05, 'sine', 0.26, 1080);
      }
    } catch {
      // Ignore if audio context not unlocked yet
    }
  }
}

export const audioEngine = new StudioAudioEngine();

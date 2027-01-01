/**
 * Qwen-SVG CodeAudio Web Audio Decoder & Cinema Audio Engine
 * Decodes declarative <cosine> and <band> elements embedded in #code-audio inside nguoi-dung-film.svg,
 * locked to 94 BPM (30.638s loop, B minor), with optional custom MP3/WAV playback & real-time beat analyser.
 */

export const FILM_BPM = 94;
export const FILM_DURATION = 30.638;
export const FILM_BEATS = 48;
export const EXACT_BEAT_SEC = FILM_DURATION / FILM_BEATS; // 0.6382916667s

export const ACTS = [
  { id: 1, roman: "I", name: "Lối Cũ", start: 0.0, end: 7.6595, subtitle: "Có một lối cũ chiều vàng, nơi hai bóng hình từng đứng cạnh nhau." },
  { id: 2, roman: "II", name: "Mây Trôi", start: 7.6595, end: 15.319, subtitle: "Mây trôi ngang mùa nhớ chưa đầy, người đi xa để lại tán cây lặng im." },
  { id: 3, roman: "III", name: "Người Dưng Giữa Mưa", start: 15.319, end: 22.9785, subtitle: "Giữa phố mưa đèn vàng lấp lánh, ta lướt qua nhau như hai người dưng." },
  { id: 4, roman: "IV", name: "Bình Yên Phía Trước", start: 22.9785, end: 30.638, subtitle: "Gửi lại cơn mưa một lời bình yên, rồi nắng mai lại lên trên lối cũ." },
];

// Fallback Bm–G–D–A–Em–F#m score when SVG is loaded via <object> (file:// fallback)
function buildFallbackScore() {
  const bar = FILM_DURATION / 12;
  const chords = [
    { root: 61.74, pad: [246.94, 293.66, 369.99], piano: [493.88, 739.99] }, // Bm
    { root: 49.00, pad: [196.00, 246.94, 293.66], piano: [392.00, 587.33] }, // G
    { root: 73.42, pad: [220.00, 293.66, 369.99], piano: [440.00, 739.99] }, // D
    { root: 55.00, pad: [220.00, 277.18, 329.63], piano: [440.00, 659.26] }, // A
    { root: 41.20, pad: [196.00, 246.94, 329.63], piano: [392.00, 659.26] }, // Em
    { root: 46.25, pad: [220.00, 277.18, 369.99], piano: [440.00, 739.99] }, // F#m
  ];
  const cosines = [];
  for (let i = 0; i < 12; i++) {
    const ch = chords[i % chords.length];
    const t0 = i * bar;
    ch.pad.forEach((f, idx) => {
      cosines.push({ start: t0, dur: bar, freq: f, amp: 0.026 - idx * 0.005, voice: "pad", attack: 0.14, release: 0.32 });
    });
    cosines.push({ start: t0, dur: bar * 0.44, freq: ch.piano[0], amp: 0.082, voice: "piano", attack: 0.008, release: 0.45 });
    cosines.push({ start: t0 + bar * 0.5, dur: bar * 0.44, freq: ch.piano[1], amp: 0.056, voice: "piano", attack: 0.008, release: 0.45 });
    cosines.push({ start: t0, dur: bar * 0.88, freq: ch.root, amp: 0.042, voice: "bass", attack: 0.04, release: 0.28 });
  }
  for (let b = 24; b < 36; b++) {
    cosines.push({ start: b * EXACT_BEAT_SEC, dur: 0.09, freq: 55, amp: 0.04, voice: "kick", attack: 0.002, release: 0.085 });
  }
  const bands = [
    { start: 0, dur: 7.6595, low: 180, high: 1200, amp: 0.012, kind: "wind" },
    { start: 7.6595, dur: 7.6595, low: 550, high: 7200, amp: 0.028, kind: "rain" },
    { start: 15.319, dur: 7.6595, low: 700, high: 8800, amp: 0.042, kind: "rain" },
    { start: 22.9785, dur: 7.6595, low: 140, high: 1400, amp: 0.01, kind: "wind" },
  ];
  return { bpm: FILM_BPM, duration: FILM_DURATION, key: "Bm", cosines, bands, source: "fallback-score" };
}

export function parseCodeAudioFromSvg(svgEl) {
  if (!svgEl) return buildFallbackScore();
  const group = svgEl.querySelector("#code-audio");
  if (!group) return buildFallbackScore();

  const bpm = Number(group.getAttribute("data-bpm")) || FILM_BPM;
  const duration = Number(group.getAttribute("data-duration")) || FILM_DURATION;
  const key = group.getAttribute("data-key") || "Bm";

  const cosines = [];
  for (const el of group.querySelectorAll("cosine")) {
    const start = Number(el.getAttribute("start"));
    const dur = Number(el.getAttribute("dur"));
    const freq = Number(el.getAttribute("freq"));
    const amp = Number(el.getAttribute("amp")) || 0.05;
    const voice = (el.getAttribute("voice") || "piano").toLowerCase();
    const attack = Number(el.getAttribute("data-attack")) || 0.01;
    const release = Number(el.getAttribute("data-release")) || 0.25;
    if (Number.isFinite(start) && Number.isFinite(dur) && Number.isFinite(freq)) {
      cosines.push({
        start,
        dur,
        freq,
        amp,
        voice: voice === "bass" && dur <= 0.12 ? "kick" : voice,
        attack,
        release,
      });
    }
  }

  const bands = [];
  for (const el of group.querySelectorAll("band")) {
    const start = Number(el.getAttribute("start"));
    const dur = Number(el.getAttribute("dur"));
    const low = Number(el.getAttribute("low")) || 400;
    const high = Number(el.getAttribute("high")) || 4000;
    const amp = Number(el.getAttribute("amp")) || 0.02;
    const kind = (el.getAttribute("kind") || "rain").toLowerCase();
    if (Number.isFinite(start) && Number.isFinite(dur)) {
      bands.push({ start, dur, low, high, amp, kind });
    }
  }

  if (cosines.length === 0) return buildFallbackScore();
  return { bpm, duration, key, cosines, bands, source: "svg-code-audio" };
}

export class CinemaAudioEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.rainGain = null;
    this.analyser = null;
    this.noiseBuffer = null;
    this.score = buildFallbackScore();
    this.volume = 0.85;
    this.rainLevel = 0.85;
    this.mode = "synth"; // "synth" | "custom"
    this.playing = false;
    this.loopOffsetSec = 0;
    this.startCtxTime = 0;
    this.schedulerId = null;
    this.lastScheduledSec = -1;
    this.activeNodes = new Set();

    // Optional custom MP3/WAV element
    this.customAudioEl = null;
    this.customSourceNode = null;
    this.customObjectUrl = null;
    this.customFileName = null;
  }

  loadScoreFromSvg(svgEl) {
    this.score = parseCodeAudioFromSvg(svgEl);
    return this.score;
  }

  _ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;

      this.rainGain = this.ctx.createGain();
      this.rainGain.gain.value = this.rainLevel;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.8;

      this.rainGain.connect(this.masterGain);
      this.masterGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);

      // 3-second pink-ish stereo noise buffer for <band> rain & wind
      const sr = this.ctx.sampleRate;
      const len = sr * 3;
      this.noiseBuffer = this.ctx.createBuffer(2, len, sr);
      for (let ch = 0; ch < 2; ch++) {
        const data = this.noiseBuffer.getChannelData(ch);
        let b0 = 0, b1 = 0, b2 = 0;
        for (let i = 0; i < len; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.997 * b0 + white * 0.029;
          b1 = 0.985 * b1 + white * 0.032;
          b2 = 0.950 * b2 + white * 0.048;
          data[i] = (b0 + b1 + b2 + white * 0.18) * 0.55;
        }
      }
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume();
    }
  }

  _stopActiveSynthNodes() {
    for (const node of this.activeNodes) {
      try {
        node.stop?.();
        node.disconnect?.();
      } catch {
        // ignore already stopped
      }
    }
    this.activeNodes.clear();
  }

  _scheduleCosine(ev, whenCtx) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();

    const boost = ev.voice === "piano" ? 2.4 : ev.voice === "pad" ? 1.9 : ev.voice === "kick" ? 5.2 : 2.3;
    const peak = Math.min(0.42, ev.amp * boost);

    if (ev.voice === "kick") {
      osc.type = "sine";
      osc.frequency.setValueAtTime(115, whenCtx);
      osc.frequency.exponentialRampToValueAtTime(42, whenCtx + 0.085);
      filter.type = "lowpass";
      filter.frequency.value = 180;
    } else if (ev.voice === "piano") {
      osc.type = "triangle";
      osc.frequency.setValueAtTime(ev.freq, whenCtx);
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(Math.min(3400, ev.freq * 4.2), whenCtx);
      filter.frequency.exponentialRampToValueAtTime(Math.max(520, ev.freq * 1.4), whenCtx + ev.dur);
    } else if (ev.voice === "pad") {
      osc.type = "sine";
      osc.frequency.setValueAtTime(ev.freq, whenCtx);
      filter.type = "lowpass";
      filter.frequency.value = 1200;
    } else {
      // bass / lead
      osc.type = "sine";
      osc.frequency.setValueAtTime(ev.freq, whenCtx);
      filter.type = "lowpass";
      filter.frequency.value = 600;
    }

    const atk = Math.max(0.003, Math.min(ev.attack, ev.dur * 0.45));
    const rel = Math.max(0.04, ev.release);
    const endTime = whenCtx + ev.dur + rel;

    gain.gain.setValueAtTime(0.0001, whenCtx);
    gain.gain.linearRampToValueAtTime(peak, whenCtx + atk);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, peak * 0.28), whenCtx + ev.dur);
    gain.gain.exponentialRampToValueAtTime(0.0001, endTime);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);

    this.activeNodes.add(osc);
    osc.onended = () => {
      this.activeNodes.delete(osc);
      try {
        osc.disconnect();
        filter.disconnect();
        gain.disconnect();
      } catch {
        // ignore
      }
    };
    osc.start(whenCtx);
    osc.stop(endTime + 0.02);
  }

  _scheduleBand(ev, whenCtx, offsetIntoBand = 0) {
    const ctx = this.ctx;
    const remDur = ev.dur - offsetIntoBand;
    if (remDur <= 0.05) return;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    const center = Math.sqrt(Math.max(40, ev.low) * Math.max(100, ev.high));
    filter.frequency.value = center;
    filter.Q.value = ev.kind === "rain" ? 0.55 : 1.1;

    const gain = ctx.createGain();
    const peak = Math.min(0.32, ev.amp * (ev.kind === "rain" ? 3.8 : 2.8));
    gain.gain.setValueAtTime(0.0001, whenCtx);
    gain.gain.linearRampToValueAtTime(peak, whenCtx + Math.min(0.35, remDur * 0.3));
    gain.gain.setValueAtTime(peak, whenCtx + Math.max(0.05, remDur - 0.35));
    gain.gain.linearRampToValueAtTime(0.0001, whenCtx + remDur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.rainGain);

    this.activeNodes.add(src);
    src.onended = () => {
      this.activeNodes.delete(src);
      try {
        src.disconnect();
        filter.disconnect();
        gain.disconnect();
      } catch {
        // ignore
      }
    };
    src.start(whenCtx);
    src.stop(whenCtx + remDur + 0.03);
  }

  _scheduleWindow(fromLoopSec, lookaheadSec) {
    const dur = this.score.duration || FILM_DURATION;
    const nowCtx = this.ctx.currentTime;
    const segStart = fromLoopSec;
    const segEnd = fromLoopSec + lookaheadSec;

    const scheduleSlice = (a, b, baseOffset) => {
      for (const ev of this.score.cosines) {
        if (ev.start >= a && ev.start < b) {
          const dt = (ev.start - a) + baseOffset;
          this._scheduleCosine(ev, nowCtx + Math.max(0.005, dt));
        }
      }
      for (const ev of this.score.bands) {
        if (ev.start >= a && ev.start < b) {
          const dt = (ev.start - a) + baseOffset;
          this._scheduleBand(ev, nowCtx + Math.max(0.005, dt), 0);
        }
      }
    };

    if (segEnd <= dur) {
      scheduleSlice(segStart, segEnd, 0);
    } else {
      const part1 = dur - segStart;
      scheduleSlice(segStart, dur, 0);
      scheduleSlice(0, segEnd - dur, part1);
    }
  }

  _startSynthLoop(fromSec) {
    this._stopActiveSynthNodes();
    const dur = this.score.duration || FILM_DURATION;
    const norm = ((fromSec % dur) + dur) % dur;
    this.loopOffsetSec = norm;
    this.startCtxTime = this.ctx.currentTime;
    this.lastScheduledSec = norm;

    // Immediately trigger any ambient <band> already active at norm
    for (const ev of this.score.bands) {
      if (norm > ev.start && norm < ev.start + ev.dur) {
        this._scheduleBand(ev, this.ctx.currentTime + 0.01, norm - ev.start);
      }
    }

    const stepSec = 0.25;
    this._scheduleWindow(norm, stepSec + 0.06);
    this.lastScheduledSec = (norm + stepSec) % dur;

    clearInterval(this.schedulerId);
    this.schedulerId = setInterval(() => {
      if (!this.playing || this.mode !== "synth") return;
      const cur = this.getCurrentTime();
      let delta = cur - this.lastScheduledSec;
      if (delta < -dur / 2) delta += dur;
      if (delta >= -0.05) {
        this._scheduleWindow(this.lastScheduledSec, stepSec);
        this.lastScheduledSec = (this.lastScheduledSec + stepSec) % dur;
      }
    }, 110);
  }

  play(fromSec) {
    this._ensureContext();
    const target = typeof fromSec === "number" ? fromSec : this.getCurrentTime();
    this.playing = true;
    if (this.mode === "custom" && this.customAudioEl) {
      if (typeof fromSec === "number") {
        this.customAudioEl.currentTime = fromSec % (this.customAudioEl.duration || FILM_DURATION);
      }
      this.customAudioEl.play().catch(() => {});
    } else {
      this._startSynthLoop(target);
    }
  }

  pause() {
    if (!this.playing) return;
    this.loopOffsetSec = this.getCurrentTime();
    this.playing = false;
    clearInterval(this.schedulerId);
    this._stopActiveSynthNodes();
    if (this.customAudioEl) {
      this.customAudioEl.pause();
    }
  }

  seek(sec) {
    const dur = this.score.duration || FILM_DURATION;
    const norm = ((sec % dur) + dur) % dur;
    this.loopOffsetSec = norm;
    if (this.mode === "custom" && this.customAudioEl) {
      const adur = this.customAudioEl.duration || dur;
      this.customAudioEl.currentTime = norm % adur;
    } else if (this.playing) {
      this._startSynthLoop(norm);
    }
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.03);
    }
  }

  setRainLevel(v) {
    this.rainLevel = Math.max(0, Math.min(1.5, v));
    if (this.rainGain && this.ctx) {
      this.rainGain.gain.setTargetAtTime(this.rainLevel, this.ctx.currentTime, 0.04);
    }
  }

  loadCustomAudioFile(file) {
    this._ensureContext();
    this.pause();
    if (this.customObjectUrl) {
      URL.revokeObjectURL(this.customObjectUrl);
    }
    this.customObjectUrl = URL.createObjectURL(file);
    this.customFileName = file.name;

    if (!this.customAudioEl) {
      this.customAudioEl = new Audio();
      this.customAudioEl.loop = true;
      this.customSourceNode = this.ctx.createMediaElementSource(this.customAudioEl);
      this.customSourceNode.connect(this.masterGain);
    }
    this.customAudioEl.src = this.customObjectUrl;
    this.mode = "custom";
    return file.name;
  }

  useBuiltInSynth() {
    const cur = this.getCurrentTime();
    const wasPlaying = this.playing;
    this.pause();
    this.mode = "synth";
    if (wasPlaying) this.play(cur);
  }

  getCurrentTime() {
    const dur = this.score.duration || FILM_DURATION;
    if (this.mode === "custom" && this.customAudioEl) {
      return this.customAudioEl.currentTime % dur;
    }
    if (!this.playing || !this.ctx) {
      return this.loopOffsetSec % dur;
    }
    return (this.loopOffsetSec + (this.ctx.currentTime - this.startCtxTime)) % dur;
  }

  getBeatInfo() {
    const t = this.getCurrentTime();
    const beatFloat = t / EXACT_BEAT_SEC;
    const beatIndex = Math.floor(beatFloat);
    const beatPhase = beatFloat - beatIndex;
    const barIndex = Math.floor(beatIndex / 4) + 1;
    const beatInBar = (beatIndex % 4) + 1;
    const act = ACTS.find((a) => t >= a.start && t < a.end) || ACTS[0];
    // Smooth exponential beat impulse peaking right on beat onset
    const pulse = Math.exp(-beatPhase * 5.2);
    return { t, beatIndex, barIndex, beatInBar, beatPhase, pulse, act };
  }

  getAnalyserData(targetArray) {
    if (!this.analyser) {
      targetArray.fill(0);
      return 0;
    }
    this.analyser.getByteFrequencyData(targetArray);
    let bass = 0;
    const n = Math.min(12, targetArray.length);
    for (let i = 0; i < n; i++) bass += targetArray[i];
    return bass / (n * 255);
  }
}

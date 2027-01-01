/**
 * Qwen-SVG CodeAudio Web Audio Engine — "Người Dưng" (Jack - J97) Edition
 * Classic browser global (window.NguoiDungAudio) + CommonJS/Node compatible -> ZERO CORS errors on file://!
 *
 * Tempo: 94 BPM | Key: Bm | Loop: 30.638s (12 bars = 48 beats)
 * Authentic Chord Cycle: Bm - A - F#m7 - Gmaj7 - A - F#m7 - Bm - Gmaj7 - A - F#m7 - Gmaj7 - Bm
 * Instruments: Sáo Trúc (flute w/ vibrato & Vietnamese luyến láy), Đàn Tranh (plucked folk zither),
 * Warm Electric Piano, Lush Strings Pad, Deep Sub-Bass, 94 BPM Pop-Ballad Kick/Snare/Hi-Hat,
 * plus algorithmic Reverb + Dotted-8th Delay + Master DynamicsCompressor for full, loud, studio playback.
 */
(function (root) {
  "use strict";

  const FILM_BPM = 94;
  const FILM_DURATION = 30.638;
  const FILM_BEATS = 48;
  const EXACT_BEAT_SEC = FILM_DURATION / FILM_BEATS; // 0.6382916667s
  const EXACT_BAR_SEC = FILM_DURATION / 12;          // 2.5531666667s

  const ACTS = [
    {
      id: 1,
      roman: "I",
      name: "Bóng Tre & Con Thuyền",
      start: 0.0,
      end: 7.6595,
      subtitle: "Trăng tròn dưới bóng tre, ngày em đi con thuyền khẽ trôi.",
    },
    {
      id: 2,
      roman: "II",
      name: "Em Như Mây Bay",
      start: 7.6595,
      end: 15.319,
      subtitle: "Em như mây bay qua mùa nhớ, anh như cây đứng hoài bên lối quen.",
    },
    {
      id: 3,
      roman: "III",
      name: "Đêm Trăng Cô Phòng",
      start: 15.319,
      end: 22.9785,
      subtitle: "Ánh trăng lạnh xuyên màn mưa, còn lại mình anh với niềm đau.",
    },
    {
      id: 4,
      roman: "IV",
      name: "Bầu Trời Dạ Lý Hương",
      start: 22.9785,
      end: 30.638,
      subtitle: "Nhìn bầu trời màu dạ lý hương, lặng im chờ tia nắng qua rèm.",
    },
  ];

  // Note frequencies (Hz) in B minor & B minor pentatonic (B, D, E, F#, A + passing C#)
  const N = {
    Fs1: 46.25, G1: 49.00, A1: 55.00, B1: 61.74,
    Fs2: 92.50, G2: 98.00, A2: 110.00, B2: 123.47, Cs3: 138.59, D3: 146.83, E3: 164.81, Fs3: 185.00,
    G3: 196.00, A3: 220.00, B3: 246.94, Cs4: 277.18, D4: 293.66, E4: 329.63, Fs4: 369.99,
    G4: 392.00, A4: 440.00, B4: 493.88, Cs5: 554.37, D5: 587.33, E5: 659.26, Fs5: 739.99,
    G5: 783.99, A5: 880.00, B5: 987.77,
  };

  // Jack - J97 "Người Dưng" 12-bar harmony in original key Bm:
  // Bars 1-3 (Act I): Bm -> A -> F#m7
  // Bars 4-6 (Act II Chorus): Gmaj7 -> A -> F#m7
  // Bars 7-9 (Act III): Bm -> Gmaj7 -> A
  // Bars 10-12 (Act IV Outro): F#m7 -> Gmaj7 -> Bm
  const CHORD_DEFS = {
    Bm:    { bass: N.B1, pad: [N.B3, N.D4, N.Fs4],       arp: [N.B3, N.Fs4, N.B4, N.D5, N.Fs5, N.D5, N.B4, N.Fs4] },
    A:     { bass: N.A1, pad: [N.A3, N.Cs4, N.E4],       arp: [N.A3, N.E4, N.A4, N.Cs5, N.E5, N.Cs5, N.A4, N.E4] },
    Fsm7:  { bass: N.Fs1, pad: [N.A3, N.Cs4, N.E4, N.Fs4], arp: [N.Fs3, N.Cs4, N.Fs4, N.A4, N.E5, N.Cs5, N.A4, N.Fs4] },
    Gmaj7: { bass: N.G1, pad: [N.G3, N.B3, N.D4, N.Fs4], arp: [N.G3, N.D4, N.Fs4, N.B4, N.D5, N.B4, N.Fs4, N.D4] },
  };

  const PROGRESSION = [
    "Bm", "A", "Fsm7",     // Act I  (Bars 1-3)
    "Gmaj7", "A", "Fsm7",  // Act II (Bars 4-6: Chorus)
    "Bm", "Gmaj7", "A",    // Act III (Bars 7-9: Rap/Bridge)
    "Fsm7", "Gmaj7", "Bm", // Act IV (Bars 10-12: Outro Dạ Lý Hương)
  ];

  // Expressive Vietnamese pentatonic Sáo Trúc (flute) melody in Bm (beat-indexed, 0..48)
  // Format: [beatStart, beatDur, freqHz, amp, slideFromHz?]
  const FLUTE_MELODY = [
    // Act I: Bóng Tre & Con Thuyền (gentle, nostalgic pentatonic intro)
    [0.5,  1.0, N.Fs5, 0.24, N.E5],
    [1.5,  0.5, N.E5,  0.20, null],
    [2.0,  1.5, N.D5,  0.24, N.E5],
    [3.5,  0.5, N.B4,  0.19, null],

    [4.0,  1.0, N.E5,  0.24, N.D5],
    [5.0,  0.5, N.D5,  0.20, null],
    [5.5,  0.5, N.Cs5, 0.19, null],
    [6.0,  1.75, N.A4, 0.22, N.B4],

    [8.0,  0.75, N.B4, 0.21, null],
    [8.75, 0.75, N.D5, 0.22, null],
    [9.5,  1.0,  N.E5, 0.24, N.D5],
    [10.5, 1.25, N.Fs5, 0.26, N.E5],

    // Act II: Em Như Mây Bay (soaring Chorus motif over Gmaj7 - A - F#m7)
    [12.0, 0.5,  N.B5, 0.27, N.A5],
    [12.5, 0.5,  N.A5, 0.24, null],
    [13.0, 1.0,  N.Fs5, 0.26, N.A5],
    [14.0, 0.5,  N.E5, 0.22, null],
    [14.5, 1.25, N.D5, 0.25, N.E5],

    [16.0, 0.5,  N.E5, 0.24, null],
    [16.5, 0.5,  N.Fs5, 0.25, null],
    [17.0, 1.0,  N.A5, 0.27, N.Fs5],
    [18.0, 0.5,  N.Fs5, 0.23, null],
    [18.5, 1.25, N.E5, 0.25, N.Fs5],

    [20.0, 0.5,  N.Fs5, 0.25, null],
    [20.5, 0.5,  N.E5, 0.23, null],
    [21.0, 1.0,  N.D5, 0.25, N.E5],
    [22.0, 0.5,  N.Cs5, 0.21, null],
    [22.5, 1.25, N.B4, 0.25, N.D5],

    // Act III: Đêm Trăng Cô Phòng (emotional intense folk-rap/bridge phrases)
    [24.0, 1.0,  N.B4, 0.24, N.A4],
    [25.0, 0.5,  N.D5, 0.23, null],
    [25.5, 0.5,  N.E5, 0.24, null],
    [26.0, 1.5,  N.Fs5, 0.27, N.E5],

    [28.0, 0.5,  N.G5, 0.25, N.Fs5],
    [28.5, 0.5,  N.Fs5, 0.24, null],
    [29.0, 1.0,  N.D5, 0.25, N.E5],
    [30.0, 1.5,  N.B4, 0.24, N.D5],

    [32.0, 0.75, N.E5, 0.25, null],
    [32.75, 0.75, N.Fs5, 0.26, null],
    [33.5, 1.0,  N.A5, 0.28, N.Fs5],
    [34.5, 1.25, N.E5, 0.25, N.Fs5],

    // Act IV: Bầu Trời Dạ Lý Hương & Nắng Qua Rèm (warm, lingering outro resolving to Bm)
    [36.0, 1.0,  N.Fs5, 0.24, N.E5],
    [37.0, 0.5,  N.E5,  0.21, null],
    [37.5, 0.5,  N.D5,  0.21, null],
    [38.0, 1.75, N.Cs5, 0.22, N.D5],

    [40.0, 0.75, N.D5,  0.23, null],
    [40.75, 0.75, N.E5, 0.24, null],
    [41.5, 1.0,  N.Fs5, 0.25, N.E5],
    [42.5, 1.25, N.D5,  0.23, N.E5],

    [44.0, 1.0,  N.E5,  0.23, N.D5],
    [45.0, 1.0,  N.D5,  0.22, N.E5],
    [46.0, 1.8,  N.B4,  0.25, N.D5],
  ];

  function buildJackFolkScore() {
    const cosines = [];
    const eighth = EXACT_BEAT_SEC / 2;

    for (let barIdx = 0; barIdx < 12; barIdx++) {
      const ch = CHORD_DEFS[PROGRESSION[barIdx]];
      const t0 = barIdx * EXACT_BAR_SEC;
      const actNum = Math.floor(barIdx / 3) + 1;

      // 1. Lush pad chords
      ch.pad.forEach((freq, idx) => {
        cosines.push({
          start: t0,
          dur: EXACT_BAR_SEC * 0.96,
          freq,
          amp: 0.085 - idx * 0.012,
          voice: "pad",
          attack: 0.16,
          release: 0.35,
        });
      });

      // 2. Warm electric piano chord pulse on beat 1 and beat 3
      cosines.push({
        start: t0,
        dur: EXACT_BEAT_SEC * 1.8,
        freq: ch.pad[0] * 2,
        amp: 0.11,
        voice: "piano",
        attack: 0.01,
        release: 0.42,
      });
      cosines.push({
        start: t0 + EXACT_BEAT_SEC * 2,
        dur: EXACT_BEAT_SEC * 1.6,
        freq: ch.pad[ch.pad.length - 1] * 2,
        amp: 0.085,
        voice: "piano",
        attack: 0.01,
        release: 0.38,
      });

      // 3. Đàn Tranh (Vietnamese plucked zither) 8th-note arpeggio
      for (let s = 0; s < 8; s++) {
        // Softer density in Act I & IV, fuller in Act II & III
        if ((actNum === 1 || actNum === 4) && (s === 3 || s === 7)) continue;
        cosines.push({
          start: t0 + s * eighth,
          dur: eighth * 1.35,
          freq: ch.arp[s % ch.arp.length],
          amp: s % 2 === 0 ? 0.135 : 0.095,
          voice: "zither",
          attack: 0.004,
          release: 0.34,
        });
      }

      // 4. Deep warm sub-bass
      cosines.push({
        start: t0,
        dur: EXACT_BEAT_SEC * 2.4,
        freq: ch.bass,
        amp: actNum === 2 || actNum === 3 ? 0.24 : 0.17,
        voice: "bass",
        attack: 0.025,
        release: 0.25,
      });
      if (actNum === 2 || actNum === 3) {
        cosines.push({
          start: t0 + EXACT_BEAT_SEC * 2.5,
          dur: EXACT_BEAT_SEC * 1.3,
          freq: ch.bass * 2,
          amp: 0.13,
          voice: "bass",
          attack: 0.02,
          release: 0.2,
        });
      }

      // 5. 94 BPM Pop-Ballad Percussion (subtle pulse in Act I/IV, full groove in Act II & III)
      const hasGroove = actNum === 2 || actNum === 3;
      // Beat 1 kick
      cosines.push({
        start: t0,
        dur: 0.14,
        freq: 56,
        amp: hasGroove ? 0.28 : 0.13,
        voice: "kick",
        attack: 0.002,
        release: 0.12,
      });
      if (hasGroove) {
        // Syncopated ballad kick on beat 2.5 & beat 3.5
        cosines.push({
          start: t0 + EXACT_BEAT_SEC * 2.5,
          dur: 0.13,
          freq: 54,
          amp: 0.24,
          voice: "kick",
          attack: 0.002,
          release: 0.11,
        });
        // Soft ballad snare/rim on beats 2 & 4
        cosines.push({
          start: t0 + EXACT_BEAT_SEC * 1.0,
          dur: 0.12,
          freq: 210,
          amp: 0.14,
          voice: "snare",
          attack: 0.002,
          release: 0.11,
        });
        cosines.push({
          start: t0 + EXACT_BEAT_SEC * 3.0,
          dur: 0.12,
          freq: 210,
          amp: 0.16,
          voice: "snare",
          attack: 0.002,
          release: 0.12,
        });
        // Delicate 8th-note hi-hats
        for (let h = 0; h < 8; h++) {
          cosines.push({
            start: t0 + h * eighth,
            dur: 0.045,
            freq: 7600,
            amp: h % 2 === 0 ? 0.055 : 0.032,
            voice: "hat",
            attack: 0.001,
            release: 0.035,
          });
        }
      } else {
        // Gentle heartbeat rim pulse on beat 3 in Acts I & IV
        cosines.push({
          start: t0 + EXACT_BEAT_SEC * 2.0,
          dur: 0.09,
          freq: 195,
          amp: 0.065,
          voice: "snare",
          attack: 0.003,
          release: 0.08,
        });
      }
    }

    // 6. Sáo Trúc (Vietnamese bamboo flute lead melody)
    for (const [bStart, bDur, freq, amp, slideFrom] of FLUTE_MELODY) {
      cosines.push({
        start: bStart * EXACT_BEAT_SEC,
        dur: bDur * EXACT_BEAT_SEC,
        freq,
        slideFrom,
        amp,
        voice: "flute",
        attack: 0.045,
        release: 0.22,
      });
    }

    const bands = [
      { start: 0, dur: 7.6595, low: 200, high: 1200, amp: 0.025, kind: "wind" },
      { start: 7.6595, dur: 7.6595, low: 450, high: 4800, amp: 0.038, kind: "wind" },
      { start: 15.319, dur: 7.6595, low: 700, high: 8500, amp: 0.065, kind: "rain" },
      { start: 22.9785, dur: 7.6595, low: 220, high: 1600, amp: 0.025, kind: "wind" },
    ];

    cosines.sort((a, b) => a.start - b.start);
    return {
      bpm: FILM_BPM,
      duration: FILM_DURATION,
      key: "Bm",
      cosines,
      bands,
      source: "jack-folk-arrangement",
    };
  }

  function parseCodeAudioFromSvg(svgEl) {
    const baseScore = buildJackFolkScore();
    if (!svgEl) return baseScore;
    const group = svgEl.querySelector("#code-audio");
    if (!group) return baseScore;

    const bpm = Number(group.getAttribute("data-bpm")) || FILM_BPM;
    const duration = Number(group.getAttribute("data-duration")) || FILM_DURATION;
    const key = group.getAttribute("data-key") || "Bm";

    const svgCosines = [];
    for (const el of group.querySelectorAll("cosine")) {
      const start = Number(el.getAttribute("start"));
      const dur = Number(el.getAttribute("dur"));
      const freq = Number(el.getAttribute("freq"));
      const amp = Number(el.getAttribute("amp")) || 0.06;
      const rawVoice = (el.getAttribute("voice") || "piano").toLowerCase();
      const attack = Number(el.getAttribute("data-attack")) || 0.012;
      const release = Number(el.getAttribute("data-release")) || 0.25;
      const slideFromAttr = el.getAttribute("data-slide-from");
      const slideFrom = slideFromAttr ? Number(slideFromAttr) : null;
      if (Number.isFinite(start) && Number.isFinite(dur) && Number.isFinite(freq)) {
        svgCosines.push({
          start,
          dur,
          freq,
          slideFrom: Number.isFinite(slideFrom) ? slideFrom : null,
          amp: Math.max(amp, 0.06),
          voice: rawVoice === "bass" && dur <= 0.14 ? "kick" : rawVoice,
          attack,
          release,
        });
      }
    }

    const svgBands = [];
    for (const el of group.querySelectorAll("band")) {
      const start = Number(el.getAttribute("start"));
      const dur = Number(el.getAttribute("dur"));
      const low = Number(el.getAttribute("low")) || 400;
      const high = Number(el.getAttribute("high")) || 4000;
      const amp = Number(el.getAttribute("amp")) || 0.03;
      const kind = (el.getAttribute("kind") || "rain").toLowerCase();
      if (Number.isFinite(start) && Number.isFinite(dur)) {
        svgBands.push({ start, dur, low, high, amp, kind });
      }
    }

    if (svgCosines.length === 0) return baseScore;

    // Check if SVG already has rich folk lead (flute/zither); if not, layer our Jack Sáo Trúc + Đàn Tranh + beat on top!
    const hasFlute = svgCosines.some((c) => c.voice === "flute");
    const hasZither = svgCosines.some((c) => c.voice === "zither");
    const hasSnare = svgCosines.some((c) => c.voice === "snare");
    const mergedCosines = svgCosines.slice();
    if (!hasFlute) {
      mergedCosines.push(...baseScore.cosines.filter((c) => c.voice === "flute"));
    }
    if (!hasZither) {
      mergedCosines.push(...baseScore.cosines.filter((c) => c.voice === "zither"));
    }
    if (!hasSnare) {
      mergedCosines.push(...baseScore.cosines.filter((c) => c.voice === "snare" || c.voice === "hat" || c.voice === "kick"));
    }
    mergedCosines.sort((a, b) => a.start - b.start);

    return {
      bpm,
      duration,
      key,
      svgCosineCount: svgCosines.length,
      svgBandCount: svgBands.length,
      cosines: mergedCosines,
      bands: svgBands.length > 0 ? svgBands : baseScore.bands,
      source: "svg-code-audio",
    };
  }

  class CinemaAudioEngine {
    constructor() {
      this.ctx = null;
      this.masterGain = null;
      this.compressor = null;
      this.rainGain = null;
      this.reverbSend = null;
      this.delaySend = null;
      this.analyser = null;
      this.noiseBuffer = null;
      this.score = buildJackFolkScore();
      this.volume = 0.9;
      this.rainLevel = 0.65;
      this.mode = "synth"; // "synth" | "custom"
      this.playing = false;
      this.loopOffsetSec = 0;
      this.startCtxTime = 0;
      this.schedulerId = null;
      this.nextScheduleLoopSec = 0;
      this.activeNodes = new Set();

      this.customAudioEl = null;
      this.customSourceNode = null;
      this.customObjectUrl = null;
      this.customFileName = null;
    }

    loadScoreFromSvg(svgEl) {
      this.score = parseCodeAudioFromSvg(svgEl);
      return this.score;
    }

    _buildImpulseResponse(ctx, seconds, decay) {
      const rate = ctx.sampleRate;
      const length = Math.floor(rate * seconds);
      const impulse = ctx.createBuffer(2, length, rate);
      for (let ch = 0; ch < 2; ch++) {
        const data = impulse.getChannelData(ch);
        for (let i = 0; i < length; i++) {
          const env = Math.pow(1 - i / length, decay);
          data[i] = (Math.random() * 2 - 1) * env * 0.45;
        }
      }
      return impulse;
    }

    _ensureContext() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) {
          throw new Error("Trình duyệt không hỗ trợ Web Audio API");
        }
        this.ctx = new AudioCtx();

        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.value = -14;
        this.compressor.knee.value = 18;
        this.compressor.ratio.value = 4;
        this.compressor.attack.value = 0.005;
        this.compressor.release.value = 0.16;

        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.volume;

        this.rainGain = this.ctx.createGain();
        this.rainGain.gain.value = this.rainLevel;

        this.analyser = this.ctx.createAnalyser();
        this.analyser.fftSize = 256;
        this.analyser.smoothingTimeConstant = 0.78;

        // Warm folk-hall reverb send
        const convolver = this.ctx.createConvolver();
        convolver.buffer = this._buildImpulseResponse(this.ctx, 2.2, 2.6);
        const revFilter = this.ctx.createBiquadFilter();
        revFilter.type = "lowpass";
        revFilter.frequency.value = 2600;
        const revReturn = this.ctx.createGain();
        revReturn.gain.value = 0.34;
        this.reverbSend = this.ctx.createGain();
        this.reverbSend.gain.value = 1.0;
        this.reverbSend.connect(convolver);
        convolver.connect(revFilter);
        revFilter.connect(revReturn);
        revReturn.connect(this.masterGain);

        // Dotted-eighth echo delay send for Sáo Trúc & Đàn Tranh
        const delay = this.ctx.createDelay(1.2);
        delay.delayTime.value = EXACT_BEAT_SEC * 0.75; // dotted 8th at 94 BPM
        const delayFb = this.ctx.createGain();
        delayFb.gain.value = 0.24;
        const delayFilter = this.ctx.createBiquadFilter();
        delayFilter.type = "lowpass";
        delayFilter.frequency.value = 2200;
        const delayReturn = this.ctx.createGain();
        delayReturn.gain.value = 0.22;
        this.delaySend = this.ctx.createGain();
        this.delaySend.gain.value = 1.0;
        this.delaySend.connect(delay);
        delay.connect(delayFilter);
        delayFilter.connect(delayFb);
        delayFb.connect(delay);
        delayFilter.connect(delayReturn);
        delayReturn.connect(this.masterGain);

        this.rainGain.connect(this.masterGain);
        this.masterGain.connect(this.compressor);
        this.compressor.connect(this.analyser);
        this.analyser.connect(this.ctx.destination);

        // 3-second pink noise buffer for rain, wind, snare, hat, flute breath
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
            data[i] = (b0 + b1 + b2 + white * 0.22) * 0.6;
          }
        }
      }

      // Synchronous silent pulse inside user gesture to guarantee Chrome/Edge unlocks audio
      if (this.ctx.state === "suspended") {
        try {
          const buf = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
          const s = this.ctx.createBufferSource();
          s.buffer = buf;
          s.connect(this.ctx.destination);
          s.start(0);
        } catch {
          // ignore
        }
        return this.ctx.resume();
      }
      return Promise.resolve();
    }

    getContextState() {
      return this.ctx ? this.ctx.state : "idle";
    }

    playTestChime() {
      return this._ensureContext().then(() => {
        const now = this.ctx.currentTime + 0.02;
        const notes = [N.B4, N.D5, N.Fs5, N.B5];
        notes.forEach((f, idx) => {
          this._scheduleCosine(
            { start: 0, dur: 0.35, freq: f, amp: 0.22, voice: "zither", attack: 0.004, release: 0.35 },
            now + idx * 0.11
          );
        });
      });
    }

    _stopActiveSynthNodes() {
      for (const node of this.activeNodes) {
        try {
          node.stop?.();
          node.disconnect?.();
        } catch {
          // ignore
        }
      }
      this.activeNodes.clear();
    }

    _trackNode(node, cleanupFn) {
      this.activeNodes.add(node);
      node.onended = () => {
        this.activeNodes.delete(node);
        try {
          cleanupFn?.();
        } catch {
          // ignore
        }
      };
    }

    _scheduleCosine(ev, whenCtx) {
      const ctx = this.ctx;
      const v = ev.voice || "piano";

      // 1. Sáo Trúc (Vietnamese Bamboo Flute)
      if (v === "flute") {
        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        const vib = ctx.createOscillator();
        const vibGain = ctx.createGain();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();

        osc1.type = "triangle";
        osc2.type = "sine";

        const startFreq = ev.slideFrom ? ev.slideFrom : ev.freq * 0.985;
        osc1.frequency.setValueAtTime(startFreq, whenCtx);
        osc1.frequency.exponentialRampToValueAtTime(ev.freq, whenCtx + Math.min(0.085, ev.dur * 0.3));
        osc2.frequency.setValueAtTime(startFreq * 2, whenCtx);
        osc2.frequency.exponentialRampToValueAtTime(ev.freq * 2, whenCtx + Math.min(0.085, ev.dur * 0.3));

        // Gentle expressive vibrato
        vib.type = "sine";
        vib.frequency.value = 5.4;
        vibGain.gain.setValueAtTime(0.0, whenCtx);
        vibGain.gain.linearRampToValueAtTime(ev.freq * 0.009, whenCtx + Math.min(0.22, ev.dur * 0.6));
        vib.connect(vibGain);
        vibGain.connect(osc1.frequency);

        filter.type = "lowpass";
        filter.frequency.setValueAtTime(Math.min(3600, ev.freq * 3.8), whenCtx);

        const osc2Gain = ctx.createGain();
        osc2Gain.gain.value = 0.22;

        const peak = Math.min(0.36, ev.amp * 1.18);
        const atk = Math.max(0.03, Math.min(ev.attack || 0.05, ev.dur * 0.35));
        const rel = Math.max(0.12, ev.release || 0.22);
        const endT = whenCtx + ev.dur + rel;

        gain.gain.setValueAtTime(0.0001, whenCtx);
        gain.gain.linearRampToValueAtTime(peak, whenCtx + atk);
        gain.gain.setValueAtTime(peak * 0.88, whenCtx + Math.max(atk + 0.02, ev.dur * 0.85));
        gain.gain.exponentialRampToValueAtTime(0.0001, endT);

        // Soft bamboo breath transient
        const breath = ctx.createBufferSource();
        breath.buffer = this.noiseBuffer;
        const bFilt = ctx.createBiquadFilter();
        bFilt.type = "bandpass";
        bFilt.frequency.value = ev.freq * 1.5;
        bFilt.Q.value = 3.0;
        const bGain = ctx.createGain();
        bGain.gain.setValueAtTime(0.0001, whenCtx);
        bGain.gain.linearRampToValueAtTime(peak * 0.14, whenCtx + 0.04);
        bGain.gain.exponentialRampToValueAtTime(0.0001, whenCtx + Math.min(0.25, ev.dur));

        osc1.connect(filter);
        osc2.connect(osc2Gain);
        osc2Gain.connect(filter);
        breath.connect(bFilt);
        bFilt.connect(bGain);
        bGain.connect(filter);

        filter.connect(gain);
        gain.connect(this.masterGain);
        gain.connect(this.reverbSend);
        gain.connect(this.delaySend);

        this._trackNode(osc1, () => {
          osc1.disconnect(); osc2.disconnect(); vib.disconnect();
          breath.disconnect(); filter.disconnect(); gain.disconnect();
        });
        this.activeNodes.add(osc2);
        this.activeNodes.add(vib);
        this.activeNodes.add(breath);

        osc1.start(whenCtx); osc2.start(whenCtx); vib.start(whenCtx); breath.start(whenCtx);
        osc1.stop(endT + 0.03); osc2.stop(endT + 0.03); vib.stop(endT + 0.03); breath.stop(whenCtx + ev.dur + 0.05);
        return;
      }

      // 2. Đàn Tranh (Vietnamese Plucked Folk Zither)
      if (v === "zither") {
        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();

        osc1.type = "sawtooth";
        osc2.type = "triangle";
        // Subtle traditional pitch-bend settle on pluck
        osc1.frequency.setValueAtTime(ev.freq * 1.008, whenCtx);
        osc1.frequency.exponentialRampToValueAtTime(ev.freq, whenCtx + 0.045);
        osc2.frequency.setValueAtTime(ev.freq * 2.002, whenCtx);

        filter.type = "lowpass";
        filter.Q.value = 2.4;
        filter.frequency.setValueAtTime(Math.min(5800, ev.freq * 7.5), whenCtx);
        filter.frequency.exponentialRampToValueAtTime(Math.max(420, ev.freq * 1.3), whenCtx + ev.dur + 0.25);

        const o2g = ctx.createGain();
        o2g.gain.value = 0.28;

        const peak = Math.min(0.28, ev.amp * 1.35);
        const endT = whenCtx + ev.dur + (ev.release || 0.32);

        gain.gain.setValueAtTime(0.0001, whenCtx);
        gain.gain.linearRampToValueAtTime(peak, whenCtx + 0.005);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, peak * 0.16), whenCtx + ev.dur);
        gain.gain.exponentialRampToValueAtTime(0.0001, endT);

        osc1.connect(filter);
        osc2.connect(o2g);
        o2g.connect(filter);
        filter.connect(gain);
        gain.connect(this.masterGain);
        gain.connect(this.reverbSend);
        gain.connect(this.delaySend);

        this._trackNode(osc1, () => {
          osc1.disconnect(); osc2.disconnect(); filter.disconnect(); gain.disconnect();
        });
        this.activeNodes.add(osc2);

        osc1.start(whenCtx); osc2.start(whenCtx);
        osc1.stop(endT + 0.02); osc2.stop(endT + 0.02);
        return;
      }

      // 3. Ballad Snare / Rimshot
      if (v === "snare") {
        const noise = ctx.createBufferSource();
        noise.buffer = this.noiseBuffer;
        const hp = ctx.createBiquadFilter();
        hp.type = "bandpass";
        hp.frequency.value = 1850;
        hp.Q.value = 0.9;
        const nGain = ctx.createGain();
        const peak = Math.min(0.26, ev.amp * 1.25);
        nGain.gain.setValueAtTime(0.0001, whenCtx);
        nGain.gain.linearRampToValueAtTime(peak, whenCtx + 0.003);
        nGain.gain.exponentialRampToValueAtTime(0.0001, whenCtx + 0.14);

        const body = ctx.createOscillator();
        body.type = "triangle";
        body.frequency.setValueAtTime(ev.freq || 205, whenCtx);
        body.frequency.exponentialRampToValueAtTime(115, whenCtx + 0.06);
        const bGain = ctx.createGain();
        bGain.gain.setValueAtTime(peak * 0.8, whenCtx);
        bGain.gain.exponentialRampToValueAtTime(0.0001, whenCtx + 0.08);

        noise.connect(hp); hp.connect(nGain); nGain.connect(this.masterGain); nGain.connect(this.reverbSend);
        body.connect(bGain); bGain.connect(this.masterGain);

        this._trackNode(noise, () => { noise.disconnect(); body.disconnect(); hp.disconnect(); nGain.disconnect(); bGain.disconnect(); });
        this.activeNodes.add(body);
        noise.start(whenCtx); body.start(whenCtx);
        noise.stop(whenCtx + 0.16); body.stop(whenCtx + 0.1);
        return;
      }

      // 4. Delicate Hi-Hat
      if (v === "hat") {
        const noise = ctx.createBufferSource();
        noise.buffer = this.noiseBuffer;
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 6800;
        const gain = ctx.createGain();
        const peak = Math.min(0.14, ev.amp * 1.4);
        gain.gain.setValueAtTime(0.0001, whenCtx);
        gain.gain.linearRampToValueAtTime(peak, whenCtx + 0.002);
        gain.gain.exponentialRampToValueAtTime(0.0001, whenCtx + 0.055);
        noise.connect(hp); hp.connect(gain); gain.connect(this.masterGain);
        this._trackNode(noise, () => { noise.disconnect(); hp.disconnect(); gain.disconnect(); });
        noise.start(whenCtx);
        noise.stop(whenCtx + 0.07);
        return;
      }

      // 5. Kick / Piano / Pad / Bass
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const filter = ctx.createBiquadFilter();

      let peak;
      if (v === "kick") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(132, whenCtx);
        osc.frequency.exponentialRampToValueAtTime(44, whenCtx + 0.095);
        filter.type = "lowpass";
        filter.frequency.value = 220;
        peak = Math.min(0.52, Math.max(0.24, ev.amp * 2.2));
      } else if (v === "piano") {
        osc.type = "triangle";
        osc.frequency.setValueAtTime(ev.freq, whenCtx);
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(Math.min(3400, ev.freq * 4.2), whenCtx);
        filter.frequency.exponentialRampToValueAtTime(Math.max(540, ev.freq * 1.4), whenCtx + ev.dur);
        peak = Math.min(0.28, ev.amp * 1.9);
      } else if (v === "pad") {
        osc.type = "sine";
        osc.frequency.setValueAtTime(ev.freq, whenCtx);
        filter.type = "lowpass";
        filter.frequency.value = 1150;
        peak = Math.min(0.16, ev.amp * 1.75);
      } else {
        // bass
        osc.type = "triangle";
        osc.frequency.setValueAtTime(ev.freq, whenCtx);
        filter.type = "lowpass";
        filter.frequency.value = 340;
        peak = Math.min(0.36, ev.amp * 1.85);
      }

      const atk = Math.max(0.003, Math.min(ev.attack || 0.015, ev.dur * 0.45));
      const rel = Math.max(0.05, ev.release || 0.25);
      const endTime = whenCtx + ev.dur + rel;

      gain.gain.setValueAtTime(0.0001, whenCtx);
      gain.gain.linearRampToValueAtTime(peak, whenCtx + atk);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, peak * 0.3), whenCtx + ev.dur);
      gain.gain.exponentialRampToValueAtTime(0.0001, endTime);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      if (v === "piano" || v === "pad") {
        gain.connect(this.reverbSend);
      }

      this._trackNode(osc, () => {
        osc.disconnect(); filter.disconnect(); gain.disconnect();
      });
      osc.start(whenCtx);
      osc.stop(endTime + 0.03);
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
      const center = Math.sqrt(Math.max(50, ev.low) * Math.max(120, ev.high));
      filter.frequency.value = center;
      filter.Q.value = ev.kind === "rain" ? 0.55 : 1.05;

      const gain = ctx.createGain();
      const peak = Math.min(0.24, ev.amp * (ev.kind === "rain" ? 2.6 : 2.0));
      gain.gain.setValueAtTime(0.0001, whenCtx);
      gain.gain.linearRampToValueAtTime(peak, whenCtx + Math.min(0.35, remDur * 0.3));
      gain.gain.setValueAtTime(peak, whenCtx + Math.max(0.05, remDur - 0.35));
      gain.gain.linearRampToValueAtTime(0.0001, whenCtx + remDur);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.rainGain);

      this._trackNode(src, () => {
        src.disconnect(); filter.disconnect(); gain.disconnect();
      });
      src.start(whenCtx);
      src.stop(whenCtx + remDur + 0.03);
    }

    _scheduleRange(fromLoopSec, spanSec, baseCtxTime) {
      const dur = this.score.duration || FILM_DURATION;
      const scheduleSlice = (a, b, offsetSec) => {
        for (const ev of this.score.cosines) {
          if (ev.start >= a && ev.start < b) {
            const when = baseCtxTime + offsetSec + (ev.start - a);
            this._scheduleCosine(ev, Math.max(this.ctx.currentTime + 0.005, when));
          }
        }
        for (const ev of this.score.bands) {
          if (ev.start >= a && ev.start < b) {
            const when = baseCtxTime + offsetSec + (ev.start - a);
            this._scheduleBand(ev, Math.max(this.ctx.currentTime + 0.005, when), 0);
          }
        }
      };

      const endLoopSec = fromLoopSec + spanSec;
      if (endLoopSec <= dur) {
        scheduleSlice(fromLoopSec, endLoopSec, 0);
      } else {
        const part1 = dur - fromLoopSec;
        scheduleSlice(fromLoopSec, dur, 0);
        scheduleSlice(0, endLoopSec - dur, part1);
      }
    }

    _startSynthLoop(fromSec) {
      this._stopActiveSynthNodes();
      const dur = this.score.duration || FILM_DURATION;
      const norm = ((fromSec % dur) + dur) % dur;
      this.loopOffsetSec = norm;
      this.startCtxTime = this.ctx.currentTime;

      // Immediately start any ambient <band> already underway
      for (const ev of this.score.bands) {
        if (norm > ev.start && norm < ev.start + ev.dur) {
          this._scheduleBand(ev, this.ctx.currentTime + 0.015, norm - ev.start);
        }
      }

      const lookahead = 0.35;
      let scheduledElapsed = 0;

      const pump = () => {
        if (!this.playing || this.mode !== "synth" || !this.ctx) return;
        const elapsed = this.ctx.currentTime - this.startCtxTime;
        const targetElapsed = elapsed + lookahead;
        if (targetElapsed > scheduledElapsed) {
          const span = targetElapsed - scheduledElapsed;
          const fromLoop = (this.loopOffsetSec + scheduledElapsed) % dur;
          const baseCtx = this.startCtxTime + scheduledElapsed;
          this._scheduleRange(fromLoop, span, baseCtx);
          scheduledElapsed = targetElapsed;
        }
      };

      pump();
      clearInterval(this.schedulerId);
      this.schedulerId = setInterval(pump, 60);
    }

    play(fromSec) {
      const target = typeof fromSec === "number" ? fromSec : this.getCurrentTime();
      this.playing = true;
      return this._ensureContext().then(() => {
        if (!this.playing) return;
        if (this.mode === "custom" && this.customAudioEl) {
          if (typeof fromSec === "number") {
            this.customAudioEl.currentTime = target % (this.customAudioEl.duration || FILM_DURATION);
          }
          return this.customAudioEl.play().catch(() => {});
        } else {
          this._startSynthLoop(target);
        }
      });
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
      } else if (this.playing && this.ctx) {
        this._startSynthLoop(norm);
      }
    }

    setVolume(v) {
      this.volume = Math.max(0, Math.min(1, v));
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.025);
      }
    }

    setRainLevel(v) {
      this.rainLevel = Math.max(0, Math.min(1.5, v));
      if (this.rainGain && this.ctx) {
        this.rainGain.gain.setTargetAtTime(this.rainLevel, this.ctx.currentTime, 0.035);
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
      return (this.loopOffsetSec + Math.max(0, this.ctx.currentTime - this.startCtxTime)) % dur;
    }

    getBeatInfo() {
      const t = this.getCurrentTime();
      const beatFloat = t / EXACT_BEAT_SEC;
      const beatIndex = Math.floor(beatFloat);
      const beatPhase = beatFloat - beatIndex;
      const barIndex = Math.floor(beatIndex / 4) + 1;
      const beatInBar = (beatIndex % 4) + 1;
      const act = ACTS.find((a) => t >= a.start && t < a.end) || ACTS[0];
      const pulse = Math.exp(-beatPhase * 5.2);
      const chord = PROGRESSION[(barIndex - 1) % PROGRESSION.length];
      return { t, beatIndex, barIndex, beatInBar, beatPhase, pulse, act, chord };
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

  const api = {
    FILM_BPM,
    FILM_DURATION,
    FILM_BEATS,
    EXACT_BEAT_SEC,
    ACTS,
    PROGRESSION,
    buildJackFolkScore,
    parseCodeAudioFromSvg,
    CinemaAudioEngine,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  root.NguoiDungAudio = api;
})(typeof window !== "undefined" ? window : globalThis);

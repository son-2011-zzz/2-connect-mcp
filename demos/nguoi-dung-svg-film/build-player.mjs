import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const svgPath = path.join(__dirname, "nguoi-dung-film.svg");
const htmlPath = path.join(__dirname, "index.html");

const svgRaw = fs
  .readFileSync(svgPath, "utf8")
  .replace(/^\s*<\?xml[^>]*\?>\s*/i, "")
  .trim();

const html = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Người Dưng (Jack - J97) — Qwen-SVG Music Film (94 BPM · Bm)</title>
  <link rel="stylesheet" href="./cinema.css" />
</head>
<body>
  <main class="cinema-shell">
    <header class="cinema-header">
      <div class="title-block">
        <h1>Người Dưng (Jack - J97) · Qwen-SVG Music Film</h1>
        <p>4 Hồi đúng hình ảnh bài "Người Dưng" của Jack (94 BPM · Bm · Gmaj7–A–F#m7–Bm) · Nhạc Sáo Trúc &amp; Đàn Tranh Web Audio chạy trực tiếp không cần server</p>
      </div>
      <div class="meta-badges">
        <span class="badge beat-badge" id="beat-badge">94 BPM · Ô 1 · Bm</span>
        <span class="badge" id="audio-source-badge">Sáo Trúc + Đàn Tranh · Bm</span>
      </div>
    </header>

    <section class="stage-wrap" id="stage-wrap" title="Kéo thả file MP3 Người Dưng (Jack) vào đây để phát kèm phim">
      <div id="svg-stage">
${svgRaw}
      </div>
      <div class="play-overlay" id="play-overlay">
        <div class="big-play-btn" aria-label="Phát phim và nhạc">▶</div>
        <div class="play-hint">Nhấn để phát phim SVG + nhạc Sáo Trúc &amp; Đàn Tranh "Người Dưng" (94 BPM · Bm)</div>
      </div>
    </section>

    <section class="controls-panel">
      <div class="timeline-row">
        <input id="scrubber" class="scrubber" type="range" min="0" max="30.638" step="0.01" value="0" aria-label="Tua thời gian phim" />
        <div class="act-buttons" id="act-buttons">
          <button class="act-btn active" data-act="1" data-start="0"><strong>Hồi I · Bóng Tre &amp; Thuyền</strong>00:00 – 07:66</button>
          <button class="act-btn" data-act="2" data-start="7.6595"><strong>Hồi II · Em Như Mây Bay</strong>07:66 – 15:32</button>
          <button class="act-btn" data-act="3" data-start="15.319"><strong>Hồi III · Đêm Trăng Cô Phòng</strong>15:32 – 22:98</button>
          <button class="act-btn" data-act="4" data-start="22.9785"><strong>Hồi IV · Bầu Trời Dạ Lý Hương</strong>22:98 – 30:64</button>
        </div>
      </div>

      <div class="toolbar">
        <div class="btn-group">
          <button class="btn primary" id="btn-play">▶ Phát Phim &amp; Nhạc</button>
          <button class="btn" id="btn-restart">↺ Đầu phim</button>
          <button class="btn" id="btn-test-sound" title="Thử loa ngay lập tức">🔊 Thử tiếng</button>
          <label class="btn" for="mp3-input">🎵 Chọn MP3 Jack - Người Dưng</label>
          <input id="mp3-input" type="file" accept="audio/*" hidden />
          <button class="btn" id="btn-synth" style="display:none">🎹 Về nhạc Sáo Trúc/Đàn Tranh</button>
          <button class="btn" id="btn-fullscreen">⛶ Toàn màn hình</button>
        </div>
        <div class="sliders">
          <label>Âm lượng <input id="vol-slider" type="range" min="0" max="1" step="0.02" value="0.90" /></label>
          <label>Tiếng mưa/gió <input id="rain-slider" type="range" min="0" max="1.4" step="0.05" value="0.65" /></label>
        </div>
      </div>

      <div class="wave-row">
        <canvas id="waveform" width="760" height="72"></canvas>
        <div class="time-readout" id="time-readout">00.00s / 30.64s</div>
      </div>
    </section>
  </main>

  <script src="./code-audio-engine.js"></script>
  <script>
    (function () {
      "use strict";
      var api = window.NguoiDungAudio;
      if (!api) {
        alert("Không nạp được code-audio-engine.js!");
        return;
      }

      var FILM_DURATION = api.FILM_DURATION;
      var stage = document.getElementById("svg-stage");
      var stageWrap = document.getElementById("stage-wrap");
      var overlay = document.getElementById("play-overlay");
      var scrubber = document.getElementById("scrubber");
      var btnPlay = document.getElementById("btn-play");
      var btnRestart = document.getElementById("btn-restart");
      var btnTestSound = document.getElementById("btn-test-sound");
      var btnSynth = document.getElementById("btn-synth");
      var btnFullscreen = document.getElementById("btn-fullscreen");
      var mp3Input = document.getElementById("mp3-input");
      var volSlider = document.getElementById("vol-slider");
      var rainSlider = document.getElementById("rain-slider");
      var beatBadge = document.getElementById("beat-badge");
      var audioSourceBadge = document.getElementById("audio-source-badge");
      var timeReadout = document.getElementById("time-readout");
      var actButtons = Array.prototype.slice.call(document.querySelectorAll(".act-btn"));
      var waveCanvas = document.getElementById("waveform");
      var waveCtx = waveCanvas.getContext("2d");

      var audio = new api.CinemaAudioEngine();
      window.__cinemaAudio = audio;
      var svgRoot = stage.querySelector("svg");
      var isPlaying = false;
      var isScrubbing = false;
      var fftBins = new Uint8Array(128);

      function getSvgAnimations() {
        if (!svgRoot) return [];
        try {
          if (typeof svgRoot.getAnimations === "function") {
            return svgRoot.getAnimations({ subtree: true });
          }
        } catch (e) {}
        try {
          return document.getAnimations().filter(function (a) {
            var target = a.effect && a.effect.target;
            return target && svgRoot.contains(target);
          });
        } catch (e2) {
          return [];
        }
      }

      function syncSvgTime(sec, playState) {
        var anims = getSvgAnimations();
        var ms = Math.max(0, sec * 1000);
        for (var i = 0; i < anims.length; i++) {
          try {
            anims[i].currentTime = ms;
            if (playState) anims[i].play();
            else anims[i].pause();
          } catch (e) {}
        }
      }

      function initInlineSvg() {
        svgRoot = stage.querySelector("svg");
        var parsed = audio.loadScoreFromSvg(svgRoot);
        var cCount = parsed.svgCosineCount || parsed.cosines.length;
        var bCount = parsed.svgBandCount || parsed.bands.length;
        audioSourceBadge.textContent = "Sáo Trúc + Đàn Tranh · " + cCount + " cosine · " + bCount + " band";
        syncSvgTime(0, false);
      }

      function togglePlay() {
        if (isPlaying) {
          isPlaying = false;
          audio.pause();
          syncSvgTime(audio.getCurrentTime(), false);
          btnPlay.textContent = "▶ Phát Phim & Nhạc";
        } else {
          isPlaying = true;
          overlay.classList.add("hidden");
          var cur = Number(scrubber.value) || 0;
          btnPlay.textContent = "⏸ Tạm dừng";
          audio.play(cur).then(function () {
            syncSvgTime(cur, true);
          }).catch(function (err) {
            audioSourceBadge.textContent = "Lỗi âm thanh: " + (err && err.message ? err.message : err);
          });
          syncSvgTime(cur, true);
        }
      }

      function seekTo(sec) {
        var clamped = Math.max(0, Math.min(FILM_DURATION - 0.01, sec));
        scrubber.value = clamped.toFixed(2);
        audio.seek(clamped);
        syncSvgTime(clamped, isPlaying);
      }

      function attachMp3File(file) {
        if (!file) return;
        var name = audio.loadCustomAudioFile(file);
        audioSourceBadge.textContent = "MP3: " + name.slice(0, 28);
        btnSynth.style.display = "";
        isPlaying = false;
        togglePlay();
      }

      overlay.addEventListener("click", togglePlay);
      btnPlay.addEventListener("click", togglePlay);
      btnRestart.addEventListener("click", function () {
        seekTo(0);
        if (!isPlaying) togglePlay();
      });
      btnTestSound.addEventListener("click", function () {
        audio.playTestChime();
        audioSourceBadge.textContent = "🔊 Loa hoạt động (AudioContext: " + audio.getContextState() + ")";
      });

      scrubber.addEventListener("input", function () {
        isScrubbing = true;
        seekTo(Number(scrubber.value));
      });
      scrubber.addEventListener("change", function () {
        isScrubbing = false;
      });

      actButtons.forEach(function (btn) {
        btn.addEventListener("click", function () {
          var t = Number(btn.getAttribute("data-start")) || 0;
          seekTo(t);
          if (!isPlaying) togglePlay();
        });
      });

      volSlider.addEventListener("input", function () {
        audio.setVolume(Number(volSlider.value));
      });
      rainSlider.addEventListener("input", function () {
        audio.setRainLevel(Number(rainSlider.value));
      });

      mp3Input.addEventListener("change", function () {
        if (mp3Input.files && mp3Input.files[0]) {
          attachMp3File(mp3Input.files[0]);
        }
      });

      // Drag & drop MP3 directly onto stage
      stageWrap.addEventListener("dragover", function (e) {
        e.preventDefault();
        stageWrap.style.outline = "2px solid #f0bc72";
      });
      stageWrap.addEventListener("dragleave", function () {
        stageWrap.style.outline = "";
      });
      stageWrap.addEventListener("drop", function (e) {
        e.preventDefault();
        stageWrap.style.outline = "";
        var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (file) attachMp3File(file);
      });

      btnSynth.addEventListener("click", function () {
        audio.useBuiltInSynth();
        audioSourceBadge.textContent = "Sáo Trúc + Đàn Tranh · Bm (94 BPM)";
        btnSynth.style.display = "none";
      });

      btnFullscreen.addEventListener("click", function () {
        if (!document.fullscreenElement) {
          if (stageWrap.requestFullscreen) stageWrap.requestFullscreen();
        } else if (document.exitFullscreen) {
          document.exitFullscreen();
        }
      });

      window.addEventListener("keydown", function (e) {
        if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
        if (e.code === "Space") { e.preventDefault(); togglePlay(); }
        else if (e.key === "r" || e.key === "R") { seekTo(0); }
        else if (e.key >= "1" && e.key <= "4") {
          var idx = Number(e.key) - 1;
          var btn = actButtons[idx];
          if (btn) seekTo(Number(btn.getAttribute("data-start")) || 0);
        }
      });

      function renderLoop() {
        var info = audio.getBeatInfo();
        var bassEnergy = isPlaying ? audio.getAnalyserData(fftBins) : 0;
        var energy = isPlaying ? Math.min(1, Math.max(info.pulse * 0.72, bassEnergy * 1.3)) : 0;
        document.documentElement.style.setProperty("--beat-energy", energy.toFixed(3));

        if (!isScrubbing && isPlaying) {
          scrubber.value = info.t.toFixed(2);
        }
        var chordLabel = info.chord === "Fsm7" ? "F#m7" : info.chord;
        timeReadout.textContent = info.t.toFixed(2).padStart(5, "0") + "s / " + FILM_DURATION.toFixed(2) + "s";
        beatBadge.textContent = "94 BPM · Ô " + info.barIndex + " · " + chordLabel + " · Phách " + info.beatInBar;

        for (var i = 0; i < actButtons.length; i++) {
          var isAct = Number(actButtons[i].getAttribute("data-act")) === info.act.id;
          actButtons[i].classList.toggle("active", isAct);
        }

        var w = waveCanvas.width;
        var h = waveCanvas.height;
        waveCtx.clearRect(0, 0, w, h);
        var bars = 48;
        var gap = w / bars;
        for (var b = 0; b < bars; b++) {
          var bin = fftBins[Math.min(fftBins.length - 1, b)] / 255;
          var fallback = isPlaying ? (0.1 + 0.25 * info.pulse * (0.4 + 0.6 * Math.sin(b * 0.5 + info.t * 4))) : 0.06;
          var mag = Math.max(bin, fallback);
          var bh = Math.max(4, mag * (h - 10));
          waveCtx.fillStyle = info.act.id === 3
            ? "rgba(131, 196, 212, 0.85)"
            : info.act.id === 4
              ? "rgba(198, 166, 238, 0.85)"
              : "rgba(240, 188, 114, 0.85)";
          waveCtx.fillRect(b * gap + 3, (h - bh) / 2, Math.max(3, gap - 6), bh);
        }

        requestAnimationFrame(renderLoop);
      }

      initInlineSvg();
      renderLoop();
    })();
  </script>
</body>
</html>
`;

fs.writeFileSync(htmlPath, html, "utf8");
console.log(`Built standalone zero-CORS index.html (${(html.length / 1024).toFixed(1)} KB) with inline SVG (${(svgRaw.length / 1024).toFixed(1)} KB)`);

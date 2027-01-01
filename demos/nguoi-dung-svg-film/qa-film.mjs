import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const svgPath = path.join(__dirname, "nguoi-dung-film.svg");
const htmlPath = path.join(__dirname, "index.html");
const enginePath = path.join(__dirname, "code-audio-engine.js");
const cssPath = path.join(__dirname, "cinema.css");

function assert(cond, msg) {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exit(1);
  }
  console.log("PASS:", msg);
}

for (const f of [svgPath, htmlPath, enginePath, cssPath]) {
  assert(fs.existsSync(f), `File exists: ${path.basename(f)}`);
}

const svg = fs.readFileSync(svgPath, "utf8");
assert(svg.includes('viewBox="0 0 1280 720"'), "SVG has 1280x720 viewBox");
assert(svg.includes('data-bpm="94"'), "SVG declares data-bpm=94");
assert(svg.includes('data-duration="30.638"'), "SVG declares data-duration=30.638");
assert(svg.includes('data-key="Bm"'), "SVG declares data-key=Bm");
assert(!/<script\b/i.test(svg), "SVG contains zero <script> tags");
assert(!/https?:\/\//i.test(svg.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, "")), "SVG contains zero external HTTP/HTTPS URLs");

for (const [label, pattern] of [
  ["act 1", /id="act-(1|i)"/],
  ["act 2", /id="act-(2|ii)"/],
  ["act 3", /id="act-(3|iii)"/],
  ["act 4", /id="act-(4|iv)"/],
  ["code-audio", /id="code-audio"/],
  ["horizon-equalizer", /id="horizon-equalizer"/],
]) {
  assert(pattern.test(svg), `SVG contains ${label}`);
}

const cosineCount = (svg.match(/<cosine\b/g) || []).length;
const bandCount = (svg.match(/<band\b/g) || []).length;
assert(cosineCount >= 24, `SVG #code-audio has ${cosineCount} <cosine> tags (>=24)`);
assert(bandCount >= 2, `SVG #code-audio has ${bandCount} <band> tags (>=2)`);

// Check classic non-module code-audio-engine.js executes cleanly in browser global context
const engineCode = fs.readFileSync(enginePath, "utf8");
const sandbox = { window: {}, globalThis: {}, Math, Date, Number, Array, Set, Promise };
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.runInNewContext(engineCode, sandbox);
assert(Boolean(sandbox.NguoiDungAudio), "code-audio-engine.js exposes window.NguoiDungAudio (classic script, zero CORS)");
const score = sandbox.NguoiDungAudio.buildJackFolkScore();
const voices = new Set(score.cosines.map((c) => c.voice));
for (const v of ["flute", "zither", "piano", "pad", "bass", "kick", "snare", "hat"]) {
  assert(voices.has(v), `Jack folk-pop arrangement includes voice="${v}"`);
}
assert(score.cosines.length >= 200, `Jack arrangement has ${score.cosines.length} scheduled note events`);

// Check index.html is 100% file:// zero-CORS standalone
const html = fs.readFileSync(htmlPath, "utf8");
assert(!/<script[^>]+type=["']module["']/i.test(html), "index.html does NOT use type=module (works on file:// without CORS)");
assert(html.includes('<script src="./code-audio-engine.js"></script>'), "index.html loads classic code-audio-engine.js");
assert(/<svg\b[^>]*id="nguoi-dung-film"/.test(html), "index.html embeds inline SVG directly (WAAPI + CodeAudio work on file://)");
assert(!html.includes("<?xml"), "index.html strips XML prolog for clean HTML5 embedding");
assert(html.includes("btn-test-sound"), "index.html includes instant sound test button");
assert(html.includes("mp3-input"), "index.html supports loading custom MP3");

console.log("\nALL NGUOI DUNG (JACK - J97) QWEN-SVG FILM QA CHECKS PASSED!");

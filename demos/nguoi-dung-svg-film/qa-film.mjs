import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const svgPath = path.join(__dirname, "nguoi-dung-film.svg");
const audioPath = path.join(__dirname, "code-audio-engine.js");
const htmlPath = path.join(__dirname, "index.html");

console.log("=== QA 1) Syntax check code-audio-engine.js ===");
execFileSync(process.execPath, ["--check", audioPath], { stdio: "inherit" });
console.log("   [PASS] code-audio-engine.js syntax valid.");

console.log("=== QA 2) Validate nguoi-dung-film.svg (Qwen-SVG 4-pillar contract) ===");
assert.ok(fs.existsSync(svgPath), "nguoi-dung-film.svg must exist");
const svg = fs.readFileSync(svgPath, "utf8");

// XML well-formed check via Python xml.etree.ElementTree
const xmlInfo = execFileSync(
  "python",
  [
    "-c",
    `import xml.etree.ElementTree as ET, sys; r=ET.parse(sys.argv[1]).getroot(); print(r.attrib.get('viewBox'), r.attrib.get('data-bpm'), r.attrib.get('data-duration'), len(list(r.iter())))`,
    svgPath,
  ],
  { encoding: "utf8" }
).trim();
console.log("   XML root:", xmlInfo);
assert.ok(xmlInfo.startsWith("0 0 1280 720 94 30.638"), "Expected viewBox=0 0 1280 720, bpm=94, duration=30.638");

assert.equal(/<script\b/i.test(svg), false, "SVG must contain 0 <script> tags");
const httpUrls = svg.match(/https?:\/\/[^\s"'<>]+/gi) ?? [];
const externalUrls = httpUrls.filter((u) => u !== "http://www.w3.org/2000/svg");
assert.equal(externalUrls.length, 0, `Unexpected external URLs in SVG: ${externalUrls.join(", ")}`);

const cosineCount = (svg.match(/<cosine\b/g) ?? []).length;
const bandCount = (svg.match(/<band\b/g) ?? []).length;
assert.ok(svg.includes('id="code-audio"'), "Missing #code-audio group");
assert.ok(cosineCount >= 12, `Expected >= 12 <cosine> tags, got ${cosineCount}`);
assert.ok(bandCount >= 4, `Expected >= 4 <band> tags, got ${bandCount}`);

for (const phrase of ["lối cũ chiều vàng", "mùa nhớ chưa đầy", "như hai người dưng", "một lời bình yên"]) {
  assert.ok(svg.toLowerCase().includes(phrase), `Missing Vietnamese act subtitle: ${phrase}`);
}

assert.ok(fs.existsSync(htmlPath), "index.html must exist");
console.log(`   [PASS] nguoi-dung-film.svg verified (${Math.round(svg.length / 1024)} KB, ${cosineCount} <cosine>, ${bandCount} <band>, 4 acts, 0 scripts, 0 external URLs).`);
console.log("\nALL NGUOI DUNG QWEN-SVG FILM QA CHECKS PASSED!");

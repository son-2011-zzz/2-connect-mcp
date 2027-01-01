#!/usr/bin/env node
/**
 * Install the bundled 2-connect-mcp skill globally so Antigravity, Codex, Claude Code,
 * and other skill-aware agents automatically discover and know how to operate 2-connect-mcp.
 *
 * Usage:
 *   node scripts/install-skill.mjs [--dry-run]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const sourceSkillDir = path.join(rootDir, ".agents", "skills", "2-connect-mcp");
const dryRun = process.argv.includes("--dry-run");

if (!fs.existsSync(path.join(sourceSkillDir, "SKILL.md"))) {
  console.error(`Source skill not found at: ${sourceSkillDir}`);
  process.exit(1);
}

const home = os.homedir();
const targets = [
  { label: "Antigravity global (~/.gemini/config/skills)", dir: path.join(home, ".gemini", "config", "skills", "2-connect-mcp"), always: true },
  { label: "Universal agents (~/.agents/skills)", dir: path.join(home, ".agents", "skills", "2-connect-mcp"), always: true },
  { label: "Claude Code (~/.claude/skills)", dir: path.join(home, ".claude", "skills", "2-connect-mcp"), always: fs.existsSync(path.join(home, ".claude")) },
];

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) {
      copyDirRecursive(s, d);
    } else if (ent.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

const installed = [];
for (const t of targets) {
  if (!t.always) continue;
  if (!dryRun) {
    copyDirRecursive(sourceSkillDir, t.dir);
  }
  installed.push({ label: t.label, path: t.dir });
}

console.log(JSON.stringify({ ok: true, dryRun, source: sourceSkillDir, installed }, null, 2));

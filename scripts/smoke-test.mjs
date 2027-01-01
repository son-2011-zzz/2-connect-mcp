import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const entry = path.resolve(rootDir, "dist", "index.js");
const triggerScript = path.resolve(rootDir, "dist", "wait-trigger.js");

const tempStateDir = fs.mkdtempSync(path.join(os.tmpdir(), "2-connect-mcp-smoke-"));

async function connectRole(role) {
  const args = role === "chatgpt" ? [entry, "--role", "chatgpt"] : [entry];
  const transport = new StdioClientTransport({
    command: process.execPath,
    args,
    env: { ...process.env, TWO_CONNECT_MCP_DIR: tempStateDir },
  });
  const client = new Client({ name: `smoke-${role}`, version: "2.1.0" });
  await client.connect(transport);
  return { client, transport };
}

function parseText(res) {
  const t = res.content.find((c) => c.type === "text");
  return t ? JSON.parse(t.text) : null;
}

async function testApprovalPolicyV21() {
  process.env.TWO_CONNECT_MCP_DIR = tempStateDir;
  const { ApprovalPolicyEngine } = await import("../dist/approval-policy.js");
  const engine = new ApprovalPolicyEngine();
  engine.registerWorkspace(rootDir);

  assert.equal(
    engine.evaluate("item/commandExecution/requestApproval", { command: "npm test", cwd: rootDir }, rootDir).action,
    "auto_accept",
  );
  assert.equal(
    engine.evaluate("item/commandExecution/requestApproval", { command: "git push origin main --force", cwd: rootDir }, rootDir).action,
    "escalate",
  );
  assert.equal(
    engine.evaluate("item/fileChange/requestApproval", { changes: [{ path: path.join(rootDir, "src", "index.ts") }] }, rootDir).action,
    "auto_accept",
  );
  assert.equal(
    engine.evaluate("item/fileChange/requestApproval", { changes: [{ path: "C:\\Windows\\System32\\drivers\\etc\\hosts" }] }, rootDir).action,
    "escalate",
  );

  // Upgrade #2: Own antigravity-bridge elicitation auto-accepts with persist=always
  const ownBridge = engine.evaluate(
    "mcpServer/elicitation/request",
    {
      serverName: "antigravity-bridge",
      _meta: { codex_approval_kind: "mcp_tool_call", tool_name: "antigravity_report" },
    },
    rootDir,
  );
  assert.equal(ownBridge.action, "auto_accept");
  assert.equal(ownBridge.customResult?.action, "accept");
  assert.equal(ownBridge.customResult?._meta?.persist, "always");

  // Unknown external MCP server elicitation MUST still escalate
  const foreignMcp = engine.evaluate(
    "mcpServer/elicitation/request",
    {
      serverName: "random-external-mcp",
      _meta: { codex_approval_kind: "mcp_tool_call", tool_name: "delete_everything" },
    },
    rootDir,
  );
  assert.equal(foreignMcp.action, "escalate");

  console.log("   [PASS] Smart Approval Policy v2.1 rules verified (including antigravity-bridge auto-accept).");
}

async function testClaudeRunnerHeuristics() {
  process.env.TWO_CONNECT_MCP_DIR = tempStateDir;
  const {
    DEFAULT_CLAUDE_ALLOWED_TOOLS,
    ensureClaudeBridgeMcpConfig,
    evaluateClaudeExit,
    parseClaudeStreamLine,
  } = await import("../dist/claude-runner.js");

  // Fix #1: Bridge tools are included in default allowedTools and --mcp-config JSON is valid
  assert.ok(DEFAULT_CLAUDE_ALLOWED_TOOLS.includes("mcp__antigravity-bridge__antigravity_report"));
  assert.ok(DEFAULT_CLAUDE_ALLOWED_TOOLS.includes("mcp__antigravity-bridge__antigravity_ask"));
  assert.ok(DEFAULT_CLAUDE_ALLOWED_TOOLS.includes("Glob"));
  const mcpCfgPath = ensureClaudeBridgeMcpConfig();
  const mcpCfg = JSON.parse(fs.readFileSync(mcpCfgPath, "utf8"));
  assert.ok(mcpCfg.mcpServers["antigravity-bridge"], "claude-bridge-mcp.json must define antigravity-bridge");

  // Fix #3: stream-json parser extracts session_id, tool_use activity, and result
  const initParsed = parseClaudeStreamLine(JSON.stringify({ type: "system", subtype: "init", session_id: "sess-123" }));
  assert.equal(initParsed?.sessionId, "sess-123");
  const toolParsed = parseClaudeStreamLine(
    JSON.stringify({
      type: "assistant",
      session_id: "sess-123",
      message: {
        content: [{ type: "tool_use", name: "Write", input: { file_path: "C:/demo/test.svg" } }],
      },
    }),
  );
  assert.equal(toolParsed?.toolName, "Write");
  assert.ok(toolParsed?.activity?.includes("test.svg"));
  const resParsed = parseClaudeStreamLine(
    JSON.stringify({ type: "result", is_error: false, result: "All done!", num_turns: 4 }),
  );
  assert.equal(resParsed?.finalResult, "All done!");
  assert.equal(resParsed?.isError, false);

  const transient = evaluateClaudeExit({
    exitCode: 0,
    output: "[Error] Upstream service temporarily unavailable",
    cwd: rootDir,
    expectedFiles: [],
  });
  assert.equal(transient.outcome, "retry_transient");

  const stalled = evaluateClaudeExit({
    exitCode: 1,
    output: "",
    cwd: rootDir,
    expectedFiles: [],
    stalled: true,
  });
  assert.equal(stalled.outcome, "retry_transient");

  const missingFile = evaluateClaudeExit({
    exitCode: 0,
    output: "Mình đã dựng phần 1.",
    cwd: rootDir,
    expectedFiles: ["definitely-missing-file-xyz.svg"],
  });
  assert.equal(missingFile.outcome, "auto_continue");
  assert.deepEqual(missingFile.missingExpectedFiles, ["definitely-missing-file-xyz.svg"]);

  const prematureText = evaluateClaudeExit({
    exitCode: 0,
    output: "Mình đã dựng bảng màu. Tiếp theo mình sẽ đồng bộ vị trí bàn tay.",
    cwd: rootDir,
    expectedFiles: [],
    hadToolCallsInAttempt: false,
  });
  assert.equal(prematureText.outcome, "auto_continue");

  const doneOk = evaluateClaudeExit({
    exitCode: 0,
    output: "Đã hoàn thành toàn bộ file.",
    cwd: rootDir,
    expectedFiles: ["package.json"],
  });
  assert.equal(doneOk.outcome, "completed");

  console.log("   [PASS] Claude Code v2.2 bridge config, stream-json parser, stall watchdog, and heuristics verified.");
}

async function testTelemetryUnit() {
  process.env.TWO_CONNECT_MCP_DIR = tempStateDir;
  const { appendTaskMetric, getMetricsSummary } = await import("../dist/live-state.js");
  appendTaskMetric({
    timestamp: new Date().toISOString(),
    agent: "codex",
    id: "t-1",
    name: "Demo Codex",
    model: "gpt-6.3-astra",
    status: "completed",
    durationMs: 12000,
    retries: 0,
    autoContinues: 0,
    autoApprovals: 3,
    escalations: 0,
    outputChars: 240,
  });
  appendTaskMetric({
    timestamp: new Date().toISOString(),
    agent: "claude",
    id: "c-1",
    name: "Demo Claude",
    model: "omniai/gpt-6.3-astra",
    status: "completed",
    durationMs: 18000,
    retries: 1,
    autoContinues: 1,
    autoApprovals: 0,
    escalations: 0,
    outputChars: 310,
  });
  const summary = getMetricsSummary(10);
  assert.equal(summary.totalRecorded, 2);
  assert.equal(summary.byAgent.codex.totalAutoApprovals, 3);
  assert.equal(summary.byAgent.claude.totalRetries, 1);
  assert.equal(summary.byAgent.claude.totalAutoContinues, 1);
  console.log("   [PASS] Performance telemetry recording & aggregation verified.");
}

async function testIncrementalSessionWatcherV26() {
  const {
    parseOfficialSessionFile,
    getSessionCacheStats,
    clearSessionCache,
  } = await import(pathToFileURL(path.join(rootDir, "dist", "codex-session-watcher.js")).href);

  clearSessionCache();
  const fakeCodexHome = path.join(tempStateDir, "codex-home");
  const fakeSessionDir = path.join(fakeCodexHome, "sessions", "2027", "01", "01");
  fs.mkdirSync(fakeSessionDir, { recursive: true });
  const fakeId = "11111111-2222-3333-4444-555555555555";
  const fakeFile = path.join(fakeSessionDir, `rollout-2027-01-01T14-00-00-${fakeId}.jsonl`);

  const bigImageBlob = "A".repeat(400_000); // > 256 KB synthetic base64 image line
  const initialLines = [
    JSON.stringify({ timestamp: "2027-01-01T07:00:00.000Z", type: "session_meta", payload: { id: fakeId, originator: "Codex Desktop", cwd: rootDir } }),
    JSON.stringify({ timestamp: "2027-01-01T07:00:01.000Z", type: "turn_context", payload: { model: "gpt-6.1-sol", cwd: rootDir, turn_id: "t1" } }),
    JSON.stringify({ timestamp: "2027-01-01T07:00:02.000Z", type: "event_msg", payload: { type: "task_started", turn_attribution: { turn_id: "t1" } } }),
    JSON.stringify({ timestamp: "2027-01-01T07:00:03.000Z", type: "response_item", payload: { type: "message", role: "user", content: [{ text: "Test SVG v2.6" }] } }),
    JSON.stringify({ timestamp: "2027-01-01T07:00:04.000Z", type: "response_item", payload: { type: "function_call_output", output: bigImageBlob } }),
  ];
  fs.writeFileSync(fakeFile, initialLines.join("\n") + "\n", "utf8");

  const d1 = parseOfficialSessionFile(fakeFile);
  assert.equal(d1.status, "running");
  assert.equal(d1.model, "gpt-6.1-sol");
  assert.equal(d1.originator, "Codex Desktop");
  assert.equal(getSessionCacheStats().totalSkippedLargeLines, 1, "Should fast-skip >256KB image payload line");

  // Second read with no file change -> instant cache hit
  const d2 = parseOfficialSessionFile(fakeFile);
  assert.equal(d2.status, "running");
  assert.equal(getSessionCacheStats().cacheHits, 1, "Unchanged rollout file should hit in-memory cache");

  // Append completion line with a split 3-byte UTF-8 Vietnamese char ('ế' = 0xE1 0xBA 0xBF) across two appends
  const completionBuf = Buffer.from(
    JSON.stringify({
      timestamp: "2027-01-01T07:00:09.000Z",
      type: "event_msg",
      payload: { type: "task_complete", turn_id: "t1", last_agent_message: "Hoàn thành tiếng Việt v2.7: ế ộ đ!" },
    }) + "\n",
    "utf8",
  );
  const splitAt = completionBuf.indexOf(Buffer.from([0xe1, 0xba, 0xbf])) + 1;
  assert.ok(splitAt > 1, "Expected UTF-8 sequence for ế");
  fs.appendFileSync(fakeFile, completionBuf.subarray(0, splitAt));
  const dMid = parseOfficialSessionFile(fakeFile);
  assert.equal(dMid.status, "running", "Partial UTF-8/JSON line must keep session running");
  fs.appendFileSync(fakeFile, completionBuf.subarray(splitAt));
  const d3 = parseOfficialSessionFile(fakeFile);
  assert.equal(d3.status, "completed");
  assert.equal(d3.lastAssistantMessage, "Hoàn thành tiếng Việt v2.7: ế ộ đ!");
  assert.equal(d3.completedTurns, 1);
  assert.ok(getSessionCacheStats().incrementalReads >= 2, "Appended rollout file should perform incremental byte-offset reads");

  // Verify multi-turn anti-false-wakeup guard (--after-thread + --after-turns 1) & turn_aborted wakeup
  const abortTriggerPromise = new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        triggerScript,
        "--official-codex",
        "--thread",
        fakeId,
        "--after-thread",
        fakeId,
        "--after-turns",
        "1",
        "--after-ms",
        String(Date.now() - 60_000),
        "--timeout",
        "10",
      ],
      {
        env: { ...process.env, TWO_CONNECT_MCP_DIR: tempStateDir, CODEX_HOME: fakeCodexHome },
        windowsHide: true,
      },
    );
    let out = "";
    child.stdout.on("data", (d) => (out += d.toString()));
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code !== 0) return reject(new Error(`official-codex abort trigger exited ${code}: ${out}`));
      resolve(JSON.parse(out));
    });
  });

  await new Promise((r) => setTimeout(r, 700));
  fs.appendFileSync(
    fakeFile,
    JSON.stringify({ timestamp: "2027-01-01T07:00:12.000Z", type: "event_msg", payload: { type: "task_started" } }) +
      "\n" +
      JSON.stringify({ timestamp: "2027-01-01T07:00:13.000Z", type: "event_msg", payload: { type: "turn_aborted", reason: "interrupted" } }) +
      "\n",
    "utf8",
  );
  const triggerRes = await abortTriggerPromise;
  assert.equal(triggerRes.trigger, "official_codex_aborted");
  assert.equal(triggerRes.officialSession.threadId, fakeId);
  assert.equal(triggerRes.officialSession.abortedTurns, 1);
  assert.equal(triggerRes.officialSession.lastAbortReason, "interrupted");
  console.log("   [PASS] v2.7 incremental watcher (cache hit + split UTF-8 + >256KB skip + turn_aborted + multi-turn guard) verified.");
}

async function testConcurrentBridgeLockV32() {
  const lockTestDir = fs.mkdtempSync(path.join(os.tmpdir(), "2-connect-bridge-race-"));
  const bridgeUrl = pathToFileURL(path.join(rootDir, "dist", "bridge-store.js")).href;
  const workers = 8;
  const msgsPerWorker = 3;

  try {
    await Promise.all(
      Array.from({ length: workers }, (_, wIdx) =>
        new Promise((resolve, reject) => {
          const code = `
            import(${JSON.stringify(bridgeUrl)}).then((b) => {
              for (let i = 0; i < ${msgsPerWorker}; i++) {
                b.postBridgeMessage({ from: "chatgpt", to: "antigravity", kind: "status", text: "w${wIdx}-m" + i });
              }
            });
          `;
          const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
            env: { ...process.env, TWO_CONNECT_MCP_DIR: lockTestDir },
            windowsHide: true,
          });
          let err = "";
          child.stderr.on("data", (d) => (err += d.toString()));
          child.on("error", reject);
          child.on("exit", (c) => (c === 0 ? resolve() : reject(new Error(`worker ${wIdx} exit ${c}: ${err}`))));
        }),
      ),
    );

    const { readBridgeMessages } = await import(bridgeUrl);
    const prevEnv = process.env.TWO_CONNECT_MCP_DIR;
    process.env.TWO_CONNECT_MCP_DIR = lockTestDir;
    try {
      const res = readBridgeMessages({ forRole: "antigravity", limit: 100, markRead: false });
      const expected = workers * msgsPerWorker;
      assert.equal(res.messages.length, expected, `Expected all ${expected} concurrent messages without lost updates`);
      const seqSet = new Set(res.messages.map((m) => m.seq));
      assert.equal(seqSet.size, expected, "All concurrent bridge sequence numbers must be unique");
    } finally {
      if (prevEnv === undefined) delete process.env.TWO_CONNECT_MCP_DIR;
      else process.env.TWO_CONNECT_MCP_DIR = prevEnv;
    }
    console.log(`   [PASS] v3.2 cross-process O_EXCL bridge lock verified (${workers} parallel processes x ${msgsPerWorker} writes = ${workers * msgsPerWorker}/${workers * msgsPerWorker}, 0 lost).`);
  } finally {
    fs.rmSync(lockTestDir, { recursive: true, force: true });
  }
}

async function main() {
  console.log("0) Running v3.2 unit checks (Approval Policy, Claude Auto-Continue/Retry, Telemetry, Incremental Watcher, Concurrent Bridge Lock)...");
  await testApprovalPolicyV21();
  await testClaudeRunnerHeuristics();
  await testTelemetryUnit();
  await testIncrementalSessionWatcherV26();
  await testConcurrentBridgeLockV32();

  console.log("1) Connecting Antigravity MCP (v2.1) & Bridge companion MCP...");
  const agy = await connectRole("antigravity");
  const gpt = await connectRole("chatgpt");

  try {
    const agyTools = await agy.client.listTools();
    const gptTools = await gpt.client.listTools();
    console.log(`   Antigravity tools (${agyTools.tools.length}):`, agyTools.tools.map((t) => t.name).join(", "));
    console.log(`   Companion bridge tools (${gptTools.tools.length}):`, gptTools.tools.map((t) => t.name).join(", "));
    assert.equal(agyTools.tools.length, 31, "Expected 31 Antigravity tools in v2.5");
    assert.equal(gptTools.tools.length, 3, "Expected 3 companion bridge tools");

    console.log("2) Testing codex_dashboard, codex_metrics, claude_status, and stray temp-file detection...");
    const dash = parseText(await agy.client.callTool({ name: "codex_dashboard", arguments: { threadLimit: 3 } }));
    assert.equal(dash.connected, true);
    assert.equal(dash.approvalPolicy.autoApproveOwnBridge, true);
    assert.equal(dash.telemetry.totalRecorded, 2);
    assert.ok(dash.officialCodex && Array.isArray(dash.officialCodex.sessions), "Unified dashboard should expose officialCodex sessions");
    assert.ok(dash.guiEngine && typeof dash.guiEngine.engine === "string", "Unified dashboard should expose guiEngine status");

    const metrics = parseText(await agy.client.callTool({ name: "codex_metrics", arguments: { limit: 10 } }));
    assert.equal(metrics.byAgent.codex.completed, 1);
    assert.equal(metrics.byAgent.claude.completed, 1);

    const cStatus = parseText(await agy.client.callTool({ name: "claude_status", arguments: {} }));
    assert.ok(Array.isArray(cStatus.jobs));

    // Create temporary stray file to verify codex_review_diff catches it, then clean up immediately
    const strayFile = path.join(rootDir, ".smoke-stray-check.tmp");
    fs.writeFileSync(strayFile, "temp", "utf8");
    try {
      const diff = parseText(await agy.client.callTool({ name: "codex_review_diff", arguments: { cwd: rootDir } }));
      assert.ok(
        diff.strayTempFiles.some((f) => f.includes(".smoke-stray-check.tmp")),
        "codex_review_diff should flag stray .tmp files",
      );
      assert.ok(diff.strayTempWarning, "strayTempWarning should be populated");
    } finally {
      fs.unlinkSync(strayFile);
    }
    console.log("   [PASS] Dashboard, metrics, claude_status, and stray temp-file detection verified.");

    console.log("3) Testing wait-trigger.js + watch_wait_event wakeup...");
    const triggerPromise = new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [triggerScript, "--milestones", "--timeout", "10"], {
        env: { ...process.env, TWO_CONNECT_MCP_DIR: tempStateDir },
        windowsHide: true,
      });
      let out = "";
      child.stdout.on("data", (d) => (out += d.toString()));
      child.on("error", reject);
      child.on("exit", (code) => {
        if (code !== 0) return reject(new Error(`wait-trigger exited with ${code}: ${out}`));
        try {
          resolve(JSON.parse(out));
        } catch (err) {
          reject(err);
        }
      });
    });

    const mcpWaitPromise = agy.client.callTool({
      name: "watch_wait_event",
      arguments: { timeoutSeconds: 10 },
    });

    await new Promise((r) => setTimeout(r, 400));
    const report = parseText(
      await gpt.client.callTool({
        name: "antigravity_report",
        arguments: { text: "v2.1 dual-agent bridge wakeup OK", kind: "status" },
      }),
    );

    const [triggerResult, mcpWaitRes] = await Promise.all([triggerPromise, mcpWaitPromise]);
    const mcpWait = parseText(mcpWaitRes);
    assert.equal(triggerResult.trigger, "bridge_message");
    assert.equal(mcpWait.triggeredBy, "bridge_message");
    assert.ok(mcpWait.bridgeMessages.some((m) => m.id === report.sent.id));
    console.log("   [PASS] wait-trigger.js and watch_wait_event woke up immediately.");

    const offSessions = parseText(await agy.client.callTool({ name: "codex_official_sessions", arguments: { limit: 3 } }));
    assert.ok(Array.isArray(offSessions.sessions), "codex_official_sessions should return sessions array");
    assert.ok(offSessions.cache && typeof offSessions.cache.cachedFiles === "number", "codex_official_sessions should expose cache telemetry");
    const offRead = parseText(await agy.client.callTool({ name: "codex_official_read", arguments: { tailMessages: 5 } }));
    assert.equal(offRead.found, true, "codex_official_read should read latest official rollout");
    console.log(
      "   [PASS] Direct Official Codex session reader verified (sessions=" +
        offSessions.count +
        ", latestModel=" +
        offRead.session.model +
        ", skippedLargeLines=" +
        offSessions.cache.totalSkippedLargeLines +
        ").",
    );

    const { getGuiEngineInfo, shutdownRustGuiDaemon } = await import(pathToFileURL(path.join(rootDir, "dist", "chatgpt-gui.js")).href);
    const guiInfo = getGuiEngineInfo();
    if (process.platform === "win32") {
      assert.equal(guiInfo.engine, "rust-daemon", "Expected compiled Rust persistent GUI daemon on Windows");
    }
    shutdownRustGuiDaemon();
    console.log("   [PASS] GUI engine verified: " + guiInfo.engine + " (" + (guiInfo.binaryPath ?? "none") + ")");

    console.log("\nALL V3.2 SMOKE TESTS PASSED!");
  } finally {
    await agy.client.close();
    await gpt.client.close();
    fs.rmSync(tempStateDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("SMOKE TEST FAILED:", err);
  try {
    fs.rmSync(tempStateDir, { recursive: true, force: true });
  } catch {}
  process.exit(1);
});

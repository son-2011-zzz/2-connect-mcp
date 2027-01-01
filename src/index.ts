#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createAntigravityServer } from "./server-antigravity.js";
import { createChatGptCompanionServer } from "./server-chatgpt.js";

function parseRole(argv: string[]): "antigravity" | "chatgpt" {
  const idx = argv.indexOf("--role");
  const val = idx >= 0 ? argv[idx + 1] : process.env.TWO_CONNECT_ROLE;
  return val === "chatgpt" ? "chatgpt" : "antigravity";
}

async function main(): Promise<void> {
  const role = parseRole(process.argv.slice(2));
  const transport = new StdioServerTransport();

  if (role === "chatgpt") {
    const server = createChatGptCompanionServer();
    await server.connect(transport);
    return;
  }

  const { server, codex, claude } = createAntigravityServer();
  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    codex.dispose();
    claude.dispose();
  };
  transport.onclose = () => {
    cleanup();
    process.exit(0);
  };
  process.stdin.on("end", () => {
    cleanup();
    process.exit(0);
  });
  process.stdin.on("close", () => {
    cleanup();
    process.exit(0);
  });
  process.on("SIGINT", () => {
    cleanup();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    cleanup();
    process.exit(0);
  });
  process.on("exit", cleanup);

  await server.connect(transport);
}

main().catch((err) => {
  console.error("[2-connect-mcp] fatal:", err);
  process.exit(1);
});

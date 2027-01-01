import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  getBridgeFilePath,
  postBridgeMessage,
  readBridgeMessages,
  waitForBridgeReply,
} from "./bridge-store.js";

function jsonResult(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

export function createChatGptCompanionServer(): McpServer {
  const server = new McpServer({
    name: "antigravity-bridge",
    version: "1.0.0",
  });

  server.tool(
    "antigravity_report",
    "Send a progress update, completion report, diff summary, or note directly back to Antigravity through the two-way bridge.",
    {
      text: z.string().min(1).describe("Report or status message for Antigravity."),
      kind: z
        .enum(["status", "reply", "note", "task"])
        .optional()
        .describe("Message type (default 'status')."),
      replyTo: z.string().optional().describe("Optional Antigravity message ID this is replying to."),
      threadId: z.string().optional().describe("Optional current Codex threadId."),
    },
    async ({ text, kind, replyTo, threadId }) => {
      const msg = postBridgeMessage({
        from: "chatgpt",
        to: "antigravity",
        kind: kind ?? "status",
        text,
        replyTo,
        threadId,
      });
      return jsonResult({ ok: true, sent: msg, bridgeFile: getBridgeFilePath() });
    },
  );

  server.tool(
    "antigravity_ask",
    "Ask Antigravity a question or request a decision/approval. Optionally wait (long-poll) for Antigravity's direct reply.",
    {
      question: z.string().min(1).describe("Question or decision request for Antigravity."),
      threadId: z.string().optional().describe("Optional current Codex threadId."),
      waitForReplySeconds: z
        .number()
        .int()
        .min(0)
        .max(300)
        .optional()
        .describe("Wait up to N seconds for Antigravity to reply (default 60; set 0 to return immediately)."),
    },
    async ({ question, threadId, waitForReplySeconds }) => {
      const msg = postBridgeMessage({
        from: "chatgpt",
        to: "antigravity",
        kind: "question",
        text: question,
        threadId,
      });
      const waitSec = waitForReplySeconds ?? 60;
      const reply =
        waitSec > 0
          ? await waitForBridgeReply({
              messageId: msg.id,
              forRole: "chatgpt",
              timeoutMs: waitSec * 1000,
            })
          : null;
      return jsonResult({
        sent: msg,
        reply,
        timedOut: waitSec > 0 && reply === null,
      });
    },
  );

  server.tool(
    "antigravity_inbox",
    "Read pending instructions, tasks, or replies sent by Antigravity.",
    {
      unreadOnly: z.boolean().optional().describe("Return only unread messages (default true)."),
      sinceSeq: z.number().int().min(0).optional().describe("Return only messages with seq > sinceSeq."),
      limit: z.number().int().min(1).max(200).optional().describe("Max messages to return (default 20)."),
      markRead: z.boolean().optional().describe("Mark returned messages as read (default true)."),
      includeSelf: z.boolean().optional().describe("Include messages sent by ChatGPT/Codex (default false)."),
    },
    async ({ unreadOnly, sinceSeq, limit, markRead, includeSelf }) => {
      const data = readBridgeMessages({
        forRole: "chatgpt",
        unreadOnly: unreadOnly ?? true,
        sinceSeq,
        limit,
        markRead,
        includeSelf,
      });
      return jsonResult({
        ...data,
        bridgeFile: getBridgeFilePath(),
      });
    },
  );

  return server;
}

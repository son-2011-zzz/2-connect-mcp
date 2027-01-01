import fs from "node:fs";
import path from "node:path";
import { getBridgeDir } from "./bridge-store.js";

export type ApprovalPolicyMode = "manual" | "smart" | "strict";

export interface ApprovalPolicyConfig {
  mode: ApprovalPolicyMode;
  autoApproveWorkspaceFileChanges: boolean;
  autoApproveSafeCommands: boolean;
  autoApproveOwnBridge: boolean;
  allowedWorkspaces: string[];
  extraAllowCommandPatterns: string[];
  extraDenyCommandPatterns: string[];
  updatedAt: string;
}

export interface ApprovalEvaluation {
  action: "auto_accept" | "escalate";
  decision?: "accept";
  customResult?: Record<string, unknown>;
  reason: string;
  matchedRule?: string;
}

const DANGEROUS_COMMAND_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: "rm_recursive_force", regex: /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive\s+--force)\b/i },
  { name: "powershell_remove_recurse_force", regex: /\b(Remove-Item|ri|del|rd|rmdir)\b.*(-Recurse|-r\b).*(-Force|-fo\b)/i },
  { name: "cmd_rmdir_del_force", regex: /\b(rmdir|rd)\s+\/s\b|\bdel\s+\/[sfq]/i },
  { name: "git_force_push", regex: /\bgit\s+push\b.*(--force\b|--force-with-lease\b|\s-f\b)/i },
  { name: "git_hard_reset_or_clean", regex: /\bgit\s+(reset\s+--hard|clean\s+-[a-zA-Z]*f[a-zA-Z]*d|clean\s+-[a-zA-Z]*d[a-zA-Z]*f)/i },
  { name: "remote_pipe_exec", regex: /\b(curl|wget|irm|Invoke-RestMethod|Invoke-WebRequest)\b.*\|\s*(sh|bash|zsh|pwsh|powershell|iex|Invoke-Expression)\b/i },
  { name: "system_destructive", regex: /\b(format(\.com)?|diskpart|bcdedit|shutdown|restart-computer|reg\s+(delete|add)|takeown|icacls\s+.*\/grant)\b/i },
  { name: "publish_or_deploy", regex: /\b(npm\s+publish|pnpm\s+publish|yarn\s+publish|gh\s+repo\s+delete|kubectl\s+delete|terraform\s+destroy)\b/i },
  { name: "credential_access", regex: /(\.ssh\/id_|\bauth\.json\b|\.env\.prod|credentials\.json)/i },
];

const SAFE_COMMAND_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: "js_pkg_scripts", regex: /^\s*(npm|pnpm|yarn|bun)(\.cmd)?\s+(test|run\s+(test|build|lint|typecheck|check|dev|format|smoke|test:[a-z0-9:_-]+)|exec\s+(tsc|vitest|jest|eslint|prettier)|ci|install\b)/i },
  { name: "npx_dev_tools", regex: /^\s*npx(\.cmd)?\s+(tsc|vitest|jest|eslint|prettier|tsx|playwright\s+test)\b/i },
  { name: "node_tsc_checks", regex: /^\s*(tsc|vitest|jest|eslint|prettier|pytest|mypy|ruff|flake8|black|cargo\s+(test|check|build|clippy|fmt)|go\s+(test|build|vet)|dotnet\s+(test|build))\b/i },
  { name: "git_readonly", regex: /^\s*git\s+(status|diff|log|branch|show|rev-parse|ls-files|grep|stash\s+list)\b/i },
  { name: "readonly_shell", regex: /^\s*(ls|dir|pwd|cat|type|head|tail|wc|findstr|rg|grep|Get-ChildItem|Get-Content|Select-String|Test-Path|node\s+-v|npm\s+-v|python\s+--version)\b/i },
];

function getPolicyFilePath(): string {
  return path.join(getBridgeDir(), "policy.json");
}

export function defaultPolicyConfig(): ApprovalPolicyConfig {
  return {
    mode: "smart",
    autoApproveWorkspaceFileChanges: true,
    autoApproveSafeCommands: true,
    autoApproveOwnBridge: true,
    allowedWorkspaces: [],
    extraAllowCommandPatterns: [],
    extraDenyCommandPatterns: [],
    updatedAt: new Date().toISOString(),
  };
}

export class ApprovalPolicyEngine {
  private config: ApprovalPolicyConfig;

  constructor() {
    this.config = this.load();
  }

  private load(): ApprovalPolicyConfig {
    const filePath = getPolicyFilePath();
    if (!fs.existsSync(filePath)) {
      return defaultPolicyConfig();
    }
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<ApprovalPolicyConfig>;
      return {
        ...defaultPolicyConfig(),
        ...raw,
      };
    } catch {
      return defaultPolicyConfig();
    }
  }

  private save(): void {
    const filePath = getPolicyFilePath();
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2), "utf8");
    try {
      fs.renameSync(tmp, filePath);
    } catch {
      fs.writeFileSync(filePath, JSON.stringify(this.config, null, 2), "utf8");
      try {
        fs.unlinkSync(tmp);
      } catch {
        // ignore
      }
    }
  }

  public getConfig(): ApprovalPolicyConfig {
    return { ...this.config };
  }

  public updateConfig(patch: Partial<Omit<ApprovalPolicyConfig, "updatedAt">>): ApprovalPolicyConfig {
    this.config = {
      ...this.config,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.save();
    return this.getConfig();
  }

  public registerWorkspace(cwd: string | undefined): void {
    if (!cwd) return;
    const normalized = normalizeWinPath(cwd);
    if (!this.config.allowedWorkspaces.some((w) => normalizeWinPath(w) === normalized)) {
      this.config.allowedWorkspaces.push(path.resolve(cwd));
      this.config.updatedAt = new Date().toISOString();
      this.save();
    }
  }

  public evaluate(
    method: string,
    params: Record<string, unknown>,
    threadCwd?: string,
  ): ApprovalEvaluation {
    // Auto-approve our own antigravity-bridge MCP elicitation requests in smart mode
    if (method === "mcpServer/elicitation/request") {
      const serverName = typeof params.serverName === "string" ? params.serverName : "";
      const meta = params._meta as Record<string, unknown> | undefined;
      const isBridgeToolCall =
        serverName === "antigravity-bridge" &&
        meta?.codex_approval_kind === "mcp_tool_call";

      if (isBridgeToolCall && this.config.mode === "smart" && this.config.autoApproveOwnBridge) {
        return {
          action: "auto_accept",
          customResult: {
            action: "accept",
            content: {},
            _meta: { persist: "always" },
          },
          reason: `Auto-approved own two-way bridge tool call (${String(meta?.tool_name ?? "antigravity-bridge")}) with persist=always.`,
          matchedRule: "allow:own_antigravity_bridge",
        };
      }
      return {
        action: "escalate",
        reason: `MCP elicitation for "${serverName || "unknown"}" requires explicit Antigravity review.`,
      };
    }

    // User input / permissions always escalate to Antigravity
    if (
      method === "item/tool/requestUserInput" ||
      method === "item/permissions/requestApproval"
    ) {
      return {
        action: "escalate",
        reason: `Method "${method}" always requires explicit Antigravity review.`,
      };
    }

    if (this.config.mode === "manual") {
      return {
        action: "escalate",
        reason: "Approval policy mode is 'manual'.",
      };
    }

    // Command execution approvals
    if (method === "item/commandExecution/requestApproval" || method === "execCommandApproval") {
      if (!this.config.autoApproveSafeCommands || this.config.mode === "strict") {
        return {
          action: "escalate",
          reason: `Command execution requires review under mode '${this.config.mode}'.`,
        };
      }

      const cmdStr = extractCommandString(params);
      const cmdCwd = extractCommandCwd(params) ?? threadCwd;

      if (!cmdStr) {
        return {
          action: "escalate",
          reason: "Could not inspect command string; escalating for safety.",
        };
      }

      for (const pat of this.config.extraDenyCommandPatterns) {
        try {
          if (new RegExp(pat, "i").test(cmdStr)) {
            return {
              action: "escalate",
              reason: `Blocked by custom deny rule: ${pat}`,
              matchedRule: `custom_deny:${pat}`,
            };
          }
        } catch {
          // ignore invalid regex
        }
      }

      for (const rule of DANGEROUS_COMMAND_PATTERNS) {
        if (rule.regex.test(cmdStr)) {
          return {
            action: "escalate",
            reason: `Dangerous command pattern detected (${rule.name}); escalating to Antigravity.`,
            matchedRule: `deny:${rule.name}`,
          };
        }
      }

      if (cmdCwd && !this.isInsideAllowedWorkspace(cmdCwd, threadCwd)) {
        return {
          action: "escalate",
          reason: `Command cwd "${cmdCwd}" is outside allowed workspace roots.`,
          matchedRule: "outside_workspace_cwd",
        };
      }

      for (const pat of this.config.extraAllowCommandPatterns) {
        try {
          if (new RegExp(pat, "i").test(cmdStr)) {
            return {
              action: "auto_accept",
              decision: "accept",
              reason: `Auto-approved by custom allow rule: ${pat}`,
              matchedRule: `custom_allow:${pat}`,
            };
          }
        } catch {
          // ignore invalid regex
        }
      }

      for (const rule of SAFE_COMMAND_PATTERNS) {
        if (rule.regex.test(cmdStr)) {
          return {
            action: "auto_accept",
            decision: "accept",
            reason: `Auto-approved safe dev command (${rule.name}) inside workspace.`,
            matchedRule: `allow:${rule.name}`,
          };
        }
      }

      return {
        action: "escalate",
        reason: `Command did not match safe allowlist; escalating to Antigravity: ${cmdStr.slice(0, 120)}`,
      };
    }

    // File change / patch approvals
    if (method === "item/fileChange/requestApproval" || method === "applyPatchApproval") {
      if (!this.config.autoApproveWorkspaceFileChanges || this.config.mode === "strict") {
        return {
          action: "escalate",
          reason: `File changes require review under mode '${this.config.mode}'.`,
        };
      }

      const paths = extractTargetFilePaths(params, threadCwd);
      if (paths.length === 0) {
        if (threadCwd && this.isInsideAllowedWorkspace(threadCwd, threadCwd)) {
          return {
            action: "auto_accept",
            decision: "accept",
            reason: "Auto-approved workspace file change (within thread workspace).",
            matchedRule: "allow:workspace_file_change",
          };
        }
        return {
          action: "escalate",
          reason: "Could not verify target file paths are inside allowed workspace.",
        };
      }

      for (const fp of paths) {
        if (!this.isInsideAllowedWorkspace(fp, threadCwd)) {
          return {
            action: "escalate",
            reason: `File path "${fp}" is outside allowed workspace roots.`,
            matchedRule: "deny:outside_workspace_file",
          };
        }
        if (/(\.env($|\.)|id_rsa|id_ed25519|auth\.json)$/i.test(fp)) {
          return {
            action: "escalate",
            reason: `Sensitive file "${fp}" requires explicit review.`,
            matchedRule: "deny:sensitive_file",
          };
        }
      }

      return {
        action: "auto_accept",
        decision: "accept",
        reason: `Auto-approved ${paths.length} file change(s) inside workspace.`,
        matchedRule: "allow:workspace_file_change",
      };
    }

    return {
      action: "escalate",
      reason: `Unhandled approval method "${method}"; escalating to Antigravity.`,
    };
  }

  private isInsideAllowedWorkspace(targetPath: string, threadCwd?: string): boolean {
    const roots = [...this.config.allowedWorkspaces];
    if (threadCwd) roots.push(threadCwd);
    if (roots.length === 0) return false;

    const normTarget = normalizeWinPath(path.resolve(targetPath));
    return roots.some((root) => {
      const normRoot = normalizeWinPath(path.resolve(root));
      return normTarget === normRoot || normTarget.startsWith(normRoot + "/");
    });
  }
}

function normalizeWinPath(p: string): string {
  return path.resolve(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function extractCommandString(params: Record<string, unknown>): string {
  if (typeof params.command === "string") return params.command;
  if (Array.isArray(params.command)) return params.command.map(String).join(" ");
  if (typeof params.parsedCmd === "string") return params.parsedCmd;
  const item = params.item as Record<string, unknown> | undefined;
  if (item) {
    if (typeof item.command === "string") return item.command;
    if (Array.isArray(item.command)) return item.command.map(String).join(" ");
  }
  return "";
}

function extractCommandCwd(params: Record<string, unknown>): string | undefined {
  if (typeof params.cwd === "string") return params.cwd;
  const item = params.item as Record<string, unknown> | undefined;
  if (item && typeof item.cwd === "string") return item.cwd;
  return undefined;
}

function extractTargetFilePaths(params: Record<string, unknown>, baseCwd?: string): string[] {
  const out: string[] = [];
  const push = (raw: unknown) => {
    if (typeof raw !== "string" || !raw.trim()) return;
    out.push(baseCwd && !path.isAbsolute(raw) ? path.resolve(baseCwd, raw) : path.resolve(raw));
  };

  if (typeof params.grantRoot === "string") push(params.grantRoot);
  if (typeof params.path === "string") push(params.path);
  if (Array.isArray(params.paths)) params.paths.forEach(push);

  const changes = params.changes ?? params.fileChanges ?? (params.item as Record<string, unknown> | undefined)?.changes;
  if (Array.isArray(changes)) {
    for (const ch of changes) {
      if (ch && typeof ch === "object") {
        push((ch as Record<string, unknown>).path ?? (ch as Record<string, unknown>).filePath);
      }
    }
  } else if (changes && typeof changes === "object") {
    for (const key of Object.keys(changes as Record<string, unknown>)) {
      push(key);
    }
  }
  return out;
}

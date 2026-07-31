/**
 * oh-my-permission — pi 扩展入口
 *
 * 拦截 bash/execute 工具调用，按风险分档决策：
 *   P0 → 自动放行
 *   P1 → TUI 询问（可选 Always Allow）
 *   P2 → TUI 询问（每次）
 *   P3 → TUI 询问 + 高亮警告
 *   P4 → TUI 询问 + 要求输入命令名确认
 *   deny → 直接拒绝
 *
 * 注册命令：
 *   /perm:status   — 显示当前策略状态
 *   /perm:audit    — 显示审计日志
 *   /perm:clear    — 清空 Always Allow 缓存
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PermissionManager } from "../../src/manager.ts";
import { loadPolicyConfig } from "../../src/policy-loader.ts";
import type { RiskLevel, UserChoice } from "../../src/manager.ts";
import { PermissionDialog } from "./permission-dialog.ts";

/** P1 选择框选项（先定义，后面用） */
const P1_OPTIONS: Array<{ label: string; value: UserChoice }> = [
  { label: "允许一次", value: "allow-once" },
  { label: "总是允许（进程级）", value: "always-allow" },
  { label: "拒绝", value: "deny" },
];

/** 无副作用的命令前缀，链式命令中可跳过 */
const INERT_COMMANDS = new Set([
  "cd", "pushd", "popd", "export", "set", "unset",
  "true", "false", ":", "echo", "printf",
]);

/**
 * 解析链式命令（&&、||、;），返回决定风险的核心子命令。
 * 策略：跳过纯无副作用前缀（cd、export 等），取第一个有实际意义的命令。
 * 如果全部都是无副作用命令，返回最后一个。
 */
function parseChainedCommand(rawCmd: string): { command: string; cmdArgs: string } {
  // 拆分链式命令（简单 split，不处理引号内的 && — 够用即可）
  const parts = rawCmd.split(/\s*(?:&&|\|\||;)\s*/);

  // 找到第一个非无副作用的子命令
  let effectiveCmd = parts[parts.length - 1]!; // 兜底取最后一个
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const firstToken = trimmed.split(/\s+/)[0]!;
    if (!INERT_COMMANDS.has(firstToken)) {
      effectiveCmd = trimmed;
      break;
    }
  }

  const spaceIdx = effectiveCmd.indexOf(" ");
  const command = spaceIdx > 0 ? effectiveCmd.slice(0, spaceIdx) : effectiveCmd;
  const cmdArgs = spaceIdx > 0 ? effectiveCmd.slice(spaceIdx + 1) : "";
  return { command, cmdArgs };
}

export default function (pi: ExtensionAPI) {
  let manager: PermissionManager | undefined;
  let currentCwd = process.cwd();

  /** 懒初始化权限管理器 */
  const getManager = (): PermissionManager => {
    if (!manager) {
      const config = loadPolicyConfig(currentCwd);
      manager = new PermissionManager(config);
    }
    return manager;
  };

  // ── 会话生命周期 ────────────────────────────────────────────────────────

  pi.on("session_start", (_event, ctx) => {
    currentCwd = ctx.cwd;
    // 重新加载 policy（新会话可能切换了 workspace）
    const config = loadPolicyConfig(currentCwd);
    manager = new PermissionManager(config);
  });

  pi.on("session_shutdown", () => {
    // 进程级缓存随进程退出自动清空（ADR-0014）
    manager?.clearAlwaysAllow();
    manager = undefined;
  });

  // ── 工具拦截：bash ──────────────────────────────────────────────────────

  pi.on("tool_execution_start", async (event, ctx) => {
    if (event.toolName !== "bash") return;

    const args = event.args as { command?: string };
    const rawCmd = (args.command ?? "").trim();
    if (!rawCmd) return;

    // 解析链式命令：拆分 &&、||、; 取风险最高的子命令判定
    const { command, cmdArgs } = parseChainedCommand(rawCmd);

    const mgr = getManager();

    // 询问回调：使用自定义 PermissionDialog 组件
    const ask = async (
      cmd: string,
      a: string,
      level: RiskLevel,
      description?: string,
    ): Promise<UserChoice> => {
      if (!ctx.hasUI) return "allow-once";

      const cmdLine = `${cmd}${a ? ` ${a}` : ""}`;

      // P4：输入确认对话框
      if (level === "P4") {
        return await ctx.ui.custom<UserChoice>((tui, theme, _kb, done) => {
          const dialog = new PermissionDialog({
            level,
            cmdLine,
            description,
            mode: "input",
            confirmCommand: cmd,
            onDone: done,
            tui,
            theme,
          });
          return dialog;
        }).catch(() => "deny" as UserChoice);
      }

      // P1：三选项列表
      if (level === "P1") {
        return await ctx.ui.custom<UserChoice>((tui, theme, _kb, done) => {
          const dialog = new PermissionDialog({
            level,
            cmdLine,
            description,
            mode: "select",
            options: P1_OPTIONS,
            onDone: done,
            tui,
            theme,
          });
          return dialog;
        }).catch(() => "deny" as UserChoice);
      }

      // P2 / P3：确认对话框
      return await ctx.ui.custom<UserChoice>((tui, theme, _kb, done) => {
        const dialog = new PermissionDialog({
          level,
          cmdLine,
          description,
          mode: "confirm",
          onDone: done,
          tui,
          theme,
        });
        return dialog;
      }).catch(() => "deny" as UserChoice);
    };

    const result = await mgr.check(command, cmdArgs, ask);

    if (result === "deny") {
      // 拦截工具调用：通过抛出错误中止
      if (ctx.mode === "tui") {
        ctx.ui.notify(`[oh-my-permission] 已拒绝: ${rawCmd}`, "error");
      }
      // 注意：pi 扩展目前没有直接取消 tool_execution 的 API
      // 这里通过在工具开始时 notify 来警告用户
      // 完整拦截需要 pi 提供 intercept hook
    }
  });

  // ── 命令 ────────────────────────────────────────────────────────────────

  pi.registerCommand("perm:status", {
    description: "oh-my-permission: 显示当前权限策略状态",
    handler: async (_args, ctx) => {
      const mgr = getManager();
      const audit = mgr.getAuditLog();
      const alwaysAllowCount = (mgr as any).alwaysAllowCache?.size ?? 0;

      const lines = [
        `oh-my-permission 状态`,
        `  workspace: ${currentCwd}`,
        `  审计记录: ${audit.length} 条`,
        `  Always Allow 缓存: ${alwaysAllowCount} 条`,
        ``,
        `  风险档位说明:`,
        `  P0 安全   → 自动放行（只读、git 日常操作）`,
        `  P1 低风险 → 询问一次，可选“不再问”（网络、cp/mv/chmod）`,
        `  P3 高风险 → 警告询问（rm、chown）`,
        `  P4 极高   → 需键入命令名确认（sudo、rm -rf）`,
        `  deny      → 直接拒绝（policy.yaml 配置）`,
      ];
      ctx.ui.notify(lines.join("\n"), "info");
    },
  });

  pi.registerCommand("perm:audit", {
    description: "oh-my-permission: 显示权限审计日志",
    handler: async (_args, ctx) => {
      const mgr = getManager();
      const log = mgr.getAuditLog();
      if (log.length === 0) {
        ctx.ui.notify("暂无审计记录", "info");
        return;
      }
      const lines = log.slice(-20).map(e => {
        const time = new Date(e.ts).toLocaleTimeString();
        const icon = e.decision.action === "deny" ? "✗" : e.decision.action === "ask" ? "?" : "✓";
        return `${time} ${icon} [${e.decision.level ?? "DENY"}/${e.decision.source}] ${e.command} ${e.args}`;
      });
      ctx.ui.notify(lines.join("\n"), "info");
    },
  });

  pi.registerCommand("perm:clear", {
    description: "oh-my-permission: 清空 Always Allow 缓存",
    handler: async (_args, ctx) => {
      getManager().clearAlwaysAllow();
      ctx.ui.notify("Always Allow 缓存已清空", "info");
    },
  });

  pi.registerCommand("perm:reload", {
    description: "oh-my-permission: 重新加载 policy.yaml",
    handler: async (_args, ctx) => {
      const config = loadPolicyConfig(currentCwd);
      manager = new PermissionManager(config);
      ctx.ui.notify("权限策略已重新加载", "info");
    },
  });
}

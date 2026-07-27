/**
 * oh-my-tui — pi 扩展入口（Kimi Code 风格外观）
 *
 * 接管以下 pi UI 接入点：
 *   1. setFooter()     — Kimi Code 风格双行状态栏（增强版）
 *   2. setHeader()     — 启动欢迎横幅（可选）
 *   3. 事件驱动数据流  — 自动订阅 MODEL_INFO_CHANNEL / GIT_INFO_CHANNEL
 *   4. setWidget()     — 操作摘要面板（summary-panel）
 *
 * 注册命令：
 *   /omt:help     — 快捷键参考 overlay
 *   /omt:demo     — 消息流 demo widget
 *   /omt:clear    — 清除 widgets
 *   /omt:theme    — 切换 dark/light 主题
 *   /omt:summary  — 展开完整操作历史 overlay
 *   Ctrl+Shift+H  — 快捷键打开帮助面板
 *   Ctrl+Shift+S  — 快捷键打开操作历史 overlay
 */

import { readdirSync, existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, sep, resolve, isAbsolute } from "node:path";

import type { ExtensionAPI, Theme as PiTheme } from "@earendil-works/pi-coding-agent";
import { Container, Spacer } from "@earendil-works/pi-tui";
import { KimiFooterComponent } from "../../src/components/chrome/kimi-footer.js";
import { WelcomeComponent } from "../../src/components/chrome/welcome.js";
import { HelpPanelComponent } from "../../src/components/dialogs/help-panel.js";
import { WelcomeExpandOverlay } from "../../src/components/dialogs/welcome-expand.js";
import type { WelcomeExpandOptions } from "../../src/components/dialogs/welcome-expand.js";
import { TranscriptController } from "../../src/controllers/transcript-controller.js";
import {
  SummaryPanelComponent,
  SummaryOverlayComponent,
  summarizeArgs,
} from "../../src/components/panes/summary-panel.js";
import { currentTheme, darkPalette, lightPalette, type ColorPalette } from "../../src/theme/index.js";
import {
  MODEL_INFO_CHANNEL,
  GIT_INFO_CHANNEL,
  REFRESH_CHANNEL,
  isModelInfoState,
  isGitInfoState,
  emptyModelInfoState,
  emptyGitInfoState,
} from "../../src/events/dashboard-state.js";
import {
  registerToolRendering,
  DEFAULT_TOOL_RENDER_CONFIG,
  type ToolRenderConfig,
} from "../../src/tool-rendering/index.js";

/** 从 cwd 向上查找 AGENTS.md */
function findContextFiles(cwd: string): string[] {
  const found: string[] = [];
  // 全局 AGENTS.md
  const global = join(homedir(), ".pi", "agent", "AGENTS.md");
  if (existsSync(global)) found.push("~/.pi/agent/AGENTS.md");
  // 项目 AGENTS.md（从 cwd 向上到根）
  let dir = cwd;
  const root = sep === "/" ? "/" : dir.match(/^[A-Za-z]:\\/)![0];
  while (true) {
    const p = join(dir, "AGENTS.md");
    if (existsSync(p) && p !== global) found.push(p);
    const parent = dirname(dir);
    if (parent === dir || parent === root) break;
    dir = parent;
  }
  return found;
}

/** 读取 pi settings.json 中的 packages 列表 */
function readPiPackages(): string[] {
  try {
    const raw = readFileSync(join(homedir(), ".pi", "agent", "settings.json"), "utf-8");
    const cfg = JSON.parse(raw);
    return cfg.packages ?? [];
  } catch {
    return [];
  }
}

/** 解析包路径：npm:xxx 或本地路径 */
function resolvePackageDir(pkg: string): string | undefined {
  if (pkg.startsWith("npm:")) {
    const name = pkg.slice(4);
    // 尝试在 pi 的 npm 目录下找
    const npmDir = join(homedir(), ".pi", "agent", "npm", "node_modules", name);
    if (existsSync(npmDir)) return npmDir;
    return undefined;
  }
  if (isAbsolute(pkg)) {
    return existsSync(pkg) ? pkg : undefined;
  }
  return undefined;
}

/** 读取 pi 包中的扩展名 */
function findPackageExtensions(): string[] {
  const names: string[] = [];
  for (const pkg of readPiPackages()) {
    const pkgDir = resolvePackageDir(pkg);
    if (!pkgDir) continue;
    try {
      const pkgJson = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf-8"));
      const extDirs = pkgJson.pi?.extensions;
      if (!extDirs || !Array.isArray(extDirs)) continue;
      for (const rel of extDirs) {
        const absDir = resolve(pkgDir, rel);
        if (!existsSync(absDir)) continue;
        for (const entry of readdirSync(absDir, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            names.push(entry.name);
          } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".js")) {
            names.push(entry.name.replace(/\.(ts|js)$/, ""));
          }
        }
      }
    } catch {
      // 忽略包读取错误
    }
  }
  return names.sort();
}

/** 读取全局扩展目录 + pi 包扩展 */
function findGlobalExtensions(): string[] {
  const names: string[] = [];
  // 全局扩展目录
  const dir = join(homedir(), ".pi", "agent", "extensions");
  try {
    for (const f of readdirSync(dir)) {
      if (f.endsWith(".ts") || f.endsWith(".js")) {
        names.push(f.replace(/\.(ts|js)$/, ""));
      }
    }
  } catch {
    // 忽略
  }
  // pi 包扩展
  names.push(...findPackageExtensions());
  return names.sort((a, b) => a.localeCompare(b));
}

export default function (pi: ExtensionAPI) {

  // ── 工具渲染配置 ──────────────────────────────────────────────────────────
  let toolRenderConfig: ToolRenderConfig = { ...DEFAULT_TOOL_RENDER_CONFIG };
  const getToolRenderConfig = (): ToolRenderConfig => toolRenderConfig;

  // 注册工具输出渲染增强 + 思考标签
  registerToolRendering(pi, getToolRenderConfig);

  // ── Footer ──────────────────────────────────────────────────────────────
  let footerRef: KimiFooterComponent | undefined;
  let modelInfo = emptyModelInfoState();
  let gitInfo = emptyGitInfoState();

  // 事件驱动数据流 — 自动订阅 model/git 信息
  const stopModelListener = pi.events.on(MODEL_INFO_CHANNEL, (value) => {
    if (!isModelInfoState(value)) return;
    modelInfo = value;
    footerRef?.setModelInfo(modelInfo);
  });

  const stopGitListener = pi.events.on(GIT_INFO_CHANNEL, (value) => {
    if (!isGitInfoState(value)) return;
    gitInfo = value;
    footerRef?.setGitInfo(gitInfo);
  });

  // ── 主题同步 ──────────────────────────────────────────────────────────────
  /**
   * 将 pi 内建主题的 mdHeading 颜色设为 oh-my-tui 的 primary 色，
   * 使 [Skills] / [Prompts] / [Extensions] 等章节标题颜色与欢迎页主题色一致。
   */
  function syncSectionHeaderColor(piTheme: PiTheme, palette: ColorPalette) {
    const hex = palette.primary;
    const r = Number.parseInt(hex.slice(1, 3), 16);
    const g = Number.parseInt(hex.slice(3, 5), 16);
    const b = Number.parseInt(hex.slice(5, 7), 16);
    (piTheme as any).fgColors.set("mdHeading", `\x1b[38;2;${r};${g};${b}m`);
  }

  // ── 欢迎页展开数据 ─────────────────────────────────────────────────────────
  let lastWelcomeExpandOpts: WelcomeExpandOptions | undefined;

  // ── 摘要面板 ──────────────────────────────────────────────────────────────
  let summaryPanel: SummaryPanelComponent | undefined;
  /** 当前正在使用的 ctx（用于动态更新 working message） */
  let activeCtx: any = undefined;

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode !== "tui") return;

    // 同步章节标题颜色
    syncSectionHeaderColor(ctx.ui.theme, currentTheme.palette);

    ctx.ui.setFooter((tui, theme, footerData) => {
      footerRef = new KimiFooterComponent(tui, theme, footerData);
      // 从 session 获取实时上下文用量（备用，无事件驱动时仍能展示）
      footerRef.setContextUsageProvider(() => ctx.getContextUsage());
      // 从 session 获取实时费用统计
      footerRef.setUsageStatsProvider(() => {
        let totalCost = 0;
        for (const entry of ctx.sessionManager.getEntries()) {
          const usage = (entry as any).message?.usage;
          if (usage?.cost?.total) totalCost += usage.cost.total;
        }
        return { cost: totalCost, inputTokens: 0, outputTokens: 0 };
      });
      // 用当前已知数据初始化
      const model = ctx.model;
      if (model) footerRef.setModelInfo({
        ...modelInfo,
        modelId: model.id,
        modelName: model.name ?? model.id,
      });
      footerRef.setCwd(ctx.cwd);
      // 如果有已缓存的 git 信息，也推送
      if (gitInfo.isRepository) {
        footerRef.setGitInfo(gitInfo);
      }
      return footerRef;
    });

    ctx.ui.setHeader((_tui, _theme) => {
      const model = ctx.model;
      // 技能列表（从 pi 专属目录读取）
      const skillsDir = join(homedir(), ".pi", "agent", "skills");
      let skillNames: string[] = [];
      try {
        skillNames = readdirSync(skillsDir, { withFileTypes: true })
          .filter((d) => {
            if (d.isDirectory()) return true;
            if (d.isSymbolicLink()) {
              try { return statSync(join(skillsDir, d.name)).isDirectory(); }
              catch { return false; }
            }
            return false;
          })
          .map((d) => d.name)
          .sort((a, b) => a.localeCompare(b));
      } catch {
        // 忽略
      }
      // 扩展列表
      const extNames = findGlobalExtensions();
      // 上下文文件
      const contextFiles = findContextFiles(ctx.cwd);
      // 缓存展开数据，供 /omt:welcome-expand 使用
      lastWelcomeExpandOpts = {
        skills: skillNames,
        extensions: extNames,
        contextFiles,
      };

      const welcome = new WelcomeComponent({
        model: model?.id ?? "",
        cwd: ctx.cwd,
        skills: skillNames,
        extensions: extNames,
        contextFiles,
      });
      return welcome;
    });

    // 初始化摘要面板（带 onChange 回调，实时同步到 working message）
    summaryPanel = new SummaryPanelComponent(() => {
      if (!activeCtx) return;
      const running = summaryPanel?.getCurrentRunning();
      const completed = summaryPanel?.getState().completedCount ?? 0;
      if (running) {
        // 显示当前工具名 + 已完成计数
        const summary = summarizeArgs(running.toolName, running.args);
        const msg = summary
          ? `${running.toolName} ${summary}  ·  ✓${completed}`
          : `${running.toolName}  ·  ✓${completed}`;
        activeCtx.ui.setWorkingMessage(msg);
      } else if (completed > 0) {
        activeCtx.ui.setWorkingMessage(`✓${completed} 完成`);
      } else {
        activeCtx.ui.setWorkingMessage("Working…");
      }
    });
    ctx.ui.setWidget(
      "omt:summary",
      (_tui, _theme) => summaryPanel!,
      { placement: "aboveEditor" },
    );
  });

  // model 切换时更新
  pi.on("model_select" as any, async (event: any, _ctx) => {
    if (!footerRef) return;
    if (event.model?.id) {
      footerRef.setModelInfo({
        ...modelInfo,
        modelId: event.model.id,
        modelName: event.model.name ?? event.model.id,
      });
    }
  });

  // 当 model-info / git-info 扩展发出 refresh 信号时，触发一次初始渲染
  pi.events.on(REFRESH_CHANNEL, () => {
    footerRef?.setModelInfo(modelInfo);
    footerRef?.setGitInfo(gitInfo);
  });

  // ── Agent 事件：摘要面板生命周期 + Working 指示器联动 ──────────────────

  pi.on("agent_start", async (_event, ctx) => {
    summaryPanel?.reset();
    if (ctx.mode !== "tui") return;

    // 缓存当前 ctx，供 summaryPanel onChange 回调实时更新 working message
    activeCtx = ctx;

    // 设置自定义 spinner 动画
    ctx.ui.setWorkingIndicator({
      frames: [
        ctx.ui.theme.fg("dim", "·"),
        ctx.ui.theme.fg("muted", "•"),
        ctx.ui.theme.fg("accent", "●"),
        ctx.ui.theme.fg("muted", "•"),
      ],
      intervalMs: 120,
    });

    // 初始 working message
    ctx.ui.setWorkingMessage("Working…");
  });

  // 缓存 tool call args，因为 tool_execution_end 没有 args
  const toolCallArgs = new Map<string, Record<string, unknown>>();

  pi.on("tool_execution_start", async (event, _ctx) => {
    const args = event.args as Record<string, unknown>;
    toolCallArgs.set(event.toolCallId, args);
    summaryPanel?.startTool(event.toolName, args);
  });

  pi.on("tool_execution_end", async (event, _ctx) => {
    const args = toolCallArgs.get(event.toolCallId) ?? {};
    toolCallArgs.delete(event.toolCallId);
    summaryPanel?.endTool(
      event.toolName,
      args,
      event.result,
      event.isError,
    );
  });

  pi.on("agent_end", async (_event, ctx) => {
    summaryPanel?.finishAgent();

    if (ctx.mode === "tui") {
      // 恢复默认 working message
      ctx.ui.setWorkingMessage();
      // 恢复默认 spinner
      ctx.ui.setWorkingIndicator();
      // Agent 结束通知
      ctx.ui.notify("操作完成，按 Ctrl+Shift+S 查看摘要面板", "info");
    }

    activeCtx = undefined;
  });

  // ── /omt:welcome-expand overlay ────────────────────────────────────────
  pi.registerCommand("omt:welcome-expand", {
    description: "oh-my-tui: 展开欢迎页全部资源列表（技能/扩展/上下文）",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("omt:welcome-expand 仅在 TUI 模式下可用", "warning");
        return;
      }
      if (!lastWelcomeExpandOpts) {
        ctx.ui.notify("暂无欢迎页数据，请重启会话", "warning");
        return;
      }
      await ctx.ui.custom<void>(
        (_tui, _theme, _kb, done) => new WelcomeExpandOverlay(() => done(undefined), lastWelcomeExpandOpts!),
        {
          overlay: true,
          overlayOptions: { width: "55%", maxHeight: "80%", anchor: "center" },
        },
      );
    },
  });

  // ── Ctrl+Shift+W 快捷键：展开欢迎页全部资源列表 ────────────────────────
  pi.registerShortcut("ctrl+shift+w", {
    description: "oh-my-tui: 展开欢迎页全部资源列表",
    handler: async (ctx) => {
      if (ctx.mode !== "tui") return;
      if (!lastWelcomeExpandOpts) return;
      await ctx.ui.custom<void>(
        (_tui, _theme, _kb, done) => new WelcomeExpandOverlay(() => done(undefined), lastWelcomeExpandOpts!),
        {
          overlay: true,
          overlayOptions: { width: "55%", maxHeight: "80%", anchor: "center" },
        },
      );
    },
  });

  // ── /omt:help overlay ───────────────────────────────────────────────────
  pi.registerCommand("omt:help", {
    description: "oh-my-tui: 快捷键参考",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("omt:help 仅在 TUI 模式下可用", "warning");
        return;
      }
      await ctx.ui.custom<void>(
        (_tui, _theme, _kb, done) => new HelpPanelComponent(() => done(undefined)),
        {
          overlay: true,
          overlayOptions: { width: "55%", maxHeight: "80%", anchor: "center" },
        },
      );
    },
  });

  // ── Ctrl+Shift+H 快捷键 ─────────────────────────────────────────────────
  pi.registerShortcut("ctrl+shift+h", {
    description: "oh-my-tui: 快捷键参考",
    handler: async (ctx) => {
      if (ctx.mode !== "tui") return;
      await ctx.ui.custom<void>(
        (_tui, _theme, _kb, done) => new HelpPanelComponent(() => done(undefined)),
        {
          overlay: true,
          overlayOptions: { width: "55%", maxHeight: "80%", anchor: "center" },
        },
      );
    },
  });

  // ── /omt:summary overlay（展开完整操作历史）──────────────────────────────
  pi.registerCommand("omt:summary", {
    description: "oh-my-tui: 展开完整操作历史 overlay",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("omt:summary 仅在 TUI 模式下可用", "warning");
        return;
      }

      const records = summaryPanel?.getRecords() ?? [];
      await ctx.ui.custom<void>(
        (_tui, _theme, _kb, done) =>
          new SummaryOverlayComponent(records, () => done(undefined)),
        {
          overlay: true,
          overlayOptions: { width: "60%", maxHeight: "70%", anchor: "center" },
        },
      );
    },
  });

  // ── Ctrl+Shift+S 快捷键：展开操作历史 ──────────────────────────────────
  pi.registerShortcut("ctrl+shift+s", {
    description: "oh-my-tui: 展开完整操作历史",
    handler: async (ctx) => {
      if (ctx.mode !== "tui") return;

      const records = summaryPanel?.getRecords() ?? [];
      await ctx.ui.custom<void>(
        (_tui, _theme, _kb, done) =>
          new SummaryOverlayComponent(records, () => done(undefined)),
        {
          overlay: true,
          overlayOptions: { width: "60%", maxHeight: "70%", anchor: "center" },
        },
      );
    },
  });

  // ── /omt:demo widget ────────────────────────────────────────────────────
  pi.registerCommand("omt:demo", {
    description: "oh-my-tui: 消息流 demo widget",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("omt:demo 仅在 TUI 模式下可用", "warning");
        return;
      }

      ctx.ui.setWidget(
        "omt:demo",
        (tui, _theme) => {
          const wrapper = new Container();
          const tc = new TranscriptController(() => tui.requestRender());

          tc.addUserMessage("Hello, oh-my-tui!");
          tc.addAssistantMessage(
            "Hi! I'm a **custom TUI component** built with `@earendil-works/pi-tui`.\n\n" +
              "- User messages render in gold  `❯`\n" +
              "- Assistant replies use Markdown\n" +
              "- Tool calls show ▸ / ✓ / ✗ status",
          );
          const toolHandle = tc.beginToolCall("bash", "ls -la");
          toolHandle.update({
            output: "total 8\ndrwxr-xr-x  5 user staff  160 Jul 25 12:00 .",
            status: "done",
          });

          wrapper.addChild(tc.container);
          wrapper.addChild(new Spacer(1));
          return wrapper;
        },
        { placement: "aboveEditor" },
      );

      ctx.ui.notify("oh-my-tui demo 已激活", "info");
    },
  });

  // ── /omt:clear ──────────────────────────────────────────────────────────
  pi.registerCommand("omt:clear", {
    description: "oh-my-tui: 清除所有 widgets",
    handler: async (_args, ctx) => {
      ctx.ui.setWidget("omt:summary", undefined);
      ctx.ui.setWidget("omt:demo", undefined);
      ctx.ui.notify("oh-my-tui widgets 已清除", "info");
    },
  });

  // ── /omt:theme ──────────────────────────────────────────────────────────
  pi.registerCommand("omt:theme", {
    description: "oh-my-tui: 切换 dark/light 主题，同步章节标题颜色",
    handler: async (_args, ctx) => {
      const isDark = currentTheme.palette === darkPalette;
      currentTheme.setPalette(isDark ? lightPalette : darkPalette);
      // 同步 pi 内建主题的章节标题颜色
      syncSectionHeaderColor(ctx.ui.theme, currentTheme.palette);
      ctx.ui.notify(`oh-my-tui 主题: ${isDark ? "light" : "dark"}`, "info");
    },
  });

  // ── /omt:display — 工具渲染配置 ────────────────────────────────────────
  pi.registerCommand("omt:display", {
    description: "oh-my-tui: 工具输出渲染设置 (show|preset|reset)",
    handler: async (args, ctx) => {
      const sub = args[0] as string | undefined;

      if (sub === "show") {
        const c = getToolRenderConfig();
        const lines = [
          `oh-my-tui tool rendering:`,
          `  read:   ${c.readOutputMode}`,
          `  search: ${c.searchOutputMode}`,
          `  bash:   ${c.bashOutputMode} (${c.bashCollapsedLines} lines)`,
          `  diff:   ${c.diffViewMode} (collapse at ${c.diffCollapsedLines} lines)`,
          `  preview: ${c.previewLines} lines`,
        ];
        ctx.ui.notify(lines.join("\n"), "info");
        return;
      }

      if (sub === "preset") {
        const preset = args[1] as string | undefined;
        switch (preset) {
          case "compact":
            toolRenderConfig = {
              ...DEFAULT_TOOL_RENDER_CONFIG,
              readOutputMode: "hidden",
              searchOutputMode: "hidden",
              bashOutputMode: "compact",
              previewLines: 6,
              bashCollapsedLines: 8,
              diffCollapsedLines: 12,
            };
            break;
          case "balanced":
            toolRenderConfig = {
              ...DEFAULT_TOOL_RENDER_CONFIG,
              readOutputMode: "summary",
              searchOutputMode: "summary",
              bashOutputMode: "summary",
              previewLines: 8,
              bashCollapsedLines: 10,
              diffCollapsedLines: 24,
            };
            break;
          case "verbose":
            toolRenderConfig = {
              ...DEFAULT_TOOL_RENDER_CONFIG,
              readOutputMode: "preview",
              searchOutputMode: "preview",
              bashOutputMode: "preview",
              previewLines: 12,
              bashCollapsedLines: 20,
              diffCollapsedLines: 48,
            };
            break;
          default:
            ctx.ui.notify("Available presets: compact, balanced, verbose", "warning");
            return;
        }
        ctx.ui.notify(`oh-my-tui display preset: ${preset}`, "info");
        return;
      }

      if (sub === "reset") {
        toolRenderConfig = { ...DEFAULT_TOOL_RENDER_CONFIG };
        ctx.ui.notify("oh-my-tui display config reset to defaults", "info");
        return;
      }

      // 无参数：显示帮助
      ctx.ui.notify(
        "Usage: /omt:display [show|reset|preset <compact|balanced|verbose>]",
        "info",
      );
    },
  });

  // ── 清理 ─────────────────────────────────────────────────────────────────
  pi.on("session_shutdown", () => {
    stopModelListener();
    stopGitListener();
    footerRef = undefined;
    summaryPanel = undefined;
    lastWelcomeExpandOpts = undefined;
  });
}
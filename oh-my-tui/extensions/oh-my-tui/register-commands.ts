/**
 * 注册 /omt: 命令 + 快捷键
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Container, Spacer } from "@earendil-works/pi-tui";
import { WelcomeExpandOverlay } from "../../src/components/dialogs/welcome-expand.js";
import { HelpPanelComponent } from "../../src/components/dialogs/help-panel.js";
import { SummaryOverlayComponent } from "../../src/components/panes/summary-overlay.js";
import { TranscriptController } from "../../src/controllers/transcript-controller.js";
import { currentTheme, darkPalette, lightPalette } from "../../src/theme/index.js";
import {
  DEFAULT_TOOL_RENDER_CONFIG,
  type ToolRenderConfig,
} from "../../src/tool-rendering/index.js";
import { syncSectionHeaderColor } from "./register-chrome.js";
import type { ChromeState } from "./register-chrome.js";
import type { WidgetState } from "./register-widgets.js";

export function registerCommands(
  pi: ExtensionAPI,
  chromeState: ChromeState,
  widgetState: WidgetState,
  getToolRenderConfig: () => ToolRenderConfig,
  setToolRenderConfig: (config: ToolRenderConfig) => void,
): void {

  // ── /omt:welcome-expand overlay ──────────────────────────────────────────
  pi.registerCommand("omt:welcome-expand", {
    description: "oh-my-tui: 展开欢迎页全部资源列表（技能/扩展/上下文）",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("omt:welcome-expand 仅在 TUI 模式下可用", "warning");
        return;
      }
      if (!chromeState.lastWelcomeExpandOpts) {
        ctx.ui.notify("暂无欢迎页数据，请重启会话", "warning");
        return;
      }
      await ctx.ui.custom<void>(
        (_tui, _theme, _kb, done) => new WelcomeExpandOverlay(() => done(undefined), chromeState.lastWelcomeExpandOpts!),
        {
          overlay: true,
          overlayOptions: { width: "55%", maxHeight: "80%", anchor: "center" },
        },
      );
    },
  });

  // ── /omt:help overlay ─────────────────────────────────────────────────────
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

  // ── /omt:summary overlay ──────────────────────────────────────────────────
  pi.registerCommand("omt:summary", {
    description: "oh-my-tui: 展开完整操作历史 overlay",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("omt:summary 仅在 TUI 模式下可用", "warning");
        return;
      }
      const records = widgetState.summaryPanel?.getRecords() ?? [];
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

  // ── /omt:demo widget ──────────────────────────────────────────────────────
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

  // ── /omt:clear ────────────────────────────────────────────────────────────
  pi.registerCommand("omt:clear", {
    description: "oh-my-tui: 清除所有 widgets",
    handler: async (_args, ctx) => {
      ctx.ui.setWidget("omt:summary", undefined);
      ctx.ui.setWidget("omt:demo", undefined);
      ctx.ui.setWidget("omt:todos", undefined);
      ctx.ui.notify("oh-my-tui widgets 已清除", "info");
    },
  });

  // ── /omt:theme ────────────────────────────────────────────────────────────
  pi.registerCommand("omt:theme", {
    description: "oh-my-tui: 切换 dark/light 主题，同步章节标题颜色",
    handler: async (_args, ctx) => {
      const isDark = currentTheme.palette === darkPalette;
      currentTheme.setPalette(isDark ? lightPalette : darkPalette);
      syncSectionHeaderColor(ctx.ui.theme, currentTheme.palette);
      ctx.ui.notify(`oh-my-tui 主题: ${isDark ? "light" : "dark"}`, "info");
    },
  });

  // ── /omt:display — 工具渲染配置 ──────────────────────────────────────────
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
            setToolRenderConfig({
              ...DEFAULT_TOOL_RENDER_CONFIG,
              readOutputMode: "hidden",
              searchOutputMode: "hidden",
              bashOutputMode: "compact",
              previewLines: 6,
              bashCollapsedLines: 8,
              diffCollapsedLines: 12,
            });
            break;
          case "balanced":
            setToolRenderConfig({
              ...DEFAULT_TOOL_RENDER_CONFIG,
              readOutputMode: "summary",
              searchOutputMode: "summary",
              bashOutputMode: "summary",
              previewLines: 8,
              bashCollapsedLines: 10,
              diffCollapsedLines: 24,
            });
            break;
          case "verbose":
            setToolRenderConfig({
              ...DEFAULT_TOOL_RENDER_CONFIG,
              readOutputMode: "preview",
              searchOutputMode: "preview",
              bashOutputMode: "preview",
              previewLines: 12,
              bashCollapsedLines: 20,
              diffCollapsedLines: 48,
            });
            break;
          default:
            ctx.ui.notify("Available presets: compact, balanced, verbose", "warning");
            return;
        }
        ctx.ui.notify(`oh-my-tui display preset: ${preset}`, "info");
        return;
      }

      if (sub === "reset") {
        setToolRenderConfig({ ...DEFAULT_TOOL_RENDER_CONFIG });
        ctx.ui.notify("oh-my-tui display config reset to defaults", "info");
        return;
      }

      ctx.ui.notify(
        "Usage: /omt:display [show|reset|preset <compact|balanced|verbose>]",
        "info",
      );
    },
  });
}

export function registerShortcuts(
  pi: ExtensionAPI,
  chromeState: ChromeState,
  widgetState: WidgetState,
): void {

  // ── Ctrl+Shift+E 快捷键：展开欢迎页 ──────────────────────────────────────
  pi.registerShortcut("ctrl+shift+e", {
    description: "oh-my-tui: 展开欢迎页全部资源列表",
    handler: async (ctx) => {
      if (ctx.mode !== "tui") return;
      if (!chromeState.lastWelcomeExpandOpts) return;
      await ctx.ui.custom<void>(
        (_tui, _theme, _kb, done) => new WelcomeExpandOverlay(() => done(undefined), chromeState.lastWelcomeExpandOpts!),
        {
          overlay: true,
          overlayOptions: { width: "55%", maxHeight: "80%", anchor: "center" },
        },
      );
    },
  });

  // ── Ctrl+Shift+H 快捷键：帮助 ─────────────────────────────────────────────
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

  // ── Ctrl+Shift+S 快捷键：操作历史 ─────────────────────────────────────────
  pi.registerShortcut("ctrl+shift+s", {
    description: "oh-my-tui: 展开完整操作历史",
    handler: async (ctx) => {
      if (ctx.mode !== "tui") return;
      const records = widgetState.summaryPanel?.getRecords() ?? [];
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
}

/**
 * 工具渲染模块入口
 *
 * 提供统一的 registerToolRendering() 函数，在扩展入口中一次性注册
 * 所有工具输出渲染覆盖 + 思考标签。
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  createReadTool,
  createBashTool,
  createGrepTool,
  createFindTool,
  createLsTool,
  createEditTool,
  createWriteTool,
} from "@earendil-works/pi-coding-agent";

import type { ToolRenderConfig } from "./types.js";
import { overrideTool, type RendererContext } from "./override-tool.js";
import { renderReadCall, renderReadResult } from "./read-renderer.js";
import { renderBashCall, renderBashResult } from "./bash-renderer.js";
import {
  renderGrepCall, renderGrepResult,
  renderFindCall, renderFindResult,
  renderLsCall, renderLsResult,
} from "./search-renderer.js";
import {
  renderEditCall, renderEditResult,
  renderWriteCall, renderWriteResult,
} from "./edit-renderer.js";
import { registerThinkingLabeling } from "./thinking-label.js";

// ── 类型 ───────────────────────────────────────────────────────────────────

type ConfigGetter = () => ToolRenderConfig;

interface RenderTheme {
  fg(color: string, text: string): string;
  bold(text: string): string;
}

// ── Reload-safe 清理注册表 ──────────────────────────────────────────────────

const disposals: Array<() => void> = [];

function disposeAll(): void {
  for (const fn of disposals.splice(0)) fn();
}

// ── 工具覆盖注册 ──────────────────────────────────────────────────────────

/**
 * 注册所有工具输出渲染覆盖
 *
 * 通过 overrideTool 辅助函数集中管理 monkey-patch，
 * 自动检测 frozen 对象等不兼容场景并打印警告。
 */
function registerToolOverrides(pi: ExtensionAPI, getConfig: ConfigGetter): void {
  const cwd = process.cwd();
  const config = getConfig();
  const ownership = config.ownership;

  // 跟踪最后一次 bash 调用的 command（用于 renderResult 中的 quiet 检测）
  let lastBashCommand: string | undefined;

  // ── read ──────────────────────────────────────────────────────────────
  if (ownership.read) {
    overrideTool(pi, createReadTool, [cwd], {
      renderCall: (
        args: Record<string, unknown>,
        theme: RenderTheme,
        ctx?: RendererContext,
      ) => renderReadCall(args, theme, ctx),
      renderResult: (
        result: Record<string, unknown>,
        options: { expanded?: boolean; isPartial?: boolean },
        theme: RenderTheme,
        ctx?: RendererContext,
      ) => renderReadResult(result, options, theme, getConfig(), ctx),
    });
  }

  // ── bash ──────────────────────────────────────────────────────────────
  if (ownership.bash) {
    overrideTool(pi, createBashTool, [cwd], {
      renderCall: (
        args: Record<string, unknown>,
        theme: RenderTheme,
        ctx?: RendererContext,
      ) => {
        lastBashCommand = typeof args.command === "string" ? args.command : undefined;
        return renderBashCall(args, theme, ctx);
      },
      renderResult: (
        result: Record<string, unknown>,
        options: { expanded?: boolean; isPartial?: boolean },
        theme: RenderTheme,
        ctx?: RendererContext,
      ) => renderBashResult(result, options, theme, getConfig(), lastBashCommand, ctx),
    });
  }

  // ── grep ──────────────────────────────────────────────────────────────
  if (ownership.grep) {
    overrideTool(pi, createGrepTool, [cwd], {
      renderCall: (
        args: Record<string, unknown>,
        theme: RenderTheme,
        ctx?: RendererContext,
      ) => renderGrepCall(args, theme, ctx),
      renderResult: (
        result: Record<string, unknown>,
        options: { expanded?: boolean; isPartial?: boolean },
        theme: RenderTheme,
        ctx?: RendererContext,
      ) => renderGrepResult(result, options, theme, getConfig(), ctx),
    });
  }

  // ── find ──────────────────────────────────────────────────────────────
  if (ownership.find) {
    overrideTool(pi, createFindTool, [cwd], {
      renderCall: (
        args: Record<string, unknown>,
        theme: RenderTheme,
        ctx?: RendererContext,
      ) => renderFindCall(args, theme, ctx),
      renderResult: (
        result: Record<string, unknown>,
        options: { expanded?: boolean; isPartial?: boolean },
        theme: RenderTheme,
        ctx?: RendererContext,
      ) => renderFindResult(result, options, theme, getConfig(), ctx),
    });
  }

  // ── ls ────────────────────────────────────────────────────────────────
  if (ownership.ls) {
    overrideTool(pi, createLsTool, [cwd], {
      renderCall: (
        args: Record<string, unknown>,
        theme: RenderTheme,
        ctx?: RendererContext,
      ) => renderLsCall(args, theme, ctx),
      renderResult: (
        result: Record<string, unknown>,
        options: { expanded?: boolean; isPartial?: boolean },
        theme: RenderTheme,
        ctx?: RendererContext,
      ) => renderLsResult(result, options, theme, getConfig(), ctx),
    });
  }

  // ── edit ──────────────────────────────────────────────────────────────
  if (ownership.edit) {
    overrideTool(pi, createEditTool, [cwd], {
      renderCall: (
        args: Record<string, unknown>,
        theme: RenderTheme,
        ctx?: RendererContext,
      ) => renderEditCall(args, theme, ctx),
      renderResult: (
        result: Record<string, unknown>,
        options: { expanded?: boolean; isPartial?: boolean },
        theme: RenderTheme,
        ctx?: RendererContext,
      ) => renderEditResult(result, options, theme, getConfig(), ctx),
    });
  }

  // ── write ─────────────────────────────────────────────────────────────
  if (ownership.write) {
    overrideTool(pi, createWriteTool, [cwd], {
      renderCall: (
        args: Record<string, unknown>,
        theme: RenderTheme,
        ctx?: RendererContext,
      ) => renderWriteCall(args, theme, ctx),
      renderResult: (
        result: Record<string, unknown>,
        options: { expanded?: boolean; isPartial?: boolean },
        theme: RenderTheme,
        ctx?: RendererContext,
      ) => renderWriteResult(result, options, theme, getConfig(), ctx),
    });
  }
}

// ── 公共 API ───────────────────────────────────────────────────────────────

export { DEFAULT_TOOL_RENDER_CONFIG, type ToolRenderConfig } from "./types.js";
export { registerThinkingLabeling } from "./thinking-label.js";
export { parseDiff, computeInlineDiffSpans, renderUnifiedDiff } from "./diff-renderer.js";
export { overrideTool, type ToolRenderOverrides } from "./override-tool.js";

/**
 * 注册完整的工具渲染增强
 *
 * 在扩展入口中调用：
 * ```ts
 * registerToolRendering(pi, () => currentConfig);
 * ```
 */
export function registerToolRendering(pi: ExtensionAPI, getConfig: ConfigGetter): void {
  // 注册工具覆盖
  registerToolOverrides(pi, getConfig);

  // 注册思考标签
  registerThinkingLabeling(pi);

  // Reload 清理
  pi.on("session_shutdown", (event: { reason: string }) => {
    if (event.reason === "reload") {
      disposeAll();
    }
  });
}

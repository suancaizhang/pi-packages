/**
 * 工具渲染模块入口
 *
 * 提供统一的 registerToolRendering() 函数，在扩展入口中一次性注册
 * 所有工具输出渲染覆盖 + 思考标签。
 */

import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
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
 * 注意：这里通过 Pi 的 registerTool API 覆盖内置工具的 renderCall/renderResult，
 * 保留原始的 execute/prepareArguments/promptSnippet/promptGuidelines。
 */
function registerToolOverrides(pi: ExtensionAPI, getConfig: ConfigGetter): void {
  const cwd = process.cwd();
  const config = getConfig();
  const ownership = config.ownership;

  // 跟踪最后一次 bash 调用的 command（用于 renderResult 中的 quiet 检测）
  let lastBashCommand: string | undefined;

  // ── read ──────────────────────────────────────────────────────────────
  if (ownership.read) {
    const tool = createReadTool(cwd) as unknown as Record<string, unknown>;
    tool.renderCall = (args: Record<string, unknown>, theme: RenderTheme) => {
      return renderReadCall(args, theme);
    };
    tool.renderResult = (
      result: Record<string, unknown>,
      options: { expanded?: boolean; isPartial?: boolean },
      theme: RenderTheme,
    ) => {
      return renderReadResult(result, options, theme, getConfig());
    };
    pi.registerTool(tool as unknown as ToolDefinition);
  }

  // ── bash ──────────────────────────────────────────────────────────────
  if (ownership.bash) {
    const tool = createBashTool(cwd) as unknown as Record<string, unknown>;
    tool.renderCall = (args: Record<string, unknown>, theme: RenderTheme) => {
      lastBashCommand = typeof args.command === "string" ? args.command : undefined;
      return renderBashCall(args, theme);
    };
    tool.renderResult = (
      result: Record<string, unknown>,
      options: { expanded?: boolean; isPartial?: boolean },
      theme: RenderTheme,
    ) => {
      return renderBashResult(result, options, theme, getConfig(), lastBashCommand);
    };
    pi.registerTool(tool as unknown as ToolDefinition);
  }

  // ── grep ──────────────────────────────────────────────────────────────
  if (ownership.grep) {
    const tool = createGrepTool(cwd) as unknown as Record<string, unknown>;
    tool.renderCall = (args: Record<string, unknown>, theme: RenderTheme) => {
      return renderGrepCall(args, theme);
    };
    tool.renderResult = (
      result: Record<string, unknown>,
      options: { expanded?: boolean; isPartial?: boolean },
      theme: RenderTheme,
    ) => {
      return renderGrepResult(result, options, theme, getConfig());
    };
    pi.registerTool(tool as unknown as ToolDefinition);
  }

  // ── find ──────────────────────────────────────────────────────────────
  if (ownership.find) {
    const tool = createFindTool(cwd) as unknown as Record<string, unknown>;
    tool.renderCall = (args: Record<string, unknown>, theme: RenderTheme) => {
      return renderFindCall(args, theme);
    };
    tool.renderResult = (
      result: Record<string, unknown>,
      options: { expanded?: boolean; isPartial?: boolean },
      theme: RenderTheme,
    ) => {
      return renderFindResult(result, options, theme, getConfig());
    };
    pi.registerTool(tool as unknown as ToolDefinition);
  }

  // ── ls ────────────────────────────────────────────────────────────────
  if (ownership.ls) {
    const tool = createLsTool(cwd) as unknown as Record<string, unknown>;
    tool.renderCall = (args: Record<string, unknown>, theme: RenderTheme) => {
      return renderLsCall(args, theme);
    };
    tool.renderResult = (
      result: Record<string, unknown>,
      options: { expanded?: boolean; isPartial?: boolean },
      theme: RenderTheme,
    ) => {
      return renderLsResult(result, options, theme, getConfig());
    };
    pi.registerTool(tool as unknown as ToolDefinition);
  }

  // ── edit ──────────────────────────────────────────────────────────────
  if (ownership.edit) {
    const tool = createEditTool(cwd) as unknown as Record<string, unknown>;
    tool.renderCall = (args: Record<string, unknown>, theme: RenderTheme) => {
      return renderEditCall(args, theme);
    };
    tool.renderResult = (
      result: Record<string, unknown>,
      options: { expanded?: boolean; isPartial?: boolean },
      theme: RenderTheme,
    ) => {
      return renderEditResult(result, options, theme, getConfig());
    };
    pi.registerTool(tool as unknown as ToolDefinition);
  }

  // ── write ─────────────────────────────────────────────────────────────
  if (ownership.write) {
    const tool = createWriteTool(cwd) as unknown as Record<string, unknown>;
    tool.renderCall = (args: Record<string, unknown>, theme: RenderTheme) => {
      return renderWriteCall(args, theme);
    };
    tool.renderResult = (
      result: Record<string, unknown>,
      options: { expanded?: boolean; isPartial?: boolean },
      theme: RenderTheme,
    ) => {
      return renderWriteResult(result, options, theme, getConfig());
    };
    pi.registerTool(tool as unknown as ToolDefinition);
  }
}

// ── 公共 API ───────────────────────────────────────────────────────────────

export { DEFAULT_TOOL_RENDER_CONFIG, type ToolRenderConfig } from "./types.js";
export { registerThinkingLabeling } from "./thinking-label.js";
export { parseDiff, computeInlineDiffSpans, renderUnifiedDiff } from "./diff-renderer.js";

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

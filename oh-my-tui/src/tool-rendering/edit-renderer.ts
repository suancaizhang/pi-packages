/**
 * edit/write 工具渲染器
 *
 * 为 edit/write 工具结果提供 diff 可视化渲染。
 */

import { Text } from "@earendil-works/pi-tui";
import { currentTheme } from "../theme/index.js";
import type { ToolRenderConfig } from "./types.js";
import type { RendererContext } from "./override-tool.js";
import { renderUnifiedDiff } from "./diff-renderer.js";
import {
  shortenPath,
  pluralize,
  splitLines,
  extractTextOutput,
  extractDetails,
  markStart,
  stopTiming,
  formatDurationTag,
} from "./render-utils.js";

interface RenderTheme {
  fg(color: string, text: string): string;
  bold(text: string): string;
}

// ── edit 渲染器 ────────────────────────────────────────────────────────────

/**
 * 渲染 edit 工具的调用摘要
 * 格式：edit path/to/file.ts (N edits)
 */
export function renderEditCall(
  args: Record<string, unknown>,
  _theme: RenderTheme,
  ctx?: RendererContext,
): Text {
  if (ctx !== undefined) markStart(ctx);

  const filePath = typeof args.path === "string" ? args.path : "";
  const shortened = shortenPath(filePath);
  const label = currentTheme.fg("roleTool", "edit");
  const path = currentTheme.fg("textDim", shortened);

  // 编辑数量提示
  let editCountHint = "";
  if (Array.isArray(args.edits)) {
    const count = args.edits.length;
    editCountHint = currentTheme.fg("textMuted", ` (${count} ${pluralize(count, "edit")})`);
  }

  return new Text(`${label} ${path}${editCountHint}`, 0, 0);
}

/**
 * 渲染 edit 工具的结果（diff 可视化）
 */
export function renderEditResult(
  result: Record<string, unknown>,
  options: { expanded?: boolean; isPartial?: boolean },
  _theme: RenderTheme,
  config: ToolRenderConfig,
  ctx?: RendererContext,
): Text | undefined {
  if (options.isPartial) {
    return new Text(currentTheme.fg("textMuted", "editing…"), 0, 0);
  }

  const finalMs = ctx !== undefined ? stopTiming(ctx) : undefined;
  const durationTag = formatDurationTag(finalMs, currentTheme.fg.bind(currentTheme));

  const details = extractDetails(result) as {
    diff?: string;
    path?: string;
    added?: number;
    removed?: number;
  } | undefined;

  // 如果 details 有 diff 文本，使用 diff 渲染（diff 已够详细，不额外叠加 duration）
  if (details?.diff) {
    return renderUnifiedDiff(details.diff, details.path, config, options);
  }

  // 如果有 added/removed 统计但无 diff 文本
  if (details?.added !== undefined || details?.removed !== undefined) {
    const parts: string[] = [];
    if (details.path) parts.push(currentTheme.boldFg("text", details.path));
    const statParts: string[] = [];
    if (details.added && details.added > 0) {
      statParts.push(currentTheme.fg("success", `+${details.added}`));
    }
    if (details.removed && details.removed > 0) {
      statParts.push(currentTheme.fg("error", `-${details.removed}`));
    }
    if (statParts.length > 0) parts.push(statParts.join(" "));
    return new Text((parts.join(" ") || currentTheme.fg("success", "✓ edited")) + durationTag, 0, 0);
  }

  // 回退：从文本输出中尝试提取 diff
  const rawText = extractTextOutput(result);
  if (rawText.includes("+") || rawText.includes("-")) {
    // 可能是 diff 格式的文本输出
    const lines = splitLines(rawText);
    const hasDiffLines = lines.some(
      (line) => line.match(/^[+-]\s*\d+\|/) || line.startsWith("@@"),
    );
    if (hasDiffLines) {
      return renderUnifiedDiff(rawText, undefined, config, options);
    }
  }

  // 最终回退：简单成功提示
  return new Text(currentTheme.fg("success", "✓ edited") + durationTag, 0, 0);
}

// ── write 渲染器 ───────────────────────────────────────────────────────────

/**
 * 渲染 write 工具的调用摘要
 * 格式：write path/to/file.ts (42 lines • 1.2 KB)
 */
export function renderWriteCall(
  args: Record<string, unknown>,
  _theme: RenderTheme,
  ctx?: RendererContext,
): Text {
  if (ctx !== undefined) markStart(ctx);

  const filePath = typeof args.path === "string" ? args.path : "";
  const shortened = shortenPath(filePath);
  const label = currentTheme.fg("roleTool", "write");
  const path = currentTheme.fg("textDim", shortened);

  // 内容统计
  let sizeHint = "";
  const content = typeof args.content === "string" ? args.content : undefined;
  if (content) {
    const lineCount = splitLines(content).length;
    const bytes = Buffer.byteLength(content, "utf-8");
    sizeHint = currentTheme.fg("textMuted", ` (${lineCount} ${pluralize(lineCount, "line")} • ${formatSize(bytes)})`);
  }

  return new Text(`${label} ${path}${sizeHint}`, 0, 0);
}

/**
 * 渲染 write 工具的结果（diff 或简单统计）
 */
export function renderWriteResult(
  result: Record<string, unknown>,
  options: { expanded?: boolean; isPartial?: boolean },
  _theme: RenderTheme,
  config: ToolRenderConfig,
  ctx?: RendererContext,
): Text | undefined {
  if (options.isPartial) {
    return new Text(currentTheme.fg("textMuted", "writing…"), 0, 0);
  }

  const finalMs = ctx !== undefined ? stopTiming(ctx) : undefined;
  const durationTag = formatDurationTag(finalMs, currentTheme.fg.bind(currentTheme));

  const details = extractDetails(result) as {
    diff?: string;
    path?: string;
    added?: number;
    removed?: number;
    created?: boolean;
    bytes?: number;
  } | undefined;

  // 如果有 diff 文本（同样不叠加 duration，diff 已充分）
  if (details?.diff) {
    return renderUnifiedDiff(details.diff, details.path, config, options);
  }

  // 如果是新建文件
  if (details?.created) {
    const parts: string[] = [currentTheme.fg("success", "✓ created")];
    if (details.path) parts.push(currentTheme.fg("textDim", details.path));
    if (details.bytes) parts.push(currentTheme.fg("textMuted", formatSize(details.bytes)));
    return new Text(parts.join(" ") + durationTag, 0, 0);
  }

  // 有统计数据
  if (details?.added !== undefined || details?.removed !== undefined) {
    const parts: string[] = [currentTheme.fg("success", "✓ written")];
    if (details.path) parts.push(currentTheme.fg("textDim", details.path));
    const statParts: string[] = [];
    if (details.added && details.added > 0) {
      statParts.push(currentTheme.fg("success", `+${details.added}`));
    }
    if (details.removed && details.removed > 0) {
      statParts.push(currentTheme.fg("error", `-${details.removed}`));
    }
    if (statParts.length > 0) parts.push(statParts.join(" "));
    return new Text(parts.join(" ") + durationTag, 0, 0);
  }

  // 回退
  return new Text(currentTheme.fg("success", "✓ written") + durationTag, 0, 0);
}

// ── 辅助 ───────────────────────────────────────────────────────────────────

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

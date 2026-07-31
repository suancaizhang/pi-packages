/**
 * read 工具渲染器
 *
 * 输出模式：
 *   hidden  — 不显示任何输出
 *   summary — "↳ loaded 42 lines"
 *   preview — 显示前 N 行 + "... (M more lines)"
 */

import { Text } from "@earendil-works/pi-tui";
import { currentTheme } from "../theme/index.js";
import type { ToolRenderConfig } from "./types.js";
import type { RendererContext } from "./override-tool.js";
import {
  splitLines,
  previewLines,
  pluralize,
  shortenPath,
  sanitizeAnsiForThemedOutput,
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

/**
 * 渲染 read 工具的调用摘要
 * 格式：📄 path/to/file.ts
 */
export function renderReadCall(
  args: Record<string, unknown>,
  _theme: RenderTheme,
  ctx?: RendererContext,
): Text {
  if (ctx !== undefined) markStart(ctx);

  const filePath = typeof args.path === "string" ? args.path : "";
  const shortened = shortenPath(filePath);
  const label = currentTheme.fg("roleTool", "read");
  const path = currentTheme.fg("textDim", shortened);

  // 行号范围提示
  let rangeHint = "";
  const offset = args.offset as number | undefined;
  const limit = args.limit as number | undefined;
  if (offset || limit) {
    const parts: string[] = [];
    if (offset) parts.push(`offset:${offset}`);
    if (limit) parts.push(`limit:${limit}`);
    rangeHint = currentTheme.fg("textMuted", ` (${parts.join(", ")})`);
  }

  return new Text(`${label} ${path}${rangeHint}`, 0, 0);
}

/**
 * 渲染 read 工具的结果
 */
export function renderReadResult(
  result: Record<string, unknown>,
  options: { expanded?: boolean; isPartial?: boolean },
  _theme: RenderTheme,
  config: ToolRenderConfig,
  ctx?: RendererContext,
): Text | undefined {
  // 部分结果
  if (options.isPartial) {
    return new Text(currentTheme.fg("textMuted", "reading…"), 0, 0);
  }

  const finalMs = ctx !== undefined ? stopTiming(ctx) : undefined;
  const durationTag = formatDurationTag(finalMs, currentTheme.fg.bind(currentTheme));

  const rawText = extractTextOutput(result);
  const lines = splitLines(rawText);
  const details = extractDetails(result) as { truncation?: { truncated?: boolean } } | undefined;

  switch (config.readOutputMode) {
    case "hidden":
      return undefined;

    case "summary": {
      const lineCount = lines.length;
      let summary = currentTheme.fg(
        "textMuted",
        `↳ loaded ${lineCount} ${pluralize(lineCount, "line")}`,
      );
      if (details?.truncation?.truncated) {
        summary += currentTheme.fg("textMuted", " • truncated");
      }
      return new Text(summary + durationTag, 0, 0);
    }

    case "preview": {
      const maxLines = options.expanded ? lines.length : config.previewLines;
      const { shown, remaining } = previewLines(lines, maxLines);

      if (shown.length === 0) {
        return new Text(currentTheme.fg("textMuted", "↳ (empty file)") + durationTag, 0, 0);
      }

      const previewText = shown
        .map((line) => currentTheme.fg("textDim", sanitizeAnsiForThemedOutput(line)))
        .join("\n");

      let text = previewText;
      if (remaining > 0) {
        const hint = options.expanded ? "" : " • Ctrl+O to expand";
        text += `\n${currentTheme.fg("textMuted", `... (${remaining} more ${pluralize(remaining, "line")}${hint})`)}`;
      }
      if (durationTag) text += `\n${durationTag.trim()}`;

      return new Text(text, 0, 0);
    }
  }
}

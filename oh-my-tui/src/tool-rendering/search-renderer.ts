/**
 * grep/find/ls 搜索类工具渲染器
 *
 * 输出模式：
 *   hidden  — 不显示任何输出
 *   summary — "↳ 12 matches returned" / "↳ 5 entries"
 *   preview — 显示前 N 行 + 截断提示
 */

import { Text } from "@earendil-works/pi-tui";
import { currentTheme } from "../theme/index.js";
import type { ToolRenderConfig } from "./types.js";
import type { RendererContext } from "./override-tool.js";
import {
  splitLines,
  previewLines,
  pluralize,
  countNonEmptyLines,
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

// ── grep ───────────────────────────────────────────────────────────────────

export function renderGrepCall(
  args: Record<string, unknown>,
  _theme: RenderTheme,
  ctx?: RendererContext,
): Text {
  if (ctx !== undefined) markStart(ctx);
  const query = typeof args.query === "string" ? args.query : "";
  const path = typeof args.path === "string" ? shortenPath(args.path) : ".";
  const label = currentTheme.fg("roleTool", "grep");
  const q = currentTheme.fg("textDim", `"${query}"`);
  const p = currentTheme.fg("textMuted", path);
  return new Text(`${label} ${q} ${p}`, 0, 0);
}

export function renderGrepResult(
  result: Record<string, unknown>,
  options: { expanded?: boolean; isPartial?: boolean },
  _theme: RenderTheme,
  config: ToolRenderConfig,
  ctx?: RendererContext,
): Text | undefined {
  return renderSearchResult(result, options, _theme, config, "match", "matches", ctx);
}

// ── find ───────────────────────────────────────────────────────────────────

export function renderFindCall(
  args: Record<string, unknown>,
  _theme: RenderTheme,
  ctx?: RendererContext,
): Text {
  if (ctx !== undefined) markStart(ctx);
  const pattern = typeof args.pattern === "string" ? args.pattern : "*";
  const path = typeof args.path === "string" ? shortenPath(args.path) : ".";
  const label = currentTheme.fg("roleTool", "find");
  const p = currentTheme.fg("textDim", `"${pattern}"`);
  const dir = currentTheme.fg("textMuted", path);
  return new Text(`${label} ${p} ${dir}`, 0, 0);
}

export function renderFindResult(
  result: Record<string, unknown>,
  options: { expanded?: boolean; isPartial?: boolean },
  _theme: RenderTheme,
  config: ToolRenderConfig,
  ctx?: RendererContext,
): Text | undefined {
  return renderSearchResult(result, options, _theme, config, "file", "files", ctx);
}

// ── ls ─────────────────────────────────────────────────────────────────────

export function renderLsCall(
  args: Record<string, unknown>,
  _theme: RenderTheme,
  ctx?: RendererContext,
): Text {
  if (ctx !== undefined) markStart(ctx);
  const path = typeof args.path === "string" ? shortenPath(args.path) : ".";
  const label = currentTheme.fg("roleTool", "ls");
  const dir = currentTheme.fg("textDim", path);
  return new Text(`${label} ${dir}`, 0, 0);
}

export function renderLsResult(
  result: Record<string, unknown>,
  options: { expanded?: boolean; isPartial?: boolean },
  _theme: RenderTheme,
  config: ToolRenderConfig,
  ctx?: RendererContext,
): Text | undefined {
  return renderSearchResult(result, options, _theme, config, "entry", "entries", ctx);
}

// ── 共享渲染逻辑 ──────────────────────────────────────────────────────────

function renderSearchResult(
  result: Record<string, unknown>,
  options: { expanded?: boolean; isPartial?: boolean },
  _theme: RenderTheme,
  config: ToolRenderConfig,
  singular: string,
  plural: string,
  ctx?: RendererContext,
): Text | undefined {
  if (options.isPartial) {
    return new Text(currentTheme.fg("textMuted", "searching…"), 0, 0);
  }

  const finalMs = ctx !== undefined ? stopTiming(ctx) : undefined;
  const durationTag = formatDurationTag(finalMs, currentTheme.fg.bind(currentTheme));

  const rawText = extractTextOutput(result);
  const lines = splitLines(rawText);
  const details = extractDetails(result) as { truncation?: { truncated?: boolean } } | undefined;

  switch (config.searchOutputMode) {
    case "hidden":
      return undefined;

    case "summary": {
      const count = countNonEmptyLines(lines);
      let summary = currentTheme.fg(
        "textMuted",
        `↳ ${count} ${pluralize(count, singular, plural)} returned`,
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
        return new Text(currentTheme.fg("textMuted", "↳ (no results)") + durationTag, 0, 0);
      }

      let text = shown
        .map((line) => currentTheme.fg("textDim", sanitizeAnsiForThemedOutput(line)))
        .join("\n");

      if (remaining > 0) {
        const hint = options.expanded ? "" : " • Ctrl+O to expand";
        text += `\n${currentTheme.fg("textMuted", `... (${remaining} more ${pluralize(remaining, "line")}${hint})`)}`;
      }
      if (durationTag) text += `\n${durationTag.trim()}`;

      return new Text(text, 0, 0);
    }
  }
}

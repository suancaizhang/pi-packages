/**
 * bash 工具渲染器
 *
 * 输出模式：
 *   compact — 折叠显示前 N 行（类 opencode 风格）
 *   summary — 只显示行数 "↳ 3 lines returned"
 *   preview — 显示前 N 行 + 截断提示
 */

import { Text } from "@earendil-works/pi-tui";
import { currentTheme } from "../theme/index.js";
import type { ToolRenderConfig } from "./types.js";
import {
  splitLines,
  previewLines,
  pluralize,
  compactEmptyLines,
  isLikelyQuietCommand,
  sanitizeAnsiForThemedOutput,
  extractTextOutput,
  extractDetails,
} from "./render-utils.js";

interface RenderTheme {
  fg(color: string, text: string): string;
  bold(text: string): string;
}

/**
 * 渲染 bash 工具的调用摘要
 * 格式：💻 command...
 */
export function renderBashCall(
  args: Record<string, unknown>,
  _theme: RenderTheme,
): Text {
  const command = typeof args.command === "string" ? args.command : "";
  // 截取命令前 120 字符
  const shortCmd = command.length > 120 ? command.slice(0, 117) + "…" : command;
  const label = currentTheme.fg("roleTool", "bash");
  const cmd = currentTheme.fg("textDim", shortCmd);
  return new Text(`${label} ${cmd}`, 0, 0);
}

/**
 * 渲染 bash 工具的结果
 */
export function renderBashResult(
  result: Record<string, unknown>,
  options: { expanded?: boolean; isPartial?: boolean },
  _theme: RenderTheme,
  config: ToolRenderConfig,
  command?: string,
): Text | undefined {
  if (options.isPartial) {
    return new Text(currentTheme.fg("textMuted", "running…"), 0, 0);
  }

  const rawText = extractTextOutput(result);
  const rawLines = splitLines(rawText);
  const lines = compactEmptyLines(rawLines);
  const details = extractDetails(result) as {
    truncation?: { truncated?: boolean };
    exitCode?: number;
    fullOutputPath?: string;
  } | undefined;

  // 无输出的情况
  if (lines.length === 0 || (lines.length === 1 && lines[0]!.trim() === "")) {
    if (isLikelyQuietCommand(command)) {
      return new Text(currentTheme.fg("textMuted", "↳ command completed (no output)"), 0, 0);
    }
    return new Text(currentTheme.fg("textMuted", "↳ (no output)"), 0, 0);
  }

  // 退出码提示
  const exitCodeHint =
    details?.exitCode !== undefined && details.exitCode !== 0
      ? currentTheme.fg("error", ` [exit ${details.exitCode}]`)
      : "";

  switch (config.bashOutputMode) {
    case "summary": {
      const lineCount = lines.length;
      const summary = currentTheme.fg(
        "textMuted",
        `↳ ${lineCount} ${pluralize(lineCount, "line")} returned`,
      );
      return new Text(summary + exitCodeHint, 0, 0);
    }

    case "compact": {
      const maxLines = options.expanded ? lines.length : config.bashCollapsedLines;
      const { shown, remaining } = previewLines(lines, maxLines);

      let text = shown
        .map((line) => sanitizeAnsiForThemedOutput(line))
        .join("\n");

      if (remaining > 0) {
        const hint = options.expanded ? "" : " • Ctrl+O to expand";
        text += `\n${currentTheme.fg("textMuted", `... (${remaining} more ${pluralize(remaining, "line")}${hint})`)}`;
      }

      if (exitCodeHint) text += `\n${exitCodeHint}`;
      return new Text(text, 0, 0);
    }

    case "preview": {
      const maxLines = options.expanded ? lines.length : config.previewLines;
      const { shown, remaining } = previewLines(lines, maxLines);

      let text = shown
        .map((line) => currentTheme.fg("textDim", sanitizeAnsiForThemedOutput(line)))
        .join("\n");

      if (remaining > 0) {
        const hint = options.expanded ? "" : " • Ctrl+O to expand";
        text += `\n${currentTheme.fg("textMuted", `... (${remaining} more ${pluralize(remaining, "line")}${hint})`)}`;
      }

      // 截断和完整输出路径提示
      const hints: string[] = [];
      if (details?.truncation?.truncated) hints.push("truncated");
      if (details?.fullOutputPath) hints.push(`full: ${details.fullOutputPath}`);
      if (hints.length > 0) {
        text += `\n${currentTheme.fg("textMuted", `(${hints.join(" • ")})`)}`;
      }

      if (exitCodeHint) text += `\n${exitCodeHint}`;
      return new Text(text, 0, 0);
    }
  }
}

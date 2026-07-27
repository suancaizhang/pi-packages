/**
 * ToolCallComponent — renders a tool invocation entry in the transcript.
 *
 * Pattern from Kimi Code:
 *   apps/kimi-code/src/tui/components/messages/tool-call.ts
 *
 * Layout (collapsed):
 *   ▸ <toolName> <summary>
 *
 * Layout (expanded):
 *   ▾ <toolName>
 *     <output lines>
 */

import { truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { currentTheme } from "../../theme/index.js";
import { MESSAGE_INDENT } from "../../utils/constants.js";

export type ToolCallStatus = "running" | "done" | "error";

export interface ToolCallOptions {
  toolName: string;
  summary?: string;
  output?: string;
  status?: ToolCallStatus;
  expanded?: boolean;
}

export class ToolCallComponent implements Component {
  private toolName: string;
  private summary: string;
  private output: string;
  private status: ToolCallStatus;
  private expanded: boolean;
  private renderCache: { width: number; lines: string[] } | undefined;

  constructor(opts: ToolCallOptions) {
    this.toolName = opts.toolName;
    this.summary = opts.summary ?? "";
    this.output = opts.output ?? "";
    this.status = opts.status ?? "running";
    this.expanded = opts.expanded ?? false;
  }

  update(opts: Partial<ToolCallOptions>): void {
    if (opts.toolName !== undefined) this.toolName = opts.toolName;
    if (opts.summary !== undefined) this.summary = opts.summary;
    if (opts.output !== undefined) this.output = opts.output;
    if (opts.status !== undefined) this.status = opts.status;
    if (opts.expanded !== undefined) this.expanded = opts.expanded;
    this.renderCache = undefined;
  }

  toggleExpanded(): void {
    this.expanded = !this.expanded;
    this.renderCache = undefined;
  }

  invalidate(): void {
    this.renderCache = undefined;
  }

  private statusIcon(): string {
    switch (this.status) {
      case "running":
        return currentTheme.fg("textDim", "○");
      case "done":
        return currentTheme.fg("success", "✓");
      case "error":
        return currentTheme.fg("error", "✗");
    }
  }

  private chevron(): string {
    return this.expanded
      ? currentTheme.fg("textDim", "▾")
      : currentTheme.fg("textDim", "▸");
  }

  render(width: number): string[] {
    const safeWidth = Math.max(1, width);
    if (this.renderCache?.width === safeWidth) {
      return this.renderCache.lines;
    }

    const lines: string[] = [];

    // Header line: ▸ toolName summary
    const icon = this.statusIcon();
    const chev = this.chevron();
    const name = currentTheme.boldFg("roleTool", this.toolName);
    const summaryPart =
      this.summary.length > 0
        ? " " + currentTheme.fg("textMuted", this.summary)
        : "";

    const prefix = chev + " " + icon + " ";
    const headerFull = prefix + name + summaryPart;
    lines.push(truncateToWidth(headerFull, safeWidth, "…"));

    // Expanded output
    if (this.expanded && this.output.length > 0) {
      const indent = MESSAGE_INDENT + "  ";
      const indentWidth = visibleWidth(indent);
      const contentWidth = Math.max(1, safeWidth - indentWidth);
      for (const rawLine of this.output.split("\n")) {
        const colored = currentTheme.fg("textDim", rawLine);
        lines.push(indent + truncateToWidth(colored, contentWidth, "…"));
      }
    }

    this.renderCache = { width: safeWidth, lines };
    return lines;
  }
}

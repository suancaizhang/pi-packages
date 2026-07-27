/**
 * AssistantMessageComponent — renders an AI reply with Markdown.
 *
 * Pattern from Kimi Code:
 *   apps/kimi-code/src/tui/components/messages/assistant-message.ts
 *
 * Layout:
 *   · <markdown content, indented after bullet>
 *
 * Supports streaming: call updateContent() as tokens arrive, then
 * requestRender() on the TUI instance.
 */

import {
  Container,
  Markdown,
  truncateToWidth,
  visibleWidth,
  type Component,
} from "@earendil-works/pi-tui";
import { currentTheme, createMarkdownTheme } from "../../theme/index.js";
import { STATUS_BULLET, MESSAGE_INDENT } from "../../utils/constants.js";

export class AssistantMessageComponent implements Component {
  private contentContainer: Container;
  private markdown: Markdown | undefined;
  private lastText = "";
  private showBullet: boolean;
  private renderCache: { width: number; lines: string[] } | undefined;

  constructor(showBullet = true) {
    this.showBullet = showBullet;
    this.contentContainer = new Container();
  }

  /**
   * Update with new content (call during streaming).
   * Does nothing when text is unchanged, so it's safe to call every tick.
   */
  updateContent(text: string): void {
    const trimmed = text.trim();
    if (trimmed === this.lastText) return;
    this.lastText = trimmed;
    this.renderCache = undefined;

    if (trimmed.length === 0) {
      this.contentContainer.clear();
      this.markdown = undefined;
      return;
    }

    if (this.markdown === undefined) {
      this.markdown = new Markdown(trimmed, 0, 0, createMarkdownTheme());
      this.contentContainer.clear();
      this.contentContainer.addChild(this.markdown);
    } else {
      this.markdown.setText(trimmed);
    }
  }

  invalidate(): void {
    // Rebuild Markdown so cached ANSI codes use the updated theme palette
    this.renderCache = undefined;
    this.contentContainer.clear();
    this.markdown = undefined;
    if (this.lastText.length > 0) {
      this.markdown = new Markdown(this.lastText, 0, 0, createMarkdownTheme());
      this.contentContainer.addChild(this.markdown);
    }
  }

  render(width: number): string[] {
    if (this.lastText.length === 0) return [];

    const safeWidth = Math.max(1, width);
    if (this.renderCache?.width === safeWidth) {
      return this.renderCache.lines;
    }

    const prefix = this.showBullet ? STATUS_BULLET : MESSAGE_INDENT;
    const contentWidth = Math.max(1, safeWidth - visibleWidth(prefix));
    const contentLines = this.contentContainer.render(contentWidth);

    const lines: string[] = [""];
    for (let i = 0; i < contentLines.length; i++) {
      const p =
        i === 0 && this.showBullet
          ? currentTheme.fg("text", STATUS_BULLET)
          : MESSAGE_INDENT;
      lines.push(p + (contentLines[i] ?? ""));
    }

    const rendered = lines.map((line) => truncateToWidth(line, safeWidth, "…"));
    this.renderCache = { width: safeWidth, lines: rendered };
    return rendered;
  }
}

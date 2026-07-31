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
  private streaming = false;
  private renderCache: { width: number; lines: string[] } | undefined;

  constructor(showBullet = true) {
    this.showBullet = showBullet;
    this.contentContainer = new Container();
  }

  /**
   * 标记流式状态。streaming=true 时会在最后一行末尾追加一个 caret（▊），
   * 表明 agent 仍在输出。finish 时应设为 false。
   */
  setStreaming(streaming: boolean): void {
    if (this.streaming === streaming) return;
    this.streaming = streaming;
    this.renderCache = undefined;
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
    const lastIdx = contentLines.length - 1;
    for (let i = 0; i < contentLines.length; i++) {
      const p =
        i === 0 && this.showBullet
          ? currentTheme.fg("text", STATUS_BULLET)
          : MESSAGE_INDENT;
      let body = contentLines[i] ?? "";
      // 在最后一行末尾追加流式 caret
      if (this.streaming && i === lastIdx) {
        body = body + currentTheme.fg("primary", "▊");
      }
      lines.push(p + body);
    }

    const rendered = lines.map((line) => truncateToWidth(line, safeWidth, "…"));
    // streaming 时不缓存（后续 tick 若接入动画会不生效，且 caret 位置随最后一行变化）
    if (!this.streaming) {
      this.renderCache = { width: safeWidth, lines: rendered };
    }
    return rendered;
  }
}

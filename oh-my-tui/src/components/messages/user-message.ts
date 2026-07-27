/**
 * UserMessageComponent — renders a user turn in the transcript.
 *
 * Pattern from Kimi Code:
 *   apps/kimi-code/src/tui/components/messages/user-message.ts
 *
 * Layout:
 *   ❯ <user text, word-wrapped, coloured roleUser>
 *
 * The bullet aligns with the first line; subsequent lines are indented.
 */

import { Spacer, Text, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { currentTheme } from "../../theme/index.js";
import { USER_MESSAGE_BULLET } from "../../utils/constants.js";

export class UserMessageComponent implements Component {
  private text: string;
  private bullet: string;
  private spacer: Spacer;
  private renderCache: { width: number; lines: string[] } | undefined;

  constructor(text: string, bullet = USER_MESSAGE_BULLET) {
    this.text = text;
    this.bullet = bullet;
    this.spacer = new Spacer(1);
  }

  setText(text: string): void {
    if (this.text === text) return;
    this.text = text;
    this.renderCache = undefined;
  }

  invalidate(): void {
    this.renderCache = undefined;
  }

  render(width: number): string[] {
    const safeWidth = Math.max(1, width);

    if (this.renderCache?.width === safeWidth) {
      return this.renderCache.lines;
    }

    const styledBullet = currentTheme.boldFg("roleUser", this.bullet);
    const bulletWidth = visibleWidth(styledBullet);
    const contentWidth = Math.max(1, safeWidth - bulletWidth);

    const lines: string[] = [];

    // Leading spacer — one blank line before each user turn
    for (const line of this.spacer.render(safeWidth)) {
      lines.push(line);
    }

    // Text — coloured, word-wrapped
    const coloredText = currentTheme.boldFg("roleUser", this.text);
    const textLines = new Text(coloredText, 0, 0).render(contentWidth);
    for (let i = 0; i < textLines.length; i++) {
      const prefix = i === 0 ? styledBullet : " ".repeat(bulletWidth);
      lines.push(prefix + (textLines[i] ?? ""));
    }

    const rendered = lines.map((line) => truncateToWidth(line, safeWidth, "…"));
    this.renderCache = { width: safeWidth, lines: rendered };
    return rendered;
  }
}

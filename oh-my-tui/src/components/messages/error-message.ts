/**
 * ErrorMessageComponent — 异常/失败提示。
 *
 * 布局：
 *   ✗ <text, coloured error>
 *
 * 与 SystemMessage 的区别：
 *   - bullet 用 ✗，色用 error
 *   - bullet 加粗以强化视觉权重
 */

import {
  Text,
  truncateToWidth,
  visibleWidth,
  type Component,
} from "@earendil-works/pi-tui";
import { currentTheme } from "../../theme/index.js";
import { ERROR_MESSAGE_BULLET } from "../../utils/constants.js";

export class ErrorMessageComponent implements Component {
  private text: string;
  private bullet: string;
  private renderCache: { width: number; lines: string[] } | undefined;

  constructor(text: string, bullet = ERROR_MESSAGE_BULLET) {
    this.text = text;
    this.bullet = bullet;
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

    const styledBullet = currentTheme.boldFg("error", this.bullet);
    const bulletWidth = visibleWidth(styledBullet);
    const contentWidth = Math.max(1, safeWidth - bulletWidth);

    const coloredText = currentTheme.fg("error", this.text);
    const textLines = new Text(coloredText, 0, 0).render(contentWidth);

    const lines: string[] = [];
    for (let i = 0; i < textLines.length; i++) {
      const prefix = i === 0 ? styledBullet : " ".repeat(bulletWidth);
      lines.push(prefix + (textLines[i] ?? ""));
    }

    const rendered = lines.map((line) => truncateToWidth(line, safeWidth, "…"));
    this.renderCache = { width: safeWidth, lines: rendered };
    return rendered;
  }
}

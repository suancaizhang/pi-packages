/**
 * FooterComponent — status bar at the bottom of the TUI.
 *
 * Pattern from Kimi Code:
 *   apps/kimi-code/src/tui/components/chrome/footer.ts
 *
 * Layout:
 *   <left: status segments>   <right: hint>
 */

import { truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { currentTheme } from "../../theme/index.js";

export interface FooterSegment {
  key: string;
  text: string;
}

export class FooterComponent implements Component {
  private segments: Map<string, string> = new Map();
  private hint = "";

  setSegment(key: string, text: string | undefined): void {
    if (text === undefined) {
      this.segments.delete(key);
    } else {
      this.segments.set(key, text);
    }
  }

  setHint(hint: string): void {
    this.hint = hint;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const safeWidth = Math.max(1, width);

    // Left side: all segments joined by " · "
    const leftParts = [...this.segments.values()].filter((v) => v.length > 0);
    const left =
      leftParts.length > 0
        ? currentTheme.fg("textDim", leftParts.join(currentTheme.fg("textMuted", " · ")))
        : "";

    // Right side: hint
    const right =
      this.hint.length > 0 ? currentTheme.fg("textMuted", this.hint) : "";

    const leftWidth = visibleWidth(left);
    const rightWidth = visibleWidth(right);
    const gap = Math.max(1, safeWidth - leftWidth - rightWidth);

    const full = left + " ".repeat(gap) + right;
    return [truncateToWidth(full, safeWidth, "…")];
  }
}

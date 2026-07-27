/**
 * WorkingIndicatorComponent — animated spinner shown during streaming.
 *
 * Pattern from Kimi Code:
 *   apps/kimi-code/src/tui/components/chrome/moon-loader.ts
 *   apps/kimi-code/src/tui/components/chrome/working-tips.ts
 *
 * Layout:
 *   ⠋ <message>
 */

import { truncateToWidth, type Component } from "@earendil-works/pi-tui";
import { currentTheme } from "../../theme/index.js";

const DEFAULT_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const FRAME_INTERVAL_MS = 80;

export class WorkingIndicatorComponent implements Component {
  private message: string;
  private statusLines: string[] = [];
  private frames: string[];
  private frameIndex = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private onTick: () => void;

  constructor(onTick: () => void, message = "Working…") {
    this.message = message;
    this.statusLines = [];
    this.frames = DEFAULT_FRAMES;
    this.onTick = onTick;
  }

  setMessage(message: string): void {
    this.message = message;
  }

  /** 设置状态行（显示在 spinner 下方的子任务摘要信息） */
  setStatusLines(lines: string[]): void {
    this.statusLines = lines;
  }

  setFrames(frames: string[]): void {
    this.frames = frames.length > 0 ? frames : DEFAULT_FRAMES;
    this.frameIndex = 0;
  }

  start(): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => {
      this.frameIndex = (this.frameIndex + 1) % this.frames.length;
      this.onTick();
    }, FRAME_INTERVAL_MS);
  }

  stop(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  invalidate(): void {}

  render(width: number): string[] {
    if (this.frames.length === 0) return [];
    const safeWidth = Math.max(1, width);
    const frame = currentTheme.fg("primary", this.frames[this.frameIndex] ?? "⠋");
    const msg = currentTheme.fg("textDim", " " + this.message);
    const lines: string[] = [truncateToWidth(frame + msg, safeWidth, "…")];

    // 状态行：显示子任务摘要信息
    const indent = currentTheme.fg("textMuted", "· ");
    const indentWidth = 2; // "· " 的可见宽度
    const contentWidth = Math.max(1, safeWidth - indentWidth);
    for (const line of this.statusLines) {
      if (line) {
        lines.push(indent + truncateToWidth(line, contentWidth, "…"));
      }
    }

    return lines;
  }
}

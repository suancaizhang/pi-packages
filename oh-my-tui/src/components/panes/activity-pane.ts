/**
 * ActivityPaneComponent — shows current agent activity status.
 *
 * Pattern from Kimi Code:
 *   apps/kimi-code/src/tui/components/panes/activity-pane.ts
 *
 * Layout:
 *   ╭─ Activity ──────────────────────────╮
 *   │ ⠋ Processing…                       │
 *   ╰─────────────────────────────────────╯
 */

import { truncateToWidth, type Component } from "@earendil-works/pi-tui";
import { WorkingIndicatorComponent } from "../chrome/working-indicator.js";

export type ActivityMode = "idle" | "waiting" | "tool" | "streaming";

export class ActivityPaneComponent implements Component {
  private mode: ActivityMode = "idle";
  private spinner: WorkingIndicatorComponent;
  private statusLines: string[] = [];

  constructor(onTick: () => void) {
    this.spinner = new WorkingIndicatorComponent(onTick);
  }

  /** 设置子任务状态行（会透传给 WorkingIndicatorComponent） */
  setStatusLines(lines: string[]): void {
    this.statusLines = lines;
    this.spinner.setStatusLines(lines);
  }

  setMode(mode: ActivityMode, message = ""): void {
    const wasIdle = this.mode === "idle";
    this.mode = mode;

    if (mode === "idle") {
      this.spinner.stop();
      this.statusLines = [];
      this.spinner.setStatusLines([]);
    } else {
      if (wasIdle) this.spinner.start();
      this.spinner.setMessage(
        message.length > 0 ? message : this.defaultMessage(mode),
      );
    }
  }

  private defaultMessage(mode: ActivityMode): string {
    switch (mode) {
      case "waiting":
        return "Thinking…";
      case "tool":
        return "Running…";
      case "streaming":
        return "Writing…";
      default:
        return "";
    }
  }

  stop(): void {
    this.spinner.stop();
  }

  invalidate(): void {}

  render(width: number): string[] {
    if (this.mode === "idle") return [];

    const safeWidth = Math.max(1, width);
    const spinnerLines = this.spinner.render(Math.max(1, safeWidth - 2));

    const lines: string[] = [];
    for (const line of spinnerLines) {
      lines.push(truncateToWidth(" " + line, safeWidth, "…"));
    }
    return lines;
  }
}

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { visibleWidth } from "@earendil-works/pi-tui";
import { SummaryPanelComponent } from "../src/components/panes/summary-panel.js";

describe("SummaryPanelComponent", () => {
  it("truncates a running tool summary to the terminal width", () => {
    const panel = new SummaryPanelComponent();
    panel.startTool("read", {
      path: "/home/rkhd/.nvm/versions/node/v23.11.1/lib/node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-tui/dist/tui.js",
    });

    const lines = panel.render(126);
    expect(lines).not.toHaveLength(0);
    expect(Math.max(...lines.map(visibleWidth))).toBeLessThanOrEqual(126);
    expect(lines.join(" ")).toContain("执行中");
    expect(lines.join(" ")).not.toContain("完成");
  });

  it("shows a collapsed summary within the 3s window after finish", () => {
    const panel = new SummaryPanelComponent();
    panel.startTool("bash", { command: "npm test" });
    panel.endTool("bash", { command: "npm test" });

    panel.finishAgent();

    // 完成后进入折叠摘要窗口：渲染单行 "完成 N 次操作" 摘要
    const lines = panel.render(80);
    expect(lines).not.toHaveLength(0);
    expect(lines.join(" ")).toContain("完成");
  });

  it("hides after the collapse window (3s) passes", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(1_000_000));
      const panel = new SummaryPanelComponent();
      panel.startTool("bash", { command: "npm test" });
      panel.endTool("bash", { command: "npm test" });

      panel.finishAgent();
      expect(panel.render(80)).not.toEqual([]); // 窗口内

      vi.advanceTimersByTime(3001); // 越过折叠窗口
      expect(panel.render(80)).toEqual([]); // 窗口外隐藏
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows again when the next agent starts", () => {
    const panel = new SummaryPanelComponent();
    panel.startTool("bash", { command: "npm test" });
    panel.endTool("bash", { command: "npm test" });
    panel.finishAgent();

    panel.reset();
    panel.startTool("read", { path: "src/index.ts" });

    expect(panel.render(80)).not.toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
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

  it("hides immediately after the agent finishes", () => {
    const panel = new SummaryPanelComponent();
    panel.startTool("bash", { command: "npm test" });
    panel.endTool("bash", { command: "npm test" });

    panel.finishAgent();

    expect(panel.render(80)).toEqual([]);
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

import { describe, expect, it, vi } from "vitest";
import { registerWidgets } from "../extensions/oh-my-tui/register-widgets.js";

describe("registerWidgets", () => {
  it("代理运行时使用低频等宽动画，并交由 pi 原生调度", async () => {
    const handlers = new Map<string, (event: unknown, ctx: any) => Promise<void>>();
    const pi = {
      on: vi.fn((eventName: string, handler: (event: unknown, ctx: any) => Promise<void>) => {
        handlers.set(eventName, handler);
      }),
    };
    const ctx = {
      mode: "tui",
      ui: {
        setWidget: vi.fn(),
        setWorkingIndicator: vi.fn(),
        setWorkingMessage: vi.fn(),
        theme: {
          fg: vi.fn((_token: string, text: string) => text),
        },
      },
    };

    registerWidgets(pi as never);
    await handlers.get("agent_start")?.({}, ctx);

    expect(ctx.ui.setWorkingIndicator).toHaveBeenCalledWith({
      frames: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
      intervalMs: 120,
    });
  });
});

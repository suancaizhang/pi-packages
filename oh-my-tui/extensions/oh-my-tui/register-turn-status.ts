/**
 * 注册 turn 状态段（V1 · ADR-0020）
 *
 * 通过 ctx.ui.setStatus("turn", ...) 挂载 turn 生命周期指示，
 * KimiFooter 已消费 getExtensionStatuses() 自动透出，无需改 footer。
 *
 * 状态语义：
 *   session_start → "Ready"
 *   turn_start    → "● Turn N..."（accent 色 spinner）
 *   turn_end      → "✓ Turn N complete"（success 色）
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const STATUS_KEY = "turn";

export function registerTurnStatus(pi: ExtensionAPI): void {
  let turnCount = 0;

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    const theme = ctx.ui.theme;
    ctx.ui.setStatus(STATUS_KEY, theme.fg("dim", "Ready"));
  });

  pi.on("turn_start", async (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    turnCount++;
    const theme = ctx.ui.theme;
    const spinner = theme.fg("accent", "●");
    const text = theme.fg("dim", ` Turn ${turnCount}...`);
    ctx.ui.setStatus(STATUS_KEY, spinner + text);
  });

  pi.on("turn_end", async (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    const theme = ctx.ui.theme;
    const check = theme.fg("success", "✓");
    const text = theme.fg("dim", ` Turn ${turnCount} complete`);
    ctx.ui.setStatus(STATUS_KEY, check + text);
  });

  pi.on("session_shutdown", () => {
    turnCount = 0;
  });
}

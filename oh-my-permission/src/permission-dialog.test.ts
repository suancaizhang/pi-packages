import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { PermissionDialog } from "../extensions/oh-my-permission/permission-dialog.ts";
import type { UserChoice } from "./manager.ts";

const theme = {
  fg: (_color: string, text: string) => text,
  bg: (_color: string, text: string) => text,
  bold: (text: string) => text,
} as any;

function createDialog(
  mode: "confirm" | "select" | "input",
  options: Array<{ label: string; value: UserChoice }> = [],
  confirmCommand = "npm",
) {
  const results: UserChoice[] = [];
  const dialog = new PermissionDialog({
    level: mode === "input" ? "P4" : mode === "confirm" ? "P3" : "P1",
    cmdLine: "npm install a-very-long-package-name --save-dev",
    description: "这是一个很长的权限说明，用来验证窄屏下不会输出超出终端宽度的内容。",
    mode,
    options,
    confirmCommand,
    onDone: (result) => results.push(result),
    tui: { requestRender: () => undefined },
    theme,
  });
  return { dialog, results };
}

test("P1 支持 j/k、Tab 循环以及 Home/End 导航", () => {
  const { dialog, results } = createDialog("select", [
    { label: "允许一次", value: "allow-once" },
    { label: "总是允许（进程级）", value: "always-allow" },
    { label: "拒绝", value: "deny" },
  ]);

  dialog.handleInput("j");
  dialog.handleInput("\r");
  assert.deepEqual(results, ["always-allow"]);

  const wrapped = createDialog("select", [
    { label: "允许一次", value: "allow-once" },
    { label: "总是允许（进程级）", value: "always-allow" },
    { label: "拒绝", value: "deny" },
  ]);
  wrapped.dialog.handleInput("\t");
  wrapped.dialog.handleInput("\t");
  wrapped.dialog.handleInput("\t");
  wrapped.dialog.handleInput("\r");
  assert.deepEqual(wrapped.results, ["allow-once"]);

  const end = createDialog("select", [
    { label: "允许一次", value: "allow-once" },
    { label: "总是允许（进程级）", value: "always-allow" },
    { label: "拒绝", value: "deny" },
  ]);
  end.dialog.handleInput("\x1b[F");
  end.dialog.handleInput("\r");
  assert.deepEqual(end.results, ["deny"]);
});

test("确认模式支持 Tab、Y/N 和 Esc", () => {
  const { dialog, results } = createDialog("confirm");
  dialog.handleInput("\t");
  dialog.handleInput("\r");
  assert.deepEqual(results, ["deny"]);

  const yes = createDialog("confirm");
  yes.dialog.handleInput("y");
  assert.deepEqual(yes.results, ["allow-once"]);

  const no = createDialog("confirm");
  no.dialog.handleInput("n");
  assert.deepEqual(no.results, ["deny"]);
});

test("P4 支持 Kitty 可打印字符和 Delete", () => {
  const { dialog, results } = createDialog("input", [], "npm");
  dialog.handleInput("\x1b[110u");
  dialog.handleInput("\x1b[112u");
  dialog.handleInput("\x1b[3~");
  dialog.handleInput("\x1b[112u");
  dialog.handleInput("\x1b[109u");
  dialog.handleInput("\x1b[13u");
  assert.deepEqual(results, ["allow-once"]);
});

test("窄屏渲染的每一行不超过终端宽度，并显示兼容提示", () => {
  const { dialog } = createDialog("select", [
    { label: "允许一次", value: "allow-once" },
    { label: "总是允许（进程级）", value: "always-allow" },
    { label: "拒绝", value: "deny" },
  ]);

  const lines = dialog.render(20);
  assert.ok(lines.some((line) => line.includes("Tab")));
  for (const line of lines) {
    assert.ok(visibleWidth(line) <= 20, `行超宽: ${visibleWidth(line)} > 20: ${line}`);
  }
});

/**
 * 会话序列化测试。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { serializeSession, TOOL_OUTPUT_MAX } from "./serialize.ts";
import type { AnyEntry } from "./serialize.ts";

function userMsg(text: string): AnyEntry {
  return {
    type: "message",
    message: { role: "user", content: [{ type: "text", text }] },
  };
}

function assistantMsg(text: string): AnyEntry {
  return {
    type: "message",
    message: { role: "assistant", content: text },
  };
}

function toolResult(name: string, output: string): AnyEntry {
  return {
    type: "message",
    message: { role: "toolResult", toolName: name, content: output },
  };
}

test("按 [role] content 顺序拼接消息", () => {
  const s = serializeSession([
    userMsg("你好"),
    assistantMsg("在的"),
    userMsg("继续"),
  ]);
  assert.match(s, /\[user\] 你好\n\[assistant\] 在的\n\[user\] 继续/);
});

test("工具输出按单条上限截断", () => {
  const long = "a".repeat(TOOL_OUTPUT_MAX + 500);
  const s = serializeSession([toolResult("bash", long)]);
  assert.ok(s.includes("truncated to"));
  assert.ok(s.length < TOOL_OUTPUT_MAX + 300);
});

test("compaction 输出 summary", () => {
  const s = serializeSession([
    { type: "compaction", summary: "早期讨论已总结" } as AnyEntry,
    userMsg("接着看"),
  ]);
  assert.ok(s.includes("[compaction]"));
  assert.ok(s.includes("早期讨论已总结"));
  assert.ok(s.includes("[user] 接着看"));
});

test("custom_message 中的 oh-my-memory 被过滤掉", () => {
  const s = serializeSession([
    { type: "custom_message", customType: "oh-my-memory", content: "<oh-my-memory>...</oh-my-memory>" } as AnyEntry,
    userMsg("prompt"),
  ]);
  assert.ok(!s.includes("oh-my-memory"));
  assert.ok(s.includes("[user] prompt"));
});

test("超总量时保留 tail", () => {
  const entries: AnyEntry[] = [];
  for (let i = 0; i < 200; i++) {
    entries.push(userMsg(`msg-${i} ${"x".repeat(100)}`));
  }
  const s = serializeSession(entries, { totalMax: 2000 });
  assert.ok(s.length <= 2000 + 200);
  assert.ok(s.includes("truncated head"));
});

test("空消息被跳过", () => {
  const s = serializeSession([
    userMsg(""),
    assistantMsg("only assistant"),
  ]);
  assert.ok(!s.includes("[user] "));
  assert.ok(s.includes("[assistant] only assistant"));
});

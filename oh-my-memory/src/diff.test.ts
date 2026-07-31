/**
 * unified diff 测试。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { unifiedDiff } from "./diff.ts";

test("完全相同显示无差异", () => {
  const d = unifiedDiff("a\nb\nc", "a\nb\nc");
  assert.match(d, /无差异/);
});

test("新增单行", () => {
  const d = unifiedDiff("a\nb\nc", "a\nb\nx\nc");
  assert.match(d, /\+x/);
});

test("删除单行", () => {
  const d = unifiedDiff("a\nb\nc", "a\nc");
  assert.match(d, /-b/);
});

test("create 场景（旧文件空）", () => {
  const d = unifiedDiff("", "line1\nline2\n");
  assert.match(d, /\+line1/);
  assert.match(d, /\+line2/);
});

test("update 场景：混合删除新增", () => {
  const d = unifiedDiff("a\nb\nc\n", "a\nB\nc\n");
  assert.match(d, /-b/);
  assert.match(d, /\+B/);
});

test("头部含 --- 和 +++", () => {
  const d = unifiedDiff("a", "b", { oldLabel: "old.md", newLabel: "new.md" });
  assert.match(d, /^--- old\.md/);
  assert.match(d, /\+\+\+ new\.md/);
});

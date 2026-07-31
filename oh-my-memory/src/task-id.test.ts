/**
 * 任务编号提取与 PRD 识别测试。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { extractTaskIds, isPrdEntry } from "./task-id.ts";

test("默认正则命中一个任务编号", () => {
  const ids = extractTaskIds("请看下 SCRM-1234 的问题", ["[A-Z][A-Z0-9]+-\\d+"]);
  assert.deepEqual(ids, ["SCRM-1234"]);
});

test("多任务按出现顺序去重", () => {
  const ids = extractTaskIds(
    "SCRM-1 前面提过 SCRM-2 修好了，还有 SCRM-1 再看看",
    ["[A-Z][A-Z0-9]+-\\d+"],
  );
  assert.deepEqual(ids, ["SCRM-1", "SCRM-2"]);
});

test("空提示返回空", () => {
  assert.deepEqual(extractTaskIds("", ["X-\\d+"]), []);
});

test("非法正则跳过", () => {
  const ids = extractTaskIds("SCRM-1", ["[", "SCRM-\\d+"]);
  assert.deepEqual(ids, ["SCRM-1"]);
});

test("多个正则合并结果", () => {
  const ids = extractTaskIds(
    "JIRA-1 说和 GH-99 相关",
    ["JIRA-\\d+", "GH-\\d+"],
  );
  assert.deepEqual(ids.sort(), ["GH-99", "JIRA-1"]);
});

test("isPrdEntry: 文件名前缀匹配", () => {
  assert.equal(
    isPrdEntry({ fileName: "prd.md", frontmatter: {} }),
    true,
  );
  assert.equal(
    isPrdEntry({ fileName: "PRD_v2.md", frontmatter: {} }),
    true,
  );
  assert.equal(
    isPrdEntry({ fileName: "context.md", frontmatter: {} }),
    false,
  );
});

test("isPrdEntry: frontmatter.kind 匹配", () => {
  assert.equal(
    isPrdEntry({ fileName: "spec.md", frontmatter: { kind: "prd" } }),
    true,
  );
  assert.equal(
    isPrdEntry({ fileName: "spec.md", frontmatter: { type: "PRD" } }),
    true,
  );
  assert.equal(
    isPrdEntry({ fileName: "spec.md", frontmatter: { kind: "spec" } }),
    false,
  );
});

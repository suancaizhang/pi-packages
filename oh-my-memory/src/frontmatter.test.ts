/**
 * frontmatter 解析测试。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { parseFrontmatter } from "./frontmatter.ts";

test("无 frontmatter 返回空 data 且 bodyStart=0", () => {
  const r = parseFrontmatter("# Title\ncontent");
  assert.deepEqual(r.data, {});
  assert.equal(r.bodyStart, 0);
});

test("纯字符串键值", () => {
  const src = "---\ntitle: Hello\nproject: alpha\n---\nbody";
  const r = parseFrontmatter(src);
  assert.equal(r.data.title, "Hello");
  assert.equal(r.data.project, "alpha");
  assert.equal(src.slice(r.bodyStart), "body");
});

test("内联数组", () => {
  const src = "---\ntags: [foo, bar, baz]\n---\n";
  const r = parseFrontmatter(src);
  assert.deepEqual(r.data.tags, ["foo", "bar", "baz"]);
});

test("多行缩进列表", () => {
  const src = "---\nrelated_projects:\n  - alpha\n  - beta\n  - gamma\n---\n";
  const r = parseFrontmatter(src);
  assert.deepEqual(r.data.related_projects, ["alpha", "beta", "gamma"]);
});

test("去除引号", () => {
  const src = `---\ntitle: "quoted string"\ntags: ['a', "b"]\n---\n`;
  const r = parseFrontmatter(src);
  assert.equal(r.data.title, "quoted string");
  assert.deepEqual(r.data.tags, ["a", "b"]);
});

test("未闭合 frontmatter 记录警告", () => {
  const src = "---\ntitle: Hello\nno end";
  const r = parseFrontmatter(src);
  assert.deepEqual(r.data, {});
  assert.ok(r.warnings.length > 0);
});

test("无法解析的行跳过并记录警告", () => {
  const src = "---\ntitle: ok\n: invalid\n---\n";
  const r = parseFrontmatter(src);
  assert.equal(r.data.title, "ok");
  assert.ok(r.warnings.some(w => /跳过/.test(w)));
});

test("多个字段与列表混合", () => {
  const src = [
    "---",
    "kind: prd",
    "project: workspace",
    "tags: [ux, api]",
    "authors:",
    "  - alice",
    "  - bob",
    "---",
    "# Doc",
  ].join("\n");
  const r = parseFrontmatter(src);
  assert.equal(r.data.kind, "prd");
  assert.equal(r.data.project, "workspace");
  assert.deepEqual(r.data.tags, ["ux", "api"]);
  assert.deepEqual(r.data.authors, ["alice", "bob"]);
});

/**
 * writer schema + 路径解析测试。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractJson, parseCandidate, resolveTarget } from "./writer-schema.ts";
import { getDefaultConfig } from "./config.ts";

function makeTmp() {
  const dir = mkdtempSync(join(tmpdir(), "omm-ws-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("extractJson: 剥离 code fence", () => {
  assert.equal(extractJson("```json\n{\"a\":1}\n```"), `{"a":1}`);
  assert.equal(extractJson("```\n{\"a\":1}\n```"), `{"a":1}`);
  assert.equal(extractJson("{\"a\":1}"), `{"a":1}`);
});

test("parseCandidate: 合法 JSON", () => {
  const r = parseCandidate(JSON.stringify({
    kind: "project",
    target: "projects/alpha.md",
    mode: "update",
    content: "# Alpha\n",
    reason: "记录项目背景",
  }));
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.candidate.kind, "project");
    assert.equal(r.candidate.target, "projects/alpha.md");
  }
});

test("parseCandidate: 非法 JSON", () => {
  const r = parseCandidate("not json");
  assert.equal(r.ok, false);
});

test("parseCandidate: 缺字段", () => {
  const r = parseCandidate(JSON.stringify({ kind: "project" }));
  assert.equal(r.ok, false);
});

test("parseCandidate: kind 枚举校验", () => {
  const r = parseCandidate(JSON.stringify({
    kind: "invalid",
    target: "x.md",
    mode: "create",
    content: "",
    reason: "",
  }));
  assert.equal(r.ok, false);
});

test("resolveTarget: create 目标落在正确目录下", () => {
  const t = makeTmp();
  try {
    mkdirSync(join(t.dir, "patterns"), { recursive: true });
    const cfg = getDefaultConfig();
    const r = resolveTarget({
      candidate: {
        kind: "pattern",
        target: "patterns/new.md",
        mode: "create",
        content: "# new\n",
        reason: "test",
      },
      directories: cfg.directories,
      knowledgeRoots: [t.dir],
    });
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.ok(r.absPath.endsWith("patterns/new.md"));
      assert.equal(r.expectedKind, "patterns");
    }
  } finally {
    t.cleanup();
  }
});

test("resolveTarget: create 目标已存在时拒绝", () => {
  const t = makeTmp();
  try {
    mkdirSync(join(t.dir, "patterns"), { recursive: true });
    writeFileSync(join(t.dir, "patterns", "x.md"), "");
    const r = resolveTarget({
      candidate: {
        kind: "pattern",
        target: "patterns/x.md",
        mode: "create",
        content: "",
        reason: "",
      },
      directories: getDefaultConfig().directories,
      knowledgeRoots: [t.dir],
    });
    assert.equal(r.ok, false);
  } finally {
    t.cleanup();
  }
});

test("resolveTarget: update 目标必须存在", () => {
  const t = makeTmp();
  try {
    mkdirSync(join(t.dir, "patterns"), { recursive: true });
    const r = resolveTarget({
      candidate: {
        kind: "pattern",
        target: "patterns/nope.md",
        mode: "update",
        content: "",
        reason: "",
      },
      directories: getDefaultConfig().directories,
      knowledgeRoots: [t.dir],
    });
    assert.equal(r.ok, false);
  } finally {
    t.cleanup();
  }
});

test("resolveTarget: 拒绝 kind 与目录不匹配", () => {
  const t = makeTmp();
  try {
    mkdirSync(join(t.dir, "patterns"), { recursive: true });
    const r = resolveTarget({
      candidate: {
        kind: "pattern",
        target: "decisions/x.md",
        mode: "create",
        content: "",
        reason: "",
      },
      directories: getDefaultConfig().directories,
      knowledgeRoots: [t.dir],
    });
    assert.equal(r.ok, false);
  } finally {
    t.cleanup();
  }
});

test("resolveTarget: 拒绝绝对路径与 ..", () => {
  const cases = ["/etc/passwd", "patterns/../../hack.md"];
  for (const tgt of cases) {
    const r = resolveTarget({
      candidate: {
        kind: "pattern",
        target: tgt,
        mode: "create",
        content: "",
        reason: "",
      },
      directories: getDefaultConfig().directories,
      knowledgeRoots: ["/tmp/kb"],
    });
    assert.equal(r.ok, false, `期望拒绝: ${tgt}`);
  }
});

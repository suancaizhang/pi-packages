/**
 * handoff 触发与选择测试（ticket 05）。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCatalog } from "./catalog.ts";
import { getDefaultConfig } from "./config.ts";
import { detectContinueIntent, selectHandoff } from "./handoff.ts";

function makeTmp(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "omm-ho-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function setup(root: string): void {
  for (const k of ["projects", "tasks", "patterns", "decisions", "domain", "sessions"]) {
    mkdirSync(join(root, k), { recursive: true });
  }
}

test("意图检测：命中常见中英文继续/恢复", () => {
  assert.equal(detectContinueIntent("继续之前的").hit, true);
  assert.equal(detectContinueIntent("接着上次的问题").hit, true);
  assert.equal(detectContinueIntent("Let's resume this").hit, true);
  assert.equal(detectContinueIntent("continue please").hit, true);
  assert.equal(detectContinueIntent("完全新的问题").hit, false);
  assert.equal(detectContinueIntent("").hit, false);
});

test("意图词返回具体命中列表", () => {
  const r = detectContinueIntent("接着 resume 一下");
  assert.ok(r.words.length >= 2);
  assert.ok(r.words.some(w => /接着/.test(w)));
  assert.ok(r.words.some(w => /resume/i.test(w)));
});

test("无意图且无任务匹配时不选 handoff", () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    mkdirSync(join(t.dir, "sessions", "alpha"), { recursive: true });
    writeFileSync(join(t.dir, "sessions", "alpha", "handoff_x.md"), "# H\n");
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: getDefaultConfig() });
    const r = selectHandoff(cat.entries, "alpha", [], "sessions", "普通问题");
    assert.equal(r, undefined);
  } finally {
    t.cleanup();
  }
});

test("意图命中且当前项目有 handoff 时返回最新", () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    mkdirSync(join(t.dir, "sessions", "alpha"), { recursive: true });
    const older = join(t.dir, "sessions", "alpha", "handoff_20240101_0900_a.md");
    const newer = join(t.dir, "sessions", "alpha", "handoff_20240102_0900_b.md");
    writeFileSync(older, "# older\n");
    writeFileSync(newer, "# newer\n");
    // 让 newer 更新
    const later = new Date(Date.now() + 5_000);
    utimesSync(newer, later, later);
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: getDefaultConfig() });
    const r = selectHandoff(cat.entries, "alpha", [], "sessions", "接着上次的问题");
    assert.ok(r);
    assert.equal(r!.entry.fileName, "handoff_20240102_0900_b.md");
  } finally {
    t.cleanup();
  }
});

test("任务编号内容命中优先于 mtime", () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    mkdirSync(join(t.dir, "sessions", "alpha"), { recursive: true });
    const newerButUnrelated = join(t.dir, "sessions", "alpha", "handoff_20250101_x.md");
    const olderWithTask = join(t.dir, "sessions", "alpha", "handoff_20240101_y.md");
    writeFileSync(newerButUnrelated, "# newer\n\n无关内容\n");
    writeFileSync(olderWithTask,
      "---\ntask: SCRM-1234\n---\n# older but relevant\n\n提到 SCRM-1234\n");
    const later = new Date(Date.now() + 10_000);
    utimesSync(newerButUnrelated, later, later);
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: getDefaultConfig() });
    const r = selectHandoff(cat.entries, "alpha", ["SCRM-1234"], "sessions", "SCRM-1234 怎么了");
    assert.ok(r);
    assert.equal(r!.entry.fileName, "handoff_20240101_y.md");
    assert.equal(r!.taskMatch, "content");
  } finally {
    t.cleanup();
  }
});

test("文件名命中在没有内容命中时兜底", () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    mkdirSync(join(t.dir, "sessions", "alpha"), { recursive: true });
    writeFileSync(
      join(t.dir, "sessions", "alpha", "handoff_20240101_SCRM-777.md"),
      "# unrelated body\n",
    );
    writeFileSync(
      join(t.dir, "sessions", "alpha", "handoff_20240102_other.md"),
      "# newer unrelated\n",
    );
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: getDefaultConfig() });
    const r = selectHandoff(cat.entries, "alpha", ["SCRM-777"], "sessions", "SCRM-777 呢");
    assert.ok(r);
    assert.equal(r!.entry.fileName, "handoff_20240101_SCRM-777.md");
    assert.equal(r!.taskMatch, "filename");
  } finally {
    t.cleanup();
  }
});

test("不同项目 handoff 不会互相污染", () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    mkdirSync(join(t.dir, "sessions", "alpha"), { recursive: true });
    mkdirSync(join(t.dir, "sessions", "beta"), { recursive: true });
    writeFileSync(join(t.dir, "sessions", "beta", "handoff_x.md"), "# beta only\n");
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: getDefaultConfig() });
    const r = selectHandoff(cat.entries, "alpha", [], "sessions", "继续");
    assert.equal(r, undefined);
  } finally {
    t.cleanup();
  }
});

test("非 handoff_ 前缀文件被忽略", () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    mkdirSync(join(t.dir, "sessions", "alpha"), { recursive: true });
    writeFileSync(join(t.dir, "sessions", "alpha", "notes.md"), "# note\n");
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: getDefaultConfig() });
    const r = selectHandoff(cat.entries, "alpha", [], "sessions", "继续");
    assert.equal(r, undefined);
  } finally {
    t.cleanup();
  }
});

/**
 * oh-my-hashline — applier 集成测试
 */

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { applyPatchV2, applyLegacyPatch } from "./applier.ts";
import { computeTag } from "./hash.ts";
import { InMemorySnapshotStore } from "./snapshots.ts";
import { parsePatchV2 } from "./parser.ts";

let testDir: string;

function setup() {
  testDir = join(tmpdir(), `hashline-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(testDir, { recursive: true });
}

function cleanup() {
  rmSync(testDir, { recursive: true, force: true });
}

function writeTestFile(name: string, content: string): string {
  const path = join(testDir, name);
  writeFileSync(path, content, "utf-8");
  return path;
}

// ── 新格式 applyPatchV2 ──────────────────────────────────────────────────

describe("applyPatchV2", () => {
  beforeEach(() => setup());
  afterEach(() => cleanup());

  it("SWAP 替换行", async () => {
    const content = "line1\nline2\nline3\nline4\nline5\n";
    writeTestFile("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2, 3, 4, 5]));

    const result = await applyPatchV2(
      [{ path: "test.ts", tag, edits: [{ kind: "swap", startLine: 2, endLine: 3, body: ["NEW2", "NEW3"] }] }],
      testDir,
      { snapshots: store },
    );

    assert.ok(result.ok);
    if (result.ok) {
      assert.equal(result.sections[0]!.op, "update");
      const newContent = readFileSync(join(testDir, "test.ts"), "utf-8");
      assert.equal(newContent, "line1\nNEW2\nNEW3\nline4\nline5\n");
    }
  });

  it("DEL 删除行", async () => {
    const content = "a\nb\nc\nd\n";
    writeTestFile("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2, 3, 4]));

    const result = await applyPatchV2(
      [{ path: "test.ts", tag, edits: [{ kind: "delete", startLine: 2, endLine: 3 }] }],
      testDir,
      { snapshots: store },
    );

    assert.ok(result.ok);
    if (result.ok) {
      const newContent = readFileSync(join(testDir, "test.ts"), "utf-8");
      assert.equal(newContent, "a\nd\n");
    }
  });

  it("INS.PRE 在行前插入", async () => {
    const content = "a\nb\nc\n";
    writeTestFile("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2, 3]));

    const result = await applyPatchV2(
      [{ path: "test.ts", tag, edits: [{ kind: "insert-before", anchorLine: 2, body: ["inserted"] }] }],
      testDir,
      { snapshots: store },
    );

    assert.ok(result.ok);
    if (result.ok) {
      const newContent = readFileSync(join(testDir, "test.ts"), "utf-8");
      assert.equal(newContent, "a\ninserted\nb\nc\n");
    }
  });

  it("INS.POST 在行后插入", async () => {
    const content = "a\nb\nc\n";
    writeTestFile("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2, 3]));

    const result = await applyPatchV2(
      [{ path: "test.ts", tag, edits: [{ kind: "insert-after", anchorLine: 2, body: ["inserted"] }] }],
      testDir,
      { snapshots: store },
    );

    assert.ok(result.ok);
    if (result.ok) {
      const newContent = readFileSync(join(testDir, "test.ts"), "utf-8");
      assert.equal(newContent, "a\nb\ninserted\nc\n");
    }
  });

  it("INS.HEAD / INS.TAIL", async () => {
    const content = "middle\n";
    writeTestFile("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1]));

    const result = await applyPatchV2(
      [{
        path: "test.ts", tag, edits: [
          { kind: "insert-head", body: ["head"] },
          { kind: "insert-tail", body: ["tail"] },
        ],
      }],
      testDir,
      { snapshots: store },
    );

    assert.ok(result.ok);
    if (result.ok) {
      const newContent = readFileSync(join(testDir, "test.ts"), "utf-8");
      assert.equal(newContent, "head\nmiddle\ntail\n");
    }
  });

  it("多操作组合", async () => {
    const content = "1\n2\n3\n4\n5\n";
    writeTestFile("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2, 3, 4, 5]));

    const result = await applyPatchV2(
      [{
        path: "test.ts", tag, edits: [
          { kind: "swap", startLine: 2, endLine: 2, body: ["TWO"] },
          { kind: "delete", startLine: 4, endLine: 4 },
          { kind: "insert-after", anchorLine: 5, body: ["6"] },
        ],
      }],
      testDir,
      { snapshots: store },
    );

    assert.ok(result.ok);
    if (result.ok) {
      const newContent = readFileSync(join(testDir, "test.ts"), "utf-8");
      assert.equal(newContent, "1\nTWO\n3\n5\n6\n");
    }
  });

  it("stale TAG 被拒绝", async () => {
    const content = "original\n";
    writeTestFile("test.ts", content);

    const result = await applyPatchV2(
      [{ path: "test.ts", tag: "DEAD", edits: [{ kind: "delete", startLine: 1, endLine: 1 }] }],
      testDir,
    );

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.type, "stale-tag");
    }
  });

  it("行号越界被拒绝", async () => {
    const content = "a\nb\n";
    writeTestFile("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2]));

    const result = await applyPatchV2(
      [{ path: "test.ts", tag, edits: [{ kind: "delete", startLine: 5, endLine: 5 }] }],
      testDir,
      { snapshots: store },
    );

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.type, "line-out-of-bounds");
    }
  });

  it("unseen-line guard 拦截未见行", async () => {
    const content = "a\nb\nc\nd\n";
    writeTestFile("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    // 只标记第 1、2 行为已见
    store.record("test.ts", content, new Set([1, 2]));

    const result = await applyPatchV2(
      [{ path: "test.ts", tag, edits: [{ kind: "swap", startLine: 3, endLine: 3, body: ["C"] }] }],
      testDir,
      { snapshots: store, enforceSeenLines: true },
    );

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.type, "unseen-line");
    }
  });

  it("3-way merge recovery 成功", async () => {
    const original = "a\nb\nc\n";
    writeTestFile("test.ts", original);
    const tag = computeTag(original);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", original, new Set([1, 2, 3]));

    // 外部修改了第 3 行
    writeFileSync(join(testDir, "test.ts"), "a\nb\nC_external\n", "utf-8");

    // 补丁修改第 1 行（不冲突）
    const result = await applyPatchV2(
      [{ path: "test.ts", tag, edits: [{ kind: "swap", startLine: 1, endLine: 1, body: ["A_patched"] }] }],
      testDir,
      { snapshots: store, enableRecovery: true },
    );

    assert.ok(result.ok);
    if (result.ok) {
      const newContent = readFileSync(join(testDir, "test.ts"), "utf-8");
      // 第 1 行应该是补丁结果，第 3 行保留外部修改
      assert.ok(newContent.includes("A_patched"));
      assert.ok(newContent.includes("C_external"));
    }
  });

  it("从 parsePatchV2 到 applyPatchV2 端到端", async () => {
    const content = "const x = 1;\nconst y = 2;\nconst z = 3;\n";
    writeTestFile("app.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("app.ts", content, new Set([1, 2, 3]));

    const patchText = `[app.ts#${tag}]
SWAP 2.=2:
+const y = 42;
INS.TAIL:
+export { x, y, z };`;

    const parsed = parsePatchV2(patchText);
    assert.equal(parsed.sections.length, 1);

    const result = await applyPatchV2(parsed.sections, testDir, { snapshots: store });
    assert.ok(result.ok);
    if (result.ok) {
      const newContent = readFileSync(join(testDir, "app.ts"), "utf-8");
      assert.equal(newContent, "const x = 1;\nconst y = 42;\nconst z = 3;\nexport { x, y, z };\n");
    }
  });
});

// ── 旧格式 applyLegacyPatch ──────────────────────────────────────────────

describe("applyLegacyPatch", () => {
  beforeEach(() => setup());
  afterEach(() => cleanup());

  it("精确匹配替换", async () => {
    const content = "function old() {\n  return 1;\n}\n";
    const filePath = writeTestFile("legacy.ts", content);
    const { hashFile } = await import("./hash.ts");
    const fileHash = hashFile(content);
    const { chunkFile } = await import("./chunker.ts");
    const chunked = chunkFile(filePath, content);
    const chunkHash = chunked.chunks[0]!.hash;

    const result = await applyLegacyPatch({
      filePath,
      fileHash,
      blocks: [{ chunkHash, search: "function old() {\n  return 1;\n}", replace: "function newFn() {\n  return 2;\n}" }],
    });

    assert.ok(result.ok);
    if (result.ok) {
      assert.ok(result.newContent.includes("function newFn()"));
      assert.ok(result.newContent.includes("return 2;"));
    }
  });
});

/**
 * oh-my-hashline — 借鉴 pi-hashline-edit 的四大能力增强测试
 *
 * ① Context-based hashing（逐行 hash 兜底）
 * ② 原子写入（间接：编辑成功后验证文件内容）
 * ③ Display prefix 校验
 * ④ 多版本 LRU snapshot（recovery + eviction + read fusion）
 */

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { applyPatchV2 } from "./applier.ts";
import { computeTag, computeLineHash, computeAllLineHashes } from "./hash.ts";
import { InMemorySnapshotStore } from "./snapshots.ts";
import type { PatchSection } from "./types.ts";

let testDir: string;

function setup() {
  testDir = join(tmpdir(), `hashline-enh-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(testDir, { recursive: true });
}

function cleanup() {
  rmSync(testDir, { recursive: true, force: true });
}

function write(name: string, content: string): string {
  const path = join(testDir, name);
  writeFileSync(path, content, "utf-8");
  return path;
}

function read(name: string): string {
  return readFileSync(join(testDir, name), "utf-8");
}

// ── ① Context-based hashing ─────────────────────────────────────────────

describe("computeLineHash (context-based)", () => {
  it("6 位 hex", () => {
    const h = computeLineHash("prev", "curr", "next");
    assert.match(h, /^[0-9a-f]{6}$/);
  });

  it("相同上下文相同 hash", () => {
    const a = computeLineHash("a", "b", "c");
    const b = computeLineHash("a", "b", "c");
    assert.equal(a, b);
  });

  it("相同内容不同上下文得到不同 hash", () => {
    // 关键：'b' 在两个位置内容一样，但邻居不同
    const h1 = computeLineHash("a", "b", "c");
    const h2 = computeLineHash("x", "b", "y");
    assert.notEqual(h1, h2);
  });

  it("边界行 prev/next 用空字符串", () => {
    const lines = ["first", "middle", "last"];
    const hashes = computeAllLineHashes(lines);
    assert.equal(hashes.length, 3);
    // 手动重算验证
    assert.equal(hashes[0], computeLineHash("", "first", "middle"));
    assert.equal(hashes[1], computeLineHash("first", "middle", "last"));
    assert.equal(hashes[2], computeLineHash("middle", "last", ""));
  });

  it("normalize 去 CR 与行尾空白", () => {
    // \r 与 trailing spaces 应被消化
    const h1 = computeLineHash("a", "b", "c");
    const h2 = computeLineHash("a  ", "b\r", "c\t");
    assert.equal(h1, h2);
  });
});

// ── ③ Display prefix 校验 ───────────────────────────────────────────────

describe("display prefix rejection", () => {
  beforeEach(() => setup());
  afterEach(() => cleanup());

  it("拒绝 body 里的 hashline_chunk 行号前缀（10:  const...）", async () => {
    const content = "a\nb\nc\n";
    write("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2, 3]));

    const sections: PatchSection[] = [{
      path: "test.ts",
      tag,
      edits: [{ kind: "swap", startLine: 2, endLine: 2, body: ["10:  const x = 1;"] }],
    }];

    const result = await applyPatchV2(sections, testDir, { snapshots: store });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.type, "invalid-patch");
    }
  });

  it("拒绝 body 里的 LINE#HASH 前缀（10#A3F2:content）", async () => {
    const content = "a\nb\n";
    write("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2]));

    const sections: PatchSection[] = [{
      path: "test.ts",
      tag,
      edits: [{ kind: "swap", startLine: 1, endLine: 1, body: ["1#A3F2:content"] }],
    }];

    const result = await applyPatchV2(sections, testDir, { snapshots: store });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.type, "invalid-patch");
    }
  });

  it("拒绝 diff hunk 前缀（-  10  content）", async () => {
    const content = "a\nb\n";
    write("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2]));

    const sections: PatchSection[] = [{
      path: "test.ts",
      tag,
      edits: [{ kind: "swap", startLine: 1, endLine: 1, body: ["-   10  removed line"] }],
    }];

    const result = await applyPatchV2(sections, testDir, { snapshots: store });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.type, "invalid-patch");
    }
  });

  it("正常代码内容不误伤（如包含端口配置 3000:80）", async () => {
    const content = "a\nb\n";
    write("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2]));

    // "3000:80" 是端口映射，非行号前缀；紧跟数字则不匹配
    const sections: PatchSection[] = [{
      path: "test.ts",
      tag,
      edits: [{ kind: "swap", startLine: 1, endLine: 1, body: ["3000:80"] }],
    }];

    const result = await applyPatchV2(sections, testDir, { snapshots: store });
    assert.equal(result.ok, true);
  });

  it("正常代码内容不误伤（JSON key '\"port\": 3000'）", async () => {
    const content = "a\nb\n";
    write("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2]));

    // JSON key 后面不是空格或字母（是数字），不匹配
    // 但 '"port": 3000' 中 port 前有引号，不是行首数字
    const sections: PatchSection[] = [{
      path: "test.ts",
      tag,
      edits: [{ kind: "swap", startLine: 1, endLine: 1, body: [`  "port": 3000,`] }],
    }];

    const result = await applyPatchV2(sections, testDir, { snapshots: store });
    assert.equal(result.ok, true);
  });
});

// ── ④ 多版本 LRU snapshot ───────────────────────────────────────────────

describe("InMemorySnapshotStore multi-version LRU", () => {
  it("record 同一 path 多次得到多个版本", () => {
    const store = new InMemorySnapshotStore();
    store.record("a.ts", "v1\n");
    store.record("a.ts", "v2\n");
    store.record("a.ts", "v3\n");
    const versions = store.versions("a.ts");
    assert.equal(versions.length, 3);
    // newest-first
    assert.ok(versions[0]!.recordedAt >= versions[1]!.recordedAt);
    assert.ok(versions[1]!.recordedAt >= versions[2]!.recordedAt);
  });

  it("read fusion：相同内容不新增版本", () => {
    const store = new InMemorySnapshotStore();
    store.record("a.ts", "same\n");
    store.record("a.ts", "same\n");
    store.record("a.ts", "same\n");
    const versions = store.versions("a.ts");
    assert.equal(versions.length, 1);
  });

  it("read fusion 时 seenLines 追加合并", () => {
    const store = new InMemorySnapshotStore();
    store.record("a.ts", "line1\nline2\n", new Set([1]));
    store.record("a.ts", "line1\nline2\n", new Set([2]));
    const latest = store.latest("a.ts");
    assert.ok(latest);
    assert.ok(latest.seenLines.has(1));
    assert.ok(latest.seenLines.has(2));
  });

  it("超过 MAX_VERSIONS_PER_PATH 淘汰最老版本，保留最新", () => {
    const store = new InMemorySnapshotStore();
    // 默认 MAX_VERSIONS_PER_PATH = 4
    for (let i = 0; i < 6; i++) {
      store.record("a.ts", `v${i}\n`);
    }
    const versions = store.versions("a.ts");
    assert.ok(versions.length <= 4, `expected ≤4 versions, got ${versions.length}`);
    // 最新版本一定还在
    assert.ok(versions.some((v) => v.content === "v5\n"));
  });

  it("lineHashes 在 record 时自动计算", () => {
    const store = new InMemorySnapshotStore();
    store.record("a.ts", "a\nb\nc\n");
    const latest = store.latest("a.ts");
    assert.ok(latest);
    assert.ok(latest.lineHashes);
    // 归一化后是 "a\nb\nc\n"，split 得到 4 项（末尾空）
    assert.ok(latest.lineHashes.length >= 3);
  });
});

// ── ① 逐行 hash 兜底路径集成测试 ─────────────────────────────────────────

describe("per-line hash fallback (applier stale branch)", () => {
  beforeEach(() => setup());
  afterEach(() => cleanup());

  it("编辑无关行时透明放行（外部改了下面的行，我们改上面的行）", async () => {
    const original = "top1\ntop2\ntop3\nbottom1\nbottom2\n";
    write("test.ts", original);
    const originalTag = computeTag(original);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", original, new Set([1, 2, 3, 4, 5]));

    // 外部修改：bottom2 → BOTTOM_MODIFIED
    // 上下文变化：bottom1 的 next 变了（也会影响 bottom1 的 lineHash）
    const externallyChanged = "top1\ntop2\ntop3\nbottom1\nBOTTOM_MODIFIED\n";
    writeFileSync(join(testDir, "test.ts"), externallyChanged, "utf-8");

    // 我们要改 top2 → TOP_PATCHED（top2 的 lineHash 未变——prev=top1, next=top3 都未变）
    const sections: PatchSection[] = [{
      path: "test.ts",
      tag: originalTag,
      edits: [{ kind: "swap", startLine: 2, endLine: 2, body: ["TOP_PATCHED"] }],
    }];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      enableRecovery: true,
    });

    assert.ok(result.ok, `expected ok, got ${JSON.stringify((result as any).error)}`);
    if (result.ok) {
      const newContent = read("test.ts");
      // 顶部按补丁修改，底部保留外部修改
      assert.ok(newContent.includes("TOP_PATCHED"));
      assert.ok(newContent.includes("BOTTOM_MODIFIED"));
      // 编辑成功应有警告
      assert.ok(
        result.sections[0]!.warnings.some(
          (w) => w.includes("context hash") || w.includes("3-way merge"),
        ),
      );
    }
  });

  it("编辑目标行被外部改动 → 降级到 3-way merge（可能冲突）", async () => {
    const original = "a\nb\nc\n";
    write("test.ts", original);
    const originalTag = computeTag(original);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", original, new Set([1, 2, 3]));

    // 外部修改：第 2 行
    writeFileSync(join(testDir, "test.ts"), "a\nB_EXTERNAL\nc\n", "utf-8");

    // 补丁也要改第 2 行 → 目标行 hash 变了，不能走逐行兜底，走 3-way merge
    const sections: PatchSection[] = [{
      path: "test.ts",
      tag: originalTag,
      edits: [{ kind: "swap", startLine: 2, endLine: 2, body: ["B_PATCHED"] }],
    }];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      enableRecovery: true,
    });

    // 3-way merge 冲突 → 报 stale-tag
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.type, "stale-tag");
    }
  });

  it("多版本 recovery：使用中间某个历史版本 replay 成功", async () => {
    const v1 = "a\nb\nc\n";
    write("test.ts", v1);
    const tagV1 = computeTag(v1);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", v1, new Set([1, 2, 3]));

    // 模拟 read 又变化的场景：先记录 v2 到 store
    const v2 = "a\nb2\nc\n";
    store.record("test.ts", v2, new Set([1, 2, 3]));

    // 现在磁盘变成了 v3（外部改动）
    const v3 = "a\nb2\nC_EXTERNAL\n";
    writeFileSync(join(testDir, "test.ts"), v3, "utf-8");

    // 补丁基于 v1 tag（最老的快照）
    const sections: PatchSection[] = [{
      path: "test.ts",
      tag: tagV1,
      edits: [{ kind: "swap", startLine: 1, endLine: 1, body: ["A_PATCHED"] }],
    }];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      enableRecovery: true,
    });

    assert.ok(result.ok, `expected ok, got ${JSON.stringify((result as any).error)}`);
    if (result.ok) {
      const newContent = read("test.ts");
      assert.ok(newContent.includes("A_PATCHED"));
      assert.ok(newContent.includes("C_EXTERNAL"));
    }
  });
});

// ── ② 原子写入 ─────────────────────────────────────────────────────────

describe("atomic write", () => {
  beforeEach(() => setup());
  afterEach(() => cleanup());

  it("正常写入", async () => {
    const content = "a\nb\n";
    write("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2]));

    const sections: PatchSection[] = [{
      path: "test.ts",
      tag,
      edits: [{ kind: "swap", startLine: 1, endLine: 1, body: ["A"] }],
    }];

    const result = await applyPatchV2(sections, testDir, { snapshots: store });
    assert.ok(result.ok);
    if (result.ok) {
      assert.equal(read("test.ts"), "A\nb\n");
    }
  });

  it("写入后临时文件不留残留", async () => {
    const content = "a\nb\n";
    write("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2]));

    const sections: PatchSection[] = [{
      path: "test.ts",
      tag,
      edits: [{ kind: "swap", startLine: 1, endLine: 1, body: ["A"] }],
    }];

    await applyPatchV2(sections, testDir, { snapshots: store });

    // 目录里除了 test.ts 不应该有 .tmp-xxx
    const { readdirSync } = await import("node:fs");
    const files = readdirSync(testDir);
    const tempFiles = files.filter((f) => f.startsWith(".tmp-"));
    assert.equal(tempFiles.length, 0, `expected no temp files, got ${tempFiles.join(", ")}`);
  });
});

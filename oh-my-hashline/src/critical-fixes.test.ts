/**
 * oh-my-hashline — Critical fixes 回归测试
 *
 * 覆盖审核报告 6 个 Critical 问题的修复：
 * 1. Recovery TAG 严格绑定（拒绝不存在的 TAG）
 * 2. Seen-line guard 全路径执行
 * 3. HEAD/TAIL 空集合不放行
 * 4. Recovery 使用 normalizeForEdit 文本（保留格式）
 * 5. dry_run 不写盘、不更新 snapshot
 * 6. 原子写入 hardlink 拒绝 + temp 清理
 */

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  writeFileSync,
  mkdirSync,
  rmSync,
  readFileSync,
  linkSync,
  readdirSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { applyPatchV2 } from "./applier.ts";
import { computeTag } from "./hash.ts";
import { InMemorySnapshotStore } from "./snapshots.ts";
import { writeFileAtomically } from "./fs-write.ts";
import type { PatchSection } from "./types.ts";

let testDir: string;

function setup() {
  testDir = join(
    tmpdir(),
    `hashline-crit-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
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

// ═══════════════════════════════════════════════════════════════════════════
// Critical #1: Recovery 必须严格绑定 TAG
// ═══════════════════════════════════════════════════════════════════════════

describe("Critical #1: Recovery TAG 绑定", () => {
  beforeEach(() => setup());
  afterEach(() => cleanup());

  it("不存在的 TAG (DEAD) 必须报 stale-tag，不可回退到其他快照", async () => {
    const content = "a\nb\nc\n";
    write("test.ts", content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2, 3]));

    // 外部修改文件使 tag 失效
    writeFileSync(join(testDir, "test.ts"), "a\nb\nC_MODIFIED\n", "utf-8");

    const sections: PatchSection[] = [
      {
        path: "test.ts",
        tag: "DEAD", // 完全不存在的 TAG
        edits: [{ kind: "swap", startLine: 1, endLine: 1, body: ["HACKED"] }],
      },
    ];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      enableRecovery: true,
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.type, "stale-tag");
      assert.ok(result.error.hint.includes("不存在"));
    }
    // 文件内容不变
    assert.equal(read("test.ts"), "a\nb\nC_MODIFIED\n");
  });

  it("TAG 匹配某历史版本但非当前版本时，仅允许该精确快照做 recovery", async () => {
    const v1 = "line1\nline2\nline3\n";
    write("test.ts", v1);
    const tagV1 = computeTag(v1);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", v1, new Set([1, 2, 3]));

    // 记录 v2（不同内容，不同 tag）
    const v2 = "line1\nLINE2_V2\nline3\n";
    store.record("test.ts", v2, new Set([1, 2, 3]));

    // 磁盘变为 v3
    const v3 = "line1\nLINE2_V2\nLINE3_V3\n";
    writeFileSync(join(testDir, "test.ts"), v3, "utf-8");

    // 基于 v1 TAG 的补丁 → recovery 只用 v1 快照做 3-way merge
    const sections: PatchSection[] = [
      {
        path: "test.ts",
        tag: tagV1,
        edits: [{ kind: "swap", startLine: 1, endLine: 1, body: ["LINE1_PATCHED"] }],
      },
    ];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      enableRecovery: true,
    });

    // 基于 v1 做 3-way merge: base=v1, patched=(LINE1_PATCHED,line2,line3), current=v3
    // line1→LINE1_PATCHED (补丁改), line2→LINE2_V2 (current 改), line3→LINE3_V3 (current 改)
    assert.ok(result.ok, `expected ok, got ${JSON.stringify((result as any).error)}`);
    if (result.ok) {
      const final = read("test.ts");
      assert.ok(final.includes("LINE1_PATCHED"));
      assert.ok(final.includes("LINE2_V2"));
      assert.ok(final.includes("LINE3_V3"));
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Critical #2: Seen-line guard 全路径执行
// ══════════════════════════════════════════════════════════════════════════

describe("Critical #2: Seen-line guard", () => {
  beforeEach(() => setup());
  afterEach(() => cleanup());

  it("show_content=false 时 seenLines 为空集合 → 拒绝任何编辑", async () => {
    const content = "a\nb\nc\n";
    write("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    // 模拟 show_content=false: 空 seenLines
    store.record("test.ts", content, new Set());

    const sections: PatchSection[] = [
      {
        path: "test.ts",
        tag,
        edits: [{ kind: "swap", startLine: 1, endLine: 1, body: ["HACKED"] }],
      },
    ];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      enforceSeenLines: true,
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.type, "unseen-line");
      assert.ok(result.error.hint.includes("show_content"));
    }
  });

  it("仅第 1 行 seen → 编辑第 2 行被拒绝", async () => {
    const content = "a\nb\nc\n";
    write("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1])); // 只看了第 1 行

    const sections: PatchSection[] = [
      {
        path: "test.ts",
        tag,
        edits: [{ kind: "swap", startLine: 2, endLine: 2, body: ["B_PATCHED"] }],
      },
    ];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      enforceSeenLines: true,
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.type, "unseen-line");
      assert.equal(result.error.line, 2);
    }
  });

  it("Recovery 逐行 hash 路径也执行 seen-line guard", async () => {
    const original = "top\nmiddle\nbottom\n";
    write("test.ts", original);
    const tag = computeTag(original);

    const store = new InMemorySnapshotStore();
    // 只 seen 第 1 行
    store.record("test.ts", original, new Set([1]));

    // 外部修改第 3 行（使 tag 失效，触发 recovery）
    writeFileSync(join(testDir, "test.ts"), "top\nmiddle\nBOTTOM_EXT\n", "utf-8");

    // 尝试编辑第 2 行（未 seen）
    const sections: PatchSection[] = [
      {
        path: "test.ts",
        tag,
        edits: [{ kind: "swap", startLine: 2, endLine: 2, body: ["MIDDLE_PATCHED"] }],
      },
    ];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      enableRecovery: true,
      enforceSeenLines: true,
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.type, "unseen-line");
      assert.equal(result.error.line, 2);
    }
  });

  it("Recovery 3-way merge 路径也执行 seen-line guard", async () => {
    const original = "a\nb\nc\n";
    write("test.ts", original);
    const tag = computeTag(original);

    const store = new InMemorySnapshotStore();
    // 只 seen 第 3 行
    store.record("test.ts", original, new Set([3]));

    // 外部修改第 2 行的邻居（使逐行 hash 对第 1 行也失效）
    writeFileSync(join(testDir, "test.ts"), "a\nB_EXT\nc\n", "utf-8");

    // 尝试编辑第 1 行（未 seen）→ 应触发 3-way merge 路径，但 guard 拦截
    const sections: PatchSection[] = [
      {
        path: "test.ts",
        tag,
        edits: [{ kind: "swap", startLine: 1, endLine: 1, body: ["A_PATCHED"] }],
      },
    ];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      enableRecovery: true,
      enforceSeenLines: true,
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.type, "unseen-line");
      assert.equal(result.error.line, 1);
    }
  });

  it("无 snapshot 记录 + enforceSeenLines=true → 拒绝", async () => {
    const content = "a\nb\n";
    write("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    // 不做 record — 模拟路径别名导致 snapshot miss

    const sections: PatchSection[] = [
      {
        path: "test.ts",
        tag,
        edits: [{ kind: "swap", startLine: 1, endLine: 1, body: ["X"] }],
      },
    ];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      enforceSeenLines: true,
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.type, "unseen-line");
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Critical #3: HEAD/TAIL 空集合不放行
// ═══════════════════════════════════════════════════════════════════════════

describe("Critical #3: HEAD/TAIL 逐行 hash 兜底", () => {
  beforeEach(() => setup());
  afterEach(() => cleanup());

  it("INS.HEAD + 不存在的 TAG → stale-tag（不能因 touchedLines=[] 绕过）", async () => {
    const content = "first\nsecond\n";
    write("test.ts", content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2]));

    // 外部修改文件
    writeFileSync(join(testDir, "test.ts"), "FIRST_MODIFIED\nsecond\n", "utf-8");

    const sections: PatchSection[] = [
      {
        path: "test.ts",
        tag: "DEAD",
        edits: [{ kind: "insert-head", body: ["// injected header"] }],
      },
    ];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      enableRecovery: true,
      enforceSeenLines: false, // 关掉 guard 以测试 HEAD/TAIL 逻辑本身
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.type, "stale-tag");
    }
  });

  it("INS.TAIL + stale TAG → 不因空 touchedLines 走逐行 hash 快路径", async () => {
    const content = "line1\nline2\n";
    write("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2]));

    // 外部替换整个文件
    writeFileSync(join(testDir, "test.ts"), "TOTALLY_DIFFERENT\n", "utf-8");

    const sections: PatchSection[] = [
      {
        path: "test.ts",
        tag,
        edits: [{ kind: "insert-tail", body: ["// appended"] }],
      },
    ];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      enableRecovery: true,
      enforceSeenLines: false,
    });

    // 应该走到 3-way merge 或直接报错，而不是逐行 hash 快路径直接放行
    // 无论结果如何，文件内容不应是简单追加
    if (result.ok) {
      const final = read("test.ts");
      // 如果 merge 成功，应该基于 current 来处理
      assert.ok(!final.startsWith("line1\n"), "不应使用旧内容");
    }
    // stale-tag 也是可接受的结果
  });

  it("纯 HEAD/TAIL 编辑 + 有效 TAG 匹配 → 正常应用", async () => {
    const content = "middle\n";
    write("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1]));

    const sections: PatchSection[] = [
      {
        path: "test.ts",
        tag,
        edits: [
          { kind: "insert-head", body: ["// header"] },
          { kind: "insert-tail", body: ["// footer"] },
        ],
      },
    ];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      enforceSeenLines: false,
    });

    assert.ok(result.ok);
    if (result.ok) {
      const final = read("test.ts");
      assert.ok(final.includes("// header"));
      assert.ok(final.includes("middle"));
      assert.ok(final.includes("// footer"));
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Critical #4: Recovery 保留格式（不用 normalizeForHash 的结果写盘）
// ═══════════════════════════════════════════════════════════════════════════

describe("Critical #4: Recovery 保留行尾空白", () => {
  beforeEach(() => setup());
  afterEach(() => cleanup());

  it("逐行 hash recovery 不吞掉无关行的行尾空白", async () => {
    // 注意：行尾有空格
    const original = "a  \nb\nc  \n";
    write("test.ts", original);
    const tag = computeTag(original);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", original, new Set([1, 2, 3]));

    // 外部改第 3 行（使 tag 失效）
    writeFileSync(join(testDir, "test.ts"), "a  \nb\nC_MODIFIED  \n", "utf-8");

    // 补丁改第 2 行（未被外部修改，逐行 hash 应匹配）
    const sections: PatchSection[] = [
      {
        path: "test.ts",
        tag,
        edits: [{ kind: "swap", startLine: 2, endLine: 2, body: ["B_PATCHED"] }],
      },
    ];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      enableRecovery: true,
      enforceSeenLines: false,
    });

    assert.ok(result.ok, `expected ok, got ${JSON.stringify((result as any).error)}`);
    if (result.ok) {
      const final = read("test.ts");
      // 第 1 行的行尾空格必须保留
      const lines = final.split("\n");
      assert.equal(lines[0], "a  ", "行尾空格被吞掉了");
      assert.equal(lines[1], "B_PATCHED");
    }
  });

  it("3-way merge recovery 不吞掉无关行的行尾空白", async () => {
    // 场景：补丁改第 3 行，外部改第 1 行 → 第 2 行未被任何方修改
    // 第 2 行有行尾空格，3-way merge 后必须保留
    const original = "first  \nsecond  \nthird  \n";
    write("test.ts", original);
    const tag = computeTag(original);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", original, new Set([1, 2, 3]));

    // 外部修改第 1 行（使所有行号的逐行 context hash 变化，迫使走 3-way merge）
    writeFileSync(join(testDir, "test.ts"), "FIRST_EXT  \nsecond  \nthird  \n", "utf-8");

    // 补丁改第 3 行
    const sections: PatchSection[] = [
      {
        path: "test.ts",
        tag,
        edits: [{ kind: "swap", startLine: 3, endLine: 3, body: ["THIRD_PATCHED"] }],
      },
    ];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      enableRecovery: true,
      enforceSeenLines: false,
    });

    assert.ok(result.ok, `expected ok, got ${JSON.stringify((result as any).error)}`);
    if (result.ok) {
      const final = read("test.ts");
      const lines = final.split("\n");
      // 第 1 行保留外部修改（含行尾空格）
      assert.equal(lines[0], "FIRST_EXT  ");
      // 第 2 行未被任何方修改，行尾空格必须保留
      assert.equal(lines[1], "second  ", "3-way merge 吞掉了行尾空格");
      assert.equal(lines[2], "THIRD_PATCHED");
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Critical #5: dry_run 不写盘、不更新 snapshot
// ══════════════════════════════════════════════════════════════════════════

describe("Critical #5: dry_run 语义", () => {
  beforeEach(() => setup());
  afterEach(() => cleanup());

  it("dry_run=true 不修改文件", async () => {
    const content = "a\nb\n";
    write("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2]));

    const sections: PatchSection[] = [
      {
        path: "test.ts",
        tag,
        edits: [{ kind: "swap", startLine: 1, endLine: 1, body: ["A_PATCHED"] }],
      },
    ];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      dryRun: true,
    });

    assert.ok(result.ok);
    // 文件未变
    assert.equal(read("test.ts"), "a\nb\n");
  });

  it("dry_run=true 不更新 snapshot store", async () => {
    const content = "a\nb\n";
    write("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2]));

    const sections: PatchSection[] = [
      {
        path: "test.ts",
        tag,
        edits: [{ kind: "swap", startLine: 1, endLine: 1, body: ["A_PATCHED"] }],
      },
    ];

    await applyPatchV2(sections, testDir, {
      snapshots: store,
      dryRun: true,
    });

    // snapshot 仍然只有原始版本
    const versions = store.versions("test.ts");
    assert.equal(versions.length, 1);
    assert.equal(versions[0]!.tag, tag);
  });

  it("dry_run=true 返回预览结果（newContent）", async () => {
    const content = "a\nb\n";
    write("test.ts", content);
    const tag = computeTag(content);

    const store = new InMemorySnapshotStore();
    store.record("test.ts", content, new Set([1, 2]));

    const sections: PatchSection[] = [
      {
        path: "test.ts",
        tag,
        edits: [{ kind: "swap", startLine: 1, endLine: 1, body: ["A_PATCHED"] }],
      },
    ];

    const result = await applyPatchV2(sections, testDir, {
      snapshots: store,
      dryRun: true,
    });

    assert.ok(result.ok);
    if (result.ok) {
      assert.ok(result.sections[0]!.newContent.includes("A_PATCHED"));
      assert.equal(result.sections[0]!.op, "update");
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Critical #6: 原子写入 — hardlink 拒绝 + temp 清理
// ═══════════════════════════════════════════════════════════════════════════

describe("Critical #6: writeFileAtomically", () => {
  beforeEach(() => setup());
  afterEach(() => cleanup());

  it("hardlink (nlink > 1) 默认拒绝", async () => {
    const filePath = join(testDir, "original.ts");
    const linkPath = join(testDir, "linked.ts");
    writeFileSync(filePath, "content", "utf-8");
    linkSync(filePath, linkPath);

    // nlink=2, 默认应该抛出
    await assert.rejects(
      () => writeFileAtomically(filePath, "new content"),
      (err: Error) => {
        assert.ok(err.message.includes("硬链接"));
        return true;
      },
    );

    // 文件内容未变
    assert.equal(readFileSync(filePath, "utf-8"), "content");
    assert.equal(readFileSync(linkPath, "utf-8"), "content");
  });

  it("hardlink + allowHardlink=true → 非原子原地写（成功）", async () => {
    const filePath = join(testDir, "original.ts");
    const linkPath = join(testDir, "linked.ts");
    writeFileSync(filePath, "old", "utf-8");
    linkSync(filePath, linkPath);

    await writeFileAtomically(filePath, "new", { allowHardlink: true });

    // 两个链接都看到新内容
    assert.equal(readFileSync(filePath, "utf-8"), "new");
    assert.equal(readFileSync(linkPath, "utf-8"), "new");
  });

  it("正常写入成功后无 temp 文件残留", async () => {
    const filePath = join(testDir, "target.ts");
    writeFileSync(filePath, "old", "utf-8");

    await writeFileAtomically(filePath, "new content");

    assert.equal(readFileSync(filePath, "utf-8"), "new content");
    const files = readdirSync(testDir);
    const temps = files.filter((f) => f.startsWith(".tmp-"));
    assert.equal(temps.length, 0);
  });

  it("正常写入保留文件 mode", async () => {
    const filePath = join(testDir, "exec.sh");
    writeFileSync(filePath, "#!/bin/sh\n", { mode: 0o755 });

    await writeFileAtomically(filePath, "#!/bin/sh\necho hi\n");

    const stats = statSync(filePath);
    assert.equal(stats.mode & 0o777, 0o755);
  });

  it("新文件写入（目标不存在）", async () => {
    const filePath = join(testDir, "new-file.ts");

    await writeFileAtomically(filePath, "brand new");

    assert.equal(readFileSync(filePath, "utf-8"), "brand new");
  });
});

/**
 * oh-my-hashline — 测试
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parsePatch, parsePatchV2, parseLegacyPatch, detectFormat } from "./parser.ts";
import { computeTag, hashFile, hashChunk, normalizeForHash, normalizeForEdit, denormalize } from "./hash.ts";
import { InMemorySnapshotStore, threeWayMerge } from "./snapshots.ts";
import { chunkFile, formatChunkWithLineNumbers } from "./chunker.ts";

// ── Hash 工具 ─────────────────────────────────────────────────────────────

describe("hash", () => {
  it("computeTag 返回 4 位大写 hex", () => {
    const tag = computeTag("hello world\n");
    assert.match(tag, /^[0-9A-F]{4}$/);
  });

  it("相同内容相同 tag", () => {
    const a = computeTag("const x = 1;\n");
    const b = computeTag("const x = 1;\n");
    assert.equal(a, b);
  });

  it("不同内容不同 tag（大概率）", () => {
    const a = computeTag("const x = 1;\n");
    const b = computeTag("const x = 2;\n");
    assert.notEqual(a, b);
  });

  it("normalizeForHash 去行尾空白和 BOM", () => {
    const input = "\uFEFFhello  \t\nworld   \n\n\n";
    const result = normalizeForHash(input);
    assert.equal(result, "hello\nworld\n");
  });

  it("normalizeForEdit 保留语义", () => {
    const input = "\uFEFFline1\r\nline2\r\n";
    const { normalized, lineEnding, hasBom } = normalizeForEdit(input);
    assert.equal(normalized, "line1\nline2\n");
    assert.equal(lineEnding, "crlf");
    assert.equal(hasBom, true);
    // 还原
    const restored = denormalize(normalized, lineEnding, hasBom);
    assert.equal(restored, input);
  });
});

// ── 新格式解析器 ──────────────────────────────────────────────────────────

describe("parser v2", () => {
  it("解析基本 SWAP", () => {
    const input = `[src/foo.ts#A3F2]
SWAP 5.=7:
+new line 5
+new line 6
+new line 7`;
    const result = parsePatchV2(input);
    assert.equal(result.sections.length, 1);
    assert.equal(result.sections[0]!.path, "src/foo.ts");
    assert.equal(result.sections[0]!.tag, "A3F2");
    assert.equal(result.sections[0]!.edits.length, 1);
    const edit = result.sections[0]!.edits[0]!;
    assert.equal(edit.kind, "swap");
    if (edit.kind === "swap") {
      assert.equal(edit.startLine, 5);
      assert.equal(edit.endLine, 7);
      assert.deepEqual(edit.body, ["new line 5", "new line 6", "new line 7"]);
    }
  });

  it("解析 DEL", () => {
    const input = `[src/foo.ts#B1C2]
DEL 3.=5`;
    const result = parsePatchV2(input);
    assert.equal(result.sections[0]!.edits.length, 1);
    const edit = result.sections[0]!.edits[0]!;
    assert.equal(edit.kind, "delete");
    if (edit.kind === "delete") {
      assert.equal(edit.startLine, 3);
      assert.equal(edit.endLine, 5);
    }
  });

  it("解析单行 DEL", () => {
    const input = `[src/foo.ts#B1C2]
DEL 3`;
    const result = parsePatchV2(input);
    const edit = result.sections[0]!.edits[0]!;
    assert.equal(edit.kind, "delete");
    if (edit.kind === "delete") {
      assert.equal(edit.startLine, 3);
      assert.equal(edit.endLine, 3);
    }
  });

  it("解析 INS.PRE / INS.POST", () => {
    const input = `[src/foo.ts#C3D4]
INS.PRE 10:
+// before
INS.POST 10:
+// after`;
    const result = parsePatchV2(input);
    assert.equal(result.sections[0]!.edits.length, 2);
    const pre = result.sections[0]!.edits[0]!;
    const post = result.sections[0]!.edits[1]!;
    assert.equal(pre.kind, "insert-before");
    assert.equal(post.kind, "insert-after");
    if (pre.kind === "insert-before") {
      assert.equal(pre.anchorLine, 10);
      assert.deepEqual(pre.body, ["// before"]);
    }
    if (post.kind === "insert-after") {
      assert.equal(post.anchorLine, 10);
      assert.deepEqual(post.body, ["// after"]);
    }
  });

  it("解析 INS.HEAD / INS.TAIL", () => {
    const input = `[src/foo.ts#E5F6]
INS.HEAD:
+// header
INS.TAIL:
+// footer`;
    const result = parsePatchV2(input);
    assert.equal(result.sections[0]!.edits.length, 2);
    assert.equal(result.sections[0]!.edits[0]!.kind, "insert-head");
    assert.equal(result.sections[0]!.edits[1]!.kind, "insert-tail");
  });

  it("多 section", () => {
    const input = `[src/a.ts#1111]
DEL 1
[src/b.ts#2222]
DEL 2`;
    const result = parsePatchV2(input);
    assert.equal(result.sections.length, 2);
    assert.equal(result.sections[0]!.path, "src/a.ts");
    assert.equal(result.sections[1]!.path, "src/b.ts");
  });

  it("空 body 的 SWAP 等同删除", () => {
    const input = `[src/foo.ts#AAAA]
SWAP 3.=3:`;
    const result = parsePatchV2(input);
    const edit = result.sections[0]!.edits[0]!;
    assert.equal(edit.kind, "swap");
    if (edit.kind === "swap") {
      assert.deepEqual(edit.body, []);
    }
  });

  it("+ 单独出现表示空行", () => {
    const input = `[src/foo.ts#BBBB]
SWAP 1.=1:
+first
+
+third`;
    const result = parsePatchV2(input);
    const edit = result.sections[0]!.edits[0]!;
    if (edit.kind === "swap") {
      assert.deepEqual(edit.body, ["first", "", "third"]);
    }
  });

  it("bare body 自动补前缀并警告", () => {
    const input = `[src/foo.ts#CCCC]
SWAP 1.=1:
raw line without plus`;
    const result = parsePatchV2(input);
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0]!, /bare body/);
    const edit = result.sections[0]!.edits[0]!;
    if (edit.kind === "swap") {
      assert.deepEqual(edit.body, ["raw line without plus"]);
    }
  });
});

// ── 旧格式解析器 ──────────────────────────────────────────────────────────

describe("parser legacy", () => {
  it("解析基本 SEARCH/REPLACE", () => {
    const input = `<<<hashline:abcdef1234567890abcdef1234567890>>>
<<<search>>>
old code
<<<replace>>>
new code
<<<end>>>`;
    const result = parseLegacyPatch(input);
    assert.equal(result.blocks.length, 1);
    assert.equal(result.blocks[0]!.chunkHash, "abcdef1234567890abcdef1234567890");
    assert.equal(result.blocks[0]!.search, "old code");
    assert.equal(result.blocks[0]!.replace, "new code");
  });

  it("多块", () => {
    const input = `<<<hashline:aaaa1111bbbb2222cccc3333dddd4444>>>
<<<search>>>
a
<<<replace>>>
b
<<<end>>>
<<<hashline:eeee5555ffff6666777788889999aaaa>>>
<<<search>>>
c
<<<replace>>>
d
<<<end>>>`;
    const result = parseLegacyPatch(input);
    assert.equal(result.blocks.length, 2);
  });

  it("未关闭的块报警告", () => {
    const input = `<<<hashline:abcdef1234567890abcdef1234567890>>>
<<<search>>>
old code
<<<replace>>>
new code`;
    const result = parseLegacyPatch(input);
    assert.equal(result.blocks.length, 0);
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0]!, /<<<end>>>/);
  });
});

// ── 格式检测 ──────────────────────────────────────────────────────────────

describe("detectFormat", () => {
  it("检测新格式", () => {
    assert.equal(detectFormat("[src/foo.ts#A3F2]\nSWAP 1.=1:\n+x"), "v2");
  });

  it("检测旧格式", () => {
    assert.equal(detectFormat("<<<hashline:abc123>>>\n<<<search>>>"), "legacy");
  });

  it("有操作指令的也检测为新格式", () => {
    assert.equal(detectFormat("SWAP 1.=3:\n+new"), "v2");
  });
});

// ── SnapshotStore ──────────────────────────────────────────────────────────

describe("InMemorySnapshotStore", () => {
  it("record 和 resolve", () => {
    const store = new InMemorySnapshotStore();
    const tag = store.record("src/foo.ts", "const x = 1;\n");
    assert.match(tag, /^[0-9A-F]{4}$/);
    const snapshot = store.resolve("src/foo.ts", tag);
    assert.ok(snapshot);
    assert.equal(snapshot.tag, tag);
  });

  it("markSeen 更新 seenLines", () => {
    const store = new InMemorySnapshotStore();
    const tag = store.record("src/foo.ts", "a\nb\nc\n");
    store.markSeen("src/foo.ts", tag, [1, 2]);
    const snapshot = store.resolve("src/foo.ts", tag);
    assert.ok(snapshot);
    assert.ok(snapshot.seenLines.has(1));
    assert.ok(snapshot.seenLines.has(2));
    assert.ok(!snapshot.seenLines.has(3));
  });

  it("latest 返回最新快照", () => {
    const store = new InMemorySnapshotStore();
    store.record("src/foo.ts", "v1\n");
    store.record("src/foo.ts", "v2\n");
    const latest = store.latest("src/foo.ts");
    assert.ok(latest);
    assert.equal(latest.content, normalizeForHash("v2\n"));
  });
});

// ── 3-way merge ───────────────────────────────────────────────────────────

describe("threeWayMerge", () => {
  it("无冲突：补丁改了一处，外部改了另一处", () => {
    const base = "a\nb\nc";
    const patched = "a\nB\nc";   // 补丁改了第 2 行
    const current = "a\nb\nC";   // 外部改了第 3 行
    const result = threeWayMerge(base, patched, current);
    assert.ok(result.ok);
    if (result.ok) {
      assert.equal(result.merged, "a\nB\nC");
    }
  });

  it("有冲突：双方都改了同一行", () => {
    const base = "a\nb\nc";
    const patched = "a\nB\nc";
    const current = "a\nX\nc";
    const result = threeWayMerge(base, patched, current);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.conflicts, 1);
    }
  });

  it("双方改成一样则无冲突", () => {
    const base = "a\nb\nc";
    const patched = "a\nX\nc";
    const current = "a\nX\nc";
    const result = threeWayMerge(base, patched, current);
    assert.ok(result.ok);
  });
});

// ── Chunker ──────────────────────────────────────────────────────────────

describe("chunker", () => {
  it("TS 文件函数级分块", () => {
    const content = `import { foo } from "./foo";

export function hello() {
  return "world";
}

export function bye() {
  return "bye";
}
`;
    const result = chunkFile("test.ts", content);
    assert.equal(result.granularity, "function");
    assert.ok(result.chunks.length >= 2);
    assert.match(result.tag, /^[0-9A-F]{4}$/);
    // 找到 hello 和 bye
    const symbols = result.chunks.map(c => c.symbolName).filter(Boolean);
    assert.ok(symbols.includes("hello"));
    assert.ok(symbols.includes("bye"));
  });

  it("非 TS 文件走固定行数", () => {
    const content = "line1\nline2\nline3\n";
    const result = chunkFile("test.txt", content);
    assert.equal(result.granularity, "fixed-lines");
  });

  it("formatChunkWithLineNumbers 正确输出行号", () => {
    const chunk = { hash: "", content: "a\nb\nc", startLine: 5, endLine: 7, granularity: "function" as const };
    const output = formatChunkWithLineNumbers(chunk);
    assert.equal(output, "5:a\n6:b\n7:c");
  });
});

// ── 统一入口 parsePatch ────────────────────────────────────────────────────

describe("parsePatch (unified)", () => {
  it("新格式返回 format=v2", () => {
    const result = parsePatch("[src/a.ts#1234]\nDEL 1");
    assert.equal(result.format, "v2");
    assert.equal(result.sections.length, 1);
  });

  it("旧格式返回 format=legacy + legacyBlocks", () => {
    const result = parsePatch("<<<hashline:abcdef1234567890abcdef1234567890>>>\n<<<search>>>\nold\n<<<replace>>>\nnew\n<<<end>>>");
    assert.equal(result.format, "legacy");
    assert.ok(result.legacyBlocks);
    assert.equal(result.legacyBlocks!.length, 1);
  });
});

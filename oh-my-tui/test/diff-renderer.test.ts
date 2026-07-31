/**
 * diff-renderer 单测
 *
 * 覆盖：parseDiff、computeInlineDiffSpans
 */
import { describe, it, expect } from "vitest";
import { parseDiff, computeInlineDiffSpans } from "../src/tool-rendering/diff-renderer.js";

describe("parseDiff", () => {
  it("解析空字符串返回空结果", () => {
    const result = parseDiff("");
    expect(result.lines).toHaveLength(0);
    expect(result.stats).toEqual({ added: 0, removed: 0, context: 0 });
  });

  it("解析标准 unified diff", () => {
    const diff = `--- a/file.ts
+++ b/file.ts
@@ -1,3 +1,4 @@
 line1
-line2
+line2_modified
+line3_new
 line4`;
    const result = parseDiff(diff);
    expect(result.stats.added).toBe(2);
    expect(result.stats.removed).toBe(1);
    expect(result.stats.context).toBe(2);
    expect(result.lines).toHaveLength(5);
  });

  it("解析 Pi canonical 格式 (+  12|content)", () => {
    const diff = `+  1|new line
-  2|old line
   3|context line`;
    const result = parseDiff(diff);
    expect(result.stats.added).toBe(1);
    expect(result.stats.removed).toBe(1);
    expect(result.stats.context).toBe(1);
    expect(result.lines[0]!.kind).toBe("add");
    expect(result.lines[0]!.content).toBe("new line");
    expect(result.lines[0]!.newLineNumber).toBe(1);
    expect(result.lines[1]!.kind).toBe("remove");
    expect(result.lines[1]!.oldLineNumber).toBe(2);
    expect(result.lines[2]!.kind).toBe("context");
  });

  it("跳过 meta 行（diff --git, index, ---/+++）", () => {
    const diff = `diff --git a/x.ts b/x.ts
index abc123..def456 100644
--- a/x.ts
+++ b/x.ts
@@ -1,2 +1,2 @@
-old
+new`;
    const result = parseDiff(diff);
    expect(result.lines).toHaveLength(2);
    expect(result.stats).toEqual({ added: 1, removed: 1, context: 0 });
  });

  it("hunk header 重置行号游标", () => {
    const diff = `@@ -10,2 +20,2 @@
-old
+new`;
    const result = parseDiff(diff);
    expect(result.lines[0]!.oldLineNumber).toBe(10);
    expect(result.lines[1]!.newLineNumber).toBe(20);
  });
});

describe("computeInlineDiffSpans", () => {
  it("完全相同的行返回空 span", () => {
    const result = computeInlineDiffSpans("hello world", "hello world");
    expect(result.left).toHaveLength(0);
    expect(result.right).toHaveLength(0);
  });

  it("单词级别差异标记", () => {
    const result = computeInlineDiffSpans(
      "const foo = 1;",
      "const bar = 1;",
    );
    // foo → bar
    expect(result.left.length).toBeGreaterThan(0);
    expect(result.right.length).toBeGreaterThan(0);
    // 检查 span 覆盖 "foo" 和 "bar"
    const leftSpan = result.left[0]!;
    expect("const foo = 1;".slice(leftSpan.start, leftSpan.end)).toBe("foo");
    const rightSpan = result.right[0]!;
    expect("const bar = 1;".slice(rightSpan.start, rightSpan.end)).toBe("bar");
  });

  it("超长行（>500字符）返回空 span", () => {
    const long = "a".repeat(501);
    const result = computeInlineDiffSpans(long, long + "b");
    expect(result.left).toHaveLength(0);
    expect(result.right).toHaveLength(0);
  });

  it("空行 vs 有内容返回空 span（无 token）", () => {
    const result = computeInlineDiffSpans("", "hello");
    expect(result.left).toHaveLength(0);
    expect(result.right).toHaveLength(0);
  });
});

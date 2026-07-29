/**
 * truncate-helper 单测（V3 · ADR-0022）
 *
 * 覆盖：
 *   - 未超限时原样返回、无副作用
 *   - 超限时截断 head、内容尾部追加摘要 + tmp 路径
 *   - tmp 文件真实落盘且完整原文可读回
 *   - writeOverflowToTmp=false 时不落盘、摘要提示未持久化
 *   - toolName 影响 tmp 文件名前缀，非法字符被过滤
 *   - lines / bytes 两种触发原因都能识别
 */
import { readFileSync, existsSync, unlinkSync } from "node:fs";
import { describe, it, expect, afterEach } from "vitest";
import { truncateToolOutput } from "../src/tool-rendering/truncate-helper.js";

const createdPaths: string[] = [];
function trackForCleanup(path: string | undefined): void {
  if (path) createdPaths.push(path);
}
afterEach(() => {
  for (const path of createdPaths.splice(0)) {
    if (existsSync(path)) unlinkSync(path);
  }
});

describe("truncateToolOutput", () => {
  it("未超限时原样返回，不写盘", () => {
    const content = "line1\nline2\nline3";
    const result = truncateToolOutput(content, { maxLines: 10, maxBytes: 1024 });
    expect(result.truncated).toBe(false);
    expect(result.truncatedBy).toBeNull();
    expect(result.content).toBe(content);
    expect(result.overflowPath).toBeUndefined();
    expect(result.totalLines).toBe(3);
  });

  it("行数超限时截断 head 并写盘", () => {
    const original = Array.from({ length: 50 }, (_, i) => `line-${i}`).join("\n");
    const result = truncateToolOutput(original, { maxLines: 10, maxBytes: 1024 * 1024 });
    trackForCleanup(result.overflowPath);

    expect(result.truncated).toBe(true);
    expect(result.truncatedBy).toBe("lines");
    expect(result.overflowPath).toBeDefined();
    // 内容包含前 N 行 + 摘要
    expect(result.content).toMatch(/line-0/);
    expect(result.content).toMatch(/\[truncated · exceeded/);
    expect(result.content).toContain("Full output written to:");
    expect(result.content).toContain(result.overflowPath!);
  });

  it("字节数超限时触发 bytes 原因", () => {
    // 单行超过 50KB
    const bigLine = "x".repeat(60 * 1024);
    const result = truncateToolOutput(bigLine, { maxLines: 100_000 });
    trackForCleanup(result.overflowPath);

    expect(result.truncated).toBe(true);
    expect(result.truncatedBy).toBe("bytes");
  });

  it("tmp 文件真实落盘且完整原文可回读", () => {
    const original = Array.from({ length: 200 }, (_, i) => `row-${i}`).join("\n");
    const result = truncateToolOutput(original, { maxLines: 5 });
    trackForCleanup(result.overflowPath);

    expect(result.overflowPath).toBeDefined();
    expect(existsSync(result.overflowPath!)).toBe(true);
    const readBack = readFileSync(result.overflowPath!, "utf8");
    expect(readBack).toBe(original);
  });

  it("writeOverflowToTmp=false 时不落盘，摘要提示未持久化", () => {
    const original = Array.from({ length: 50 }, (_, i) => `x${i}`).join("\n");
    const result = truncateToolOutput(original, {
      maxLines: 5,
      writeOverflowToTmp: false,
    });

    expect(result.truncated).toBe(true);
    expect(result.overflowPath).toBeUndefined();
    expect(result.content).toContain("Full output not persisted");
  });

  it("toolName 影响 tmp 文件名前缀，非法字符被替换", () => {
    const original = Array.from({ length: 50 }, (_, i) => `y${i}`).join("\n");
    const result = truncateToolOutput(original, {
      maxLines: 5,
      toolName: "my/weird tool*name",
    });
    trackForCleanup(result.overflowPath);

    expect(result.overflowPath).toBeDefined();
    // 路径 basename 应以过滤后的前缀开头
    const basename = result.overflowPath!.split(/[\\/]/).pop() ?? "";
    expect(basename.startsWith("my_weird_tool_name-")).toBe(true);
    expect(basename).not.toMatch(/[/\\*]/);
  });

  it("空 toolName 走默认前缀", () => {
    const original = Array.from({ length: 50 }, (_, i) => `z${i}`).join("\n");
    const result = truncateToolOutput(original, { maxLines: 5, toolName: "" });
    trackForCleanup(result.overflowPath);

    const basename = result.overflowPath!.split(/[\\/]/).pop() ?? "";
    expect(basename.startsWith("omt-tool-output-")).toBe(true);
  });

  it("摘要里的阈值反映实际 options，不硬编码默认值", () => {
    // 用自定义 maxLines=7 触发，验证摘要说 "exceeded 7 lines" 而不是 2000
    const original = Array.from({ length: 30 }, (_, i) => `q${i}`).join("\n");
    const result = truncateToolOutput(original, { maxLines: 7 });
    trackForCleanup(result.overflowPath);

    expect(result.truncatedBy).toBe("lines");
    expect(result.content).toContain("exceeded 7 lines");
    expect(result.content).not.toContain("exceeded 2000 lines");
  });

  it("摘要里的字节阈值反映实际 options", () => {
    // 自定义 maxBytes=1024 触发，摘要应反映实际限额
    const bigLine = "x".repeat(2048);
    const result = truncateToolOutput(bigLine, { maxBytes: 1024, maxLines: 100_000 });
    trackForCleanup(result.overflowPath);

    expect(result.truncatedBy).toBe("bytes");
    // formatSize(1024) = "1.0 KB" 或类似；验证不是默认的 50KB
    expect(result.content).not.toContain("50.0KB");
    expect(result.content).toMatch(/exceeded [\d.]+\s*[KMG]?B/);
  });
});

/**
 * render-utils 单测
 *
 * 覆盖：splitLines、countNonEmptyLines、pluralize、previewLines、
 *       compactEmptyLines、shortenPath、isLikelyQuietCommand、sanitizeAnsiForThemedOutput
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  splitLines,
  countNonEmptyLines,
  pluralize,
  previewLines,
  compactEmptyLines,
  shortenPath,
  isLikelyQuietCommand,
  sanitizeAnsiForThemedOutput,
  startTiming,
} from "../src/tool-rendering/render-utils.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("startTiming", () => {
  it("执行中的 bash 不启动动画定时重绘", () => {
    vi.useFakeTimers();
    const invalidate = vi.fn();
    const ctx = {
      state: {} as Record<string, unknown>,
      executionStarted: true,
      invalidate,
    };

    startTiming(ctx);
    vi.advanceTimersByTime(1_000);

    expect(invalidate).not.toHaveBeenCalled();
  });
});

describe("splitLines", () => {
  it("空字符串返回空数组", () => {
    expect(splitLines("")).toEqual([]);
  });

  it("正常分割", () => {
    expect(splitLines("a\nb\nc")).toEqual(["a", "b", "c"]);
  });

  it("\\r\\n 归一化为 \\n", () => {
    expect(splitLines("a\r\nb\r\nc")).toEqual(["a", "b", "c"]);
  });
});

describe("countNonEmptyLines", () => {
  it("只计算非空行", () => {
    expect(countNonEmptyLines(["foo", "", "  ", "bar"])).toBe(2);
  });

  it("空数组返回 0", () => {
    expect(countNonEmptyLines([])).toBe(0);
  });
});

describe("pluralize", () => {
  it("count=1 返回单数", () => {
    expect(pluralize(1, "line")).toBe("line");
  });

  it("count>1 返回复数（默认加 s）", () => {
    expect(pluralize(3, "line")).toBe("lines");
  });

  it("count>1 使用自定义复数", () => {
    expect(pluralize(2, "child", "children")).toBe("children");
  });

  it("count=0 返回复数", () => {
    expect(pluralize(0, "file")).toBe("files");
  });
});

describe("previewLines", () => {
  it("行数不超过 maxLines 时全部返回", () => {
    const { shown, remaining } = previewLines(["a", "b"], 5);
    expect(shown).toEqual(["a", "b"]);
    expect(remaining).toBe(0);
  });

  it("行数超过 maxLines 时截取", () => {
    const { shown, remaining } = previewLines(["a", "b", "c", "d", "e"], 3);
    expect(shown).toEqual(["a", "b", "c"]);
    expect(remaining).toBe(2);
  });
});

describe("compactEmptyLines", () => {
  it("连续空行压缩为 1 行", () => {
    expect(compactEmptyLines(["a", "", "", "", "b"])).toEqual(["a", "", "b"]);
  });

  it("非连续空行保留", () => {
    expect(compactEmptyLines(["a", "", "b", "", "c"])).toEqual(["a", "", "b", "", "c"]);
  });
});

describe("shortenPath", () => {
  it("短路径不截断", () => {
    expect(shortenPath("src/foo.ts")).toBe("src/foo.ts");
  });

  it("长路径截断保留最后 N 段", () => {
    const result = shortenPath("/home/user/project/src/deep/nested/file.ts", 3);
    expect(result).toBe("…/deep/nested/file.ts");
  });
});

describe("isLikelyQuietCommand", () => {
  it("mkdir 是静默命令", () => {
    expect(isLikelyQuietCommand("mkdir -p /tmp/foo")).toBe(true);
  });

  it("cp 是静默命令", () => {
    expect(isLikelyQuietCommand("cp a.ts b.ts")).toBe(true);
  });

  it("ls 不是静默命令", () => {
    expect(isLikelyQuietCommand("ls -la")).toBe(false);
  });

  it("undefined 返回 false", () => {
    expect(isLikelyQuietCommand(undefined)).toBe(false);
  });
});

describe("sanitizeAnsiForThemedOutput", () => {
  it("移除基本背景色（40-49）", () => {
    const input = "\x1b[31;42mhello\x1b[0m";
    const result = sanitizeAnsiForThemedOutput(input);
    // 应保留 31（前景红），移除 42（背景绿）
    expect(result).toContain("31");
    expect(result).not.toContain("42");
  });

  it("保留前景色和文本样式", () => {
    const input = "\x1b[1;36mhello\x1b[0m"; // bold + cyan
    const result = sanitizeAnsiForThemedOutput(input);
    expect(result).toBe(input); // 无背景色，不应变化
  });

  it("无 ANSI 文本原样返回", () => {
    expect(sanitizeAnsiForThemedOutput("plain text")).toBe("plain text");
  });
});

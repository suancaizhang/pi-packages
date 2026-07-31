/**
 * summary-model 单测
 *
 * 覆盖：groupRecords、summarizeArgs、extractDiffStat、extractFilePath
 */
import { describe, it, expect } from "vitest";
import {
  groupRecords,
  summarizeArgs,
  extractDiffStat,
  extractFilePath,
  type ToolCallRecord,
} from "../src/components/panes/summary-model.js";

describe("summarizeArgs", () => {
  it("read 工具提取 path", () => {
    expect(summarizeArgs("read", { path: "/foo/bar.ts" })).toBe("/foo/bar.ts");
  });

  it("bash 工具截取 command 前 120 字符", () => {
    const longCmd = "a".repeat(200);
    expect(summarizeArgs("bash", { command: longCmd })).toBe(longCmd.slice(0, 120));
  });

  it("search 工具提取 query", () => {
    expect(summarizeArgs("search", { query: "vitest config" })).toBe("vitest config");
  });

  it("未知工具返回空字符串", () => {
    expect(summarizeArgs("unknown_tool", { foo: "bar" })).toBe("");
  });

  it("参数缺失返回空字符串", () => {
    expect(summarizeArgs("read", {})).toBe("");
    expect(summarizeArgs("bash", { command: 123 })).toBe("");
  });
});

describe("extractDiffStat", () => {
  it("从 details 提取 added/removed", () => {
    const result = { details: { added: 5, removed: 3 } };
    expect(extractDiffStat("edit", result)).toEqual({ added: 5, removed: 3 });
  });

  it("从 content text 中正则提取 +N/-M", () => {
    const result = {
      content: [{ type: "text", text: "Changes: + 12 / - 8 lines" }],
    };
    expect(extractDiffStat("edit", result)).toEqual({ added: 12, removed: 8 });
  });

  it("无法提取时返回 undefined", () => {
    expect(extractDiffStat("edit", {})).toBeUndefined();
    expect(extractDiffStat("edit", null)).toBeUndefined();
    expect(extractDiffStat("edit", undefined)).toBeUndefined();
  });
});

describe("extractFilePath", () => {
  it("从 args.path 提取", () => {
    expect(extractFilePath("edit", { path: "src/foo.ts" })).toBe("src/foo.ts");
  });

  it("从 result.details.path 提取", () => {
    const result = { details: { path: "src/bar.ts" } };
    expect(extractFilePath("edit", {}, result)).toBe("src/bar.ts");
  });

  it("无路径时返回 undefined", () => {
    expect(extractFilePath("edit", {}, {})).toBeUndefined();
  });
});

describe("groupRecords", () => {
  function makeRecord(
    toolName: string,
    args: Record<string, unknown> = {},
    status: "done" | "error" | "running" = "done",
    overrides: Partial<ToolCallRecord> = {},
  ): ToolCallRecord {
    return {
      toolName,
      args,
      startTime: Date.now(),
      endTime: Date.now() + 100,
      status,
      summary: summarizeArgs(toolName, args),
      ...overrides,
    };
  }

  it("连续 read-like 工具合并为一组", () => {
    const records = [
      makeRecord("read", { path: "a.ts" }),
      makeRecord("grep", { query: "foo" }),
      makeRecord("find", { pattern: "*.ts" }),
    ];
    const grouped = groupRecords(records);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]!.type).toBe("read-like");
    expect(grouped[0]!.count).toBe(3);
  });

  it("连续同文件 edit 合并 diffstat", () => {
    const records = [
      makeRecord("edit", { path: "src/foo.ts" }, "done", {
        filePath: "src/foo.ts",
        diffStat: { added: 3, removed: 1 },
      }),
      makeRecord("edit", { path: "src/foo.ts" }, "done", {
        filePath: "src/foo.ts",
        diffStat: { added: 2, removed: 0 },
      }),
    ];
    const grouped = groupRecords(records);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]!.type).toBe("edit");
    expect(grouped[0]!.count).toBe(2);
    expect(grouped[0]!.diffStat).toEqual({ added: 5, removed: 1 });
  });

  it("不同文件 edit 不合并", () => {
    const records = [
      makeRecord("edit", { path: "a.ts" }, "done", { filePath: "a.ts" }),
      makeRecord("edit", { path: "b.ts" }, "done", { filePath: "b.ts" }),
    ];
    const grouped = groupRecords(records);
    expect(grouped).toHaveLength(2);
  });

  it("非 read-like 非 edit 单独成行", () => {
    const records = [makeRecord("bash", { command: "ls" })];
    const grouped = groupRecords(records);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]!.type).toBe("single");
    expect(grouped[0]!.toolName).toBe("bash");
  });

  it("混合序列正确分组", () => {
    const records = [
      makeRecord("read", { path: "a.ts" }),
      makeRecord("read", { path: "b.ts" }),
      makeRecord("bash", { command: "npm test" }),
      makeRecord("edit", { path: "c.ts" }, "done", {
        filePath: "c.ts",
        diffStat: { added: 1, removed: 0 },
      }),
    ];
    const grouped = groupRecords(records);
    expect(grouped).toHaveLength(3);
    expect(grouped[0]!.type).toBe("read-like");
    expect(grouped[0]!.count).toBe(2);
    expect(grouped[1]!.type).toBe("single");
    expect(grouped[2]!.type).toBe("edit");
  });
});

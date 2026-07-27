/**
 * oh-my-lsp — pi 扩展入口
 *
 * 注册工具：
 *   lsp_context  — 生成前 LSP 三件套查询，返回上下文块
 *   lsp_status   — 显示 tsserver LRU 池状态
 *
 * 注册命令：
 *   /lsp:status  — 显示 tsserver 池状态
 *   /lsp:flush   — 关闭所有 tsserver 实例
 *
 * 实现 ADR-0009：LSP 只在生成前作为上下文增强，不进入应用后校验
 * 实现 ADR-0016：纯 JS workspace（无 tsconfig）不进 LRU 池
 */

import { resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { TsserverPool } from "../../src/tsserver-pool.ts";
import { findTsconfig, isTsJsFile, isDtsOnlyFile } from "../../src/tsconfig-finder.ts";
import { queryLspTriple } from "../../src/lsp-query.ts";
import { formatLspContext, buildLspPromptPrefix } from "../../src/formatter.ts";
import type { LspPosition } from "../../src/types.ts";

export default function (pi: ExtensionAPI) {
  let pool: TsserverPool | undefined;
  let currentCwd = process.cwd();

  const getPool = (): TsserverPool => {
    pool ??= new TsserverPool();
    return pool;
  };

  // ── 会话生命周期 ────────────────────────────────────────────────────────

  pi.on("session_start", (_event, ctx) => {
    currentCwd = ctx.cwd;
  });

  pi.on("session_shutdown", async () => {
    await pool?.dispose();
    pool = undefined;
  });

  // ── 工具：lsp_context ───────────────────────────────────────────────────

  pi.registerTool({
    name: "lsp_context",
    label: "LSP 上下文查询",
    description: [
      "在补丁生成前查询指定位置的 LSP 语义信息（三件套）：",
      "  1. 跳转定义（definition）",
      "  2. 查找引用（references，最多 5 个使用现场）",
      "  3. hover 签名（type signature）",
      "",
      "返回格式化的代码块，可直接附加到 LLM prompt 中。",
      "仅适用于 TypeScript/JavaScript 文件（有 tsconfig.json 的项目）。",
      "无 tsconfig 时自动降级，不报错。",
    ].join("\n"),
    parameters: {
      type: "object" as const,
      properties: {
        file_path: {
          type: "string",
          description: "目标文件路径（相对于 cwd 或绝对路径）",
        },
        line: {
          type: "number",
          description: "光标所在行号（1-indexed）",
        },
        character: {
          type: "number",
          description: "光标所在列号（1-indexed）",
        },
        generation_cycle_id: {
          type: "string",
          description: "本次补丁生成周期 ID（用于 LRU 访问聚合，ADR-0018）。同一次编辑任务使用相同 ID。",
        },
      },
      required: ["file_path", "line", "character"],
    },
    async execute(
      _toolCallId,
      params: { file_path: string; line: number; character: number; generation_cycle_id?: string },
      _signal,
      _onUpdate,
      ctx,
    ) {
      const filePath = resolve(ctx.cwd, params.file_path);
      const cycleId = params.generation_cycle_id ?? `cycle-${Date.now()}`;

      // 非 TS/JS 文件直接降级
      if (!isTsJsFile(filePath)) {
        return {
          content: [{ type: "text", text: "(非 TS/JS 文件，LSP 上下文不可用)" }],
          details: { degraded: true, reason: "非 TS/JS 文件" },
        };
      }

      // .d.ts 纯声明文件不进池（ADR-0011）
      if (isDtsOnlyFile(filePath)) {
        return {
          content: [{ type: "text", text: "(纯声明文件，LSP 上下文不可用)" }],
          details: { degraded: true, reason: ".d.ts 纯声明文件" },
        };
      }

      // 查找 tsconfig（ADR-0016：无 tsconfig 不进池）
      const tsconfigPath = findTsconfig(filePath);
      if (!tsconfigPath) {
        return {
          content: [{ type: "text", text: "(无 tsconfig.json，LSP 上下文不可用，走无 LSP 默认路径)" }],
          details: { degraded: true, reason: "无 tsconfig.json（纯 JS workspace）" },
        };
      }

      // 获取 tsserver 实例（LRU 池）
      const p = getPool();
      let proc: Awaited<ReturnType<TsserverPool["acquire"]>>;
      try {
        proc = await p.acquire(tsconfigPath, cycleId);
      } catch {
        proc = undefined;
      }

      if (!proc) {
        return {
          content: [{ type: "text", text: "(tsserver 启动失败，LSP 上下文不可用)" }],
          details: { degraded: true, reason: "tsserver 启动失败" },
        };
      }

      // LSP 位置（转为 0-indexed，ADR-0009）
      const position: LspPosition = {
        line: Math.max(0, params.line - 1),
        character: Math.max(0, params.character - 1),
      };

      // 执行三件套查询（任何失败均静默降级，ADR-0010）
      let result: Awaited<ReturnType<typeof queryLspTriple>>;
      try {
        result = await queryLspTriple(p, proc, filePath, position, cycleId);
      } catch (e) {
        return {
          content: [{ type: "text", text: "(LSP 查询失败，静默降级)" }],
          details: { degraded: true, reason: String(e) },
        };
      } finally {
        // 查询完毕释放实例（标记为 idle，等待超时回收）
        p.release(tsconfigPath);
      }

      // 格式化为 prompt 上下文块
      const lspContext = formatLspContext(result, ctx.cwd);
      const promptBlock = buildLspPromptPrefix(lspContext);

      const summaryLines = [
        `LSP 上下文查询完成`,
        `  文件: ${params.file_path}`,
        `  位置: L${params.line}:${params.character}`,
        `  定义: ${result.definitions.length} 个`,
        `  引用: ${result.references.length} 个`,
        `  签名: ${result.hover ? "有" : "无"}`,
        result.degraded ? `  ⚠ 部分降级: ${result.degradeReason}` : "",
        "",
        promptBlock || "(无 LSP 上下文)",
      ].filter(l => l !== "").join("\n");

      return {
        content: [{ type: "text", text: summaryLines }],
        details: {
          filePath,
          position,
          tsconfigPath,
          definitionCount: result.definitions.length,
          referenceCount: result.references.length,
          hasHover: !!result.hover,
          degraded: result.degraded,
          lspContext: promptBlock,
        },
      };
    },
  });

  // ── 工具：lsp_status ────────────────────────────────────────────────────

  pi.registerTool({
    name: "lsp_status",
    label: "LSP 池状态",
    description: "显示当前 tsserver LRU 实例池状态（活跃实例数、各实例 tsconfig 路径和状态）。",
    parameters: {
      type: "object" as const,
      properties: {},
      required: [],
    },
    async execute() {
      const p = getPool();
      const status = p.getStatus();

      if (status.length === 0) {
        return {
          content: [{ type: "text", text: "tsserver 池为空（无活跃实例）" }],
          details: { instances: [] },
        };
      }

      const lines = [
        `tsserver LRU 池状态（${status.length} 个活跃实例）:`,
        ...status.map((s, i) => {
          const age = Math.round((Date.now() - s.lastAccessAt) / 1000);
          return `  ${i + 1}. [${s.status}] ${s.tsconfigPath} (${age}s 前访问)`;
        }),
      ];

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: { instances: status },
      };
    },
  });

  // ── 命令 ────────────────────────────────────────────────────────────────

  pi.registerCommand("lsp:status", {
    description: "oh-my-lsp: 显示 tsserver LRU 池状态",
    handler: async (_args, ctx) => {
      const p = getPool();
      const status = p.getStatus();
      if (status.length === 0) {
        ctx.ui.notify("tsserver 池为空", "info");
        return;
      }
      const lines = status.map(s => {
        const age = Math.round((Date.now() - s.lastAccessAt) / 1000);
        return `[${s.status}] ${s.tsconfigPath} (${age}s ago)`;
      });
      ctx.ui.notify(lines.join("\n"), "info");
    },
  });

  pi.registerCommand("lsp:flush", {
    description: "oh-my-lsp: 关闭所有 tsserver 实例，释放内存",
    handler: async (_args, ctx) => {
      await pool?.dispose();
      pool = undefined;
      ctx.ui.notify("所有 tsserver 实例已关闭", "info");
    },
  });
}

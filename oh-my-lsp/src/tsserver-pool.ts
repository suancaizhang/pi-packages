/**
 * oh-my-lsp — tsserver LRU 实例池
 *
 * 实现 ADR-0011：
 *   - tsconfig 为边界，每个 tsconfig 一个 tsserver 实例
 *   - LRU 池上限（默认 3），超限淘汰最久未访问实例
 *   - 独立空闲超时回收（默认 15 分钟）
 *   - LRU 优先（池满时立即淘汰，不等空闲超时）
 *
 * 实现 ADR-0018：
 *   - 访问计数按补丁生成周期聚合
 *   - 同一周期内多次 LSP 调用只算 1 次访问
 *
 * 实现 ADR-0016：
 *   - 无 tsconfig 的纯 JS workspace 不入池
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { LruPoolConfig, TsserverInstance, TsserverStatus } from "./types.ts";

const DEFAULT_CONFIG: LruPoolConfig = {
  maxConcurrentServers: 3,
  idleTimeoutMinutes: 15,
};

/** tsserver 进程封装 */
export interface TsserverProcess {
  instance: TsserverInstance;
  process: ChildProcess;
  /** 待处理的 RPC 请求 Map<seq, {resolve, reject}> */
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>;
  /** RPC 序列号 */
  seq: number;
  /** 空闲超时 timer */
  idleTimer?: ReturnType<typeof setTimeout>;
  /** 输入缓冲区（tsserver 输出按行累积） */
  buffer: string;
}

export class TsserverPool {
  private config: LruPoolConfig;
  /** tsconfigPath → 进程封装 */
  private pool = new Map<string, TsserverProcess>();

  constructor(config?: Partial<LruPoolConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * 获取或创建 tsserver 实例
   * @param tsconfigPath tsconfig.json 绝对路径
   * @param generationCycleId 本次补丁生成周期 ID（ADR-0018）
   */
  async acquire(
    tsconfigPath: string,
    generationCycleId: string,
  ): Promise<TsserverProcess | undefined> {
    const key = resolve(tsconfigPath);

    // 命中缓存
    if (this.pool.has(key)) {
      const proc = this.pool.get(key)!;
      this.touch(proc, generationCycleId);
      return proc;
    }

    // LRU 淘汰（池满时立即淘汰，ADR-0011 LRU 优先）
    if (this.pool.size >= this.config.maxConcurrentServers) {
      this.evictLru();
    }

    // 启动新实例
    return this.startInstance(key, generationCycleId);
  }

  /**
   * 释放指定实例（标记为 idle，等待超时回收）
   */
  release(tsconfigPath: string): void {
    const key = resolve(tsconfigPath);
    const proc = this.pool.get(key);
    if (!proc) return;
    this.scheduleIdleTimeout(proc);
  }

  /**
   * 关闭所有实例
   */
  async dispose(): Promise<void> {
    for (const proc of this.pool.values()) {
      this.killProcess(proc);
    }
    this.pool.clear();
  }

  /**
   * 获取池状态（用于监控）
   */
  getStatus(): Array<{ tsconfigPath: string; status: TsserverStatus; lastAccessAt: number }> {
    return Array.from(this.pool.values()).map(p => ({
      tsconfigPath: p.instance.tsconfigPath,
      status: p.instance.status,
      lastAccessAt: p.instance.lastAccessAt,
    }));
  }

  /**
   * 向 tsserver 发送 LSP RPC 请求
   * @param proc tsserver 进程
   * @param command LSP 命令
   * @param args 参数
   */
  async sendRequest(
    proc: TsserverProcess,
    command: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const seq = ++proc.seq;
      proc.pending.set(seq, { resolve, reject });

      const request = JSON.stringify({
        seq,
        type: "request",
        command,
        arguments: args,
      }) + "\n";

      proc.process.stdin?.write(request, "utf-8", (err) => {
        if (err) {
          proc.pending.delete(seq);
          reject(new Error(`tsserver stdin write error: ${err.message}`));
        }
      });

      // 超时保护（5 秒）
      setTimeout(() => {
        if (proc.pending.has(seq)) {
          proc.pending.delete(seq);
          reject(new Error(`tsserver RPC 超时: ${command}`));
        }
      }, 5000);
    });
  }

  // ── 私有方法 ──────────────────────────────────────────────────────────────

  private startInstance(
    tsconfigPath: string,
    generationCycleId: string,
  ): TsserverProcess | undefined {
    // 检查 tsconfig 是否存在
    if (!existsSync(tsconfigPath)) return undefined;

    let child: ChildProcess;
    try {
      child = spawn(
        "npx",
        ["tsserver", "--disableAutomaticTypingAcquisition"],
        {
          stdio: ["pipe", "pipe", "pipe"],
          env: { ...process.env },
        },
      );
    } catch {
      return undefined;
    }

    const instance: TsserverInstance = {
      tsconfigPath,
      status: "starting",
      lastAccessAt: Date.now(),
      lastGenerationCycleId: generationCycleId,
    };

    const proc: TsserverProcess = {
      instance,
      process: child,
      pending: new Map(),
      seq: 0,
      buffer: "",
    };

    // 解析 tsserver 输出（JSON-RPC over stdio）
    child.stdout?.on("data", (data: Buffer) => {
      proc.buffer += data.toString("utf-8");
      this.processBuffer(proc);
    });

    child.stderr?.on("data", (_data: Buffer) => {
      // tsserver stderr 主要是诊断信息，忽略
    });

    child.on("exit", () => {
      instance.status = "error";
      // 拒绝所有待处理请求
      for (const { reject } of proc.pending.values()) {
        reject(new Error("tsserver 进程退出"));
      }
      proc.pending.clear();
      this.pool.delete(tsconfigPath);
    });

    child.on("spawn", () => {
      instance.status = "ready";
      // 发送初始化请求
      this.initTsserver(proc, tsconfigPath).catch(() => {});
    });

    this.pool.set(tsconfigPath, proc);
    this.scheduleIdleTimeout(proc);

    return proc;
  }

  /** 解析 tsserver 输出缓冲区 */
  private processBuffer(proc: TsserverProcess): void {
    const lines = proc.buffer.split("\n");
    proc.buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.trim()) continue;
      // tsserver 输出格式：Content-Length: N\r\n\r\n{json}
      // 也可能直接是 JSON
      try {
        const json = JSON.parse(line) as { seq?: number; request_seq?: number; success?: boolean; body?: unknown; type?: string };
        if (json.type === "response" && json.request_seq !== undefined) {
          const pending = proc.pending.get(json.request_seq);
          if (pending) {
            proc.pending.delete(json.request_seq);
            if (json.success) {
              pending.resolve(json.body);
            } else {
              pending.reject(new Error(`tsserver error: ${JSON.stringify(json)}`));
            }
          }
        }
      } catch {
        // 非 JSON 行跳过
      }
    }
  }

  /** 发送 tsserver 初始化请求 */
  private async initTsserver(proc: TsserverProcess, tsconfigPath: string): Promise<void> {
    try {
      await this.sendRequest(proc, "configure", {
        preferences: {
          includeInlayParameterNameHints: "none",
          includeCompletionsForModuleExports: false,
        },
      });
      // 打开 tsconfig 文件让 tsserver 感知项目
      await this.sendRequest(proc, "open", {
        file: tsconfigPath,
        fileContent: undefined,
        scriptKindName: "JSON",
      });
      proc.instance.status = "ready";
    } catch {
      proc.instance.status = "error";
    }
  }

  /** 更新 LRU 访问时间（ADR-0018：同周期只计 1 次） */
  private touch(proc: TsserverProcess, generationCycleId: string): void {
    // 同一生成周期内不重复累加访问时序（ADR-0018）
    if (proc.instance.lastGenerationCycleId === generationCycleId) return;

    proc.instance.lastAccessAt = Date.now();
    proc.instance.lastGenerationCycleId = generationCycleId;

    // 重置空闲超时
    this.scheduleIdleTimeout(proc);
  }

  /** LRU 淘汰：驱逐最久未访问的实例（ADR-0011） */
  private evictLru(): void {
    let oldest: TsserverProcess | undefined;
    let oldestTime = Infinity;

    for (const proc of this.pool.values()) {
      if (proc.instance.lastAccessAt < oldestTime) {
        oldestTime = proc.instance.lastAccessAt;
        oldest = proc;
      }
    }

    if (oldest) {
      this.pool.delete(oldest.instance.tsconfigPath);
      this.killProcess(oldest);
    }
  }

  /** 设置空闲超时（ADR-0011） */
  private scheduleIdleTimeout(proc: TsserverProcess): void {
    if (proc.idleTimer) clearTimeout(proc.idleTimer);
    proc.idleTimer = setTimeout(() => {
      const key = resolve(proc.instance.tsconfigPath);
      this.pool.delete(key);
      this.killProcess(proc);
    }, this.config.idleTimeoutMinutes * 60 * 1000);
  }

  /** 安全关闭 tsserver 进程 */
  private killProcess(proc: TsserverProcess): void {
    if (proc.idleTimer) clearTimeout(proc.idleTimer);
    try {
      proc.process.kill("SIGTERM");
    } catch {
      // 忽略
    }
    for (const { reject } of proc.pending.values()) {
      reject(new Error("tsserver 实例已关闭"));
    }
    proc.pending.clear();
    proc.instance.status = "idle";
  }
}

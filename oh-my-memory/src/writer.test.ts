/**
 * 写回管道测试（ticket 06）。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCatalog } from "./catalog.ts";
import { getDefaultConfig } from "./config.ts";
import { runWritePipeline, type WriteInteractionProvider } from "./writer.ts";
import type { DiscoveryResult, MemoryConfig } from "./types.ts";

function makeTmp() {
  const dir = mkdtempSync(join(tmpdir(), "omm-writer-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function setup(root: string) {
  for (const k of ["projects", "tasks", "patterns", "decisions", "domain", "sessions"]) {
    mkdirSync(join(root, k), { recursive: true });
  }
}

function makeDiscovery(root: string, projectName = "alpha"): DiscoveryResult {
  return {
    projectRoot: `/proj/${projectName}`,
    projectName,
    inGitRepo: false,
    knowledgeRoots: [root],
    diagnostics: [],
  };
}

function makeUI(overrides: Partial<WriteInteractionProvider> = {}): {
  ui: WriteInteractionProvider;
  notifications: Array<{ message: string; level: string }>;
  confirmAsks: string[];
} {
  const notifications: Array<{ message: string; level: string }> = [];
  const confirmAsks: string[] = [];
  const ui: WriteInteractionProvider = {
    hasUI: overrides.hasUI ?? true,
    confirm: overrides.confirm ?? (async (title, _body) => { confirmAsks.push(title); return true; }),
    notify: overrides.notify ?? ((message, level) => { notifications.push({ message, level }); }),
  };
  return { ui, notifications, confirmAsks };
}

test("create 路径：合法 JSON → 用户确认 → 原子写入", async () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    const cfg = getDefaultConfig();
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: cfg });
    const { ui, confirmAsks } = makeUI();
    const result = await runWritePipeline({
      config: cfg,
      discovery: makeDiscovery(t.dir),
      catalog: cat,
      system: "sys",
      user: "usr",
      generate: async () => JSON.stringify({
        kind: "pattern",
        target: "patterns/new-pattern.md",
        mode: "create",
        content: "# New\n\nbody\n",
        reason: "test",
      }),
      ui,
      commandLabel: "memory:remember",
    });
    assert.equal(result.status, "written");
    assert.ok(confirmAsks.length === 1);
    const p = join(t.dir, "patterns", "new-pattern.md");
    assert.ok(existsSync(p));
    assert.equal(readFileSync(p, "utf-8"), "# New\n\nbody\n");
  } finally {
    t.cleanup();
  }
});

test("update 路径：全量替换目标内容", async () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    const p = join(t.dir, "projects", "alpha.md");
    writeFileSync(p, "# Alpha old\n");
    const cfg = getDefaultConfig();
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: cfg });
    const { ui } = makeUI();
    const result = await runWritePipeline({
      config: cfg,
      discovery: makeDiscovery(t.dir),
      catalog: cat,
      system: "sys",
      user: "usr",
      generate: async () => JSON.stringify({
        kind: "project",
        target: "projects/alpha.md",
        mode: "update",
        content: "# Alpha new\n\nadded\n",
        reason: "更新",
      }),
      ui,
      commandLabel: "memory:remember",
    });
    assert.equal(result.status, "written");
    assert.equal(readFileSync(p, "utf-8"), "# Alpha new\n\nadded\n");
  } finally {
    t.cleanup();
  }
});

test("用户取消 → 不修改文件", async () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    const cfg = getDefaultConfig();
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: cfg });
    const { ui } = makeUI({ confirm: async () => false });
    const result = await runWritePipeline({
      config: cfg,
      discovery: makeDiscovery(t.dir),
      catalog: cat,
      system: "s",
      user: "u",
      generate: async () => JSON.stringify({
        kind: "pattern",
        target: "patterns/x.md",
        mode: "create",
        content: "x",
        reason: "",
      }),
      ui,
      commandLabel: "memory:remember",
    });
    assert.equal(result.status, "cancelled");
    assert.ok(!existsSync(join(t.dir, "patterns", "x.md")));
  } finally {
    t.cleanup();
  }
});

test("无 UI 模式拒绝写入", async () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    const cfg = getDefaultConfig();
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: cfg });
    const { ui } = makeUI({ hasUI: false });
    const result = await runWritePipeline({
      config: cfg,
      discovery: makeDiscovery(t.dir),
      catalog: cat,
      system: "", user: "",
      generate: async () => "{}",
      ui,
      commandLabel: "memory:remember",
    });
    assert.equal(result.status, "cancelled");
  } finally {
    t.cleanup();
  }
});

test("非 JSON 输出被拒绝", async () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    const cfg = getDefaultConfig();
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: cfg });
    const { ui } = makeUI();
    const result = await runWritePipeline({
      config: cfg,
      discovery: makeDiscovery(t.dir),
      catalog: cat,
      system: "", user: "",
      generate: async () => "not json",
      ui,
      commandLabel: "memory:remember",
    });
    assert.equal(result.status, "failed");
  } finally {
    t.cleanup();
  }
});

test("越界目标被拒绝", async () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    const cfg = getDefaultConfig();
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: cfg });
    const { ui } = makeUI();
    const result = await runWritePipeline({
      config: cfg,
      discovery: makeDiscovery(t.dir),
      catalog: cat,
      system: "", user: "",
      generate: async () => JSON.stringify({
        kind: "pattern",
        target: "/etc/hosts",
        mode: "create",
        content: "x",
        reason: "",
      }),
      ui,
      commandLabel: "memory:remember",
    });
    assert.equal(result.status, "failed");
  } finally {
    t.cleanup();
  }
});

test("update 预览后源文件改变 → 拒绝写入", async () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    const p = join(t.dir, "projects", "alpha.md");
    writeFileSync(p, "# initial\n");
    const cfg = getDefaultConfig();
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: cfg });
    const { ui } = makeUI({
      confirm: async () => {
        // 用户"确认"的同时，外部改动了文件
        writeFileSync(p, "# externally changed\n");
        return true;
      },
    });
    const result = await runWritePipeline({
      config: cfg,
      discovery: makeDiscovery(t.dir),
      catalog: cat,
      system: "", user: "",
      generate: async () => JSON.stringify({
        kind: "project",
        target: "projects/alpha.md",
        mode: "update",
        content: "# proposed\n",
        reason: "",
      }),
      ui,
      commandLabel: "memory:remember",
    });
    assert.equal(result.status, "failed");
    // 文件应保留外部改动，未被覆盖
    assert.equal(readFileSync(p, "utf-8"), "# externally changed\n");
  } finally {
    t.cleanup();
  }
});

test("code fence 包裹的 JSON 也能解析", async () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    const cfg = getDefaultConfig();
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: cfg });
    const { ui } = makeUI();
    const result = await runWritePipeline({
      config: cfg,
      discovery: makeDiscovery(t.dir),
      catalog: cat,
      system: "", user: "",
      generate: async () => "```json\n" + JSON.stringify({
        kind: "decision",
        target: "decisions/adopt.md",
        mode: "create",
        content: "# adopt\n",
        reason: "",
      }) + "\n```",
      ui,
      commandLabel: "memory:remember",
    });
    assert.equal(result.status, "written");
  } finally {
    t.cleanup();
  }
});

test("模型抛错时管道失败但不影响文件", async () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    const cfg = getDefaultConfig();
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: cfg });
    const { ui } = makeUI();
    const result = await runWritePipeline({
      config: cfg,
      discovery: makeDiscovery(t.dir),
      catalog: cat,
      system: "", user: "",
      generate: async () => { throw new Error("api down"); },
      ui,
      commandLabel: "memory:remember",
    });
    assert.equal(result.status, "failed");
    if (result.status === "failed") assert.match(result.error, /api down/);
  } finally {
    t.cleanup();
  }
});

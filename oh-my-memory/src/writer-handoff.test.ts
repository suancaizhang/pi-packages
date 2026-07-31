/**
 * handoff 写回集成测试（ticket 07）。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCatalog } from "./catalog.ts";
import { getDefaultConfig } from "./config.ts";
import { buildHandoffPath } from "./handoff-target.ts";
import { runWritePipeline, type WriteInteractionProvider } from "./writer.ts";
import type { DiscoveryResult } from "./types.ts";

function makeTmp() {
  const dir = mkdtempSync(join(tmpdir(), "omm-wh-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function setup(root: string) {
  for (const k of ["projects", "tasks", "patterns", "decisions", "domain", "sessions"]) {
    mkdirSync(join(root, k), { recursive: true });
  }
  mkdirSync(join(root, "sessions", "alpha"), { recursive: true });
}

function makeDiscovery(root: string): DiscoveryResult {
  return {
    projectRoot: "/proj/alpha",
    projectName: "alpha",
    inGitRepo: false,
    knowledgeRoots: [root],
    diagnostics: [],
  };
}

function mkUi(overrides: Partial<WriteInteractionProvider> = {}): WriteInteractionProvider {
  return {
    hasUI: overrides.hasUI ?? true,
    confirm: overrides.confirm ?? (async () => true),
    notify: overrides.notify ?? (() => {}),
  };
}

test("handoff create：写入到 sessions/<项目名>/handoff_*.md", async () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    const cfg = getDefaultConfig();
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: cfg });
    const { relPath, absPath } = buildHandoffPath({
      sessionsDir: cfg.directories.sessions,
      projectName: "alpha",
      slug: "test",
      now: new Date(2025, 0, 2, 9, 5),
      root: t.dir,
    });
    const result = await runWritePipeline({
      config: cfg,
      discovery: makeDiscovery(t.dir),
      catalog: cat,
      system: "sys",
      user: "usr",
      generate: async () => JSON.stringify({
        kind: "handoff",
        target: relPath,
        mode: "create",
        content: "# handoff\n\n目标: x\n下一步: y\n",
        reason: "交接",
      }),
      ui: mkUi(),
      commandLabel: "memory:handoff",
    });
    assert.equal(result.status, "written");
    assert.ok(existsSync(absPath));
    assert.equal(readFileSync(absPath, "utf-8"), "# handoff\n\n目标: x\n下一步: y\n");
  } finally {
    t.cleanup();
  }
});

test("handoff 拒绝错误的项目名", async () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    mkdirSync(join(t.dir, "sessions", "beta"), { recursive: true });
    const cfg = getDefaultConfig();
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: cfg });
    const result = await runWritePipeline({
      config: cfg,
      discovery: makeDiscovery(t.dir),
      catalog: cat,
      system: "", user: "",
      generate: async () => JSON.stringify({
        kind: "handoff",
        target: "sessions/beta/handoff_20250102_0905_test.md",
        mode: "create",
        content: "# x\n",
        reason: "",
      }),
      ui: mkUi(),
      commandLabel: "memory:handoff",
    });
    assert.equal(result.status, "failed");
    if (result.status === "failed") assert.match(result.error, /\u9879\u76ee\u540d\u4e0d\u4e00\u81f4/);
  } finally {
    t.cleanup();
  }
});

test("handoff 拒绝格式错误的目标", async () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    const cfg = getDefaultConfig();
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: cfg });
    const result = await runWritePipeline({
      config: cfg,
      discovery: makeDiscovery(t.dir),
      catalog: cat,
      system: "", user: "",
      generate: async () => JSON.stringify({
        kind: "handoff",
        target: "sessions/alpha/random.md", // 无 handoff_YYYYMMDD 前缀
        mode: "create",
        content: "# x\n",
        reason: "",
      }),
      ui: mkUi(),
      commandLabel: "memory:handoff",
    });
    assert.equal(result.status, "failed");
  } finally {
    t.cleanup();
  }
});

test("handoff 只允许 create", async () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    // 制造一个已有 handoff
    const existing = join(t.dir, "sessions", "alpha", "handoff_20250102_0905_e.md");
    writeFileSync(existing, "old");
    const cfg = getDefaultConfig();
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: cfg });
    const result = await runWritePipeline({
      config: cfg,
      discovery: makeDiscovery(t.dir),
      catalog: cat,
      system: "", user: "",
      generate: async () => JSON.stringify({
        kind: "handoff",
        target: "sessions/alpha/handoff_20250102_0905_e.md",
        mode: "update",
        content: "new",
        reason: "",
      }),
      ui: mkUi(),
      commandLabel: "memory:handoff",
    });
    assert.equal(result.status, "failed");
    if (result.status === "failed") assert.match(result.error, /handoff \u5fc5\u987b\u4e3a mode: create/);
  } finally {
    t.cleanup();
  }
});

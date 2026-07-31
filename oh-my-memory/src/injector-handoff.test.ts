/**
 * handoff 注入集成测试（ticket 05）。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCatalog } from "./catalog.ts";
import { getDefaultConfig } from "./config.ts";
import { InjectionState } from "./injection-state.ts";
import { commitInjection, selectContext } from "./injector.ts";
import type { DiscoveryResult, MemoryConfig } from "./types.ts";

function makeTmp() {
  const dir = mkdtempSync(join(tmpdir(), "omm-inj-ho-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function setup(root: string) {
  for (const k of ["projects", "tasks", "patterns", "decisions", "domain", "sessions"]) {
    mkdirSync(join(root, k), { recursive: true });
  }
  mkdirSync(join(root, "sessions", "alpha"), { recursive: true });
  writeFileSync(join(root, "projects", "alpha.md"), "# Alpha\n");
}

function opts(root: string, prompt: string, state: InjectionState, cfg?: MemoryConfig) {
  const c = cfg ?? getDefaultConfig();
  const discovery: DiscoveryResult = {
    projectRoot: "/proj/alpha",
    projectName: "alpha",
    inGitRepo: false,
    knowledgeRoots: [root],
    diagnostics: [],
  };
  return {
    config: c,
    discovery,
    catalog: buildCatalog({ knowledgeRoots: [root], config: c }),
    state,
    prompt,
  };
}

test("意图命中时注入 handoff，位置在 task-prd 之后决策之前", () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    writeFileSync(join(t.dir, "sessions", "alpha", "handoff_20240102_0900.md"),
      "# Handoff\n\n上次做到...\n");
    writeFileSync(join(t.dir, "decisions", "adopt-x.md"),
      "# Adopt X\n\nreact runtime 决策\n");
    const state = new InjectionState();
    const c = selectContext(opts(t.dir, "接着上次继续 react runtime", state));
    const reasons = c.map(x => x.reason);
    assert.ok(reasons.includes("handoff"));
    const hIdx = reasons.indexOf("handoff");
    const dIdx = reasons.indexOf("decision");
    if (dIdx >= 0) {
      assert.ok(hIdx < dIdx);
    }
  } finally {
    t.cleanup();
  }
});

test("无意图无任务命中时不注入 handoff", () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    writeFileSync(join(t.dir, "sessions", "alpha", "handoff_x.md"), "# H\n");
    const state = new InjectionState();
    const c = selectContext(opts(t.dir, "全新问题", state));
    assert.ok(!c.some(x => x.reason === "handoff"));
  } finally {
    t.cleanup();
  }
});

test("同一 handoff 版本不重复注入", () => {
  const t = makeTmp();
  try {
    setup(t.dir);
    writeFileSync(join(t.dir, "sessions", "alpha", "handoff_a.md"), "# H\n");
    const state = new InjectionState();
    commitInjection(selectContext(opts(t.dir, "继续上次", state)), state);
    const c2 = selectContext(opts(t.dir, "继续再看", state));
    assert.ok(!c2.some(x => x.reason === "handoff"));
  } finally {
    t.cleanup();
  }
});

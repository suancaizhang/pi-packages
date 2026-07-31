/**
 * 项目根与知识库发现测试。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { discover, findKnowledgeRoot } from "./discovery.ts";

function makeTmp(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "omm-disc-"));
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test("findKnowledgeRoot 从深层子目录向上找到 knowledge/", () => {
  const t = makeTmp();
  try {
    mkdirSync(join(t.dir, "workspace", "myproj", "src", "sub"), { recursive: true });
    mkdirSync(join(t.dir, "workspace", "knowledge"), { recursive: true });
    const found = findKnowledgeRoot(join(t.dir, "workspace", "myproj", "src", "sub"));
    // realpath 在 macOS 上可能有 /private 前缀，做后缀匹配
    assert.ok(found?.endsWith(join("workspace", "knowledge")));
  } finally {
    t.cleanup();
  }
});

test("findKnowledgeRoot 找到第一个即止", () => {
  const t = makeTmp();
  try {
    // 两层都有 knowledge/，应该返回更近的一个
    mkdirSync(join(t.dir, "outer", "inner", "src"), { recursive: true });
    mkdirSync(join(t.dir, "outer", "knowledge"), { recursive: true });
    mkdirSync(join(t.dir, "outer", "inner", "knowledge"), { recursive: true });
    const found = findKnowledgeRoot(join(t.dir, "outer", "inner", "src"));
    assert.ok(found?.endsWith(join("outer", "inner", "knowledge")));
  } finally {
    t.cleanup();
  }
});

test("findKnowledgeRoot 无知识库时返回 undefined", () => {
  const t = makeTmp();
  try {
    mkdirSync(join(t.dir, "a", "b"), { recursive: true });
    const found = findKnowledgeRoot(join(t.dir, "a", "b"));
    // 因为一路向上不可能找到 knowledge，最终返回 undefined
    assert.equal(found, undefined);
  } finally {
    t.cleanup();
  }
});

test("discover 在 Git 仓库中使用 Git 根", () => {
  const t = makeTmp();
  try {
    const repo = join(t.dir, "repo");
    mkdirSync(join(repo, "src", "sub"), { recursive: true });
    execSync("git init -q", { cwd: repo });
    const result = discover({
      cwd: join(repo, "src", "sub"),
      knowledgeRoots: [],
    });
    // realpath 差异做后缀匹配
    assert.ok(result.projectRoot.endsWith("repo"));
    assert.equal(result.projectName, basename(result.projectRoot));
    assert.equal(result.inGitRepo, true);
  } finally {
    t.cleanup();
  }
});

test("discover 非 Git 目录使用 cwd", () => {
  const t = makeTmp();
  try {
    const proj = join(t.dir, "loose");
    mkdirSync(proj, { recursive: true });
    const result = discover({
      cwd: proj,
      knowledgeRoots: [],
    });
    assert.equal(result.inGitRepo, false);
    assert.ok(result.projectRoot.endsWith("loose"));
    assert.equal(result.projectName, "loose");
  } finally {
    t.cleanup();
  }
});

test("discover 合并显式 knowledgeRoots 并去重", () => {
  const t = makeTmp();
  try {
    // 自动发现的
    mkdirSync(join(t.dir, "workspace", "proj"), { recursive: true });
    mkdirSync(join(t.dir, "workspace", "knowledge"), { recursive: true });
    // 显式配置
    const extra = join(t.dir, "extra_kb");
    mkdirSync(extra, { recursive: true });

    const result = discover({
      cwd: join(t.dir, "workspace", "proj"),
      knowledgeRoots: [extra, join(t.dir, "workspace", "knowledge") /* 与自动发现重复 */],
    });

    // 应该有两个：自动发现的和 extra
    assert.equal(result.knowledgeRoots.length, 2);
    // 自动发现的先入列
    assert.ok(result.knowledgeRoots[0]?.endsWith(join("workspace", "knowledge")));
    assert.ok(result.knowledgeRoots[1]?.endsWith("extra_kb"));
  } finally {
    t.cleanup();
  }
});

test("discover 非法 knowledgeRoots 项被丢弃且记录诊断", () => {
  const t = makeTmp();
  try {
    const proj = join(t.dir, "proj");
    mkdirSync(proj, { recursive: true });
    const result = discover({
      cwd: proj,
      knowledgeRoots: [join(t.dir, "no-such-dir")],
    });
    assert.equal(result.knowledgeRoots.length, 0);
    assert.ok(result.diagnostics.some(d => /不存在或不是目录/.test(d.message)));
  } finally {
    t.cleanup();
  }
});

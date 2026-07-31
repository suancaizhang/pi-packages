/**
 * 原子写入测试。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomicWrite } from "./atomic-write.ts";

function makeTmp() {
  const dir = mkdtempSync(join(tmpdir(), "omm-aw-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("原子写入到已存在目录", () => {
  const t = makeTmp();
  try {
    const p = join(t.dir, "x.md");
    atomicWrite(p, "hello");
    assert.equal(readFileSync(p, "utf-8"), "hello");
  } finally {
    t.cleanup();
  }
});

test("父目录不存在时自动创建", () => {
  const t = makeTmp();
  try {
    const p = join(t.dir, "a", "b", "c.md");
    atomicWrite(p, "content");
    assert.equal(readFileSync(p, "utf-8"), "content");
  } finally {
    t.cleanup();
  }
});

test("完成后不遗留临时文件", () => {
  const t = makeTmp();
  try {
    mkdirSync(join(t.dir, "d"), { recursive: true });
    atomicWrite(join(t.dir, "d", "x.md"), "hi");
    const entries = readdirSync(join(t.dir, "d"));
    assert.deepEqual(entries.sort(), ["x.md"]);
  } finally {
    t.cleanup();
  }
});

test("目标文件已存在时覆盖", () => {
  const t = makeTmp();
  try {
    const p = join(t.dir, "y.md");
    atomicWrite(p, "old");
    atomicWrite(p, "new");
    assert.equal(readFileSync(p, "utf-8"), "new");
    assert.ok(existsSync(p));
  } finally {
    t.cleanup();
  }
});

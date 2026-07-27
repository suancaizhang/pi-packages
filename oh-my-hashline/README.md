# oh-my-hashline

Pi Hashline 补丁编辑协议扩展 v2。借鉴 [omp hashline](https://github.com/can1357/oh-my-pi/tree/main/packages/hashline) 的优秀设计。

## 核心改进（v2）

- **行号锚点格式** — 模型输出 `SWAP 5.=8:` 而非重复 SEARCH 文本，大幅节省 token
- **4 位短 TAG** — `[PATH#A3F2]` 替代 32 字符 hash，更紧凑
- **多操作类型** — SWAP / DEL / INS.PRE / INS.POST / INS.HEAD / INS.TAIL
- **SnapshotStore** — session 级快照存储，支持 3-way merge recovery
- **Seen-line guard** — 只允许编辑模型看过的行，防止幻觉
- **No-op 循环检测** — 连续相同补丁自动拒绝
- **文本归一化** — BOM / 换行符统一处理
- **向后兼容** — 旧格式（chunk hash + SEARCH/REPLACE）仍然可用

## Wire Format（新格式）

```
[src/utils.ts#A3F2]
SWAP 5.=8:
+export function newName(x: number) {
+  return x * 2;
+}
+
DEL 12.=14
INS.POST 20:
+// 新增注释
+const extra = true;
INS.HEAD:
+// file header comment
INS.TAIL:
+export default {};
```

### 规则

- 每个 section 以 `[PATH#TAG]` 开头
- TAG 从 `hashline_chunk` 或 `read` 工具获取（4 位大写 hex）
- 行号指原始文件（不随 hunk 应用偏移）
- body 行以 `+` 前缀，`+` 单独出现表示空行
- DEL 无 body
- TAG 过期时停止编辑，重新 read

## Wire Format（旧格式，向后兼容）

```
<<<hashline:CHUNK_HASH>>>
<<<search>>>
// 要被替换的原始代码（精确匹配）
function oldName() {
  return 1;
}
<<<replace>>>
// 替换后的新代码
function newName() {
  return 2;
}
<<<end>>>
```

## 工具

| 工具              | 说明                                           |
|-------------------|------------------------------------------------|
| `hashline_chunk`  | 对文件进行 AST 分块，返回 TAG 和行号列表      |
| `hashline_apply`  | 应用补丁（自动检测新/旧格式）                  |
| `hashline_diff`   | 预览补丁变更（不写入磁盘）                     |

## 命令

| 命令             | 说明                        |
|------------------|-----------------------------|
| `/hl:help`       | 显示新格式 wire format 说明 |
| `/hl:legacy`     | 显示旧格式说明              |
| `/hl:chunk`      | 手动分块文件（调试）        |
| `/hl:snapshots`  | 查看快照存储状态（调试）    |

## 典型流程

```
1. hashline_chunk("src/foo.ts")
   → TAG: A3F2, chunks: L1-5 (import), L7-20 (myFunction), ...

2. LLM 输出补丁:
   [src/foo.ts#A3F2]
   SWAP 10.=12:
   +  const result = computeNew(x);
   +  return result;

3. hashline_apply(patch)
   → 验证 TAG → 检查 seen-line → 应用 → 返回新 TAG
```

## 安装

```bash
pi install ./ -l
```

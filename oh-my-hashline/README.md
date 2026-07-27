# oh-my-hashline

Pi Hashline 补丁编辑协议扩展，实现 PACE ADR-0006/0007/0008。

## 功能

- **AST 语义分块**：函数级 → 顶层声明级（容错解析）→ 固定行数，三层降级
- **两级冲突判定**：整文件 hash 短路 + 目标 chunk hash 精判
- **SEARCH/REPLACE 格式**：良构率 99%+，模糊定位兜底
- **原子应用**：全部补丁块成功才写入磁盘

## Wire Format

```
<<<hashline:CHUNK_HASH>>>
<<<search>>>
// 原始代码（必须精确匹配）
function oldName() {
  return 1;
}
<<<replace>>>
// 新代码
function newName() {
  return 2;
}
<<<end>>>
```

## 工具

| 工具              | 说明                                   |
|-------------------|----------------------------------------|
| `hashline_chunk`  | 对文件进行 AST 分块，返回 chunk hash 列表 |
| `hashline_apply`  | 应用 Hashline 补丁到文件               |
| `hashline_diff`   | 预览补丁变更（不写入磁盘）             |

## 命令

| 命令         | 说明                        |
|--------------|-----------------------------|
| `/hl:help`   | 显示 wire format 使用说明   |
| `/hl:chunk`  | 手动分块文件（调试）        |

## 典型流程

1. `hashline_chunk` 获取文件 chunk 列表和 hash
2. LLM 根据 chunk hash 生成补丁块
3. `hashline_apply` 应用补丁，自动处理冲突和模糊定位

## 安装

```bash
pi install ./ -l
```

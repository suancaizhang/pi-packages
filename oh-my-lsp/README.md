# oh-my-lsp

Pi LSP 上下文增强扩展，实现 PACE ADR-0009/0010/0011/0016/0018。

## 功能

- **tsserver LRU 池**：以 tsconfig.json 为边界，最多 3 个活跃实例，LRU 淘汰 + 空闲超时回收
- **生成前三件套**：跳转定义 + 查找引用（最多 5 个使用现场）+ hover 签名
- **上下文块注入**：代码块 + 一行位置注释，直接附加到 LLM prompt
- **静默降级**：无 tsconfig / tsserver 失败时自动降级，不影响主流程

## 架构

```
生成前查询 → findTsconfig → TsserverPool.acquire → queryLspTriple → formatLspContext
                                    ↓ 无 tsconfig
                              直接降级（ADR-0016）
```

## 工具

| 工具           | 说明                                  |
|----------------|---------------------------------------|
| `lsp_context`  | 查询指定位置的 LSP 三件套，返回上下文块 |
| `lsp_status`   | 显示 tsserver LRU 池状态              |

## 命令

| 命令           | 说明                           |
|----------------|--------------------------------|
| `/lsp:status`  | 显示 tsserver 池状态           |
| `/lsp:flush`   | 关闭所有 tsserver 实例         |

## ADR 对应

| ADR | 实现点 |
|-----|--------|
| ADR-0009 | LSP 只在生成前查询，不进入应用后校验 |
| ADR-0010 | 三件套固定，使用现场上限 N=5，上下各 3 行 |
| ADR-0011 | LRU 池上限 3，LRU 优先 + 空闲超时并存 |
| ADR-0016 | 无 tsconfig 不进池，直接降级 |
| ADR-0018 | 访问计数按生成周期聚合，同周期不重复计 |

## 安装

```bash
pi install ./ -l
```

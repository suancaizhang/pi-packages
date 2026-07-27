# oh-my-permission

Pi 权限管理器扩展，实现 PACE ADR-0012/0013/0014/0017。

## 功能

- **风险规则树**（P0-P4）：有序规则列表，第一条命中即定档
- **策略三层**：deny → workspace → default，高层压低层
- **Always Allow**：P0/P1 操作可选"以后不再问"，进程级缓存，退出失效
- **审计日志**：每次决策记录来源层和命中规则

## 风险档位

| 档位 | 语义   | 默认行为           |
|------|--------|--------------------|
| P0   | 安全   | 自动放行           |
| P1   | 低风险 | 询问（可 Always Allow） |
| P2   | 中等   | 每次询问           |
| P3   | 高风险 | 警告询问           |
| P4   | 极高   | 需要确认           |
| deny | 强制拒绝 | 直接拒绝，不可穿透 |

## 配置

创建 `<workspace>/.pi/policy.yaml` 或 `~/.pi/policy.yaml`，参见 `policy.example.yaml`。

## 命令

| 命令           | 说明                     |
|----------------|--------------------------|
| `/perm:status` | 显示当前策略状态         |
| `/perm:audit`  | 显示最近 20 条审计日志   |
| `/perm:clear`  | 清空 Always Allow 缓存   |
| `/perm:reload` | 重新加载 policy.yaml     |

## 安装

```bash
pi install ./ -l
```

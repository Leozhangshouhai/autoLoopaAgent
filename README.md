# AutoLoop Agent · 角色解耦与可视化看板

本分支是 AutoLoop 交付闭环的「角色解耦 + 看板手动切换」代码包。默认链路：

```
Qoder 实现 → Codex 审核（按实现者自动互补）→ WorkBuddy 窗口验收 → 用户终审放行
```

实现者可按任务或看板默认切换为 Qoder / Codex / 千问；审核者随实现者自动互补，禁止自审；验收固定由对话中的 WorkBuddy 窗口执行，不跑无头 CLI。

## 目录结构

| 路径 | 说明 |
|---|---|
| `bin/role-cli` | 逻辑角色（implementer / reviewer / acceptor）→ CLI 后端路由器，按实现者自动互补审核者，禁止自审 |
| `bin/wb-accept-gate` | `accept` agent 的窗口验收闸门：不调用模型，按 `card.answered` 三态流转（验收卡 → 终审卡 → DONE / 返工） |
| `config/rules.json` | AutoLoop 内核规则与 agent 定义（`review` → `role-cli reviewer`，`accept` → `wb-accept-gate`，含 `dispatch.default`） |
| `config/.role-defaults.example.json` | 看板角色默认配置示例（`reviewer: "auto"` 表示自动互补） |
| `skills/autoloop-deliver/SKILL.md` | 交付自愈 Skill 的角色合同与流程规范 |
| `console/` | 本地可视化看板（server.mjs、public/、start.sh、stop.sh），顶栏支持手动切换默认实现者 |

## 部署（本机）

1. 把 `bin/role-cli`、`bin/wb-accept-gate` 复制到 `~/.local/bin/` 并保留可执行权限。
2. 把 `config/rules.json` 同步到 `~/.agent-autoloop/rules.json`，执行 `agent-autoloop check` 校验。
3. 把 `skills/autoloop-deliver/SKILL.md` 同步到 `~/.codebuddy/skills/autoloop-deliver/SKILL.md`。
4. 把 `console/` 同步到 `<pipeline>/console/`，执行 `bash console/start.sh` 启动看板（默认 `http://127.0.0.1:8787`）。
5. 把 `config/.role-defaults.example.json` 复制为 `<pipeline>/.role-defaults.json`（权限 600）。

> `rules.json` 中的命令路径为本机实际部署路径（`/Users/Admin/.local/bin/...`）；换机器部署时按实际路径替换。

## 操作

- **看板切换**：顶栏「角色：…」按钮 → 三选一（Qoder / Codex / 千问实现），审核者自动互补，写入 `<pipeline>/.role-defaults.json`，实时生效，仅影响新任务。
- **按看板默认派单**：`agent-autoloop emit dispatch.default --subject <任务ID>`
- **单条任务指定实现者**：`agent-autoloop emit dispatch.qoder|dispatch.codex|dispatch.qwen --subject <任务ID>`
- **任务级覆盖**：在 `tasks/<任务ID>/role.json` 写 `{"implementer": "qwen", "reviewer": "codex"}`，默认拒绝自审。

## 千问后端密钥（不随代码分发）

`role-cli` 的千问后端通过环境变量或 `<pipeline>/.qwen-api-key` 读取阿里百炼按量计费 API Key，默认模型 `qwen3.8-flash`，默认端点 `https://dashscope.aliyuncs.com/compatible-mode/v1`，可用 `AUTOLOOP_QWEN_MODEL` / `AUTOLOOP_QWEN_BASE_URL` 覆盖。

**严禁把 API Key、Token、会话缓存、`.qwen-home/` 提交进仓库。** 本包已通过凭据扫描，不含任何密钥。

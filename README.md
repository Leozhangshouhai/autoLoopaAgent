# AutoLoop Agent · 多角色自动切换 + 可视化看板

一套跑在本机的交付自愈闭环：**事件派单 → 独立实现 → 互补审核 → WorkBuddy 窗口验收 → 用户终审放行**。核心特点是「逻辑角色」与「具体 CLI 模型」解耦：实现者可按任务或看板随时切换，审核者自动配对互补，绝不自己审自己。

本仓库已做脱敏：不含任何 API Key、Token、数据库、会话缓存、任务记录或本机用户名；需按本机实际环境替换 `<HOME>`、`<PIPELINE>`、`<NODE24>`、`<QWEN_NODE>` 占位符。

---

## 一、默认链路与角色分工

```
dispatch.default ──▶ 实现者（默认 Qoder）
                        │ dev.done
                        ▼
                   审核者（自动互补 → Codex）  ──FAIL──▶ dev.rework.<executor> 回原实现者
                        │ PASS
                        ▼
                   WorkBuddy 窗口验收（对话中逐条核对，不跑 CLI）
                        │ 验收通过
                        ▼
                   用户终审卡 ──放行──▶ DONE
```

| 关卡 | 默认执行方 | 可否切换 |
|---|---|---|
| 实现 | Qoder | 可：Qoder / Codex / 千问 |
| 审核 | **随实现者自动互补** | 可显式覆盖，但默认禁止自审 |
| 验收 | **对话中的 WorkBuddy 窗口** | 固定，不切 CLI |
| 终审 | 用户本人 | 固定，只有用户能放行 |

**自动互补配对**（`role-cli` 运行时解析）：

| 实现者 | 审核者 |
|---|---|
| Qoder | Codex |
| Codex | Qoder |
| 千问 | Codex |

默认禁止「实现者 = 审核者」（`role-cli` 退出码 3，看板接口返回 400）；确需放开须在任务 `role.json` 写 `"allow_self_review": true`。

---

## 二、支持的模型与范围

### 后端 CLI 与模型

| 后端 | 调用入口 | 模型由谁决定 | 备注 |
|---|---|---|---|
| `qoder` | Qoder CLI（`qoderclicn`，经 `cli-wrap`） | Qoder 账号/CLI 侧配置 | 默认实现者；Qoder 平台不直接上报 token 数，只报 credits |
| `codex` | `codex exec`（经 `cli-wrap` 注入 `--json`） | Codex 账号/CLI 侧配置 | 默认审核者；可当实现者，此时审核自动切 Qoder |
| `qwen` | 本机 QwenWorkCN 内置的 `qwen-code` CLI，走阿里百炼 DashScope OpenAI 兼容端点 | `role-cli` 通过 `-m` 指定 | **默认 `qwen3.8-flash`**（省额度）；可用 `AUTOLOOP_QWEN_MODEL` 覆盖为 `qwen3.8-max`、`qwen4-max` 等百炼在服模型 |

**千问模型注意事项**：
- `qwen3-coder-plus` 已于 **2026-10-10 下线**，不可再使用。
- 默认端点 `https://dashscope.aliyuncs.com/compatible-mode/v1`；控制台若给出工作空间专属端点，可用 `AUTOLOOP_QWEN_BASE_URL` 覆盖。
- 必须使用**按量计费的普通百炼 API Key（`sk-` 开头）**。Coding Plan / Token Plan 套餐 Key 官方禁止用于自动化脚本与非交互调用（本闭环正属此类），且不消耗新人免费额度。

### 能力范围

**支持**：
- 本机 7×24 事件驱动派单、返工、审核自动互补
- 看板无任务时手动切换默认实现者（即时生效，只影响新任务）
- 按任务单独指定实现者/审核者（`dispatch.*` 事件或 `role.json`）
- 看板只读展示轮次、卡片、任务详情与按角色 token/额度消耗
- WorkBuddy 窗口按「用户原话逐字 + gates.md」做第二道独立验收

**不支持 / 边界**：
- **窗口验收需要 WorkBuddy 会话在线**：审核 PASS 后会发「验收确认」ask 卡，由对话中的 WorkBuddy 核对并答卡；用户不在时卡片会挂起等待，不会由任何 CLI 擅自代放行。这是「验收者是对话中的 WorkBuddy」的必然代价。
- **无头 CBC / WorkBuddy CLI 不作为验收后端**：实测 `codebuddy -p` 返回 `429 Credits exhausted`，因此未接回自动验收。
- **不能唤醒桌面端千问执行任务**：QwenWorkCN 桌面端只开放内部 MCP Adaptor（把外部工具接进来给桌面 Agent 用），外部调用返回 `401 MCP_RUNTIME_UNAUTHORIZED`，没有「派 prompt 给桌面 Agent」的官方接口。千问要进自动闭环必须使用百炼 API Key。
- 当前代码面向 **macOS + 本机已安装对应 CLI**；`kernel/` 为官方内核源码，按官方安装脚本部署。

---

## 三、目录结构

| 路径 | 说明 |
|---|---|
| `kernel/` | AutoLoop 底层内核源码（host / kernel / worker / protocol / plugins / cli / tests / examples） |
| `plugins/command/agent.ts` | 自定义内核 command 插件覆盖：解析 `[autoloop-usage]` 标记，累计 token/额度到账本 |
| `bin/role-cli` | 逻辑角色 → CLI 后端路由器；实现者互补配对、自审保护、千问后端隔离 `QWEN_HOME` |
| `bin/wb-accept-gate` | `accept` agent 的窗口验收闸门：不调模型，按 `card.answered` 三态流转 |
| `config/rules.json` | 内核规则与 agent 定义（`dispatch.default`、`dispatch.qoder/codex/qwen`、`review`、`accept`） |
| `config/.role-defaults.example.json` | 看板默认角色配置示例（`reviewer: "auto"` 表示自动互补） |
| `skills/autoloop-deliver/SKILL.md` | 交付自愈 Skill 的角色合同与流程规范 |
| `console/` | 本地可视化看板（server.mjs、public/、start.sh、stop.sh），顶栏带手动角色切换 |
| `.gitignore` | 明确排除 `.qwen-api-key`、`.qwen-home/`、`.env`、`master.key`、`*.db`、日志与 pid |

---

## 四、部署与使用说明

### 1. 占位符替换

把代码中的占位符替换为你的本机实际值：

| 占位符 | 含义 | 示例 |
|---|---|---|
| `<HOME>` | 用户主目录 | `/Users/yourname` |
| `<PIPELINE>` | 流水线根目录（含 tasks / console / inbox） | `~/autoloop-pipeline` |
| `<NODE24>` | Node 24 可执行文件路径 | `/opt/homebrew/bin/node` |
| `<QWEN_NODE>` | 千问 CLI 所需 Node 22+ 路径 | `/opt/homebrew/bin/node` |

替换范围：`config/rules.json`、`bin/`、`skills/autoloop-deliver/SKILL.md`、`console/start.sh`。`console/server.mjs` 已改为运行时读 `HOME` / `AUTOLOOP_NODE` 环境变量，无需替换；`bin/role-cli` 内的 `CODEX`、`QWEN_CLI` 指向 macOS 上对应 App 的安装路径，按实际调整。

### 2. 安装

```bash
# 内核（参考 kernel/INSTALL.md）
bash kernel/install.sh

# 角色脚本与配置
cp bin/role-cli bin/wb-accept-gate ~/.local/bin/
cp config/rules.json ~/.agent-autoloop/rules.json
cp skills/autoloop-deliver/SKILL.md ~/.codebuddy/skills/autoloop-deliver/SKILL.md
cp plugins/command/agent.ts ~/.agent-autoloop/plugins/command/agent.ts

# 看板与角色默认
cp -r console <PIPELINE>/
cp config/.role-defaults.example.json <PIPELINE>/.role-defaults.json
chmod 600 <PIPELINE>/.role-defaults.json

agent-autoloop check
bash <PIPELINE>/console/start.sh     # 打开 http://127.0.0.1:8787
```

### 3. 日常操作

**看板手动切换**：顶栏点击「角色：Qoder 实现 → Codex 审 → WorkBuddy 验收」，在弹窗三选一（Qoder / Codex / 千问实现），审核者自动互补，写入 `<PIPELINE>/.role-defaults.json`，实时生效且只影响新任务。

**派单**：
```bash
# 按看板当前默认实现者
agent-autoloop emit dispatch.default --subject <任务ID>

# 单条任务临时指定实现者（不看看板默认）
agent-autoloop emit dispatch.qoder --subject <任务ID>
agent-autoloop emit dispatch.codex --subject <任务ID>
agent-autoloop emit dispatch.qwen  --subject <任务ID>
```

**任务级角色覆盖**：在 `<PIPELINE>/tasks/<任务ID>/role.json` 写：
```json
{"implementer": "qwen", "reviewer": "codex"}
```
只写要改的字段即可。优先级：`--backend` › 任务 `role.json` › 任务 `state.json.executor` › 看板默认 › 环境变量 › 内置默认。已有任务的 `executor` 优先于看板默认，返工不会被切换带偏。

**验收与终审**：审核 PASS 后，对话中的 WorkBuddy 收到「验收确认｜<任务ID>」卡片 → 按 `spec.md`「用户原话（逐字保留）」+ `gates.md` 核对并追加 `verdict.md` 的「## WorkBuddy 验收」段 → 答「验收通过」发终审卡给用户，或「有不符」按 `state.json.executor` emit `dev.rework.<executor>` 返工。用户终审答「放行」才 `DONE`。

### 4. 启用千问实现者

```bash
printf '%s' 'sk-你的按量百炼Key' > <PIPELINE>/.qwen-api-key
chmod 600 <PIPELINE>/.qwen-api-key
```
之后 `dispatch.qwen` 即可使用；模型用 `AUTOLOOP_QWEN_MODEL` 覆盖，端点用 `AUTOLOOP_QWEN_BASE_URL` 覆盖。可用 `role-cli implementer "test" --backend qwen --dry-run` 干跑验证（输出对 Key 脱敏）。

---

## 五、安全说明

- 本仓库**不含任何真实 API Key / Token / 凭据 / 数据库 / 会话记录 / 任务业务数据**。
- `.qwen-api-key`、`.qwen-home/`、`.env`、`master.key`、`hub.db*` 仅在本机生成，均已加入 `.gitignore`。
- 内核 `kernel/` 测试文件中的 `test-*` secret、`example.com` 邮箱与 `127.0.0.1:3350` 均为开源测试样例与本地默认地址，非真实数据。

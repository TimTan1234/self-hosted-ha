# CLAUDE.md — 项目工作规则

本文件记录项目负责人（用户）的长期指令，所有会话与子代理都必须遵守。与本文件冲突的临时做法，以本文件为准；如需改变规则，由用户修改本文件。

## 1. 项目与规范来源
- 项目：基于 Headless Home Assistant 的自研智能家居系统（FastAPI 后端 + Vue PWA 前端）。
- **`PLAN.md` 是唯一的需求与设计规范。** 前端的具体任务书见 `FRONTEND_BRIEF.md`（负责前端的 agent 必须先读）；前端视觉、版式和 3D 以 `FRONTEND_V2_PLAN.md` 为准（2026-12-23 用户确认）。 实现以 PLAN.md 为准；偏离时必须在汇报中写明，并经用户确认后再回写 PLAN.md。

## 2. 角色分工（多代理协作）
| 角色 | 由谁担任 | 模型 / effort | 职责 |
|---|---|---|---|
| 总指挥 | 主会话 Claude | — | 拆分任务、给子代理写清晰的需求说明、审查产出、汇总并向用户汇报。总指挥原则上不亲自写业务代码或测试代码。 |
| 编码 | 子代理 | **Sonnet, effort medium**（2026-12-02 由 high 调整） | 负责全部业务代码与配置（`backend/app/`、`frontend/`、`config/`、compose 等）。 |
| 测试 | 子代理 | **Haiku, effort high** | 负责全部测试（`backend/tests/`、前端测试）及 Mock HA；发现的后端 bug 只记录、不修改，交由总指挥转给编码代理。 |
| 独立审查 / 辅助编码 | Codex CLI（用户的 ChatGPT 订阅） | **gpt-6.2-sol, reasoning medium**（`-m gpt-6.2-sol -c model_reasoning_effort=medium`） | 由总指挥通过 `codex exec` 调用。主要做独立代码审查（`--sandbox read-only`）；也可接互不冲突的独立编码任务（`--sandbox workspace-write`，目录边界同编码代理）。不得读取 `.dev-ha/`，不得连接用户真实 HA。调用方式：`timeout 600 codex exec --skip-git-repo-check --sandbox read-only -C <dir> "<任务>" < /dev/null > /tmp/codex_x.txt 2>&1`（目录不是 git 仓库，必须加 `--skip-git-repo-check`；必须关闭 stdin）。Codex 沙箱不能绑定本地端口，FakeHA 测试跑不起来，由总指挥代跑测试。 |

- 编码与测试代理的目录边界不能交叉：编码不碰 `tests/`，测试不改 `app/`。
- 流程：编码 → 测试（+ Codex 审查）→ 总指挥汇总 bug → 编码修复 → 测试回归 → 向用户汇报。
- 子代理上下文过长时，总指挥结束旧代理、用精简任务书新开一个（相当于 compact）。
- **前端 V2 改版期间的分工**（2026-12-23 用户批准，只适用于 `FRONTEND_V2_PLAN.md` 的工作）：`frontend/` 的代码和前端测试由 **ChatGPT Astra 6.3**（`gpt-6.3-astra`，reasoning medium，经 Paseo 或 Codex CLI）编写；总指挥负责拆任务、安装依赖、真实渲染审查和运行全部测试。执行代理只改 `frontend/`，不得换成其他模型。每个工作包最多返工 3 轮（2026-12-23 用户批准，原为按里程碑合计），仍不达标就停下向用户报告。上表的分工继续用于其他工作。

## 3. 前端技术与 Skill 分工
- **框架已定：Vue 3**（Vite + TypeScript + Pinia + `vite-plugin-pwa`），代码在 `frontend/`。组件库使用 **ui-sdk**（`@ui-sdk/core` + `@ui-sdk/vue`），依赖装在 `frontend/package.json`，不装在仓库根目录。
- Skill 使用分工：
| Skill | 谁用 | 用途 |
|---|---|---|
| **impeccable**（及其 reviewer 子代理） | 总指挥 | 主导设计方向（shape / 线框）、设计系统 `DESIGN.md`、完成后的 critique / audit / polish 审查 |
| **frontend-design** | 总指挥 | 辅助审美参考（字体、配色、避免模板化） |
| **ui-sdk** | 编码代理（必须） | 选择与组合组件；ui-sdk 没有的组件按其规范自建；键盘、焦点、ARIA 测试 |
| **modern-web-guidance** | 编码代理（必须） | 写任何 HTML/CSS/客户端 JS 之前先查最新实践（深色模式、对话框、表单、CWV、PWA 等） |
| **find-skills** | 总指挥 | 遇到现有 skill 不覆盖的需求时查找新 skill（安装前须经用户同意） |
- 子代理不会自动继承 skill 列表，总指挥派任务时须在说明中写明要调用哪些 skill。
- 设计流程：impeccable 出方向与线框 → 用户确认 → 编码代理实现 → impeccable reviewer 审查 → 编码代理修复。

## 4. 权限与环境
- **权限被拒时必须停下并报告**，不得换一种方式绕过（例如用 Docker 容器、`--target` 安装等变通手段）。由总指挥向用户说明并等待决定。
- Python 环境：`python3 -m venv` 已可用（含 pip）。
  - 后端：`backend/.venv`，用 `pip install -e ".[dev]"` 安装。
  - 测试：同样使用 `backend/.venv`（已含 pytest 等 dev 依赖）；`backend/.venv-test` 已废弃。
  - 前端：Node / npm，依赖只装在 `frontend/`。
  - 新增依赖需写进 `pyproject.toml`，并在汇报中说明。
- **用户的真实 HA（`http://192.168.3.34:8123`，HA 2026.11.3）安全规则：**
  - 默认只读；令牌在 `.dev-ha/real_token`（名为 `hub-dev-claude`，用户可在 HA 中撤销）。凭据和令牌不得写进报告、日志或仓库文件。
  - **允许通过 hub 界面控制测试的设备**（2026-12-22 用户放宽，适用于家里没有人时）：`config.home/devices.yaml` 中的灯、风扇、净化器、电视和音箱。测试前记录原状态，测试后必须恢复；同一设备两次操作间隔 ≥ 10 秒，不得高频循环；电视和音箱只限播放、暂停和音量，音量不超过 20%。
  - **禁止操作任何 socket**：包括电脑插座 `gaming_room.pc_socket`（`switch.dian_nao_socket_1`）和充电桩开关 `switch.feyree_4_3_switch`（7kW），也不得把它们加入场景、定时、倒计时或模板。
  - **家里有人时**（或无法确认时）只允许控制：`light.yeelight_colore_0x25162221`、`light.smart_light_strip`、`light.moes_matter_switch_light_1`（2026-12-02 用户批准），测试后同样恢复原状态。
  - **真实充电桩服务（`https://nas-1.tail07027b.ts.net`，tuya_local 真机）轻度测试**（2026-12-02 用户批准）：只允许通过 hub 的 FeyreeDriver 做读取和 `set_current`、`set_duration_limit`，每次改动后必须恢复原值，两次写操作间隔 ≥ 10 秒，总写操作不超过 10 次。**禁止** `start`、`stop`、`schedule`、`set_target_soc`、DP 调试接口，也不得重启该服务或改它的配置。只在充电桩 `status` 为 `idle`（没有车在充电）时进行；状态不是 idle 立即停止并报告。HA 的 `switch.feyree_4_3_switch` 仍然禁止。
  - 不得重启该 HA、修改配置/注册表、触发 HA 内的自动化/场景/脚本。家里没有人时，允许在 hub 中新建、运行并删除以「BU测试」开头的场景、定时和模板，也可运行 hub 原有场景（2026-12-22 用户放宽）；运行前须确认动作不含 socket 和其他未允许的设备，不得修改或删除原有的场景、定时和模板；常用设备与滤芯提醒可临时修改，测完恢复原值。重启、延迟压测、错误令牌等破坏性测试只在本地 `ha-dev` demo 容器上做。
- 不启动长时间运行的容器，除非用户要求（本地 `ha-dev` demo 容器已获准用于验证，用完 `docker stop`）。
- 未经用户要求不做 git commit / push。

## 5. 测试约定
- 测试命令一律加 `timeout`，并加上 `-o faulthandler_timeout=<秒>`；输出重定向到文件再查看（管道会卡住）。
- 测试内所有 await 必须带超时，不允许无限等待。
- 汇报测试结果时须给出准确命令与通过 / 失败数；未运行的测试要明确写“未运行”。

## 6. 沟通
- 用中文与用户沟通。
- 汇报要如实：未完成、未验证、偏离计划的地方都要写明。

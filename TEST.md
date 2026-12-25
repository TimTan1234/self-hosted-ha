# TEST.md — 全量测试任务书（给 Codex）

> 给负责测试的 Codex。本文件是自包含的，按顺序读完再动手。
> 优先级：`CLAUDE.md`（工作规则） > 本文件 > `PLAN.md` / `FRONTEND_BRIEF.md` / `backend/README.md`（规格）。
> 版本：2026-12-02。后端基线：`347 passed, 15 skipped`。

---

## 0. 你的角色和边界
- 你是**测试**，不是编码。发现的 bug **只记录，不修改** `backend/app/`、`frontend/src/`、`config/`、`docker-compose.yml`。
- 可以新增或修改的只有测试：`backend/tests/`、`frontend/src/__tests__/`、`frontend/e2e/`。新增测试要能稳定重复通过。
- 测试结论以**实际运行结果**为准。没运行的写“未运行”，不能推测。
- 权限或沙箱拒绝时**停下并报告**，不要换办法绕过。
- 不做 git commit / push。

## 1. 安全规则（必须遵守）
| 对象 | 规则 |
|---|---|
| 用户真实 HA `http://192.168.3.34:8123` | 默认**不碰**。§7 的只读检查需要用户另外给令牌，且只读。不得重启、改配置、触发自动化/场景/脚本。 |
| `.dev-ha/` 目录 | **不得读取**（里面有令牌）。 |
| 真实充电桩 `https://nas-1.tail07027b.ts.net` | 默认**不碰**。§8 的轻度测试只在用户明确同意时运行，只允许读取、`set_current`、`set_duration_limit`，每次改完必须恢复原值；**禁止** start / stop / schedule / set_target_soc / DP 调试接口。HA 的 `switch.feyree_4_3_switch` 是充电桩继电器，**任何情况都不得控制**。 |
| `/workspace/feyree-ev-charger` | 只读参考，不得修改。 |
| 容器 | 不启动长期运行的容器。 |

## 2. 环境准备
- **沙箱**：测试要在 `127.0.0.1` 上开端口（模拟 HA、模拟充电桩、后端、Vite）。Codex 默认的 `workspace-write` 沙箱**不能绑定本地端口**，后端测试会全部报错。请用户用允许本地网络的模式启动你（例如 `--sandbox danger-full-access`，或在配置中放开 loopback）。如果端口仍然绑定失败，停下报告，不要改测试来跳过。
- 不要删除文件也能完成全部测试；临时文件放 `/tmp/codex_test/`。
- Python：只用 `backend/.venv`（已装好全部依赖）。Node：依赖只在 `frontend/`（已装好）。不要安装新依赖；确实需要时先报告。
- **同一时间只跑一个测试进程**（不要并行跑多个 pytest / Playwright）。并发运行曾引起偶发卡死。
- 所有命令加 `timeout`；pytest 加 `-o faulthandler_timeout=<秒>`；输出重定向到文件再看（管道会卡住）。
- 跑后端测试前清掉真实环境变量：`env -u HA_REAL_URL -u HA_REAL_TOKEN -u HA_REAL_ALLOW_CONTROL -u HA_HOME_CONTROL_CONFIRM`。

## 3. L1 后端自动化测试
```bash
cd /workspace/self-hosted-ha/backend
env -u HA_REAL_URL -u HA_REAL_TOKEN -u HA_REAL_ALLOW_CONTROL -u HA_HOME_CONTROL_CONFIRM \
  timeout 300 .venv/bin/python -m pytest tests/ -q -rfEs -p no:cacheprovider -o faulthandler_timeout=90 \
  > /tmp/codex_test/backend_1.txt 2>&1; tail -5 /tmp/codex_test/backend_1.txt
```
- 期望：`347 passed, 15 skipped`（15 个 skip 是真实 HA 与充电桩 e2e 的门控测试）。
- **连续跑 3 次**（顺序执行），记录每次结果和耗时。之前出现过偶发卡死（`AutomationEngine.wait_idle()` 不返回）；目前已加写库超时，3 次都要通过。若卡死，测试会在 20 s 后报 `rule runs still pending after 20s` 并附带 await 调用链——把这段原样贴进报告。
- 覆盖范围（读一下对应文件就知道在测什么）：HA 客户端与重连（`test_ha_client.py`）、API 与 WS（`test_api.py`）、参数校验、origin 追踪、自动化引擎（`test_automations*.py`）、HA 原生触发器（`test_ha_triggers.py`）、充电桩驱动（`test_feyree.py`）、设备令牌 / Tailscale / metrics / 备份（`test_phase5.py`）、dev_stack（`test_dev_stack.py`）。
- 可选：充电桩项目 mock 模式端到端（不碰真实充电桩）：
  `FEYREE_E2E=1 timeout 200 .venv/bin/python -m pytest tests/test_feyree.py -q -k e2e -o faulthandler_timeout=90`

## 4. L2 前端静态检查与单元测试
```bash
cd /workspace/self-hosted-ha/frontend
timeout 300 npm run typecheck   > /tmp/codex_test/fe_typecheck.txt 2>&1; tail -5 /tmp/codex_test/fe_typecheck.txt
timeout 300 npm run test        > /tmp/codex_test/fe_unit.txt      2>&1; tail -15 /tmp/codex_test/fe_unit.txt
timeout 300 npm run build       > /tmp/codex_test/fe_build.txt     2>&1; tail -15 /tmp/codex_test/fe_build.txt
```
- 期望：类型检查 0 错误；Vitest 全部通过；构建成功（记录产物大小和警告）。
- 检查单元测试是否覆盖了 `FRONTEND_BRIEF.md` §7 的状态机四条路径（成功 / 失败回滚 / 超时 / superseded）、WS 重连、snapshot 覆盖与 device_update 合并。缺的补上。

## 5. L3 前端端到端（Playwright）
```bash
cd /workspace/self-hosted-ha/frontend
timeout 600 npm run test:e2e > /tmp/codex_test/fe_e2e.txt 2>&1; tail -30 /tmp/codex_test/fe_e2e.txt
```
- Playwright 会自己启动 dev_stack（后端 `8001`、模拟 HA `8125`、模拟充电桩 `8127`）和 Vite（`4176`）。跑之前确认这些端口空闲；跑完确认没有残留进程。
- 现有用例：`smoke.spec.ts`、`kiosk.spec.ts`、`screenshots.spec.ts`。按 §6 的清单补用例，优先补 v3 新功能（充电桩、自动化页、配对）。

## 6. L4 功能验收清单（dev_stack + 浏览器）
手动开环境（与 Playwright 端口不冲突）：
```bash
cd /workspace/self-hosted-ha/backend && timeout 3600 .venv/bin/python tests/dev_stack.py --memory-db > /tmp/codex_test/devstack.txt 2>&1 &
cd /workspace/self-hosted-ha/frontend && timeout 3600 npm run dev > /tmp/codex_test/vite.txt 2>&1 &
# 后端 http://127.0.0.1:8000（令牌 dev-token），模拟 HA 127.0.0.1:8124，模拟充电桩 127.0.0.1:8125，前端见 vite 输出
```
调试钩子的完整用法见 `FRONTEND_BRIEF.md` §5。能写成 Playwright 用例的尽量写成用例；做不到的用 Playwright 脚本或截图验证，并在报告里注明“手动验证”。每一项记录 **通过 / 失败 / 未运行**。

**A. 连接与同步**
1. 登录：输入 `dev-token` 能进入；错误令牌提示错误；`/?token=dev-token` 自动写入后地址栏参数被去掉。
2. 两个浏览器上下文同时打开：A 开灯，B 在 1 秒内同步。
3. `/_dev/set_state` 模拟物理开关，所有页面同步。
4. `/_dev/drop`：显示“中枢离线”，卡片禁用；约 1 s 后自动恢复，不刷新页面。
5. `/_dev/accepting?enabled=0`：持续离线；`enabled=1` 恢复。
6. 停掉后端：显示离线横幅和最后的快照；重启后端后自动重连。

**B. 设备控制与乐观更新**
7. 每种类型（light / switch / climate / cover / fan / sensor / binary_sensor / media_player / camera）至少一个设备：控件只按 `actions` 渲染（不支持开合度的窗帘没有滑杆，不支持亮度的灯没有亮度条）。
8. `/_dev/fail_next_call?times=1` 后操作：UI 回滚状态并提示错误。
9. 拖动亮度滑杆：请求被节流（数一下 `/_dev/status` 或后端 activity 中的调用次数），松手后的最终值正确。
10. 空调 `heat_cool` 模式使用双滑杆（`set_target_temp_range`）；单值动作在该模式下不出现。
11. 窗帘开/关时显示 `opening`/`closing` 中间态，约 2 s 后到位。
12. 风扇：百分比、预设、摆头、方向按 `actions` 显示并生效。

**C. 场景、动态、曲线**
13. 执行场景后，相关设备状态变化，动态页出现记录。
14. 动态页中 `source` 为 `user:` / `scene:` / `rule:` 的记录显示正确；`rule:` 显示为“自动化：…”。
15. 传感器曲线能加载历史数据（`/api/devices/{alias}/history`）。

**D. 充电桩与车辆（v3）**
16. `garage.charger`、`garage.car` 在线显示。
17. 滑动确认才能启停；点按不会触发。
18. `/_dev/feyree/fail_next {"status":429}` 后操作：显示“稍后再试”，不是红色失败，不自动重试。
19. 电流档位不超过 `current_limit_a`；修改后状态更新。
20. 时长限制 `duration_limit_hours` 显示（0 = 不限时）并可修改。
21. `/_dev/feyree/vehicle` 推送 `charging` 为 `null`/未知时显示“—”，不当成“未充电”。
22. `/_dev/feyree/accepting {"on":false}`：两张卡片离线，其他设备不受影响；`{"on":true}` 恢复。
23. 目标电量滑杆 50–100 与“不限制”开关（`set_target_soc null`）。

**E. 自动化页（v3）**
24. 列表显示名称、描述、触发条件、启用开关、上次运行。
25. 启用/禁用即时生效，另一个浏览器通过 WS `automation` 消息同步。
26. “立即运行”有确认；成功和失败（HTTP 500）都有提示。
27. `load_error` 非空的规则显示为不可用并展示原因（可临时放一个坏规则到临时 `AUTOMATIONS_DIR` 验证；不要改仓库里的规则文件）。

**F. 设备配对与吊销（v3）**
28. 用 `dev-token`（管理员）能看到配对入口；用设备令牌登录看不到（`GET /api/tokens` 403）。
29. 生成令牌：只显示一次，关闭后不能再看到；二维码内容为 `<当前地址>/?token=…`。
30. 用新令牌在另一个浏览器上下文登录成功。
31. 吊销需二次确认；吊销后该上下文下一次 REST 请求被拒（401），新的 WS 握手被拒。记录：已打开的 WS 是否保持到断开（后端设计如此）。

**G. PWA、Kiosk、可访问性、性能**
32. Kiosk：屏幕常亮、进入屏保、退出屏保时不会误触发控制。
33. PWA 可安装（manifest、Service Worker 注册）；离线时外壳能打开。
34. Lighthouse（移动端模拟）：Performance ≥ 90，Accessibility ≥ 95，PWA 可安装。无法运行 Lighthouse 就写“未运行”和原因。
35. 键盘可以操作所有控件，焦点可见；对话框有正确的 ARIA。
36. 深色/浅色 × 375 / 768 / 1280 宽度截图齐全（`frontend/screenshots/`，由 `screenshots.spec.ts` 生成。其中 8 张 `*-3d-*` 用示例房间和默认车型在真实显卡上另拍，用例不会更新它们）。

**H. 安全**
37. 前端构建产物和浏览器存储中**没有 HA 令牌**（只允许出现用户自己的 hub 令牌）。在 `dist/` 中搜索 `eyJ`（JWT 前缀）应无结果。
38. 前端源码中没有硬编码 HA `entity_id`（只用 alias）：`grep -rnE "\b(light|switch|climate|cover|fan|sensor|binary_sensor|media_player|camera)\.[a-z0-9_]+" frontend/src`，命中项逐条判断。
39. 后端日志（`/tmp/codex_test/devstack.txt`）中不出现任何令牌明文。

测完关掉自己启动的进程，确认 8000 / 8124 / 8125 / 8001 / 8127 / 4176 没有残留监听。

## 7. L5 真实 HA 只读检查（可选，需要用户提供令牌）
只有文件 `~/.config/ha-test/codex_token` 存在时才运行（用户放进去的独立令牌）。**不要打印、复制或在报告中出现令牌内容**，只能像下面这样在命令里用 `$(cat …)` 读取：
```bash
cd /workspace/self-hosted-ha/backend
HA_REAL_URL=http://192.168.3.34:8123 HA_REAL_TOKEN="$(cat ~/.config/ha-test/codex_token)" \
  timeout 300 .venv/bin/python -m pytest tests/test_real_ha.py -q -rs -o faulthandler_timeout=90 \
  > /tmp/codex_test/real_ha.txt 2>&1; tail -10 /tmp/codex_test/real_ha.txt
```
不要设置 `HA_REAL_ALLOW_CONTROL`。控制类测试有双重门控：需要 `HA_REAL_ALLOW_CONTROL=1` **并且** URL 必须是 localhost，所以对 `192.168.3.34` 只会运行只读测试，控制类测试会显示为 skipped。确认报告里的 skip 原因是这一条。

## 8. L6 真实充电桩轻度测试（可选，需要用户在对话中明确同意）
```bash
cd /workspace/self-hosted-ha/backend
REAL_CHARGER_CONFIRM=light-2026-12-02 timeout 300 .venv/bin/python tests/real_charger_light.py > /tmp/codex_test/real_charger.txt 2>&1
```
- 前置条件：充电桩 `status == idle`，否则脚本不做任何写操作。
- 只改电流和时长限制，最后恢复原值；报告中写明原值和最终值是否一致。
- 不要修改这个脚本的安全限制。

## 9. 报告格式（写进 `/workspace/self-hosted-ha/TEST_REPORT.md`）
1. 环境：沙箱模式、Python / Node 版本、运行时间。
2. 每一层（L1–L6）的**准确命令**与结果（通过 / 失败 / 跳过数量、耗时）；没跑的写“未运行”和原因。
3. §6 清单逐项结果（通过 / 失败 / 未运行 / 手动验证），失败项附截图路径。
4. **发现的问题**，每条包括：严重程度（阻塞 / 重要 / 次要）、复现步骤、期望、实际、相关文件 `file:line`（前端或后端）、日志片段（最短的关键行）。不要自己修。
5. 新增或修改的测试文件清单，以及每个新测试是否稳定（至少连跑 2 次）。
6. 偶发问题（卡死、时序抖动）的出现次数和原始输出。
7. 没覆盖到的部分、需要用户决定的事项。
8. 确认：没有读取 `.dev-ha/`，没有控制禁止的设备，没有残留进程，没有 git 操作。

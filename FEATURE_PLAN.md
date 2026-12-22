# 家庭中控功能开发计划

2026-12-22 · **首版已在真机部署，用户反馈初用正常。** F1～F6 共 19 项已通过[首版隔离验收](#首版隔离总验收)。按用户选择，[P3、P4、P5](#家庭功能第二批) 已通过隔离验收，尚未部署。[真机试用](#真机试用计划)与开发分开记录，[升级计划](UPGRADE_PLAN.md)里的 5 项现场检查按实际结果分别勾选。

首版围绕四个日常问题展开。家里还有什么开着？点这个场景会影响哪个房间？今晚能不能临时改一次？没按预期执行时去哪里看？

## 现状与范围

已具备手机 PWA、房间墙板、共享常用设备、设备发现、场景编辑与自动触发、每周定时、操作来源、断电保护、配对吊销、语音对话。沿用现有页面和单机架构。以 [原始需求](PLAN.md)、[前端任务书](FRONTEND_BRIEF.md) 和 [稳定性升级记录](UPGRADE_PLAN.md) 为基线。

仓库里的 [家庭配置](config.home/devices.yaml) 有 6 个房间分组、35 个设备条目。[初始场景](config.home/scenes.yaml) 中，“睡觉”会关掉 3 个房间的 11 路灯。“全部关闭”还会关掉客厅和游戏室的风扇，卧室风扇、电脑插座保持原状。正式使用时场景可能已经在界面上改过，范围和数量都应从当前数据计算。

| 顺序 | 家人能完成的事 | 工作来源 | 建议优先级 |
| --- | --- | --- | --- |
| F1 | 找到还开着的设备，直接关掉其中一台 | 扩展首页现有灯光清单 | 首版核心 |
| F2 | 看懂场景影响，处理部分失败，避免覆盖家人的修改 | 扩展现有预览、确认和结果 | 首版核心 |
| F3 | 风扇半小时后关，明早的定时只跳过一次 | 新增临时定时 | 首版核心 |
| F4 | 区分家人的手机与共用墙板，看懂指令来源 | 补齐任务书 §13.15 的使用者设置 | 首版核心 |
| F5 | 从一个入口找到需要处理的问题 | 整合现有提醒和诊断 | 首版核心 |
| F6 | 在选定的墙板上使用唤醒词 | 补齐任务书 §13.15 的语音入口 | 首版完成接入，默认关闭 |

三批功能均已在隔离环境验收。F1、F2 覆盖查看、控制和核对结果。F3、F4 验证重启后的定时和多人修改。F5、F6 整合异常提醒和可选语音。关闭语音时前五项均可独立使用。常用操作见[家庭中控使用小抄](FAMILY_GUIDE.md)。

## F1 · 首页能查清还有什么开着

- [x] 保留常用设备顺序和房间筛选。扩展“全屋灯光”清单，默认展开“正在运行”和“状态待确认”两组。仍可切换到全部设备，按房间查看灯、风扇、净化器和开关，支持按设备名或房间名查找。
- [x] 设备名称进入详情，独立开关只操作这一台。受保护插座单独标明并沿用原确认流程。离线、缓存、指令等待中的设备不能被算作已关闭。
- [x] 同一物理设备的附属读数归到主设备下，独立可控制的通道保留。按当前房间和显示类型分组，按钮按实际能力提供。墙板继续只展示所在房间。

**通过标准**　从首页两次点击内关掉一台正在运行的普通风扇。模拟一盏灯离线时，清单显示待确认。另一部手机移动设备或改名后，无需刷新即可找到它。

**2026-12-21 · 开发与复测**　基线为性能合并后的 `2b109d2` 及已有稳定性改动。新增 `HomeDeviceList.vue` 和 `homeDevices.ts`。用家庭配置模拟 35 个设备条目，手机两次点击只给指定风扇发送一次关闭命令，取消插座断电未发令。检查了附属数据、独立通道、移动房间、改名和离线。后端在 `backend/` 运行 `timeout 180 .venv/bin/python -m pytest -q -o faulthandler_timeout=60 --tb=short tests/test_performance_regressions.py`，13 项通过。前端在 `frontend/` 运行 `timeout 120 npm run typecheck`、`timeout 115 npm test -- homeDevices devices.store` 与 `timeout 210 npm run test:e2e -- family-rooms.spec.ts feature-home.spec.ts --output <临时目录>`，类型检查通过，32 项单测、7 项浏览器测试通过，均为 0 失败。修正手机上浏览器自带边框后，`timeout 110 npm run test:e2e -- feature-home.spec.ts --output <临时目录>` 复测 1 项通过。未连接家庭硬件。

## F2 · 场景执行前看范围，执行后看结果

- [x] 在现有跨房间确认框里按房间列出“将改变、已符合、无法确认”的设备。保留单房间场景的一键操作。场景只控制已列出的目标，不按“全部关闭”等名字扩大范围。
- [x] 在场景页保留最近一次执行结果，未完成项可直接进入设备详情。超时或状态未确认时先看最新状态，禁止自动重跑整组。已成功的设备不重复发令。
- [x] 两人同时编辑场景或每周定时，后保存的一方看到版本冲突并保留草稿，可重新载入。编辑与删除复用已有的配置版本校验。手动执行场景时额外核对目标房间，若确认期间动作或房间有变，服务端拒绝旧确认并要求重新查看。

**通过标准**　用初始场景验证“睡觉”列出 3 个房间，“全部关闭”保留卧室风扇和电脑供电。模拟一盏灯离线后单独处理，其他设备收到的指令数不增加。两部手机同时修改，旧页面无法覆盖新内容。

**2026-12-21 · 开发与复测**　使用 `If-Match` 核对场景和定时的配置版本。手机执行场景同时提交所见房间，服务端按当前映射检查。旧接口调用可省略版本，未升级的客户端不具备本次新增的冲突保护。最近一次场景结果由活动记录恢复，操作目标改变后不沿用旧结果。两台模拟手机分别编辑同一场景和定时，旧页面保留草稿，选择重新载入后能继续修改。家庭样例的“睡觉”涵盖 3 个房间，单台离线时进入其详情不会重跑场景。后端运行 `timeout 260 .venv/bin/python -m pytest -q -o faulthandler_timeout=60 --tb=short tests/test_family_edits.py tests/test_scenes_crud.py tests/test_schedules.py tests/test_scene_auto.py tests/test_api.py`，201 项通过。前端 `timeout 130 npm test -- scenes.activity scene.auto actionSchema household` 对应 3 个文件共 15 项通过，`timeout 205 npm run test:e2e -- feature-scenes.spec.ts room-layout.spec.ts household.spec.ts --output <临时目录>` 9 项通过，均为 0 失败。清理两个未用导入后，`timeout 120 npm run typecheck` 复测通过。未测试家庭现场。

**联测补充 · 2026-12-21**　列表读取、排序及删除的旧 HTTP 响应不再覆盖 WebSocket 已同步的新版本。手动执行定时也核对定时版本、关联场景版本与房间，另一人修改后旧确认返回 412，设备未收到指令。后端复测覆盖场景、定时、倒计时、两人并发和性能的 8 组用例，200 项通过。前端 `npm test -- scenes.activity scene.auto upcoming` 21 项通过，`npm run test:e2e -- feature-time.spec.ts feature-scenes.spec.ts overview.spec.ts v3.spec.ts` 19 项通过，均为 0 失败。旧客户端仍可省略新增校验，使用前请刷新家中浏览器。

## F3 · 临时安排不改变每周习惯

- [x] 在普通灯和风扇详情提供 15、30、60 分钟后关闭。显示实际关闭时间、设置来源，允许延长和取消。同一设备最多一个有效倒计时，替换家人的安排前明确提示。排除受保护插座和充电桩。
- [x] 在自动化页按时间列出未来 24 小时的倒计时、每周定时开始和结束动作。设备详情沿用同一数据。依赖传感器的触发条件单独列出，不预测触发时间。
- [x] 每周定时可“跳过下一次”，执行前可撤销。未开始的区间按同一轮跳过开始和结束，跨午夜也一样。已开始的区间保留结束动作。修改定时时重新核对跳过日期。
- [x] 由中控保存截止时间和跳过记录，手机锁屏不影响执行。灯或风扇提前关闭后取消本轮倒计时，重新打开不沿用旧倒计时。中控停机错过截止时间或无法核实期间的开关变化时，只提醒核对。

**通过标准**　用模拟时钟验证锁屏、重启、提前关后再开、两人同时取消与延长、跨午夜跳过。正常到点只发一次，取消或过期后不补发，下一轮每周定时照常运行。

**2026-12-21 · 开发与复测**　倒计时存入 SQLite，校验同一 HA 实体和开启时间。到点先保存发送状态，再下发一次。重启时已过期、发送中断、缺少连续开机依据或关闭未确认均待核对。在线调度允许 5 秒事件循环延迟。用户主动关掉设备会取消计时。请求带原倒计时 ID，修改前核对全家共用的安排。每周跳过按日期保存到定时检查点，暂停后恢复也保留，改时间或动作前需撤销跳过或等该时段结束。按中控时区展示。后端 `timeout 180 .venv/bin/python -m pytest -o faulthandler_timeout=60 -q --tb=short tests/test_temporary_controls.py tests/test_schedules.py tests/test_performance_regressions.py` 84 项通过。前端修正通用设备类型判断后，`timeout 125 npm run typecheck` 通过，`timeout 120 npm test -- upcoming rename.scenes.schedules household` 12 项通过，`timeout 175 npm run test:e2e -- feature-time.spec.ts household.spec.ts --output <临时目录>` 5 项通过，均为 0 失败。以模拟时钟和无客户端运行验证手机离线，未测真实手机系统休眠和家庭网络。

**联测补充 · 2026-12-21**　用模拟时钟复现主机休眠超过调度宽限期后，“跳过”标记仍保留。现在监听 APScheduler 漏执行事件，按阶段核对原定时间。即使跨日结束事件先到，已跳过的开始和结束也不会产生提醒。下一轮确实错过的动作进入待核对列表。复测 `timeout 230 .venv/bin/python -m pytest -q -o faulthandler_timeout=60 --tb=short tests/test_schedule_sleep.py tests/test_temporary_controls.py tests/test_schedules.py`，72 项通过，0 失败。

## F4 · 家人手机和共用墙板分得清

- [x] 管理员配对时可选填使用者，之后可修改或清空。墙板默认“家庭共用”。复用 [后端使用者绑定接口](backend/README.md#person-bound-tokens)，用 `GET /api/me` 判断管理入口，普通手机无需先尝试读取令牌列表。
- [x] 统一动态页和设备详情的来源描述。手动操作显示终端名，AI 操作按已有记录显示使用者或终端名，自动化显示规则或场景名。没有可靠来源时不猜测是谁按了实体开关。
- [x] 保留每台终端独立配对和吊销。使用者称呼只用于展示和助手称呼，不能改变权限。修改称呼不改写旧记录。

**通过标准**　模拟两部手机和一台共享墙板，验证新增、修改、清空使用者及同名终端单独吊销。普通手机无法进入管理功能，另外两台终端保持在线。

**2026-12-21 · 开发与复测**　使用 `/api/me` 确认本机身份。管理员能在配对时选填称呼，之后可改为家庭共用。令牌列表和吊销确认显示编号。同名两台手机加一台共用墙板联测，吊销目标手机后，另外两台保持访问，普通用户打开设置未请求管理员端点。统一按历史记录显示手动、AI、自动化和倒计时来源，避免从当前绑定推断过去的操作者。后端 `timeout 240 .venv/bin/python -m pytest -q -o faulthandler_timeout=60 --tb=short tests/test_person_tokens.py tests/test_api.py` 86 项通过。手机截图发现提示信息与底下文字重叠，调整为不透明背景后，前端 `timeout 145 npm test -- automations.tokens scenes.activity discovery` 23 项通过，`timeout 140 npm run typecheck` 通过，`timeout 195 npm run test:e2e -- feature-family.spec.ts household.spec.ts v3.spec.ts --grep "binds or clears|Admin issues|family phone" --output <临时目录>` 3 项通过，均为 0 失败。未给家人真实手机配对。

## F5 · 家庭提醒与一键检查

- [x] 首页仅在有待处理问题时显示一条摘要。展开后合并持续离线、可能漏执行的定时、未完成的场景和倒计时，点一项直接到设备或任务。
- [x] 同一问题只显示一次。HA 断开时合并为一条连接提示，恢复同步后再判断个别设备。已恢复的故障自动退出待处理列表，保留历史。漏执行项继续由家人核对。
- [x] 设置页提供只读检查，依次说明本机连接、中控、HA、设备同步和受保护插座冲突。管理员可查看具体原因。备份脚本单独记录最近一次校验结果和上次成功时间，失败时同时显示两者，未配置或读不到时显示“未知”。

**通过标准**　模拟整屋失联、单台离线、定时漏执行和备份校验失败。整屋失联只出现一条连接提示，检查过程不下发设备命令。普通用户看不到密钥、内部路径或管理信息。首版提醒仅在应用内展示。

**2026-12-21 · 开发与复测**　首页将同一设备的离线、场景和倒计时问题归在一行。持续离线观察 5 秒，整屋断连期间只保留原连接提示。按本次执行 ID 保存场景核对状态，可确认达到目标时自动移除提醒，保留原执行历史。定时漏执行和倒计时不确定项由家人核对。新增只读 `/api/diagnostics` 和 [备份状态说明](DEPLOY.md)，普通手机只收到同步情况与断电保护冲突标记。后端 `timeout 240 .venv/bin/python -m pytest -q -o faulthandler_timeout=60 --tb=short tests/test_family_checks.py tests/test_features.py tests/test_phase5.py tests/test_household_protection.py` 51 项通过。修正恢复测试的初始灯态后，`timeout 260 .venv/bin/python -m pytest -q -o faulthandler_timeout=60 --tb=short tests/test_family_edits.py tests/test_scenes_crud.py tests/test_scene_auto.py tests/test_temporary_controls.py tests/test_performance_regressions.py` 138 项通过。前端补回旧式回执说明并核对新版待确认数后，`timeout 125 npm test -- household automations.tokens homeDevices scenes.activity` 22 项通过，`timeout 155 npm run typecheck` 通过，`timeout 235 npm run test:e2e -- feature-review.spec.ts household.spec.ts overview.spec.ts feature-scenes.spec.ts --output <临时目录>` 13 项通过，复测均为 0 失败。未读取生产备份。

## F6 · 墙板语音唤醒可按需开启

- [x] 保留现有点按对话和外接唤醒事件。后端状态接口告知是否已配置唤醒服务，前端按本机设置接入 `/ws/assistant/wake`。未开启时不申请麦克风权限。
- [x] 开启前说明持续收音和数据流向。唤醒检测在局域网完成，进入实时对话后才将语音交给 Gemini。显示正在聆听、暂停或服务不可用。切到后台暂停采集，关闭开关或退出登录立即释放麦克风。
- [x] 唤醒后只开启一次对话，结束后恢复等待。服务掉线、拒绝授权、AI 配额耗尽时仍能手动控制设备。保留原有操作确认和断电保护。

**通过标准**　使用模拟麦克风和唤醒服务验证重复唤醒、前后台切换、网络重连、吊销配对和释放麦克风。真实墙板的收音距离、误唤醒和浏览器权限单列为现场验收，启用前再核实。

**2026-12-21 · 开发与复测**　前端在收到唤醒服务就绪、已登录且本机明确开启后才采集。用浏览器 Web Audio 生成 16 kHz 单声道 PCM，每帧 40 ms，验证双唤醒、前后台、拒绝授权、检测服务重连、配对吊销、夜间屏保和语音额度用尽。一次对话前后共用同一麦克风，保留点按与外接唤醒。具体操作见[墙板说明](DEPLOY.md#6-验证)。后端 `timeout 420 .venv/bin/python -m pytest -q -o faulthandler_timeout=60 --tb=short tests/test_wakeword.py tests/test_assistant.py tests/test_assistant_live.py tests/test_assistant_resilience.py tests/test_person_tokens.py` 278 项通过。前端 `timeout 140 npm run typecheck` 通过，`timeout 120 npm test -- assistant kiosk ws.client` 和 `timeout 120 npm test -- wakeWord` 分别 39 和 7 项通过。调整 1280×800 墙板按钮可见性后，`timeout 200 npm run test:e2e -- feature-wake.spec.ts --output <临时目录>` 复测 4 项通过，均为 0 失败。使用模拟音频和服务，真实墙板的权限、误唤醒、收音距离和耗电未测。

**联测补充 · 2026-12-21**　让浏览器生成合成音频，连接实际中控代码、FakeWyoming 和本地实时语音替身。检测前语音替身的握手和收音计数保持不变，对话中检测端连接数降为零，结束后重新接收音频，关闭开关后连接归零。另复现销毁前端状态时已停止监听变更，导致语音连接未释放，现已显式停止音频和连接。复测 `npm run test:e2e -- assistant.spec.ts --grep "Gemini Live voice"` 1 项、`npm test -- wakeWord assistant.live` 14 项通过，0 失败。

## 首版功能完成条件

1. 每完成一个阶段就更新本文件。勾选已通过的条目，在下表记录日期、改动、测试命令、通过与失败数量、未测项。失败或仅完成界面的条目保持未勾选。
2. 隔离环境使用家庭配置副本、临时数据库、模拟 HA、两部模拟手机和一台模拟墙板。覆盖一遍睡前关灯、风扇倒计时、跳过明早定时、单台设备离线、家人同时操作。关闭 AI 和外网后重复核心操作。
3. 后端回归、前端单元测试、类型检查、生产构建、浏览器交互、断线及三端同步检查通过。新数据随备份恢复，旧配置可继续使用。发现误操作、重复发令、错误成功提示或静默覆盖时，先修复再结束该阶段。
4. F1～F6 功能验收通过后冻结首版范围，再处理 [升级计划](UPGRADE_PLAN.md) 中剩余的 5 项现场验收。现场结果另记，功能开发阶段不连接真实家庭设备、不发布。

| 阶段 | 状态 | 实施与验证记录 |
| --- | --- | --- |
| F1 | 隔离验收通过 | 2026-12-21 · 首页清单、按房间查找、独立控制与保护，32 项单测和 7 项浏览器检查通过。 |
| F2 | 隔离验收通过 | 2026-12-21 · 版本冲突、场景范围和最近执行结果。后端 201 项、前端 15 项、浏览器 9 项通过。 |
| F3 | 隔离验收通过 | 2026-12-21 · 跨日跳过、倒计时与未来 24 小时。后端 84 项、前端 12 项、浏览器 5 项通过。 |
| F4 | 隔离验收通过 | 2026-12-21 · 使用者绑定、来源和独立吊销。后端 86 项、前端 23 项、浏览器 3 项通过。 |
| F5 | 隔离验收通过 | 2026-12-21 · 合并待处理提醒、只读检查和校验结果。后端两组 51 和 138 项、前端 22 项、浏览器 13 项通过。 |
| F6 | 隔离验收通过 | 2026-12-21 · 唤醒默认关闭，麦克风复用、暂停、重连与吊销。后端 278 项、前端 39 和 7 项、浏览器 4 项通过。 |

## 首版隔离总验收

2026-12-21 在性能合并后的 `2b109d2` 工作区复测。阶段内的复测与全量套件有重叠，以下按最终运行分别统计。前端浏览器测试使用与工作区源码一致的临时副本，截图留在临时目录。

| 项目 | 本轮命令 | 验收结果 |
| --- | --- | --- |
| 后端回归 | 在 `backend/` 运行 `timeout 840 .venv/bin/python -m pytest -o faulthandler_timeout=60 -q --tb=short -rs` | 1,252 项通过，0 项失败。按环境条件跳过的 15 项在下两行分别补跑。包含原性能回归 13 项。 |
| HA 演示集成 | 在仓库根目录运行 `timeout 560 python3 scripts/test_ha_demo.py --test-image hub-features-qcayfbuj:integration` | 14 项通过，0 项失败。使用 HA 2025.1.4 演示镜像、临时用户与独立回环网络。镜像构建见[后端说明](backend/README.md#test-against-an-isolated-home-assistant-demo)。 |
| 充电桩协议 | 在有充电桩依赖和模拟配置的断网容器内运行 `FEYREE_E2E=1 python -m pytest -q -o faulthandler_timeout=60 --tb=short tests/test_feyree.py -k test_e2e_real_charger_in_mock_mode_start_and_stop` | 1 项通过，0 项失败。补齐模拟容器缺失的只读配置后复测。仅使用 MOCK_MODE，未向真实充电桩发令。 |
| 前端单测和构建 | 在 `frontend/` 运行 `timeout 285 npm test && timeout 220 npm run build` | 29 个文件共 181 项通过，0 项失败。类型检查、生产构建和 Service Worker 生成成功，预缓存清单 98 项。 |
| 浏览器交互 | 在前端副本运行 `timeout 720 npm run test:e2e` | 首轮 63 项通过、1 项失败，旧测试选择器同时匹配两个定时区域。改为按区域名称查找后 64 项通过。补入关联场景变更时拒绝旧确认的测试后，最终 65 项通过，0 项失败。 |
| 发布前界面检查 | 在前端副本运行 `timeout 380 npm run test:release` | 2 项通过，0 项失败。13 个页面 × 深浅主题 × 1280 和 1920 两种宽度，共 52 种组合。自动检查未报告违规，实际读屏体验未运行。 |
| 持续运行与三端同步 | 在同一生产构建上运行 `timeout 450 node node_modules/@playwright/test/cli.js test -c playwright.soak.config.ts` | 3 项通过，0 项失败。24 次模拟时钟跳转、136 秒心跳和 162 轮桌面导航。桌面和墙板各收到 5 次心跳回复。三端完成 5 轮并发和断网恢复，指令数分别为 10、5、0，最终状态一致。 |
| 容器与代理恢复 | 在仓库根目录运行 `timeout 150 python3 scripts/test_proxy_recovery.py --backend-image hub-features-qcayfbuj:backend --web-image hub-features-qcayfbuj:web` | 前后端镜像、PWA 入口和设置页直达通过。更换后端 IP 期间出现一次请求超时，代理约 3.9 秒后自行恢复，重连取得 11 台演示设备的快照。模拟 HA 重启前后合计只收到 1 次操作。恢复时间仅代表本机这次演练。 |

**三端联动与备份恢复**　后端全量回归包含[模拟家庭的一晚](backend/tests/test_family_roundtrip.py)。单独运行 `timeout 160 .venv/bin/python -m pytest -q -o faulthandler_timeout=60 --tb=short tests/test_family_roundtrip.py`，2 项通过，0 项失败。分别使用仅指向本机的 AI 配置和完全关闭 AI 的配置。两部模拟手机和一台共用墙板各自配对，使用家庭配置的 6 个房间分组和 35 个设备条目，实体标识全部替换为测试值。

- 两部手机同时给同一台风扇设 30 分钟倒计时，一项成功，另一项收到 409。三端看到同一个截止时间和次日 07:00 的跳过安排。
- 「睡觉」涉及 3 个房间的 11 路灯。1 路离线，模拟 HA 收到其余 10 路各一次关灯指令。卧室风扇和电脑插座未收到指令。
- 使用 `scripts/backup.py` 创建归档，解压到另一目录后启动。使用者、共用墙板、未完成记录、倒计时和跳过日期均保留。恢复时无重复动作，22:00 只关一次风扇，次日跳过的任务未执行。

**2026-12-21 隔离验收范围**　当日测试未接入真实家庭设备。四个临时镜像标签已清理，复测时使用新构建的镜像名。语音唤醒默认关闭，需要时再现场复核麦克风权限、误唤醒、距离和耗电。

## 真机试用计划

按 [PLAN.md 第 9 节](PLAN.md#9-分阶段实施计划-roadmap) 的安排，建议试用一周，覆盖工作日和周末。保留现有架构。先在手机和墙板上刷新一次页面，旧页面可能省略多人编辑时的版本校验。之后照常使用，遇到问题再记录。

| 时间 | 要做的事 | 怎么判断通过 |
| --- | --- | --- |
| 第 1 天 | 按[部署指南](DEPLOY.md#9-备份与恢复)核对运行版本、挂载和数据数量，给当前前后端镜像留标签。确认每日归档、14 天保留策略、NAS 外副本，以及密钥和外部 HA 的单独备份。 | 核对最新归档的生成日期。在隔离环境的空目录还原，保持设备驱动断开，核对界面改过的场景、定时和配对。生产数据保持原样。 |
| 第 1～7 天 | 让另一位家人独立开灯、执行「睡觉」、查一次自动开灯的来源、暂停并恢复一条可安全暂停的任务。用一部手机的独立浏览器会话建立临时配对，在另一部管理员手机上取消该配对。 | 家人无需口头指导即可完成四件事。临时会话立即失效，无法重连，其他手机和墙板仍能用。正常配对的手机锁屏再打开后状态自行同步。 |
| 一周后 | 回看「动态」和首页待处理项，核对实际定时至少一个完整周期。只记录异常发生时间、终端、预期、实际结果和是否需手动恢复。 | 没有误操作、重复发令、漏执行却显示成功或必须手动刷新的问题。若有，先修复并复测对应流程。操作太绕时先调整名称、共享常用顺序或场景范围。 |
| 下次计划更新时 | 按[更新与回滚](DEPLOY.md#10-更新与回滚)验证兼容版本回退，避免为了本周试用特意中断服务。 | 回退后能取得最新设备状态，手机和墙板同步，已取消的配对仍然无效。仅留存标签时保持回退项未勾选。 |

### 优先开发建议 · 每日备份缺失提醒

现有「设置 → 一键检查」显示最近校验结果。[备份脚本](scripts/backup.py)生成新归档和手动校验旧归档都会更新校验时间。即使每日任务已停，重新校验旧文件也可能显示今天通过。

- 分开记录「最近成功生成备份」和「最近校验」。旧记录缺少生成时间时显示未知，单独运行 `--verify` 不推进生成时间。
- 对采用每日备份的家庭，建议超过 36 小时没有新归档时在管理员端显示一条提醒。备份失败立即显示，保留上次成功时间。新归档生成并校验通过后自动清除相应提醒。普通家人和共用墙板不显示维护信息。
- 用临时库和模拟时钟验证正常生成、任务停止、手动校验旧档、失败后恢复、旧记录兼容和权限隔离。沿用现有诊断接口，无需新增常驻服务。

## 家庭功能第二批

仅在开发环境实现和验证。保留当前真机配置，家庭成员主动保存后相关设置才生效。P1 家庭试用、P2 备份提醒和 P6 用电趋势单独安排。

- [x] P3 · 本机常用设备和首页编辑
- [x] P4 · 电视、音箱播放与音量
- [x] P5 · 持续无人 10 分钟关灯、滤芯剩余 10% 及以下提醒，默认值由用户确认，均可调整

**与原计划的兼容性**　保留 [PLAN.md](PLAN.md) 第 5.2 节的媒体切换动作，新增独立的播放、暂停动作，避免两部手机同时暂停时把节目重新播起来。传感器增加可选的人体存在状态和滤芯余量信息。普通规则沿用原有的计时逻辑。只有无人关灯模板要求人员离开后读数持续有效，断线或重启会取消这次计时，防止家人回来后被误关灯。

### P3 · 本机常用设备

2026-12-22 · 首页沿用家庭共享顺序，编辑时可选「仅本机」。按房间或设备名搜索、排序、清空、恢复家庭共享均可在同一个窗口完成。仅本机只保存别名和顺序，改名、移动及分组随实时状态变化。退出或更换配对清除偏好。房间页和墙板布局保持原样。

**隔离验证**　在 `frontend/` 运行 `timeout 140 npm test -- homeFavorites homeDevices deviceGroups`，13 项通过。首次测试的浏览器存储模拟未生效，修正后验证保存失败会保留编辑窗口。用 `timeout 160 npm run typecheck` 通过类型检查。用 `timeout 170 npm run test:e2e -- personal-favorites.spec.ts feature-home.spec.ts --repeat-each 2 --output <临时目录>` 验证两部模拟手机、键盘、设备搜索、刷新和恢复共享，4 次通过，均为 0 失败。选择本机排序和恢复共享期间对家庭常用接口的写入次数为 0。未在家人手机上测试。

**共享编辑复测**　家庭共享列表的增删和排序合并为一次请求，中控核对上一次看到的顺序。家人已保存新版时，旧草稿会收到冲突提示。旧排序接口仍可用。后端 `timeout 160 .venv/bin/python -m pytest -o faulthandler_timeout=60 -q --tb=short tests/test_shared_favorites.py tests/test_device_groups.py tests/test_device_room.py` 39 项通过，覆盖两人同时修改、保存失败回滚、清空及重启恢复。最终写入使用一条 SQLite 语句，避免其他操作分段提交修改。

### P4 · 电视和音箱

2026-12-22 · 首页和设备卡片按设备能力提供播放或暂停。详情页显示曲目、音量滑杆及微调。只支持调音且未报告当前音量时，可输入目标值。后端按 [HA 媒体实体能力](https://contributors.home-assistant.io/core/entities/media-player/) 校验动作，沿用连续指令只留最新目标的队列，兼容旧的播放切换动作。离线时隐藏控制，受保护插座的行为不变。

**隔离验证**　在 `backend/` 运行 `timeout 300 .venv/bin/python -m pytest -o faulthandler_timeout=60 -q --tb=short tests/test_media_controls.py tests/test_performance_regressions.py tests/test_assistant_voice.py tests/test_api.py tests/test_scenes_crud.py`，137 项通过。前端运行 `timeout 140 npm test -- media deviceTiles devices.store kiosk homeDevices scenes.activity`，69 项通过，`timeout 160 npm run typecheck` 通过。用 `timeout 170 npm run test:e2e -- media.spec.ts personal-favorites.spec.ts drawer.spec.ts --output <临时目录>` 验证手机与桌面交互，5 项通过，均为 0 失败。覆盖重复暂停、只读、离线、音量边界与失败回退。未连接真实电视或音箱。

### P5 · 无人关灯与滤芯提醒

2026-12-22 · 在「自动化 → 常用模板」选择设备，核对范围后确认保存。两个模板默认都不启用。无需 AI、云端服务或常驻打开的手机。

- **无人关灯**　用已有场景引擎接收人体存在传感器的“有人 → 无人”变化。默认等待 10 分钟，可改为 1～1440 整分钟。灯需手动勾选，限同一房间的真实灯光设备。只检测移动的传感器、普通开关和电脑插座不参与。传感器读数失效、有人返回、中控重启、HA 重连时取消本轮，等下次离开重新计时。执行前核对传感器、灯与房间，目标变化时不会把旧计时套到新灯上。每个传感器只允许一个此类模板，可在场景页修改或暂停。
- **滤芯提醒**　默认在剩余量 **≤ 10%** 时显示在首页「待处理」，可改为 0～100 整数。以未取整的有效百分比判断，余量回升后自动消失。阈值按设备和实体存入中控 SQLite，通过现有实时连接共享。家人同时编辑会提示重新核对。传感器离线时仍可关闭提醒。仅在应用内显示，不推送或控制净化器。

**隔离验证**　后端运行 `timeout 270 .venv/bin/python -m pytest -o faulthandler_timeout=60 -q --tb=short tests/test_household_templates.py tests/test_scene_auto.py tests/test_scenes_crud.py tests/test_performance_regressions.py tests/test_api.py`，166 项通过。前端修正传感器类型判断后，`timeout 140 npm test -- householdTemplates household scene.auto automations.tokens` 17 项通过，`timeout 160 npm run typecheck` 通过。用 `timeout 155 npm run test:e2e -- household-templates.spec.ts --output <临时目录>` 验证模板草稿、取消、确认、修改及关闭，2 项通过，均为 0 失败。用模拟时钟和双客户端核对 599 秒有人返回、断线跨过到期时间、移房间、10.4% 与 10% 的边界及并发编辑。未连接家庭现场传感器、灯和净化器。

**备份与多端复测**　`timeout 150 .venv/bin/python -m pytest -o faulthandler_timeout=60 -q --tb=short tests/test_household_templates.py tests/test_family_roundtrip.py` 16 项通过，0 失败。用仓库的家庭房间布局、虚拟实体及临时数据库，验证备份恢复后两项设置仍在，旧计时没有补发，下一次离开只关闭选中的灯。使用旧版场景编辑器改时间也会保留房间保护。

### 第二批隔离验收 · 2026-12-22

基于 `567bd20` 工作区，用模拟 HA、独立数据库、临时测试镜像和两部模拟手机验证。前端副本与本轮源码逐文件比对一致，浏览器截图保存在临时目录。下列用例与各阶段复测有重叠。

| 检查 | 执行方式 | 结果 |
| --- | --- | --- |
| 生成类型 | 在 `backend/` 运行 `timeout 40 .venv/bin/python -m app.tools.gen_types --ts-out <临时目录>/generated.ts`，再运行 `timeout 80 .venv/bin/python -m pytest -o faulthandler_timeout=60 -q --tb=short tests/test_automations_backlog.py -k "generated or shipped_aliases"` | 首次全量回归 1 项失败，缺少二元传感器的 `occupied` 字段。更新生成文件后 4 项通过，0 失败。 |
| 后端全量回归 | 在 `backend/` 运行 `timeout 1050 .venv/bin/python -m pytest -o faulthandler_timeout=60 -q --tb=short -rs` | 1,282 项通过，0 失败。默认跳过的 15 项已通过下方两组隔离集成测试单独验证。 |
| 新功能后端 | 在 `backend/` 运行 `timeout 150 .venv/bin/python -m pytest -o faulthandler_timeout=60 -q --tb=short tests/test_shared_favorites.py tests/test_household_templates.py tests/test_media_controls.py -x` | 30 项通过，0 失败。 |
| HA 演示集成 | 在仓库根目录运行 `timeout 560 python3 scripts/test_ha_demo.py --test-image hub-p345-tdqjlakm:integration` | 14 项通过，0 失败。按[后端说明](backend/README.md#test-against-an-isolated-home-assistant-demo)构建测试镜像，使用断网 HA 2025.1.4 演示容器。 |
| 充电桩协议 | 在断网只读测试容器内设置 `FEYREE_E2E=1` 并运行 `python -m pytest -p no:cacheprovider -q -o faulthandler_timeout=60 --tb=short tests/test_feyree.py -k test_e2e_real_charger_in_mock_mode_start_and_stop`，容器超时 160 秒 | 1 项通过，0 失败。只用 MOCK_MODE，未连接充电桩。 |
| 前端单测 | 在 `frontend/` 运行 `timeout 280 npm test -- --maxWorkers=3 --minWorkers=1` | 32 个文件，194 项通过，0 失败。 |
| 浏览器全量回归 | 在前端副本运行 `timeout 900 npm run test:e2e -- --output <临时目录>` | 70 项通过，0 失败。 |
| 三项功能交互 | 在前端副本运行 `timeout 225 npm run test:e2e -- personal-favorites.spec.ts media.spec.ts household-templates.spec.ts --repeat-each 2 --output <临时目录>` | 两轮共 10 次通过，0 失败。覆盖两部手机编辑家庭列表和旧草稿冲突。 |
| 生产构建与界面 | 在前端副本运行 `timeout 430 npm run test:release -- --output <临时目录>` | 类型检查和生产构建完成，预缓存 116 项。2 项通过，0 失败。13 页 × 深浅主题 × 两种桌面宽度，自动检查未报告违规。 |
| 持续运行和三端同步 | 在同一生产构建运行 `timeout 450 node node_modules/@playwright/test/cli.js test -c playwright.soak.config.ts --output <临时目录>` | 3 项通过，0 失败。模拟时钟跳转 24 次，136 秒切换 115 轮，桌面与墙板各收到 5 次心跳回复。三端经过 5 轮并发和断网恢复后状态一致。 |
| 容器恢复 | 在仓库根目录运行 `timeout 160 python3 scripts/test_proxy_recovery.py --backend-image hub-p345-tdqjlakm:checked --web-image hub-p345-tdqjlakm:web` | 演练通过。模拟替换后端地址后代理约 2.6 秒自行恢复，重新取得 11 个虚拟设备的快照。 |
| 版本回退与再升级 | 在 `backend/` 运行临时程序 `timeout 80 .venv/bin/python <临时目录>/previous/rollback.py`，用同一临时库依次加载本轮后端、`567bd20` 和本轮后端 | 1 次通过，0 失败。在第 590 秒暂停无人关灯，三个阶段各模拟离开 12 分钟，均未发令。重新升级后保留家庭常用、滤芯阈值和房间限制，恢复场景后从下次离开计满 600 秒才关灯。 |

**生产版双手机联测**　用临时测试程序 `PYTHONPATH=.:tests timeout 120 .venv/bin/python <临时目录>/integrated.py`，接入生产版 Vue、FastAPI、WebSocket 和家庭布局的虚拟设备，1 次通过。仅本机添加电视后，另一部手机列表不变。两项模板保存时共发出 0 条设备指令。10.4% 时无提醒，10% 时另一部手机出现提醒，回升到 80% 时消失。连续无人 599 秒未发令，第 600 秒只关闭选中的屏幕灯。随后暂停电视并把音量从 25% 调至 24%，另一部手机读数一致。

**验收边界**　参考 Modern Web Guidance 核对触控、表单和键盘操作。自动检查仍有需人工判断的对比度和控件名称，真实读屏体验未运行。未测试真实设备的能力上报、家庭网络和传感器实际覆盖情况。没有部署，也没有在家中启用模板。五个临时测试镜像标签已清理，复测时需换成本地新构建的标签。

### 第二批真机试用 · 尚未进行

按[更新与回滚](DEPLOY.md#10-更新与回滚)一起更新前后端，刷新手机和墙板。建议先在一部手机选择「仅本机」，确认另一部手机的常用列表保持不变。再用一台已在播放的设备验证暂停和音量同步。启用模板前先核对静坐时传感器是否仍显示有人，以及滤芯百分比是否表示剩余量。首次可只选一盏不影响通行的灯试用。若要回退到不支持无人关灯模板的版本，先暂停这些场景的自动触发。

## 后续候选

以下是首版以外的建议，不影响本轮完成判断。

- **摄像头**。若有明确需求，再单独设计查看权限和按需快照，共用墙板不自动显示画面。
- **用电趋势**。按已有独立电表展示日、周用电变化，标明缺失时段和读数重置。未接总电表时不推算全屋用电。

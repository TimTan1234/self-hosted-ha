# 家庭中控升级计划

适用于 2～3 人共用的 NAS 家庭中控。目标是升级后能恢复、关键设备不会误操作、家人能看懂设备状态。依据见 [架构审查](ARCHITECTURE_REVIEW.md)。勾选表示该项已验证。开发环境与家庭现场验收分开记录。

保留 Vue PWA、Nginx、单进程 FastAPI、SQLite 和 Docker Compose。暂不增加常驻服务。以下按外部 Home Assistant（HA）和 `config.home` 规划，现场核对以 NAS 实际挂载和数据库内容为准。

**2026-12-22 进度**　用户已在真机部署，初步使用正常。五个阶段的代码已落地，23 个验收项中 18 个已在隔离环境验证。其余 5 项按[真机试用计划](FEATURE_PLAN.md#真机试用计划)分批核实。先核对 NAS 挂载和每日备份、异地副本，试用期间检查两部手机独立取消配对和家人独立操作，实际回退留到下次维护窗口。升级阶段的结果见[整体验收](#整体验收)，后续功能开发完成后的全量回归见[首版隔离总验收](FEATURE_PLAN.md#首版隔离总验收)。

| 顺序 | 交付结果 | 进入下一阶段的条件 |
| --- | --- | --- |
| 1 · 恢复保障 | 能从备份还原家庭中控 | 隔离恢复成功 |
| 2 · 操作保护 | 电脑插座有统一保护，丢失的手机可立即取消配对 | 模拟驱动未收到未确认的断电命令，旧连接失效 |
| 3 · 自动化 | 清除演示规则干扰，能发现漏执行和操作冲突 | 通过重启、跨午夜和双人操作测试 |
| 4 · 故障恢复 | 更新、断网后手机和墙板自动恢复 | 无需重新登录或手动刷新 |
| 5 · 日常体验 | 家人可自行查清设备为何动作 | 家人能独立完成日常操作和排查 |

后续改动建议分批发布。每次只运行一个连接真实设备的中控实例。

## 1 · 先验证备份能用

**2026-12-21 · 代码与隔离演练通过，NAS 部署待验。** 工作区基线为 `5104a12`，无运行中的 hub 容器或生产库。使用家庭配置、临时库和界面所用 HTTP API 写入场景改名、定时、配对和壁纸，驱动保持断开。恢复前后均为 35 台设备、4 个场景、1 条定时、1 个配对和 1 张壁纸，校验及恢复约 0.20 秒。此耗时只适用于小型测试库。

在 backend 运行 `timeout 180 .venv/bin/python -m pytest -o faulthandler_timeout=60 -q --tb=short tests/test_phase5.py -k backup -s`，5 项通过。已覆盖环境和 .env 优先级、空配置报错、备份保留、壁纸缺失和旧库恢复。

**加固复验**　新归档发布和清理旧备份前，先完整读回压缩数据并核对配置、数据库和壁纸。故意删除压缩包末尾的校验信息后，脚本报错，旧备份内容与数量未变。配置路径中的 `#` 不会再被误判成注释。运行 `timeout 170 .venv/bin/python -m pytest -o faulthandler_timeout=60 -q --tb=short tests/test_phase5.py -k "backup or settings_display" -s`，7 项通过，其中 6 项覆盖备份和恢复，1 项核对设置对象的调试输出不含令牌。

**涉及文件**　`scripts/backup.py`、`DEPLOY.md`、`backend/README.md`、`backend/tests/test_phase5.py`

- [ ] 核对运行容器的配置挂载、数据库路径和外部 HA 的备份位置。记录当前 Git 提交、镜像标识和实际设备、场景、定时、配对数量。不要将令牌写入记录。
- [x] 修正备份脚本、手动命令和定时任务。显式参数优先，其次读取部署使用的配置路径。路径缺失或无法确认时明确报错。输出实际源目录和归档位置。
- [x] 保留 SQLite 一致性快照，将墙板壁纸纳入恢复清单。
- [ ] 在 NAS 启用每日备份，单独加密保管密钥和外部 HA 备份。每天备份，保留 14 天，至少一份放在 NAS 之外。
- [x] 在临时目录恢复，禁用所有真实设备连接。检查归档中的设备文件与实际源文件一致，SQLite 的 `PRAGMA integrity_check` 返回 `ok`，并核对上述数量及一个通过界面修改的场景。记录恢复耗时。

手动备份、每日任务示例和恢复步骤见 [部署指南第 9 节](DEPLOY.md#9-备份与恢复)。生产恢复演练和异地副本尚未核实。

**未通过时**　保留旧备份和生产数据，先解决恢复差异，再部署业务变更。恢复时归档中的 `config/` 应对应实际挂载目录。

## 2 · 防止误断电，确保取消配对生效

**2026-12-21 · 已完成代码与模拟验收。** 电脑插座启用 `protect_power`，同实体的别名也受保护。一次性确认绑定登录身份和目标，30 秒后失效。旧定时结束动作被拦截时，开始动作也会被阻止。设置页列出数据库冲突和可静态识别的规则，动态 Python 目标仍由执行层拦截。网页吊销即时通知同一令牌的所有连接，CLI 吊销由服务每 15 秒检测。

**加固复验**　同名但令牌不同的两个管理员不能共用一次断电确认。准备确认期间重复点击只发一次请求，断线后返回的旧确认不会执行，也不会覆盖重连后新打开的对话框。若多人共用同一个令牌，中控仍无法据此区分他们，应分别配对。

后端在 backend 运行 `timeout 180 .venv/bin/python -m pytest -o faulthandler_timeout=60 -q --tb=short tests/test_household_protection.py tests/test_phase5.py tests/test_person_tokens.py tests/test_schedules.py tests/test_scenes_crud.py`，166 项通过。补充助手断电与连接收尾检查后定向复测 7 项通过。前端在 frontend 运行 `timeout 120 npm test -- devices.store automations.tokens`，31 项通过，`timeout 120 npm run typecheck` 通过。浏览器首次加载确认框时发现异常，改为同步加载后运行 `timeout 130 npm run test:e2e -- household.spec.ts v3.spec.ts -g "protected power|Admin issues" --repeat-each 2`，4 项通过。

**涉及文件**　`config.home/devices.yaml`、后端 `core/actions.py`、`core/scenes.py`、`core/schedules.py`、`api/routes.py`、`api/ws.py` 和前端设备、场景控制入口。后端路径相对 `backend/app/`。

- [x] 在配置中标记受保护的电脑插座。统一在后端执行前检查设备和动作，保存场景、定时时也提前校验。前端依据后端返回的保护标记显示提示。
- [x] 默认拒绝无人值守的关闭和切换。手动关闭显示设备名和断电后果，确认仅对本次指定操作有效。旧客户端无法确认时显示升级提示。扫描已有场景、定时结束动作和规则，列出冲突，不静默删除用户配置。
- [x] 取消配对时关闭该令牌对应的活动连接，并阻止重新连接。保留其他家庭成员的会话。
- [x] 用模拟驱动覆盖 HTTP、WebSocket、墙板、助手、自动化及旧任务。取消确认时下发零次，明确确认后只下发一次。
- [ ] 现场用两部手机验证单独取消配对。不要用正在运行的电脑做断电测试。

**未通过时**　停用涉及该插座的自动任务。若回退到缺少保护的版本，先隔离插座控制入口。回退后重新核对已吊销令牌，避免恢复旧库后重新生效。

## 3 · 让自动化结果可信

**2026-12-21 · 开发和隔离验收通过。** 家庭配置默认不加载示例，自定义目录、热更新和场景触发保留。新增可空的 SQLite `schedules.checkpoint` 列，按开始和结束分别保存检查点，首次升级不会猜测历史。每阶段最多保留一条未核对提醒。首页在同步后显示，核对只清除对应提醒。常用开关、亮度、风速百分比、空调模式和目标温度会等待最多 1.5 秒核对回报。其他动作沿用驱动回执，避免错误推测物理状态。

在 backend 运行 `timeout 340 .venv/bin/python -m pytest -o faulthandler_timeout=60 -q --tb=short tests/test_automations*.py tests/test_api.py tests/test_scene*.py tests/test_schedule*.py tests/test_household_protection.py tests/test_phase5.py`，322 项通过。补充多人操作、无状态回执和单台离线测试后，定时、保护及场景回归 166 项通过。在 frontend 运行 `timeout 170 npm test`，144 项通过，`timeout 200 npm run build` 通过，`timeout 120 npm run test:e2e -- household.spec.ts` 2 项通过。

**加固复验**　使用 `5104a12` 的数据库代码在临时库演练旧版、新版、旧版、再回新版。场景、改名的定时、旧版修改的时间和配对状态均保留，已撤销配对未恢复，完整性检查通过。重新上线时若旧版已改定时，不用旧检查点推断漏执行。若定时已有提醒，后续修改不会更换提醒里的原始设备动作或场景编号。已验证未发送的调光指令记为被替代，部分失败显示具体设备和原因。修复了规则文件尚未写完时，读取设备关联信息可能导致整个规则列表加载失败的问题。

**涉及文件**　后端 `automations/engine.py`、`core/control_review.py`、`core/db.py`、`core/actions.py`、`core/schedules.py`、`core/scenes.py`，前端 `src/stores/scenes.ts` 和 `src/utils/actionResult.ts`。

- [x] 仅在演示环境加载四条示例规则。保留家庭自定义规则和场景自动触发。增加家庭配置启动测试，检查规则引用的设备和场景。
- [x] 记录调度检查时间，启动时标记停机期间可能错过的开始或结束动作。设备状态同步后提示核对，避免自动重放过期命令。
- [x] 统一手动场景、自动场景、定时和活动记录的结果。区分成功、失败、被后续操作替代和状态未确认。部分失败时列出设备，避免整组重试。
- [x] 在模拟环境验证跨午夜定时、关灯前停机、连续两次重启、两人同时调光和场景中单台设备离线。确认无重复动作、无虚假成功、无重复遗漏提示。

**未通过时**　暂停有问题的规则并保留执行记录。回退调度改动后检查下一次执行时间，避免两个调度器并行。

## 4 · 断网和更新后自动恢复

**2026-12-21 · 代码和隔离故障演练通过。** 原代理在后端换址后 15 秒内始终超时。改为请求时解析 Docker DNS 后，无需重启 web，7 条路径在 5.6 秒内恢复。禁用外网的独立 Docker 网络内，向模拟灯发出 1 次命令，模拟 HA 拒绝连接、掉线和恢复，调用总数仍为 1。经代理拿到 11 台演示设备的最新 WebSocket 快照。独立充电桩已有按驱动隔离的判断，已补测断线和缓存。前端在发送瞬间失联时不会再通过 HTTP 重试。手机使用浏览器恢复事件模拟唤醒。

运行 `docker build --pull=false --progress=plain -t hub-upgrade-check-kmrl:backend backend` 验证 Python 3.12 和 25 项运行依赖，`pip check` 通过。`timeout 110 python3 scripts/test_proxy_recovery.py --backend-image hub-upgrade-check-kmrl:backend` 通过。用示例环境核对 `docker compose config -q` 和两组镜像名。backend 中运行 `timeout 220 .venv/bin/python -m pytest -o faulthandler_timeout=60 -q --tb=short tests/test_ha_client.py tests/test_api.py tests/test_feyree.py tests/test_phase5.py -k "health or deployment_check or auth or connect or offline or backup or drop"`，27 项通过。frontend 中运行 `timeout 120 npm test -- ws.client devices.store evVehicle` 和 `timeout 190 npm run test:e2e -- recovery.spec.ts smoke.spec.ts`，分别 45 和 7 项通过。

**镜像复验**　加入 `--web-image` 后，两个本地构建的镜像在隔离网络通过复测。首页、设置页直达、清单、Service Worker 和 3 个入口资源可读取。切换后端 IP 时观察到短暂超时，两轮分别约 3.5 秒和 5.5 秒后代理自行恢复，重连后得到 11 台演示设备的快照。恢复耗时为本机观测值，不能用于承诺现场时间。

**涉及文件**　`deploy/nginx.conf`、`docker-compose.yml`、`backend/requirements.lock`、`backend/Dockerfile`、`backend/app/tools/check_proxy.py`、`scripts/test_proxy_recovery.py`、`frontend/src/api/ws.ts`、`frontend/src/stores/devices.ts`。

- [x] 固定验证过的后端依赖，提供本地回滚镜像选择和部署检查命令。先复现只重建后端且 IP 变化的情况，再验证代理重新解析或随部署重新加载的方案。
- [x] 保留进程存活检查。部署验收另查经代理的 `/health` 响应内容、`ha_connected` 和新快照。HA 离线时避免反复重启后端。
- [x] 浏览器失联或只有缓存时禁止操作。若启用独立充电桩，仅在驱动在线且状态已同步时开放对应控制。未启用时跳过此项。
- [x] 依次模拟外网中断、HA 重启、后端更换 IP、手机休眠唤醒。局域网可用时验证本地设备控制。恢复后确认手机和墙板自动刷新状态，旧命令没有重发。
- [ ] 在 NAS 按 [更新与回滚](DEPLOY.md#10-更新与回滚) 给当前运行镜像留存标签，确认实际前后端可回退。升级后执行 `docker compose exec -T backend python -m app.tools.check_proxy`，用家中手机和墙板复测。

**未通过时**　恢复上一版前后端镜像和代理配置，重新加载代理，核对真实状态后再开放控制。

## 5 · 减少家人的操作步骤

**2026-12-21 · 代码和模拟家庭流程通过，家人独立体验待验。** 手机在不超过四个场景时以两列显示，保持共享排序。详情页单独读取该设备最近一条中控指令，不受全局最近 50 条记录限制。展示自动场景、直接和经场景执行的定时、可识别的 Python 规则。单纯作为触发或条件的设备另行标注。跨午夜定时按参与的阶段显示下次时间。暂停只改启用状态，避免用旧页面覆盖家人刚编辑的名称和时间。暂停带结束动作的定时会提示检查已开启的设备。

手机模拟验证了开灯、执行“睡觉”、查找自动开灯来源、取消和确认暂停。检查截图时发现开关原先仅显示为细线，已为开关补上清晰的状态和至少 44 像素的触控区域。记录仅覆盖中控收到的指令，不推断实体开关或其他应用的操作。动态生成目标的 Python 规则无法保证全部列出。下次定时检查仍需满足规则条件。

**加固复验**　通过 WebSocket 同步规则启停和下次定时检查时间。设备页、活动记录、定时卡片和自动场景区分失败、已替代和待核对，混合结果按设备分别说明。手机单台设备离线时提示检查供电和连接。

**墙板可读性**　实际像素抽检发现浅色主题的风扇和空气净化器状态字对比度约为 3.16∶1。已让状态字跟随主题，彩灯按实际颜色选黑字或白字。发布检查新增已开启设备的状态标签对比度断言，最低要求为 4.5∶1。在 1280 和 1920 像素宽度下复测，浅色主题这两处均提高到 5.67∶1，深色主题为 7.74∶1。另抽检渐变和图像背景等区域的 264 处可见文字，均达到对应阈值。已核对照明和风扇加减按钮的读屏名称。

在 backend 运行 `timeout 240 .venv/bin/python -m pytest -o faulthandler_timeout=60 -q --tb=short tests/test_automations_api.py tests/test_api.py tests/test_schedules.py tests/test_scene_auto.py tests/test_household_protection.py`，172 项通过。在 frontend 运行 `timeout 270 npm run test:e2e -- household.spec.ts mobile.spec.ts recovery.spec.ts`，9 项通过，另行验证了两个浏览器同步暂停与恢复规则。运行 `timeout 160 npm test -- household automations.tokens`，8 项通过，覆盖断线取消确认、断电确认需要人授权、管理员与家人的诊断提示。

**涉及文件**　后端 `api/routes.py`、`core/db.py`、`core/control_review.py`、`core/scenes.py`、`core/schedules.py` 和 `automations/engine.py`。前端 `HomeView.vue`、`DeviceDetailView.vue`、`DeviceControlSources.vue`、`SharedControlSwitch.vue`、`WeeklyScheduleCard.vue`、`SettingsView.vue`、`RecoveryNotice.vue`。

- [x] 保留共享常用设备和固定顺序。首页优先展示家人常用的灯、风扇和场景，房间墙板使用已有布局。
- [x] 在设备详情集中显示关联定时、场景触发和规则，标明最近一次控制来源、可确定的下次执行时间，以及查看或暂停入口。暂停共享规则前说明影响范围。
- [x] 区分设备离线、HA 断开、手机重连和状态待确认。普通用户看到影响和可执行操作，管理员可以查看具体原因。
- [ ] 让另一位家庭成员在没有口头指导时完成开灯、执行睡觉场景、找出自动开灯原因、暂停对应任务。记录卡住的步骤并复测。

**未通过时**　保留原有操作入口，单独撤回界面变更，不修改家庭设备配置。

## 整体验收

2026-12-21 在开发机验证。没有接入真实 HA、充电桩或 NAS 生产库。下列结果按测试套件分别统计，包含与各阶段重叠的回归用例。

| 检查 | 复测方式 | 结果 |
| --- | --- | --- |
| 后端常规回归 | 在 `backend/` 运行 `timeout 840 .venv/bin/python -m pytest -o faulthandler_timeout=60 -q --tb=short -rs` | 1,205 项通过，0 项失败，15 项按环境条件跳过，已在下两行单独补跑 |
| HA 完整协议 | 在仓库根目录运行 `timeout 560 python3 scripts/test_ha_demo.py --test-image hub-upgrade-check-kmrl:integration`。镜像构建见[后端说明](backend/README.md#test-against-an-isolated-home-assistant-demo) | 14 项通过，0 项失败。使用 2025.1.4 演示镜像、临时用户和断网容器。只在日落任务测试中启用示例规则 |
| 充电桩服务 | 在具备充电桩项目依赖的断网测试镜像内运行 `FEYREE_E2E=1 python -m pytest -q -o faulthandler_timeout=60 --tb=short tests/test_feyree.py -k test_e2e_real_charger_in_mock_mode_start_and_stop` | 1 项通过，0 项失败。仅使用 `MOCK_MODE`，验证启停和继电器保护间隔。中控运行环境无需安装充电桩项目的依赖 |
| Docker 代理与驱动 | `timeout 150 python3 scripts/test_proxy_recovery.py --backend-image hub-upgrade-check-kmrl:backend --web-image hub-upgrade-check-kmrl:web` | 前后端镜像构建、依赖检查、换址和 HA 断线恢复通过。模拟设备共收到 1 次指令 |
| 前端单元测试和构建 | 在 `frontend/` 运行 `timeout 285 bash -c 'npm test && npm run build'` | 26 个文件，161 项通过，0 项失败。生产构建通过，生成了离线缓存清单和 Service Worker |
| 浏览器交互 | 在临时前端副本运行 `timeout 720 npm run test:e2e` | 50 项通过，0 项失败。截图写入临时目录，仓库中的原图保持不变 |
| 构建和发布检查 | 在 `frontend/` 运行 `timeout 340 npm run test:release` | 类型检查和 PWA 构建通过，2 项通过，0 项失败。13 个页面、2 种主题、2 种宽度共 52 种组合。自动检查未报违规，不能代替真实读屏体验 |
| 持续运行和三端同步 | 在 `frontend/` 运行 `timeout 470 npm run test:soak`。复测最终构建时在临时副本运行 `timeout 450 node node_modules/@playwright/test/cli.js test -c playwright.soak.config.ts` | 两轮均为 3 项通过，0 项失败。复测含 24 次模拟时钟跳转、136 秒墙板与桌面心跳。3 个客户端完成 5 轮并发和断网恢复，两个操作端分别发出 10 和 5 条指令，观察端 0 条，状态最终一致 |

临时容器、网络和本次构建的四个测试镜像标签均已清理。复测时将表中镜像名替换成本机新构建的标签。演示及充电桩测试均没有使用家庭凭据。

**2026-12-21 隔离验收范围**　本次使用仓库内的 `config.home` 和临时数据库。NAS 实际挂载路径、生产数据库和家中终端均未核实。真机部署后的验证结果按各阶段未勾选项另行记录，至少观察一个完整的日常定时周期。

## 每次发布的检查清单

1. **发布前**　确认当天备份可读、上版镜像可用、实体开关可用。选家人在场且不临近重要定时的时段。如需改数据库，先在副本上演练迁移和回退。
2. **本地验证**　在已装好依赖的开发环境，从仓库根目录运行以下检查。另运行本阶段对应的模拟故障测试。记录跳过项和需要现场验证的内容。

   ```bash
   (cd backend && .venv/bin/python -m pytest -q)
   (cd frontend && npm test && npm run build)
   ```

3. **上线后**　通过手机和墙板核对在线状态，操作一盏普通灯，检查另一端是否同步。运行一个无风险场景，观察至少一个完整的日常定时周期。
4. **停止升级的条件**　发生意外动作、重复执行、数据缺失或连接不能自行恢复时，停止下一阶段。先停用异常任务，再恢复兼容的旧镜像和配置。若必须恢复数据库，先停后端，另存现库及其 WAL、SHM 文件，避免新旧文件混用。核对备份后新增的编辑和已撤销配对，再恢复服务。

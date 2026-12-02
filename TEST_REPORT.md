# 测试报告

环境：danger-full-access；Python 3.14.4，Node v22.22.1，npm 9.2.0；2026-12-02 08:39–08:44 UTC。

## 自动化结果

L1：在 backend 顺序三次执行 `env -u HA_REAL_URL -u HA_REAL_TOKEN -u HA_REAL_ALLOW_CONTROL -u HA_HOME_CONTROL_CONFIRM timeout 300 .venv/bin/python -m pytest tests/ -q -rfEs -p no:cacheprovider -o faulthandler_timeout=90`，每次 347 passed、15 skipped，分别 53、53、53 秒。无卡死。日志 `/tmp/codex_test/backend_{1,2,3}.txt`。

L2：在 frontend 顺序执行 `timeout 300 npm run typecheck`（通过，7 秒）、`timeout 300 npm run test`（46 passed，11 秒）、`timeout 300 npm run build`（通过，20 秒）。dist 812K，PWA 预缓存 674.89 KiB，构建日志无 warning。日志 `/tmp/codex_test/fe_{typecheck,test,build}.txt`。状态机四路径、WS 重连、snapshot 和 device_update 均有单元测试。

L3：端口空闲后执行 `timeout 600 npm run test:e2e`，5 passed，26 秒；日志 `/tmp/codex_test/fe_e2e.txt`。未新增测试。

L4：未完整执行；下列仅标记现有测试明确验证的部分，其他未逐项验收。
L1 可选 mock：`env -u HA_REAL_URL -u HA_REAL_TOKEN -u HA_REAL_ALLOW_CONTROL -u HA_HOME_CONTROL_CONFIRM FEYREE_E2E=1 timeout 200 .venv/bin/python -m pytest tests/test_feyree.py -q -k e2e -o faulthandler_timeout=90`：1 passed、38 deselected，6.86 秒。

L5：在 backend 执行 `HA_REAL_URL=http://192.168.3.34:8123 HA_REAL_TOKEN="$(< "$HOME/.config/ha-test/codex_token")" timeout 300 .venv/bin/python -m pytest tests/test_real_ha.py -q -rs -o faulthandler_timeout=90`：5 passed、9 skipped，0.90 秒。9 项控制测试均因要求 `HA_REAL_ALLOW_CONTROL=1` 且 URL 为 localhost 而跳过；未设置控制开关。日志 `/tmp/codex_test/real_ha.txt`。

L6：用户明确同意后执行 `REAL_CHARGER_CONFIRM=light-2026-12-02 TMPDIR=/tmp/codex_test timeout 300 .venv/bin/python tests/real_charger_light.py`：通过，34 秒，4 次写入。原值与最终值一致：电流 32 A、时长 0 小时。日志 `/tmp/codex_test/real_charger.txt`。

## 清单

1. 登录：未运行（未逐项验证）
2. 双浏览器同步：通过（现有 smoke）
3. 物理开关同步：通过（现有 smoke）
4. HA 断线恢复：未运行（未逐项验证）
5. HA 持续离线恢复：通过（现有 smoke）
6. 后端断线恢复：未运行（未逐项验证）
7. 设备类型及 actions：未运行（未逐项验证）
8. 失败回滚：通过（现有 smoke）
9. 亮度节流：未运行（未逐项验证）
10. 空调双滑杆：未运行（未逐项验证）
11. 窗帘中间态：未运行（未逐项验证）
12. 风扇控制：未运行（未逐项验证）
13. 场景与动态：未运行（未逐项验证）
14. 动态来源：未运行（未逐项验证）
15. 传感器历史：未运行（未逐项验证）
16. 充电桩与车辆在线：手动验证通过（两设备详情显示在线）。
17. 滑动确认：未运行（未逐项验证）
18. 429 提示：未运行（未逐项验证）
19. 电流限制：未运行（未逐项验证）
20. 时长限制：未运行（未逐项验证）
21. 未知充电状态：未运行（未逐项验证）
22. 充电桩离线隔离：未运行（未逐项验证）
23. 目标电量：未运行（未逐项验证）
24. 自动化列表：失败，`/automations` 跳转首页，截图 `/tmp/codex_test/automations.png`。
25. 自动化跨浏览器同步：未运行（未逐项验证）
26. 立即运行确认及结果：未运行（未逐项验证）
27. 规则加载错误：未运行（未逐项验证）
28. 管理员与设备令牌权限：失败（管理员设置页无配对入口），截图 `/tmp/codex_test/settings.png`；设备令牌权限 UI 未验证。
29. 生成令牌及二维码：未运行（未逐项验证）
30. 新令牌登录：未运行（未逐项验证）
31. 吊销：未运行（未逐项验证）
32. Kiosk：通过（现有 kiosk 测试）
33. PWA 离线：未运行（未逐项验证）
34. Lighthouse：未运行（未逐项验证）
35. 键盘与 ARIA：未运行（未逐项验证）
36. 响应式截图：通过，六张指定宽度和主题截图均存在，现有截图测试通过。
37. 产物与存储令牌：未运行（未逐项验证）
38. 硬编码 entity_id：通过（源码搜索命中均为变量属性访问）
39. 后端日志令牌：失败；dev_stack 启动输出中 hub 测试令牌明文出现三行；HA 和充电桩模拟令牌未命中。

补充：37 项仅检查 dist 中 `eyJ` 无命中；浏览器存储未检查，故整项未运行。36 项的六张首页截图已核对存在。

## 问题及限制

- 重要：充电桩及车辆详情没有控制界面。复现：在本地 dev_stack 登录后访问 `/device/garage.charger` 与 `/device/garage.car`；期望显示任务书要求的充电控制和车辆目标电量，实际仅显示“设备在线（只读显示）”和类型。`frontend/src/views/DeviceDetailView.vue:122`、`frontend/src/components/details/GenericDetailPanel.vue:10`；截图 `/tmp/codex_test/charger.png`、`/tmp/codex_test/vehicle.png`。因此第 17–23 项的 UI 操作受阻，未逐项运行。
- 重要：自动化页缺失。复现访问 `/automations`，期望规则列表，实际跳转首页；`frontend/src/router/index.ts:70`，截图 `/tmp/codex_test/automations.png`。第 25–27 项 UI 操作受阻。
- 重要：配对入口缺失。管理员登录设置页，期望配对入口，实际没有；`frontend/src/views/SettingsView.vue:198`，截图 `/tmp/codex_test/settings.png`。第 29–31 项 UI 操作受阻。
- 次要：动态中规则来源格式不符。`frontend/src/views/ActivityView.vue:24` 对 `rule:` 返回“规则：”，任务书要求“自动化：”；根据源码确认，未注入记录作浏览器验证。
- 次要：dev_stack 输出 hub 测试令牌明文，`backend/tests/dev_stack.py:220`；复现按任务书启动并搜索日志，出现 3 行。未在此报告复制令牌。

未完成其余逐项验收，不能据此判定未覆盖功能正常。Lighthouse 未运行：本地没有安装，任务书禁止自行安装依赖。没有新增或修改测试。未观察到偶发卡死。

未读取 `.dev-ha/`；经用户授权只读连接真实 HA，并连接真实充电桩进行轻度测试且恢复原值，未控制禁止的设备，未执行 git 操作。测试后检查 8000、8124、8125、8001、8127、4176 无监听。

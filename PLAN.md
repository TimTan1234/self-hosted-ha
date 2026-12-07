# 自研智能家居系统开发计划 (PLAN.md)

> v2：在原计划基础上补充了 HA 通信协议细节、前端 UI 设计、接口契约、安全、测试与验收标准。
> 带 🆕 的章节或条目是新增内容。

## 1. 项目概述
本项目要做一套轻量、可控、操作符合个人习惯的家庭智能家居控制系统。
核心设计理念是 **“驱动与业务彻底解耦”**：Home Assistant (HA) 只作为后台的硬件驱动微服务运行（Headless HA），不再使用它的前端界面和 YAML 自动化引擎。设备状态、业务映射和自动化逻辑由自研的 **Python (FastAPI)** 后端负责，日常控制则用一个极简的自定义前端（Web/PWA）。

### 🆕 1.1 目标与非目标
| 目标 | 非目标 |
|---|---|
| 日常控制体验：打开即用，1 秒内看到状态，点击 300ms 内有反馈 | 替代 HA 的设备配对和集成管理（这部分仍在 HA 原生界面里做） |
| 自动化用 Python 写，可测试、可版本管理 | 可视化自动化编辑器（第一版不做） |
| 手机 PWA + 墙面平板 Kiosk 两种形态 | 多租户、多住宅 |
| 更换硬件只需改配置 | 支持 HA 全部 domain（只支持家里实际用到的） |

> 说明：HA 原生前端**没办法也不需要彻底移除**，它保留为“运维后台”，只用来配对设备、装集成、看日志。家人日常只用新 UI。

---

## 2. 系统架构与数据流

```text
[物理设备: Wi-Fi / Zigbee / 蓝牙 / 局域网家电]
                     │ (各厂商私有/标准协议)
                     ▼
[Headless HA 容器 (仅作为硬件驱动层 + 运维后台)]
        │ ▲
        │ │  单条 WebSocket 长连接:
        │ │   上行: subscribe_entities (增量状态) / 注册表 (区域、设备)
        │ │   下行: call_service (控制指令, 可拿到 context 与结果)
        │ │  REST 仅用于: camera_proxy、健康检查
        ▼ │
[自研 Python 后端 (FastAPI)]
  ├── HA 连接管理 (鉴权 / 心跳 / 重连 / 全量校准)
  ├── 内存状态中心 (State Store) + 事件总线
  ├── 设备映射层 (Entity ID <-> 业务语义 + 能力模型)
  ├── 自动化与定时任务引擎 (Python 代码 + APScheduler)
  ├── 🆕 持久化 (SQLite: 操作日志、自动化执行记录、场景、UI 偏好)
  └── 对外接口 (REST + WebSocket 推送给前端，带鉴权)
                     │ ▲
                     ▼ │ (局域网直连 / Tailscale 远程访问)
[自研前端面板 (PWA: 手机 / 墙面平板 Kiosk)]
```

### 🆕 2.1 为什么下行也用 WebSocket 而不是 REST
- **共用一条连接**，不需要再单独管理 httpx 连接池和超时。
- `call_service` 的返回里带有 `context.id`。后续 `state_changed` 事件里会带同一个 context，后端可以据此**判断状态变化是不是自己触发的**，避免自动化死循环（详见 §7.5）。
- 原计划里的 REST 封装保留为备用通道（WebSocket 断开时降级使用）。

---

## 3. 技术栈选型

* **硬件驱动层：** Home Assistant Container (Docker)
* **后端核心：** Python 3.12、FastAPI、Uvicorn
* **网络与异步通信：**
  * `websockets`（与 HA 的长连接、断线重连）
  * `httpx`（REST 备用通道、camera_proxy）
* **数据校验与配置：** Pydantic v2、`pydantic-settings`、PyYAML
* **🆕 持久化：** SQLite + `aiosqlite`（数据量很小，不需要 Postgres）
* **定时与自动化：** `APScheduler` 3.x（`AsyncIOScheduler`）+ 纯 Python 规则脚本
* **🆕 日出日落：** 直接读 HA 的 `sun.sun` 实体（`next_rising` / `next_setting`），不再自己算
* **前端面板：** ✅ 已定 **Vue 3 + Vite + TypeScript + Pinia + `vite-plugin-pwa`**，组件库 **ui-sdk**（`@ui-sdk/core` + `@ui-sdk/vue`）；样式以设计变量 (`tokens.css`) 为主，是否叠加 Tailwind 在设计阶段决定
  * 选 Vue 的理由：响应式 store 和“状态字典频繁局部更新”的场景很契合，体积小。用 React 的话可以换成 Zustand，架构不变。
  * 图表：`uPlot`（体积小，适合温湿度曲线）
  * 图标：`@mdi/js`（和 HA 的图标体系一致，可以直接复用实体的 `icon` 属性）
* **🆕 测试：** `pytest` + `pytest-asyncio`，以及一个 Mock HA WebSocket Server；前端用 Vitest + Playwright（冒烟测试）
* **部署与远程访问：** Docker Compose + Tailscale（零公网端口暴露）

---

## 4. 建议项目目录结构

```text
smart-home-hub/
├── docker-compose.yml          # 统一编排 HA、后端、前端静态资源
├── .env.example                # 🆕 HA_TOKEN 等敏感信息（不提交 git）
├── config/
│   ├── settings.yaml           # HA 地址、系统配置（不放 Token）
│   ├── devices.yaml            # 核心：entity_id → 业务别名 + 房间 + 展示配置
│   └── scenes.yaml             # 🆕 场景定义（回家 / 离家 / 睡眠 / 观影）
├── ha/
│   └── configuration.yaml      # 🆕 HA 精简配置（含开发用 demo 集成开关）
├── backend/
│   ├── Dockerfile
│   ├── pyproject.toml
│   ├── app/
│   │   ├── main.py             # FastAPI 入口与 lifespan
│   │   ├── settings.py         # 🆕 pydantic-settings
│   │   ├── core/
│   │   │   ├── ha_client.py    # HA WebSocket：鉴权、心跳、重连、全量校准、call_service
│   │   │   ├── state_store.py  # 内存状态缓存 + 变更广播
│   │   │   ├── event_bus.py    # 🆕 发布/订阅 (状态变更、自动化触发)
│   │   │   ├── mapper.py       # 解析 devices.yaml，HA 原始状态 → 业务模型
│   │   │   ├── capabilities.py # 🆕 按 domain 定义能力 (开关/亮度/色温/温度/开合度…)
│   │   │   └── db.py           # 🆕 SQLite 访问
│   │   ├── automations/
│   │   │   ├── base.py         # 🆕 规则装饰器 @on_state / @on_time / debounce
│   │   │   ├── scheduler.py
│   │   │   └── rules_light.py
│   │   ├── api/
│   │   │   ├── auth.py         # 🆕 前端访问鉴权
│   │   │   ├── routes.py
│   │   │   └── ws.py
│   │   └── tools/
│   │       └── gen_devices.py  # 🆕 从 HA 区域/设备注册表自动生成 devices.yaml 草稿
│   └── tests/
│       ├── fake_ha.py          # 🆕 Mock HA WebSocket Server
│       └── test_*.py
└── frontend/
    ├── vite.config.ts
    ├── public/manifest.webmanifest
    └── src/
        ├── api/                # REST + WS 客户端（自动重连、消息类型定义）
        ├── stores/             # Pinia：devices / rooms / connection / ui
        ├── components/
        │   ├── tiles/          # 按能力区分的设备卡片 (见 §6.3)
        │   └── sheets/         # 长按弹出的详细控制面板
        ├── views/              # Home / Room / Scenes / Activity / Settings
        └── styles/tokens.css   # 设计变量（颜色、圆角、间距）
```

---

## 🆕 5. 设备映射与能力模型

### 5.1 `devices.yaml` 结构示例
```yaml
rooms:
  - id: living_room
    name: 客厅
    icon: mdi:sofa
    order: 1
  - id: bedroom
    name: 主卧
    icon: mdi:bed

devices:
  living_room.main_light:
    entity: light.yeelight_ceiling_0x1234
    name: 主灯
    room: living_room
    type: light              # 决定能力模型与前端卡片
    favorite: true           # 出现在首页“常用”
  living_room.ac:
    entity: climate.xiaomi_ac_abcd
    name: 空调
    room: living_room
    type: climate
    options:
      temp_range: [16, 30]
  bedroom.temp:
    entity: sensor.bedroom_temperature
    name: 温度
    room: bedroom
    type: sensor
    options:
      unit: "°C"
      precision: 1
      history: true          # 在详情页显示 24h 曲线
  living_room.curtain:
    entity: cover.curtain_living
    name: 窗帘
    room: living_room
    type: cover
```

### 5.2 能力模型（后端统一输出，前端只认这一套）
| type | 状态字段 | 可用动作 |
|---|---|---|
| `switch` | `on: bool` | `turn_on` / `turn_off` / `toggle` |
| `light` | `on`, `brightness: 0-100`, `color_temp_k?`, `rgb?` | 同上 + `set_brightness` / `set_color_temp` |
| `climate` | `mode`, `current_temp`, `target_temp`, `fan_mode?` | `set_mode` / `set_target_temp` |
| `cover` | `position: 0-100`, `moving: bool` | `open` / `close` / `stop` / `set_position` |
| `sensor` | `value`, `unit` | — |
| `binary_sensor` | `active: bool`, `device_class` | — |
| `media_player`（可选） | `playing`, `volume`, `title?` | `play_pause` / `set_volume` |

每个设备统一附带：`available: bool`（HA 状态为 `unavailable`/`unknown` 时为 false）、`last_changed`、`pending: bool`（见 §6.4）。

### 5.3 自动生成映射草稿
`tools/gen_devices.py` 通过 WebSocket 调用 `config/area_registry/list`、`config/device_registry/list`、`config/entity_registry/list`，按 HA 里的区域分组生成 `devices.yaml` 草稿，人工删减即可，不用手抄几十个 entity_id。

### 5.4 🆕 新设备自动发现（2026-12-07 用户确认方案 A）
设备不再只来自 `devices.yaml`：后端在 HA 连接、`entity_registry_updated` 事件（拿不到事件时每 5 分钟轮询）和手动刷新时扫描 HA 注册表，把未映射的受支持实体列为候选；管理员确认（可改别名 / 名字 / 房间 / 类型）后写入 SQLite 并热加载，立即生效、无需重启，别名添加后固定不变。可忽略候选；通过发现添加的设备可删除（被场景 / 定时 / 平板布局引用时拒绝）。`devices.yaml` 与数据库冲突时以 yaml 为准。对 HA 只读。接口见 `backend/README.md` “Device discovery”，前端见 FRONTEND_BRIEF §13.16。

---

## 🆕 6. 前端 UI 设计

### 6.1 设计原则
1. **一屏一意图**：首页只回答“家里现在怎么样，我最常做的几件事”。
2. **轻点 = 最常用动作，长按 = 详细控制**：点灯就是开关，长按弹出亮度/色温面板。
3. **状态永远可信**：离线设备置灰，指令发出到确认之间显示 pending 动画，失败自动回滚并提示。
4. **大触控区域**：卡片最小 88×88pt，墙面平板单手也能点。
5. **深色优先**：夜间不刺眼；跟随系统主题，可手动切换。

### 6.2 信息架构
```text
底部 Tab
├── 首页 Home
│   ├── 顶部状态条：问候语 / 时间 / 室外天气(weather.*) / HA 连接状态点
│   ├── 场景快捷行：回家 · 离家 · 睡眠 · 观影（横向滑动）
│   ├── 常用设备 (favorite: true)
│   └── 房间概览卡：房间名 + 温湿度 + “3 盏灯亮着”
├── 房间 Room/:id          按房间列出全部设备卡片
├── 场景 Scenes            场景列表 + 一键执行
├── 动态 Activity          最近操作与自动化执行记录（谁/什么规则/何时/结果）
└── 设置 Settings          主题、Kiosk 模式、设备排序、关于/版本
```

### 6.3 卡片组件（按能力区分）
| 组件 | 轻点 | 长按 / 详情 |
|---|---|---|
| `SwitchTile` | 切换 | — |
| `LightTile` | 切换 | 亮度滑杆 + 色温滑杆 + 预设 |
| `ClimateTile` | 打开详情 | 大号温度环 + 模式切换 |
| `CoverTile` | 开/停/关 三段按钮 | 开合度滑杆 |
| `SensorTile` | 打开详情 | 24h 曲线 (uPlot) |
| `SceneChip` | 执行场景 | 查看包含哪些动作 |

### 6.4 交互状态机（每个可控设备）
```text
idle ──点击──▶ pending (乐观更新 UI, 发送指令)
pending ──收到匹配的 state 推送──▶ idle
pending ──后端返回错误 / 5s 超时──▶ 回滚到原状态 + Toast 报错
任意 ──available=false──▶ offline (置灰, 禁止点击)
```
滑杆类控件发送时做 **节流（~200ms）**，松手时再发一次最终值，避免刷爆 HA。

### 6.5 Kiosk 模式（墙面平板）
- URL 参数 `?kiosk=1&room=living_room`：隐藏 Tab、锁定房间、保持屏幕常亮（Wake Lock API）。
- 无操作 60s 后进入时钟/温湿度屏保，夜间自动调暗。

### 6.6 PWA
- `vite-plugin-pwa` 生成 Service Worker：静态资源缓存优先，**API 和 WS 不缓存**。
- 离线打开时显示上次快照，并在顶部标明“离线 · 数据可能过期”。

---

## 🆕 7. 接口契约

### 7.1 REST（前缀 `/api`，均需鉴权）
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/rooms` | 房间列表（含排序、图标） |
| GET | `/devices` | 全部设备当前业务状态 |
| GET | `/devices/{alias}` | 单设备 |
| POST | `/devices/{alias}/actions/{action}` | 执行动作，body 为参数，如 `{"brightness": 60}` |
| GET | `/devices/{alias}/history?hours=24` | 透传 HA `history/history_during_period` 并降采样 |
| GET | `/scenes` / POST `/scenes/{id}/run` | 场景 |
| GET | `/activity?limit=50` | 操作与自动化日志 |
| GET | `/health` | 后端与 HA 连接状态 |
| GET | `/camera/{alias}` | 代理 HA `camera_proxy`（HA Token 不出后端） |

### 7.2 前端 WebSocket `/ws` 消息
```jsonc
// 服务端 → 客户端
{"type": "snapshot", "devices": {...}, "rooms": [...], "ha_connected": true}  // 连接后首条
{"type": "device_update", "alias": "living_room.main_light", "state": {...}}
{"type": "connection", "ha_connected": false}
{"type": "activity", "item": {...}}
{"type": "action_result", "request_id": "abc", "ok": false, "error": "timeout"}

// 客户端 → 服务端（控制也可以走 WS，延迟更低）
{"type": "action", "request_id": "abc", "alias": "...", "action": "toggle", "params": {}}
```
客户端每次重连都以 `snapshot` 为准，整体覆盖本地 store。

### 7.3 HA 侧 WebSocket 协议要点（实现 `ha_client.py` 用）
1. 连上后收到 `auth_required` → 发送 `{"type":"auth","access_token":...}` → 等待 `auth_ok`。
2. 每条命令带**自增 `id`**，用 `dict[id, Future]` 匹配响应。
3. 订阅优先用 `subscribe_entities`（可传 `entity_ids` 白名单），首条消息就是全量状态，之后是压缩增量（`a` 新增 / `c` 变更 / `r` 移除）。这天然解决了“重连后补全量”和“过滤高频实体”两个问题。备选方案是 `subscribe_events: state_changed` + `get_states`。
4. 每 30s 发一次 `{"type":"ping"}`，10s 内没收到 `pong` 就判定断线并重连。
5. 重连采用指数退避（1s → 2s → … 上限 60s，带抖动）；重连期间向前端广播 `ha_connected=false`。

### 7.4 指令执行
- `call_service` 设 5s 超时。超时或报错时写 activity 日志，并通过 `action_result` 通知前端回滚。
- 对同一设备的连续指令只保留最后一条（合并/去抖），避免滑杆造成指令风暴。

### 7.5 自动化防回环
- 每次 `call_service` 时记录返回的 `context.id` → 来源（用户 / 规则名）。
- 状态事件到达时，用 `context.id` 判断“这是哪条规则引起的”，规则可以声明 `ignore_self=True`。
- 这也让 Activity 页能显示“灯被 **规则:日落开灯** 打开”，而不只是“灯被打开”。物理按键引起的变化 `context.user_id` 为空，可标记为“手动/物理”。

---

## 🆕 8. 自动化写法约定

```python
from app.automations.base import on_state, on_time, sun, debounce
from app.core import devices as d

@on_state("entrance.door", to=True)
@debounce(seconds=2)
async def door_open_light(ev):
    if sun.is_down() and not d["entrance.light"].on:
        await d["entrance.light"].turn_on(brightness=40)

@on_time(sun_offset="sunset", minutes=-15)
async def evening_lights():
    await scenes.run("evening")
```
- 规则只能通过业务别名操作设备（遵守 §10.2）。
- 每条规则执行时都会写一条 activity 日志，异常会被捕获，不会影响其他规则。
- 提供全局开关 `/api/automations/{name}/enable`，方便临时停用某条规则。

---

## 9. 分阶段实施计划 (Roadmap)

### Phase 1: 基础设施与 Headless HA 就绪（0.5 天）
- [x] 编写 `docker-compose.yml` 启动 Home Assistant（`network_mode: host`，方便局域网设备自动发现）。
- [x] 在 HA 中安装必要插件（HACS、Xiaomi Miot Auto、Zigbee2MQTT 等），完成核心设备配对。（用户真实 HA 已有设备；HACS/插件安装由用户在 HA 内自理）
- [x] 🆕 在 HA 里把设备分配到**区域 (Area)**，供后续自动生成映射。
- [x] 生成 `Long-Lived Access Token`，用 `curl` 验证 REST API 能正常开关灯。
- [x] 🆕 准备一个开发用 HA 实例并启用 `demo:` 集成，没有真实设备也能开发前后端。
- **验收：** `curl` 能控制一盏真实的灯；demo 实例里能看到虚拟灯/空调/传感器。

### Phase 2: Python 核心后端与状态同步（1.5–2 天）
- [x] FastAPI 骨架 + `lifespan` 启动 HA 连接任务。
- [x] `ha_client.py`：鉴权、`subscribe_entities`、ping/pong 心跳、指数退避重连、`call_service` 请求/响应匹配。
- [x] `mapper.py` + `capabilities.py`：HA 原始状态 → §5.2 业务模型。
- [x] 🆕 `gen_devices.py` 生成 `devices.yaml` 草稿并人工整理。
- [x] REST 控制接口 + `/health`。
- [x] 🆕 `fake_ha.py` + 单元测试：鉴权失败、断线重连、增量合并、指令超时。
- **验收：** 拔掉 HA 容器再启动，后端 60s 内自动恢复且状态正确；**后端自身开销 P95 < 50ms**（客户端总延迟减去后端→HA 耗时）。
  - 2026-12-02 实测：后端开销约 5–30ms ✅；端到端局域网 P95 为 304–484ms，主要受设备本身（Wi-Fi 灯、插座）拖累，由前端乐观更新兜底体验。HA 重启恢复 12.4s ✅。

### Phase 3: 自动化规则引擎（1 天）
- [x] `event_bus.py` + `automations/base.py`（`@on_state` / `@on_time` / `@debounce`）。
- [x] 集成 APScheduler，日出日落基于 `sun.sun`。
- [x] 🆕 context 追踪与防回环。
- [x] 编写 2–3 条高频规则 + 对应测试（用 fake_ha 驱动状态变化）。
- **验收：** 规则在 fake_ha 下能稳定触发和不触发；Activity 日志能正确标出触发来源。

### Phase 4: 前端 UI（2–3 天）
- [ ] 🆕 先出低保真线框（首页 / 房间 / 灯光详情 / 空调详情），确认交互后再写代码。
- [ ] Vite + Vue3 + ui-sdk 骨架，设计变量（`tokens.css`），深浅色主题。
- [ ] WS 客户端：snapshot/增量、自动重连、连接状态指示。
- [ ] 卡片组件（§6.3）+ 乐观更新状态机（§6.4）。
- [ ] 场景页、Activity 页、传感器曲线。
- [ ] PWA manifest + Service Worker，iOS / Android 添加到桌面验证。
- [ ] 🆕 Kiosk 模式（§6.5）。
- **验收：** 手机冷启动到可操作 < 1.5s；断网时显示离线提示，恢复后自动同步；Lighthouse PWA 检查通过。

### 🆕 Phase 3 补充（参考 AppDaemon / homeassistant_python_typer，2026-12-02 确定；Phase 3 测试通过后立即做）
- [x] **规则内读取一致性**：每次规则执行时，`ctx.devices` 读的是触发那一刻的状态快照，执行过程中不会变化；需要最新值时显式调用 `ctx.refresh()`。
- [x] **`for_` 跨重启续时**：后端启动或重连时，如果状态已经满足条件，就按 HA 的 `last_changed` 算出剩余时间继续计时，不从零开始（参考 AppDaemon `immediate`）。
- [x] **可复用约束**：`@only_between(start, end)` 支持跨午夜，以及 `sunrise`/`sunset` 加减偏移；另有 `@only_days(...)`、`@only_if(alias, value)`（例如访客模式），以及在家/离家条件，用来替换 `evening_scene` 里的占位条件。

### 🆕 自动化待办（Backlog，排期另定）
- [x] **规则内等待**：`await ctx.wait_for(alias, to=..., timeout=...)`，用来写“开灯后 N 分钟内无人就关”这类连续逻辑（参考 AppDaemon `wait_state`）。
- [x] **HA 原生触发器**：`@on_ha_trigger({...})` 底层使用 WS `subscribe_trigger`，由 HA 负责判断触发条件，覆盖无线按钮、Zigbee/MQTT 设备事件、区域进出、模板条件；重连后需要重新订阅（参考 py-ha-ws-client）。如果家里有无线按钮或 Zigbee 设备，优先做这一项。
  - 协议（已核对 py-ha-ws-client 源码）：发送 `{"id":N,"type":"subscribe_trigger","trigger":{原样的 HA trigger}}`，返回 `{"type":"event","id":N,"event":{"variables":{"trigger":{...,"to_state":...}}}}`；退订用 `unsubscribe_events {subscription:N}`。
  - 吸取的教训：重连后要**逐条**重新订阅，每收到一条确认就立刻登记新 id。不要等全部订阅完成才整体替换映射表，否则这段时间内到达的事件会被静默丢弃（py-ha-ws-client 就有这个问题）。规则持有稳定的订阅句柄，句柄内部的 id 可以原地更新。重连过程中，尚未完成的请求直接失败，不做重放。
- [x] **类型生成**：从 `devices.yaml` 生成 Python 的 `Literal` 别名，以及按设备类型区分的 DeviceView 类型（写规则时有自动补全和类型检查），同时生成前端的 TS 类型。测试中加一项检查：规则引用了不存在的别名就失败。输出按名称排序，保证每次生成结果稳定（参考 homeassistant_python_typer）。
- [x] **随机抖动**：`@on_time(..., jitter_minutes=N)`，用于离家时模拟有人在家（参考 AppDaemon `random_start`/`random_end`）。
- [x] **规则热重载**：开发模式下监听规则文件，有改动就重新加载受影响的规则，不必重启后端（参考 AppDaemon app reload）。
- 刻意不采用：AppDaemon 的“每个应用独占一个线程”模型和持久化命名空间（我们使用 asyncio，每条规则单独设超时，持久化统一用 SQLite）。

### 🆕 Phase 3.5: 整合 Feyree 充电桩服务（方案 A，2026-12-02 确定；Phase 3 完成后开始，约 1–1.5 天）
**背景：** 用户已有独立项目 `/workspace/feyree-ev-charger`。它是 FastAPI + React PWA，通过 TinyTuya 在局域网直连 feyree-4.3 充电桩（独占设备唯一的 TCP 连接，只能单 worker 运行），并提供 TNB 分时电价计费、BYD 车辆电量读取、充到目标 SoC 自动停充等功能。HA 中的 `feyree_4_3_*` 实体来自 Tuya **云**集成，功能有限，不作为控制通道。

**方案 A：把充电桩服务当作第二个“驱动”**
- 充电桩服务**原样独立运行**，业务规则（继电器防抖、单连接、自动停充、计费）全部留在那边，hub 不重复实现。它已支持 `API_TOKEN`，hub 以服务令牌接入，**原仓库预计不需要修改**；如确需修改，须先经用户同意。
- [x] 后端引入**驱动层抽象**（`app/drivers/`）：`HADriver`（现有 ha_client）和 `FeyreeDriver` 两种。`devices.yaml` 的设备可以写 `source: feyree`，默认 `source: ha`。状态中心、事件总线、origin 追踪、activity 日志对所有驱动统一处理。
- [x] `FeyreeDriver`：订阅充电桩服务的 `/ws`（处理 snapshot、state、log 等事件）；通过 REST 发送控制指令（`/api/charge/start|stop|current|schedule|duration-limit`、`/api/vehicle/target`）；断线后指数退避重连，期间对应设备 `available=false`。
- [x] 新增设备类型：
  - `ev_charger`：状态包括 status、power_kw、current_a、current_limit_a、session_energy_kwh、charge_duration_s、schedule、faults；动作包括 start、stop、set_current、schedule、cancel_schedule、set_duration_limit；
  - `vehicle`：状态包括 soc、range_km、target_soc、charging；动作只有 set_target_soc。
  - 充电桩返回的 429（防抖）映射为新的错误码 `rate_limited`。
- [x] 自动化示例：谷时（22:00）自动开始充电；Peak 时段开始充电时提醒；达到目标 SoC 后推送通知。
- [ ] 前端：新增 `EVChargerTile`（状态、功率、一键启停用滑动确认、电流档位）和车辆电量卡片。电价、车辆设置、DP 调试等深度功能先**跳转到充电桩自身的 UI**。`FRONTEND_BRIEF.md` 同步更新。
- [x] 部署：`docker-compose.yml` 加入充电桩服务，只在内网可达，令牌通过 `.env` 注入。
- [x] 测试：用模拟的充电桩服务做驱动单元测试；端到端测试使用充电桩项目自带的 `MOCK_MODE=true`。**真实充电桩不在控制测试范围内**（见 CLAUDE.md 黑名单）。
- **验收：** 在 Mock 模式下，hub 能显示和控制充电桩，并能读取和设置车辆目标电量；充电桩服务重启后，hub 能自动恢复连接；HA 侧的功能不受影响。

### Phase 5: 远程访问、安全与上线（0.5–1 天）
- [ ] 宿主机和手机部署 Tailscale，验证外网访问。
- [ ] 🆕 前端鉴权（§10.6）、HA 端口加固。（后端设备令牌 + Tailscale 身份已完成；前端配对 UI 见 FRONTEND_BRIEF §13.3；防火墙规则已写进 backend/README，待用户应用）
- [ ] 🆕 备份：`config/`、HA 的 `/config`、SQLite 每日打包。（`scripts/backup.py` 已完成并测试；定时任务待用户在宿主机配置）
- [ ] 🆕 家人试用一周，收集反馈并调整卡片排序和场景。

---

## 10. 关键工程细节与避坑清单

1. **物理降级优先：** 灯光与基础开关保留物理按键直控，确保宿主机重启或代码报错时不影响家人正常生活。
2. **严禁硬编码 Entity ID：** 所有业务代码与前端一律只认业务别名（`devices.yaml` 或经 §5.4 发现添加的设备），未来更换硬件品牌只需改一行配置。
3. **过滤无效高频事件：** 部分电量/功率传感器每秒上报多次数据。🆕 优先在 `subscribe_entities` 时传入白名单，从源头过滤；对需要展示的高频传感器，在后端按 1–5s 节流后再推给前端。
4. **指令幂等与超时：** 调用 HA 时设合理超时（5 秒），并在日志中记录失败响应，方便排查特定设备离线问题。
5. 🆕 **自动化单点风险：** HA 自动化引擎已弃用，后端挂掉 = 所有自动化停止。对策：容器设 `restart: unless-stopped`，并加 Docker healthcheck（`/health`）；**安全相关的逻辑（如漏水关阀）建议留在设备本地或 HA 原生自动化中**，不完全依赖自研后端。
6. 🆕 **前端访问鉴权：** HA Token 只存在后端 `.env` 中，永远不下发给前端。前端用独立的长期设备令牌（每台手机/平板一个，可在设置页吊销），或依赖 Tailscale 身份（`tailscale serve` + `Tailscale-User-Login` 头）。
7. 🆕 **HA 端口加固：** `network_mode: host` 会把 8123 暴露在整个局域网。建议用防火墙只允许后端所在主机和管理员设备访问。
8. 🆕 **HA 数据库膨胀：** 在 `recorder` 里配置 `purge_keep_days: 10`，并 `exclude` 不需要历史的高频实体，避免 SD 卡/磁盘被写爆。
9. 🆕 **时区一致：** HA、后端容器、前端都使用 `Asia/Kuala_Lumpur`（或家里实际时区），否则定时任务会偏移。
10. 🆕 **版本固定：** HA 镜像锁定具体版本号，不用 `latest`；升级前先在 demo 实例上跑一遍后端测试（WebSocket API 偶尔会有破坏性变更）。
11. 🆕 **可观测性：** 结构化日志（JSON），并记录 HA 断线次数、指令失败率、规则执行耗时；`/health` 里返回最近一次 HA 事件的时间。

---

## 🆕 11. 待决定事项
- [x] 前端框架：**Vue 3**（2026-12-02 确定），组件库 ui-sdk。
- [ ] 家里是否有摄像头 / 门锁，需要单独的卡片和更严格的确认交互（如门锁需二次确认）。
- [ ] 是否需要多用户区分（Activity 中显示“谁操作的”）——如需要，采用每设备令牌方案。
- [ ] 是否接入语音（HA Assist / 小爱 / Siri 快捷指令调用后端 REST）。

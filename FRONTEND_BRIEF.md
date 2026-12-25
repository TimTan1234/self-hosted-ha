# 前端开发任务书 (FRONTEND_BRIEF.md)

> 给负责前端的 agent。本文件是自包含的，按顺序读完再动手。
> 有冲突时的优先级：`CLAUDE.md`（工作规则） > 本文件（前端的具体要求） > `PLAN.md`（总体规划）。
> 文中所有接口示例都是 2026-12-02 用真实后端跑出来的响应，不是凭空设计的。
> 修订：2026-12-02 v2 —— 新增 fan 类型、`set_target_temp_range`、`actions` 按设备能力过滤、`/health` 的 degraded 状态；用真实 HA 核实了消息顺序。
> 修订：2026-12-02 v3 —— 新增 §13 增量任务：充电桩/车辆卡片、自动化页、设备配对与吊销、新错误码。已完成 M0–M5 的部分不需要重做，只做 §13。

---

## 0. 开工前必读
1. `/workspace/self-hosted-ha/CLAUDE.md`：工作规则，必须遵守。
2. `/workspace/self-hosted-ha/PLAN.md`：§1 目标、§5 设备能力模型、§6 前端 UI 设计、§7 接口契约。
3. 本文件全文。
4. 后端代码（只读，**不许修改**）：`backend/app/api/routes.py`、`backend/app/api/ws.py`、`backend/app/core/capabilities.py`。

---

## 1. 产品背景
- 这是一个家庭智能家居控制面板。后端（FastAPI）已经把 Home Assistant 的设备抽象成统一的“业务设备”，前端**只和我们自己的后端通信，永远不直接访问 HA**。
- 用户是家庭成员，不懂技术。主要有两种使用形态：
  - **手机 PWA**：竖屏，单手操作，添加到桌面后像 App 一样使用。
  - **墙面平板 Kiosk**：横屏，固定显示某个房间，常亮，远处也能看清。
- 体验目标（PLAN §1.1）：打开后 1 秒内看到状态，点击后 300ms 内有视觉反馈，界面显示的状态必须可信。
- 界面语言：**简体中文**。

---

## 2. 硬性规则
| 规则 | 说明 |
|---|---|
| 工作目录 | 只在 `frontend/` 下创建和修改文件。`backend/`、`config/`、`PLAN.md`、`CLAUDE.md` 一律不改。发现后端有问题就写进汇报（见 §12），不要自己修。 |
| 依赖 | 只装在 `frontend/package.json`。仓库根目录的 `package.json` / `node_modules` 不要碰、不要删，由总指挥处理。 |
| 权限 | **权限被拒绝时必须停下来报告**，不要换一种方式绕过。 |
| Git | 不 commit，不 push。 |
| 长时间运行的进程 | 开发服务器可以启动，但汇报前必须全部关掉。 |
| 设计确认点 | **M0 设计方向完成后必须停下**，把方向和线框交给用户确认后才能写实现代码（见 §10）。 |
| 如实汇报 | 没做完、没验证、偏离本文件的地方都要写明。 |

---

## 3. 必须使用的 Skill
| Skill | 什么时候用 | 要求 |
|---|---|---|
| **impeccable** | M0 定设计方向（`shape`）、建立 `DESIGN.md`（`init`）；M5 做 `critique` / `audit` / `polish` / `harden` | 主导设计。这是“日常控制面板”类界面，按它的 Operate 模式来：精准、克制，不追求炫技。它第一次运行会下载一个可执行文件，用户已经知情。 |
| **frontend-design** | M0 | 辅助审美参考：字体、配色，避免做成模板感 |
| **ui-sdk** | 写任何组件之前 | 组件优先用 `@ui-sdk/vue`；ui-sdk 没有的组件按它的规范自建；用它的方法测试键盘、焦点和 ARIA |
| **modern-web-guidance** | 写任何 HTML/CSS/客户端 JS 之前，**必须先查** | 尤其是这些主题：深色模式、dialog/popover（长按弹出的面板）、滑杆和表单、View Transitions、Wake Lock、PWA/Service Worker、CWV（LCP/INP/CLS） |

如果你的环境里看不到某个 skill，先报告，不要跳过它。

---

## 4. 技术栈（已经定了，不要更换）
- **Vue 3**（`<script setup>` + TypeScript strict）+ **Vite**
- **Pinia**（状态管理）、**Vue Router**
- **ui-sdk**：`@ui-sdk/core` + `@ui-sdk/vue`（当前是 `0.1.0-beta.23`，版本要锁定）
- **vite-plugin-pwa**（manifest + Service Worker）
- 样式：用 CSS 自定义属性做设计变量（`src/styles/tokens.css`）。要不要叠加 Tailwind，由你在 M0 根据 ui-sdk 的样式方案决定，并写明理由。
- 图标：`@mdi/js`。后端返回的 `icon` 字段格式是 `mdi:xxx`，也可能是 `null`，为 `null` 时按设备类型用默认图标。
- 图表：`uPlot`（传感器 24 小时曲线）
- 测试：**Vitest**（单元测试，重点测 store 和状态机）+ **Playwright**（冒烟测试和截图）
- 包管理：npm，Node 用系统自带的版本（`/usr/bin/node`）

目录结构参照 PLAN §4：
```text
frontend/
├── index.html, vite.config.ts, tsconfig.json, package.json
├── public/            # 图标、manifest 资源
└── src/
    ├── api/           # http.ts（REST）、ws.ts（WS 客户端，带重连）、types.ts（下文 §6 的类型）
    ├── stores/        # devices / rooms / scenes / connection / activity / ui
    ├── components/
    │   ├── tiles/     # SwitchTile / LightTile / ClimateTile / CoverTile / FanTile / SensorTile / BinarySensorTile / SceneChip
    │   └── sheets/    # 长按或点击后弹出的详细控制面板
    ├── views/         # Home / Room / Scenes / Activity / Settings / Login
    ├── composables/   # useLongPress、useThrottle、useWakeLock、useOptimistic …
    └── styles/tokens.css
```

---

## 5. 开发环境
没有真实的 HA，用模拟 HA 加真实后端组成本地开发环境：
```bash
cd /workspace/self-hosted-ha/backend
.venv/bin/python tests/dev_stack.py          # 后端 http://127.0.0.1:8000，令牌 dev-token
```
启动后 13 个设备全部在线，传感器会自动漂移，后院移动传感器偶尔会触发；窗帘执行开或关时，会先进入约 2 秒的 `opening`/`closing` 中间状态（`moving: true`）。
可选参数：`--no-simulate`（关闭自动漂移）、`--memory-db`（不写入 `backend/data/dev.db`）、`--port`、`--ha-port`、`--charger-port`（默认 8125）。
充电桩：同一进程内启动模拟充电桩（`127.0.0.1:8125`），后端的 `FEYREE_URL` 指向它。仓库 `config/devices.yaml` 不变，dev_stack 只在临时副本中加入房间 `garage`（车库）和两个设备：`garage.charger`（充电桩，`ev_charger`）、`garage.car`（车辆，`vehicle`）。两者启动后在线。充电桩动作（启停、电流、预约等）一律应答 `ok` 并记录；桩的状态和车辆数据不会自动变化，用下面的 `/_dev/feyree/*` 手动推送。

模拟 HA 监听 `127.0.0.1:8124`，提供调试接口，**参数只能放在 query string 里**，完整说明见 `backend/tests/dev_stack.py` 的模块文档：
```bash
curl -X POST http://127.0.0.1:8124/_dev/drop                                   # 模拟 HA 重启：前端应显示“中枢离线”，约 1s 后自动恢复
curl -X POST -G --data-urlencode 'entity_id=light.bed_light' --data-urlencode 'state=on' \
     --data-urlencode 'attrs={"brightness":40}' http://127.0.0.1:8124/_dev/set_state   # 模拟按下物理开关
curl -X POST 'http://127.0.0.1:8124/_dev/fail_next_call?times=1'               # 下一条指令失败（ha_error），前端应回滚状态并提示
curl -X POST 'http://127.0.0.1:8124/_dev/accepting?enabled=0'                  # HA 持续宕机；改成 enabled=1 即恢复
curl http://127.0.0.1:8124/_dev/status
```
模拟充电桩 `127.0.0.1:8125`（JSON 请求体，`Content-Type: application/json`）：
```bash
curl -X POST -H 'Content-Type: application/json' -d '{"status":"charging","power_kw":3.6,"current_a":16}' \
     http://127.0.0.1:8125/_dev/feyree/state          # 推送充电桩状态（部分字段即可）
curl -X POST -H 'Content-Type: application/json' -d '{"reading":{"soc":70,"range_km":240,"charging":"charging"}}' \
     http://127.0.0.1:8125/_dev/feyree/vehicle        # 推送车辆状态（reading 整体替换）
curl -X POST -H 'Content-Type: application/json' -d '{"status":429}' http://127.0.0.1:8125/_dev/feyree/fail_next
                                                     # 下一条充电桩指令返回 429（前端应显示“稍后再试”）；可加 "times"，默认 1，null 为直到清除
curl -X POST http://127.0.0.1:8125/_dev/feyree/clear_failures   # 清除所有待执行的失败
curl -X POST http://127.0.0.1:8125/_dev/feyree/drop             # 充电桩服务重启：后端应自动重连
curl -X POST -H 'Content-Type: application/json' -d '{"on":false}' http://127.0.0.1:8125/_dev/feyree/accepting
                                                     # 充电桩离线：握手返回 403，两个车库设备变为离线；{"on":true} 恢复
curl http://127.0.0.1:8125/_dev/feyree/status                   # 当前状态、车辆、是否接受连接、最近 20 条请求
```
注意：这里的 `entity_id` 是 HA 实体 ID，只用于调试，前端代码里**不能出现**。实体 ID 和 alias 的对应关系见 `config/devices.yaml`。

**后端没有开 CORS**，所以开发时必须用 Vite 代理，前端代码里一律使用相对路径：
```ts
// vite.config.ts
server: { proxy: {
  '/api':    'http://127.0.0.1:8000',
  '/health': 'http://127.0.0.1:8000',
  '/ws':     { target: 'ws://127.0.0.1:8000', ws: true },
}}
```
生产环境中，前端静态文件和后端部署在同源下（反向代理或由后端托管），这部分由总指挥后续安排。

---

## 6. 接口契约（以真实响应为准）

### 6.1 鉴权
- 所有 `/api/*` 请求和 `/ws` 都需要令牌：
  - REST 请求带请求头 `Authorization: Bearer <token>`；
  - WS 在 URL 上带 `?token=<token>`（浏览器的 WebSocket 无法设置请求头）。
- 没有令牌或令牌错误时，REST 返回 **401**，WS 握手被拒（HTTP 403）。
- `GET /health` 不需要令牌。
- 前端处理方式：
  - 首次打开时进入 **Login 页**，让用户输入设备令牌，用 `GET /api/rooms` 验证；
  - 验证通过后存进 `localStorage`；
  - 之后任何请求收到 401，都清除令牌并回到 Login 页。
- 也支持通过 URL 参数 `?token=xxx` 一次性写入令牌（方便给墙面平板配置），写入后要把参数从地址栏里去掉。

### 6.2 REST（路径前缀 `/api`）
| 方法 | 路径 | 返回 |
|---|---|---|
| GET | `/health`（无前缀，无需鉴权） | `{status: 'ok'|'degraded', ha_connected, ha_auth_failed, ha_version, last_ha_event, ha_reconnects, ha_disconnects, ha_last_error, calls_total, calls_failed, devices, uptime_s}` |
| GET | `/api/rooms` | `Room[]`，已按 `order` 排好序 |
| GET | `/api/devices` | `Record<alias, Device>` |
| GET | `/api/devices/{alias}` | `Device`；不存在时返回 404 |
| POST | `/api/devices/{alias}/actions/{action}` | 请求体就是 params（JSON 对象，没有参数时传 `{}`），返回 `ActionResult` |
| GET | `/api/devices/{alias}/history?hours=24` | `{alias, hours, points}`：数值型传感器的 `points` 为 `[{t: epoch秒, v: number}]`（约每 15 分钟一个点，最后一个点是当前值）；非数值设备为 `[{t, s: string}]`。`hours` 的范围是 (0, 720]，超出返回 422；接口不可用时返回 502，UI 要降级为“暂无历史数据” |
| GET | `/api/scenes` | `Scene[]` |
| POST | `/api/scenes/{id}/run` | `{ok, scene, results: ActionResult[]}`。**场景只能通过 REST 执行**，WS 不支持 |
| GET | `/api/activity?limit=50` | `ActivityItem[]`，按时间倒序 |
| GET | `/api/camera/{alias}` | 图片（当前配置里没有摄像头，这一项不做） |

### 6.3 类型（直接写进 `src/api/types.ts`）
```ts
export type DeviceType = 'switch' | 'light' | 'climate' | 'cover' | 'fan' | 'sensor' | 'binary_sensor' | 'media_player' | 'camera'

export interface Room { id: string; name: string; icon: string | null; order: number }

interface DeviceBase {
  alias: string            // 例如 "living_room.ceiling_light"；前端唯一认可的设备标识
  name: string             // 中文显示名
  room: string             // 对应 Room.id
  type: DeviceType
  favorite: boolean        // 是否显示在首页“常用”
  icon: string | null      // "mdi:xxx" 或 null
  options: Record<string, unknown>   // 例如 {temp_range:[16,30]}、{precision:1, history:true}
  actions: string[]        // 按 HA supported_features 过滤后的、该设备**实际支持**的动作。UI 只渲染这里列出的控件（例如没有 set_position 的窗帘不显示开合度滑杆）；后端会以 400 unknown_action 拒绝不在列表里的动作
  available: boolean       // 为 false 时卡片置灰且不可操作，下面各类型字段都是 null 或默认值
  last_changed: string | null        // ISO 8601
  pending: boolean         // 后端永远返回 false；前端用自己的乐观更新状态覆盖
}
export interface SwitchDevice extends DeviceBase { type: 'switch'; on: boolean }
export interface LightDevice extends DeviceBase {
  type: 'light'; on: boolean
  brightness: number | null          // 0-100；灯关着时为 null
  color_temp_k: number | null; rgb: [number, number, number] | null
  min_color_temp_k: number | null; max_color_temp_k: number | null
  color_modes: string[]              // 包含 'color_temp' 才显示色温滑杆；包含 'hs'/'rgb' 等才显示颜色选择
}
export interface ClimateDevice extends DeviceBase {
  type: 'climate'
  mode: string | null                // off/heat/cool/auto/dry/fan_only/heat_cool
  current_temp: number | null; target_temp: number | null
  target_temp_low: number | null; target_temp_high: number | null   // heat_cool 模式下使用
  fan_mode: string | null; hvac_action: string | null              // hvac_action 取值如 cooling/heating/idle/off
  modes: string[]; fan_modes: string[]; min_temp: number | null; max_temp: number | null
}
export interface CoverDevice extends DeviceBase {
  type: 'cover'; position: number | null   // 0 表示全关，100 表示全开；为 null 表示不支持设置位置
  moving: boolean; state: string | null     // open/closed/opening/closing；opening/closing 超过 60s 未变化时后端会给 moving=false（防止卡在“移动中”）
}
export interface FanDevice extends DeviceBase {
  type: 'fan'; on: boolean
  percentage: number | null          // 0-100 风速
  percentage_step: number | null     // 档位步进，例如 33.33 表示 3 档；滑杆应按此吸附
  preset_mode: string | null; preset_modes: string[]
  oscillating: boolean | null        // null 表示不支持摇头
  direction: 'forward' | 'reverse' | null
}
export interface SensorDevice extends DeviceBase { type: 'sensor'; value: number | string | null; unit: string | null; device_class: string | null }
export interface BinarySensorDevice extends DeviceBase { type: 'binary_sensor'; active: boolean; device_class: string | null }
export type Device = SwitchDevice | LightDevice | ClimateDevice | CoverDevice | FanDevice | SensorDevice | BinarySensorDevice | DeviceBase

export interface ActionResult {
  ok: boolean; alias: string; action: string
  error: ErrorCode | null; message: string | null
  context_id: string | null
  superseded: boolean     // 为 true 表示这条指令被同一设备上更新的指令取代了（滑杆连续拖动时会出现），不算失败
}
export type ErrorCode = 'unknown_device' | 'unknown_scene' | 'unknown_action' | 'invalid_params'
                      | 'ha_unavailable' | 'ha_error' | 'timeout' | 'internal'
                      | 'rate_limited' | 'driver_unavailable' | 'driver_error'   // v3

export interface History { alias: string; hours: number; points: ({ t: number; v: number } | { t: number; s: string })[] }

export interface Scene { id: string; name: string; icon: string | null; actions: { device: string; action: string; params: Record<string, unknown> }[] }

export interface ActivityItem {
  id: number; ts: string
  kind: 'action' | 'scene' | string
  source: string          // "user:<令牌名>" | "scene:<场景id>" | "rule:<规则名>"（Phase 3 之后才有）
  alias: string | null; action: string; params: Record<string, unknown>
  ok: boolean; error: string | null; message: string | null
  context_id: string | null; latency_ms: number | null
}
```

### 6.4 各类型的动作和参数
| type | action | params |
|---|---|---|
| switch | `turn_on` / `turn_off` / `toggle` | — |
| light | `turn_on` | 可选：`brightness` (0-100)、`color_temp_k` (1000-40000)、`rgb` ([r,g,b]) |
| light | `turn_off` / `toggle` | — |
| light | `set_brightness` | `{brightness: 0-100}`；传 0 等于关灯 |
| light | `set_color_temp` | `{color_temp_k}` |
| climate | `set_mode` | `{mode}`，取值必须在 `modes` 中 |
| climate | `set_target_temp` | `{temperature}`，范围取 `options.temp_range`，没有时用 `min_temp`/`max_temp`；`heat_cool` 等区间模式下会被 400 拒绝 |
| climate | `set_target_temp_range` | `{target_temp_low, target_temp_high}`（low ≤ high），用于 `heat_cool` 模式 |
| climate | `set_fan_mode` | `{fan_mode}`，取值必须在 `fan_modes` 中 |
| cover | `open` / `close` / `stop` | — |
| cover | `set_position` | `{position: 0-100}` |
| fan | `turn_on` | 可选：`percentage`、`preset_mode` |
| fan | `turn_off` / `toggle` | — |
| fan | `set_percentage` | `{percentage: 0-100}`（滑杆，按 `percentage_step` 吸附） |
| fan | `set_preset_mode` | `{preset_mode}`，取值在 `preset_modes` 中 |
| fan | `oscillate` | `{oscillating: boolean}` |
| fan | `set_direction` | `{direction: 'forward' \| 'reverse'}` |
| sensor / binary_sensor | 无 | — |

> 上表是“全集”；某个设备实际可用的动作以它的 `actions` 字段为准。

### 6.5 错误码与 HTTP 状态码，以及前端的提示文案
| error | HTTP | 提示文案（可以润色） |
|---|---|---|
| `unknown_device` / `unknown_scene` | 404 | 设备不存在，请刷新 |
| `unknown_action` / `invalid_params` | 400 | 操作无效（这类错误说明前端有 bug，开发环境下要打印到 console） |
| `ha_unavailable` | 503 | 智能家居中枢未连接 |
| `ha_error` | 502 | 设备执行失败（可附上 message） |
| `timeout` | 504 | 设备没有响应 |
| `internal` | 500 | 系统错误 |
| `rate_limited` | 429 | 充电桩正在保护继电器，请稍后再试（v3） |
| `driver_unavailable` | 503 | 充电桩服务未连接（v3） |
| `driver_error` | 502 | 充电桩执行失败（可附上 message）（v3） |

### 6.6 WebSocket `/ws?token=…`
服务端发给客户端的消息：
```jsonc
{"type":"snapshot","devices":{alias: Device},"rooms":Room[],"ha_connected":true}   // 每次连接成功后发的第一条消息
{"type":"device_update","alias":"living_room.ceiling_light","state":Device}       // state 是完整的设备对象，直接整体替换
{"type":"connection","ha_connected":false}                                       // 后端与 HA 之间的连接状态（不是浏览器和后端之间的）
{"type":"activity","item":ActivityItem}
{"type":"action_result","request_id":"r1","ok":true,"error":null,"message":null,"superseded":false}
{"type":"pong"}
{"type":"error","error":"invalid_message"|"unknown_message_type","request_id"?:string}
```
客户端发给服务端的消息：
```jsonc
{"type":"action","request_id":"<uuid>","alias":"...","action":"toggle","params":{}}
{"type":"ping"}
```
实测顺序（真实 HA 2025.1 / 2026.11 均如此）：HA 先推状态再回结果，所以前端通常先收到 `device_update`，再收到 `activity` 和 `action_result`。**仍不要依赖顺序**，状态机必须两种顺序都能处理。

### 6.7 真实响应示例（来自 dev 环境）
```json
// GET /api/devices 的部分内容
"living_room.ceiling_light": {"alias":"living_room.ceiling_light","name":"吸顶灯","room":"living_room","type":"light","favorite":true,"icon":null,"options":{},"actions":["turn_on","turn_off","toggle","set_brightness","set_color_temp"],"available":true,"last_changed":"2026-12-02T02:42:24.412148+00:00","pending":false,"on":true,"brightness":71,"color_temp_k":null,"rgb":null,"min_color_temp_k":null,"max_color_temp_k":null,"color_modes":["hs","color_temp"]},
"living_room.hvac": {"alias":"living_room.hvac","name":"空调","room":"living_room","type":"climate","favorite":true,"icon":null,"options":{"temp_range":[16,30]},"actions":["set_mode","set_target_temp","set_fan_mode"],"available":true,"last_changed":"...","pending":false,"mode":"cool","current_temp":22.0,"target_temp":21,"target_temp_low":null,"target_temp_high":null,"fan_mode":"on_high","hvac_action":"cooling","modes":["off","heat","cool","auto","dry","fan_only"],"fan_modes":["auto","on_low","on_high"],"min_temp":16,"max_temp":30},
"outdoor.temp": {"alias":"outdoor.temp","name":"室外温度","room":"outdoor","type":"sensor","favorite":false,"icon":null,"options":{"precision":1,"history":true},"actions":[],"available":true,"last_changed":"...","pending":false,"value":15.6,"unit":"°C","device_class":"temperature"},
"outdoor.backyard_motion": {"alias":"outdoor.backyard_motion","name":"后院移动","room":"outdoor","type":"binary_sensor","favorite":false,"icon":null,"options":{},"actions":[],"available":true,"last_changed":"...","pending":false,"active":false,"device_class":"motion"}

// POST /api/devices/nope/actions/toggle  → 404
{"ok":false,"alias":"nope","action":"toggle","error":"unknown_device","message":"unknown device 'nope'","context_id":null,"superseded":false}

// GET /api/activity?limit=1
[{"id":6,"ts":"2026-12-02T02:42:25.971375+00:00","kind":"scene","source":"user:dev","alias":null,"action":"movie","params":{},"ok":true,"error":null,"message":"scene '观影' run (2/2 ok)","context_id":null,"latency_ms":null}]
```
当前配置里一共有 11 个设备、4 个房间（客厅、主卧、厨房、室外）、4 个场景（回家、离家、睡眠、观影）。**前端不能写死任何 alias、房间或场景**，全部从接口读取（PLAN §10.2）。

---

## 7. 数据层与交互状态机（核心，要写单元测试）

### 7.1 连接管理
- 启动时先连 WS，用收到的 `snapshot` **整体覆盖** devices 和 rooms 两个 store；场景列表和动态记录用 REST 读取。
- WS 断开后自动重连：间隔 1s → 2s → 4s … 上限 30s，带随机抖动。页面重新可见（`visibilitychange`）或网络恢复（`online`）时立即重连。每次重连都以新的 `snapshot` 为准。
- 每 25s 发一次 `ping`，10s 内没有收到 `pong` 就判定断线并重连。
- 顶部状态点要区分三种状态，用不同颜色和文字：
  1. **已连接**：浏览器与后端连通，后端与 HA 也连通；
  2. **HA 未连接**：浏览器与后端连通，但 `ha_connected=false`。这时所有可控卡片禁用，显示“中枢离线”；
  3. **离线**：浏览器连不上后端。这时显示最后一次的快照，并标注“离线 · 数据可能已过期”。
- `activity` 消息追加到动态列表的最前面，最多保留 200 条。

### 7.2 乐观更新状态机（每个可控设备一份，PLAN §6.4）
```text
idle ──用户操作──▶ pending   （UI 立即显示预期的新状态，保存操作前的快照，发出 action 消息，记录 request_id）
pending ──action_result ok──▶ 等待服务端状态（最多 2s）；收到 device_update 后回到 idle，超时也直接回到 idle 并以服务端状态为准
pending ──收到 device_update──▶ 用服务端状态覆盖界面（服务端状态永远优先）；如果 action_result 也已到达，回到 idle
pending ──action_result ok:false──▶ 回滚到操作前的快照，弹出错误提示（文案见 §6.5），回到 idle
pending ──superseded:true──▶ 不提示，继续等待更新的那条指令
pending ──5s 内没有 action_result──▶ 回滚，提示“设备没有响应”
任意状态 ──available=false 或 ha_connected=false──▶ offline（卡片置灰，不能点击）
```
- 指令优先通过 WS 发送。WS 不可用时改用 REST，状态机逻辑保持不变。
- 滑杆（亮度、色温、开合度、温度）拖动时**节流约 200ms** 发送一次，松手时再发送最终值。拖动过程中收到的 `device_update` **不要覆盖正在拖动的值**，松手后再同步。
- 不需要连续操作的按钮也要防止连点，例如在 pending 状态下再点“开关”，应以最后一次点击的意图为准。
- 场景执行时，chip 显示加载状态；结果中只要有任一 `ok:false`，就提示“N 项失败”，并可以展开查看是哪几项。

---

## 8. UI 规格

### 8.1 设计原则（PLAN §6.1，不可删减）
1. 一屏一意图：首页只回答“家里现在怎么样”和“我最常做的几件事”。
2. **轻点执行最常用的动作，长按打开详细控制**。长按也必须有键盘和读屏可访问的替代方式（例如卡片上有一个“更多”按钮，或聚焦后按 Enter 打开详情）。
3. 状态永远可信：区分 pending、离线、失败回滚三种状态的视觉表现。
4. 触控区域足够大：卡片最小 88×88 CSS px，任何可点击元素至少 44×44。
5. 深色优先：默认跟随系统主题，设置里可以手动切换（自动、浅色、深色）。
6. 按 impeccable 的 Operate 模式：克制，信息密度适中，动效只用来传达状态变化。必须尊重系统的“减少动态效果”设置（`prefers-reduced-motion`）。

### 8.2 页面
| 页面 | 内容 |
|---|---|
| **Login** | 输入令牌、验证、记住；也支持 `?token=` 参数 |
| **Home** | ① 顶部状态条：按时间段显示问候语、时间、室外温湿度（取 `type=sensor` 且 `device_class` 为 temperature/humidity、房间为 outdoor 的设备；没有就不显示，**不要写死 alias**）、连接状态点。② 场景快捷行（横向滑动）。③ 常用设备（`favorite: true`）。④ 房间概览卡：房间名，该房间的温湿度传感器（如果有），以及“N 盏灯亮着”“空调制冷中 24°”这类摘要，点击进入房间页 |
| **Room/:id** | 该房间的所有设备卡片。手机上的布局为：可控设备在前，传感器在后。顶部可以左右滑动或用标签切换房间 |
| **Scenes** | 场景列表，包含名称、图标、动作摘要（例如“吸顶灯 → 亮度 15%”），点击执行 |
| **Activity** | 动态时间线，按日期分组，每条显示时间、来源（“你”/“场景：观影”/“规则：xxx”）、设备名、动作和结果。失败的条目要醒目。设备名通过 alias 到 devices store 里查找 |
| **Settings** | 主题、Kiosk 模式说明和链接生成、当前令牌名（来自 `source` 中的 `user:<名>`，拿不到就省略）、退出登录、版本号、`/health` 诊断信息（是否连接 HA、HA 版本、重连次数、指令失败率） |
- 手机上使用底部 Tab（首页、房间、场景、动态、设置）；平板或宽屏（≥ 900px）上可以改成侧边栏，具体由 M0 的设计决定。

### 8.3 卡片组件
| 组件 | 卡片上显示 | 轻点 | 长按或“更多”时弹出的面板 |
|---|---|---|---|
| `SwitchTile` | 名称、开关状态 | toggle | — |
| `LightTile` | 名称、开关状态、亮度 % | toggle | 亮度滑杆；`color_modes` 包含 `color_temp` 时加色温滑杆（范围取 min/max，没有就用 2000–6500K）；预设按钮：夜灯 10%、阅读 60%、全亮 100% |
| `ClimateTile` | 名称、当前温度、目标温度（`heat_cool` 下显示“20–24°”）、模式、`hvac_action` 的中文 | 打开面板 | 大号温度调节（±0.5 步进加滑环或滑杆）、模式分段选择（中文：关/制热/制冷/自动/除湿/送风/冷暖）、风速选择。`heat_cool` 模式下用双滑块调节上下限，发送 `set_target_temp_range` |
| `CoverTile` | 名称、开合度 %、`moving` 时显示动画 | 卡片上横向拖动调开合度，移动时图标变成停止键；“开 / 停 / 关”三个按钮在详情页（V2） | 开合度滑杆（`position` 为 null 时不显示） |
| `FanTile` | 名称、开关、风速 %（或预设模式名） | toggle | 风速滑杆（按 `percentage_step` 分档）、预设模式选择、摇头开关、方向（均按 `actions` 显示） |
| `SensorTile` | 名称、数值（按 `options.precision` 保留小数）和单位 | 打开面板 | `options.history` 为 true 时显示 24h 曲线（uPlot），接口失败时显示“暂无历史数据” |
| `BinarySensorTile` | 名称、状态的中文（根据 `device_class`，例如 motion 显示“有人/无人”，door 显示“开/关”）、最后变化的相对时间 | 打开面板 | 最后变化时间 |
| `SceneChip` | 图标、名称 | 执行 | 查看包含哪些动作 |
- 遇到未知 type 的设备，用一个只读的通用卡片显示名称和可用状态，不能让页面崩溃。
- 图标为 `null` 时的默认值：light 用 `mdiLightbulb`，switch 用 `mdiToggleSwitch`，climate 用 `mdiThermostat`，cover 用 `mdiCurtains`，sensor 根据 `device_class` 选择，binary_sensor 根据 `device_class` 选择。
- “最后变化 3 分钟前”这类相对时间用 `Intl.RelativeTimeFormat('zh-CN')`。时区以浏览器为准。

### 8.4 Kiosk 模式（PLAN §6.5）
- URL 参数 `?kiosk=1&room=living_room`：隐藏导航、锁定显示该房间、通过 Wake Lock API 保持屏幕常亮（页面重新可见后要重新申请）。不支持时静默降级。
- 60 秒没有操作就进入屏保：显示大号时钟和室内外温湿度，并缓慢移动位置防止烧屏。夜间（22:00–7:00）调暗。触摸任意位置退出屏保，**这次触摸不能误触发任何控制**。
- Kiosk 下字号和卡片整体放大，在 2–3 米外也能看清状态。

### 8.5 PWA（PLAN §6.6）
- 提供 manifest：名称“家”或由设计决定，`display: standalone`，主题色与设计变量一致，图标要有 192、512 和 maskable 三种。
- Service Worker：静态资源采用缓存优先，**`/api` 和 `/ws` 一律不缓存**。有新版本时提示“刷新以更新”，不要静默强制刷新。
- 离线打开时：展示 `localStorage` 里最后一次的快照，并显示离线横幅。
- 在 iOS Safari 上，添加到主屏幕后要能正常显示，包括安全区域 `env(safe-area-inset-*)` 和状态栏颜色。

### 8.6 可访问性与性能
- 所有控件都能用键盘操作，焦点清晰可见，读屏能读出“吸顶灯，开，亮度 71%”这类完整状态；状态变化通过 `aria-live` 播报，但不要刷屏，例如传感器漂移就不播报。
- 色彩对比度满足 WCAG AA。状态不能只靠颜色表达，要配合图标或文字。
- 性能预算：主包 gzip 后 ≤ 150KB（uPlot 和设置页按需加载）；在中端手机上从冷启动到可以操作 < 1.5s；INP < 200ms；CLS < 0.1。

---

## 9. 不在本次范围内
- 摄像头卡片、门锁、媒体播放器的完整控制（如果遇到 `media_player` 类型，先用通用卡片显示）
- 自动化规则的管理界面（Phase 3 之后再做）
- 设备排序和收藏的编辑，以及多用户管理
- 后端的任何改动，包括 CORS 和静态文件托管

---

## 10. 里程碑与交付物
| 里程碑 | 内容 | 交付物 | 停下来的点 |
|---|---|---|---|
| **M0 设计方向** | 运行 impeccable `shape`，参考 frontend-design：确定视觉方向、配色、字体、圆角、间距、动效原则、深浅色两套方案；画出首页、房间页、灯光面板、空调面板、Kiosk 屏保在手机和平板上的低保真线框；用 impeccable `init` 生成 `frontend/DESIGN.md` 和 `tokens.css` 草案；决定是否使用 Tailwind 并说明理由 | `frontend/DESIGN.md`、线框图（截图或 HTML 原型均可）、tokens 草案 | **必须停下**，交给用户确认 |
| **M1 骨架与数据层** | Vite 项目、路由、Login、`api/` 层、各个 store、WS 客户端、§7 状态机 | Vitest 覆盖：snapshot 覆盖、device_update 合并、乐观更新成功/失败/超时/superseded 四条路径、重连 | — |
| **M2 卡片** | §8.3 的所有组件和弹出面板 | 每个组件都要截图（深色和浅色、正常/pending/离线/失败） | — |
| **M3 页面** | §8.2 的所有页面 | Playwright 冒烟测试：登录 → 首页 → 开灯 → 调亮度 → 执行场景 → 在动态页看到记录 | — |
| **M4 PWA 与 Kiosk** | §8.4、§8.5 | Lighthouse 中 PWA 和性能的结果；Kiosk 截图 | — |
| **M5 审查与打磨** | 用 impeccable 的 `critique`/`audit`、`impeccable-finish-reviewer`，以及 `impeccable-motion-reviewer`（如果有动效）做审查，然后按审查结果修复；最后运行 impeccable `document`，把实际做出来的设计系统写回 `DESIGN.md` | 审查报告和修复清单 | 汇报 |

---

## 11. 验收标准（全部满足才算完成）
- [ ] 在 dev_stack 环境下，所有设备、房间、场景都能正确显示，并且全部数据来自接口；控件只按 `actions` 渲染（不支持开合度的窗帘没有滑杆）
- [ ] 在 A 浏览器点击开灯，B 浏览器在 1 秒内同步；用 `/_dev/set_state` 模拟物理开关，所有页面都能同步
- [ ] 用 `/_dev/fail_next_call` 让指令失败后，UI 回滚状态并提示错误
- [ ] 用 `/_dev/drop` 模拟 HA 断开后，显示“中枢离线”且卡片被禁用；HA 恢复后自动恢复，不需要刷新页面
- [ ] 停掉后端后显示离线横幅和最后的快照；后端恢复后自动重连
- [ ] 拖动亮度滑杆时不会刷爆请求（节流生效），松手后的最终值正确
- [ ] Kiosk：屏幕常亮、进入屏保、退出屏保时不会误触发控制
- [ ] `npm run build` 没有报错，`npm run test`（Vitest）和 `npm run test:e2e`（Playwright）全部通过
- [ ] `vue-tsc --noEmit` 没有类型错误
- [ ] Lighthouse：PWA 可安装，Performance ≥ 90（移动端模拟），Accessibility ≥ 95
- [ ] 深色和浅色两种主题，以及 375px、768px、1280px 三种宽度下的截图全部提交到 `frontend/screenshots/`

---

## 12. 汇报格式（每个里程碑完成后都要汇报）
1. 完成了什么，以及文件清单
2. **怎么运行**：准确的命令
3. **测试结果**：准确的命令和通过/失败数量；没有运行的测试要写明“未运行”
4. 截图路径
5. 偏离本文件或 PLAN 的地方，以及理由
6. **发现的后端问题**：接口路径、请求、期望结果、实际结果、`file:line`。不要自己修复
7. 没有完成的部分和遗留问题
8. 需要用户决定的事项

---

## 13. v3 增量任务（2026-12-02）
后端已实现并测试通过（317 passed）。接口以 `backend/README.md` 为准；下面是前端需要的部分。规则、skill、汇报格式与前文相同。

### 13.1 新设备类型（`source: feyree`，来自独立的充电桩服务）
```ts
export interface EVChargerDevice extends DeviceBase {
  type: 'ev_charger';
  state: {
    status: 'idle'|'plugged_in'|'waiting'|'charging'|'paused'|'finished'|'stopped'|'fault'|'unavailable';
    power_kw: number|null; current_a: number|null; current_limit_a: number|null;
    session_energy_kwh: number|null; charge_duration_s: number|null;
    duration_limit_hours: number|null;   // 0 = 不限时
    schedule: { active: boolean; start_at: string|null; source: string|null } | null;
    faults: string[];
  };
}
export interface VehicleDevice extends DeviceBase {
  type: 'vehicle';
  state: { soc: number|null; range_km: number|null; target_soc: number|null; charging: boolean|null };
}
```
- 充电桩动作：`start`、`stop`、`set_current {current_a: 1–80}`、`schedule {delay_minutes: 1–1440}`、`cancel_schedule`、`set_duration_limit {hours: 0–24，0=关闭}`。车辆动作：`set_target_soc {target_soc: 50–100 或 null}`（null = 关闭自动停充）。仍然只按 `actions` 渲染控件。
- `vehicle.charging` 可能是 `null`（未知），显示为“—”，不要当成 false。
- 充电桩继电器有约 5 秒防抖：start 后马上 stop 会得到 `rate_limited`（429）。UI 要把它当成“稍后再试”，不是失败红色报错；不要自动重试。
- **EVChargerTile**：状态、功率、本次电量、时长；启停用**滑动确认**（大电流设备，防误触）；电流用档位（例如 6/8/10/13/16/20/24/32 A，不超过 `current_limit_a`）；预约和时长限制放在详情页。**车辆卡片**：电量环、续航、目标电量（50–100 滑杆 + “不限制”开关）、充电中标记。电价、车辆设置、DP 调试等深度功能放一个“打开充电桩控制台”链接（地址由设置页配置，默认空则隐藏）。
- 充电桩服务离线时这两张卡片显示离线（`available: false`），其余设备不受影响。

### 13.2 自动化页（新 Tab 或设置下的子页，由设计决定）
- `GET /api/automations` → 数组，每项：`name, description, module, triggers: string[], enabled, last_run (ISO|null), last_result, last_error, last_duration_ms, run_count, error_count, skipped_count, load_error`。
- `POST /api/automations/{name}/enable|disable` → 返回同样的对象；`POST /api/automations/{name}/run` → `{ok, rule, trigger, error, duration_ms}`，失败时 HTTP 500。自动化被关闭时 `GET` 返回 `[]`，其他接口 503。
- WS 新消息 `type:"automation"`，按 `change` 区分（2026-12-02 补充）：
  - `change:"run"`：`{rule, trigger, ok, error, duration_ms, run_count, last_run, enabled}`，规则执行后发送；
  - `change:"enabled"`：`{rule, enabled}`，任何客户端启用/禁用后广播，其他标签页据此即时更新开关。
  - 旧消息没有 `change` 字段时按 `run` 处理。`visibilitychange` 和重连后重新拉取 `/api/automations` 的兜底可以保留。
- 列表展示：名称、描述、触发条件、启用开关、上次运行时间和结果；`load_error` 非空时显示为不可用并展示原因；`last_error` 用次要样式展示。“立即运行”按钮需要确认。
- 动态（Activity）页里 `source` 为 `rule:<name>` 的记录，显示为“自动化：<description 或 name>”。

### 13.3 设备配对与吊销（设置页，仅管理员）
- 管理员令牌 = 后端配置里的静态令牌；设备令牌对 `/api/tokens`、`/api/metrics` 返回 403。前端据此判断是否显示管理入口（调用一次 `GET /api/tokens`，403 就隐藏）。
- `GET /api/tokens` → `[{id, name, created_at, last_used_at, revoked}]`；`POST /api/tokens {name}` → 201，返回里有**只出现一次**的 `token`；`DELETE /api/tokens/{id}` → 204（未知 id 404）。
- 配对流程：输入设备名 → 生成 → 显示令牌和二维码（内容为 `https://<当前地址>/?token=<token>`，复用已有的 `?token=` 写入逻辑）→ 关闭后不再显示。吊销需二次确认。说明文案：吊销后该设备下一次请求失败，已打开的连接会保持到断开。
- 二维码库优先用体积小的（例如 `qrcode` 的 SVG 输出），在汇报中说明。
- 可选：`GET /api/metrics`（管理员）在设置页显示 HA 断线次数、指令失败率、规则耗时。

### 13.4 开发环境
- dev_stack 已包含模拟充电桩和车库两个设备（`garage.charger`、`garage.car`），端口、`/_dev/feyree/*` 钩子见 §5。

### 13.5 验收（追加到 §11）
- [ ] 充电桩：滑动确认启停；`rate_limited` 显示为“稍后再试”；离线状态正确；`charging: null` 显示为未知
- [ ] 自动化页：启用/禁用即时生效并在另一个浏览器同步（WS `automation` 消息）；立即运行有确认；`load_error` 显示
- [ ] 配对：生成的令牌只显示一次；扫码后新设备可用；吊销后该设备下一次请求被拒绝；非管理员看不到入口
- [ ] 新增组件的深浅色截图和 Vitest 测试；Playwright 冒烟加一条“启用/禁用自动化”

### 13.6 设备改名（2026-12-03 新增）
- 设备名默认就是 HA 里的名字（`friendly_name`，原样显示，不翻译）。用户可以在设备详情页改名。
- 设备对象新增字段：`default_name: string`（不含用户改名时的名字）、`name_overridden: boolean`。`name` 仍是显示用的名字。
- 接口：`PUT /api/devices/{alias}/name`，请求体 `{"name": "新名字"}`（去掉首尾空格后 1–64 字符），或 `{"name": null}` 恢复默认。任何已登录用户都可以改。返回完整设备对象；其他客户端通过 WS `device_update` 同步。错误：404 设备不存在，400/422 名字无效。
- UI：设备详情页标题旁的“编辑”按钮，用对话框或行内输入；保存前校验长度；`name_overridden` 为 true 时显示“恢复默认（<default_name>）”。列表卡片不需要改名入口。
- 验收：改名后另一个浏览器 1 秒内同步；恢复默认后显示 HA 名字；超长或空白名字被拒绝并提示。

### 13.7 新建/编辑场景 与 每周定时（2026-12-03 新增，替换现有“模拟”卡片）
完整字段与错误码见 `backend/README.md` 的 Scenes / Weekly schedules 段落；以下是前端需要的要点。

**场景**（任何已登录用户）
- 对象：`{id, name, icon: string|null, actions: [{device: alias, action, params}], order}`。
- `GET /api/scenes`（已按 order 排序）；`POST /api/scenes`（201，`id` 可省略，后端生成）；`PUT /api/scenes/{id}`（整体替换 name/icon/actions/order）；`DELETE /api/scenes/{id}`（204；被定时引用时 409，`detail = {message, schedules: [ids]}`，UI 要提示“先删除/修改这些定时”）；`POST /api/scenes/reorder` `{"ids": [...]}`（每个 id 恰好一次，返回排序后的列表）；`POST /api/scenes/{id}/run` 不变。
- 校验：名字去空格后 1–40 字符；1–50 个动作；设备、动作、参数必须是该设备支持的（动作列表用设备对象的能力/actions 字段生成，不要硬编码）。422 的 `detail` 是一条字符串，形如 `actions[2]: ...`，直接显示在表单上。
- 安全：充电桩的 `start` / `stop` / `schedule` 不能放进场景或定时（422；运行时 403 `forbidden`）。编辑器里这些动作不要提供。
- 同步：任何改动后 WS 推送 `{"type":"scenes","scenes":[...]}`（整表替换）；`snapshot` 也带 `scenes`。

**每周定时**（任何已登录用户）
- 对象：`{id, name, enabled, days: [1-7]（ISO，1=周一，7=周日）, at: "HH:MM", then: {scene: id} | {device, action, params}, until: null | {at: "HH:MM", then: {...}}, next_run, last_run, last_result: "ok"|"error"|null, last_error}`。
- `until.at` 早于 `at` 表示跨午夜（第二天执行）；不能等于 `at`。UI 的“08:00–22:00 开/关”就是 `at` + `then: 开` + `until: {at, then: 关}`。
- `GET/POST(201) /api/schedules`，`PUT/DELETE(204) /api/schedules/{id}`，`POST /api/schedules/{id}/run`（立即执行 `then`；200 或 502 带 `error`，需确认对话框）。
- 时间按后端 `TIMEZONE`（Asia/Kuala_Lumpur）。后端停机期间错过的定时不补跑。显示 `next_run`、`last_run` 与失败时的 `last_error`。
- 同步：改动后和每次执行后 WS 推送 `{"type":"schedules","schedules":[...]}`；`snapshot` 也带 `schedules`。

**UI**
- 场景页：“新建场景”打开编辑器（名字、图标、动作列表：选设备 → 选动作 → 参数控件），可编辑、删除、拖动排序。
- 每周定时卡片：去掉“模拟数据”标记，接真实接口；新建/编辑定时：选星期、开始时间、目标（场景或设备动作）、可选结束时间与结束动作、启用开关。
- 验收：新建场景后另一个浏览器 1 秒内出现；删除被引用的场景时给出明确提示；定时到点执行后卡片的“上次执行”更新；Vitest 覆盖编辑器校验，Playwright 冒烟加“新建场景并运行”。

### 13.8 清理剩余“模拟 / 后端待扩”标记（2026-12-03 新增）
1. **首页“房间概览”**（`HomeView.vue` 约 236 行）：房间卡片已经是真实数据，“氛围底图”只是前端装饰色。只删除 `氛围底图 · 后端待扩` 标签，卡片和配色保留。
2. **首页“本周全屋能耗”卡片**（`HomeView.vue` 约 258–279 行）与 `EnergyDetailSheet.vue`：数值和柱状图都是写死的假数据，而家里没有全屋电表，后端也不会提供全屋能耗。删除这张卡片、`EnergyDetailSheet` 组件及其相关状态（`energyOpen`、`weekBars`、`weekLabels` 等）和测试/截图引用。以后接入总电表时再按真实接口重做。
3. **设置页“夜间生理柔光时段”**（`SettingsView.vue` 约 196 行）：功能本身就是浏览器本地设置，不需要后端。删除 `本地预览 · 后端待扩` 标签，功能保留。
- 验收：`grep -rn "后端待扩\|模拟数据" frontend/src` 除 §13.7 尚未完成的部分外无结果；完成 §13.7 后应全部清零。更新受影响的截图与 Vitest 测试。

### 13.9 修改设备所在房间（2026-12-03 新增）
- 设备对象新增字段：`default_room: string`（devices.yaml 里的房间）、`room_overridden: boolean`。`room` 是当前生效的房间，前端所有按房间分组的地方（首页房间概览摘要、房间页、设备列表）都以 `device.room` 为准。
- 接口：`PUT /api/devices/{alias}/room`，请求体 `{"room": "<房间 id>"}`，或 `{"room": null}` 恢复默认房间。房间必须是 `GET /api/rooms` 里已有的 id。任何已登录用户都可以改。返回完整设备对象。错误：404 设备不存在，422 房间无效。
- **`alias` 不会变**（例如 `gaming_room.moes_light_1` 移到卧室后 alias 仍然一样），不要从 alias 推断房间。
- 同步：其他客户端通过 WS `device_update` 收到新 `room`，需把设备从旧房间分组移到新房间；不会有单独的 rooms 消息。
- UI：设备详情页在改名入口旁加“房间”选择（下拉/单选列表，列出所有房间）；`room_overridden` 为 true 时显示“恢复默认（<默认房间名>）”。
- 验收：移动后另一个浏览器 1 秒内在新房间看到该设备、旧房间消失；恢复默认有效；Vitest 覆盖分组按 `device.room` 而非 alias。

### 13.10 “显示为”设置（2026-12-03 新增）
- 用途：HA 里是 `light.*` 的 MOES 开关实际接的是风扇，用户希望它显示成风扇。**只改显示**：`type`、可用动作、`alias` 都不变，控制仍按设备能力（例如只有开/关）。
- 设备对象新增：`display_as: string | null`（生效值；null 表示按 `type` 显示）、`default_display_as: string | null`（devices.yaml 的默认值）、`display_overridden: boolean`。
- 取值：`light | fan | plug | switch | purifier | heater | tv | speaker`。
- 接口：`PUT /api/devices/{alias}/display`，请求体 `{"display_as": "fan"}`，或 `{"display_as": null}` 恢复默认。任何已登录用户。返回完整设备对象；其他客户端通过 WS `device_update` 同步。错误：404 设备不存在，422 取值无效。
- 前端渲染：卡片图标、详情页画面（Stage）、列表分组图标等都按 `display_as ?? type` 选择视觉；**控制控件仍按 `type` 和能力生成**（例如显示为风扇的灯：风扇画面 + 开关按钮，不出现风速/亮度以外不存在的控件；若该灯本身有亮度，可保留亮度控件）。
- 灯具样式（吸顶灯/灯带/挂灯…，§ lightFixture）只在 `display_as ?? type` 为 `light` 时出现。
- UI：设备详情页在改名、房间旁边加“显示为”选择；`display_overridden` 为 true 时显示“恢复默认”。
- 验收：把 MOES 灯设为风扇后，所有浏览器 1 秒内显示风扇画面且开关可用；恢复默认后回到灯；Vitest 覆盖“视觉按 display_as、控件按 type”。

### 13.11 场景自动触发（2026-12-03 新增）
完整规则见 `backend/README.md` 的 scene auto 段落。场景对象新增两个字段：

```
auto: null | {
  enabled: boolean,
  triggers: [                                   // 1–10 个，任一满足即触发（OR）
    {device, kind: "state", to: boolean|string, for_minutes?: 0–1440},
    {device, kind: "above"|"below", value: number, attr?: string, for_minutes?: 0–1440}
  ],
  conditions: {                                 // 全部满足才执行（AND），都可省略
    between?: {from: "HH:MM", to: "HH:MM"},     // 可跨午夜；from ≠ to
    days?: [1–7],                               // 跨午夜时段按开始那天算
    devices?: [{device, kind, to?|value?, attr?}]   // 最多 5 个
  },
  cooldown_minutes: 0–1440                      // 默认 5
}
auto_status: null | {last_fired, last_result: "ok"|"error", last_error}   // 仅内存，重启后为 null
```

- **PUT 时不带 `auto` 键 = 保留原设置；`"auto": null` = 清除。** 现有场景编辑器保存时必须带上（或省略）`auto`，不能误传 null 把自动触发清掉。
- 编辑器 UI：场景编辑器底部新增“自动触发”区：总开关；触发条件列表（选设备 → 按设备类型给“状态等于”或“高于/低于 + 数值”，可选“持续 N 分钟”）；限制条件（时间段、星期、其他设备状态）；冷却时间。
- 哪些设备/字段可用数值比较由后端校验（例如温度、湿度、PM2.5、光照、功率、电量、灯的亮度）；422 的 `detail` 形如 `auto.triggers[0]: ...`，显示在对应行。状态值：开关/灯/风扇/二元传感器用布尔（显示为“开/关”“有人/无人”“打开/关闭”等），其他用字符串。
- 场景卡片：`auto.enabled` 时显示“自动”标记与触发摘要（例如“游戏室无人 10 分钟”）；`auto_status` 显示上次自动执行时间与失败原因。WS `scenes` 消息在每次自动执行后推送。
- 自动触发的场景不会连锁触发其他场景（后端规定），无需前端处理。自动触发规则不会出现在自动化页面。
- 验收：在 UI 里给“离开游戏室”加“存在传感器 = 无人，持续 10 分钟”并保存，另一个浏览器 1 秒内看到“自动”标记；只改场景名字后自动触发仍在；Vitest 覆盖触发条件表单（状态/数值切换、校验错误显示）。

### 13.12 壁挂终端 v2：模块化布局 + 壁纸屏保（2026-12-03 新增，用户已确认方向）
> 版式已由 `FRONTEND_V2_PLAN.md` 第 3、4 节替换（2026-12-23）。本节的功能、接口和数据规则继续有效。
设计预览（已确认）：`frontend/wireframes/kiosk-v2-preview.html`（`#edit` / `#wall` / `#night`）与同目录 `kiosk-v2-{day,edit,wallpaper,night}.png`。实现按 DESIGN.md 的 token，不照抄预览里的内联值；预览中的山景只是壁纸占位。完整接口见 `backend/README.md` 的 kiosk 段落。

**布局（横屏平板，`?kiosk=1&room=<id>`）**
- 左 40%：房间名 + “编辑”按钮；日期；大号时钟；读数（`readings`，最多 6 个，数值 + 单位 + 标签；PM2.5 按等级着色；二元传感器显示“有人/无人”“开/关”等）；下一个相关定时（从 `GET /api/schedules` 取：目标是本布局场景或本布局设备、已启用、`next_run` 最早的一条，显示“HH:MM 自动运行「名称」”）；底部场景大按钮（`scenes`）+ 固定的“本房间全关”（关闭本布局 `tiles` 里所有开着的设备）。
- 右 60%：设备大方块（`tiles`，按顺序）。整块点击 = 开/关（乐观更新，按现有动作流程）；长按 = 进入设备详情。开着时用设备自身色调发光（灯按色温/颜色），关着为暗色。奇数个时最后一块占满整行。`display_as` 决定图标与色调（§13.10）。
- 顶部不显示“墙面终端”“已连接”；断线/离线才显示明确提示。所有点击区 ≥ 52px，字号按 2–3 m 视距。

**编辑模式**
- “编辑”进入：每个设备、读数、场景右上角出现移除按钮；每组末尾出现虚线“+ 添加”（设备可选任意房间的设备，读数只列可用的数值/二元传感器字段，场景列全部场景）。设备方块支持拖动排序。底部浮动工具条：“屏保与壁纸”“恢复默认”（`DELETE /api/kiosk/{room}`，需确认）“完成”（`PUT /api/kiosk/{room}`）。
- 默认布局 `customized:false` 由后端实时生成；保存后才固定。422 的 `detail` 逐项显示。
- 同步：WS `{"type":"kiosk","room","layout"}` 推送后替换本地布局；设备换房间不会推送 kiosk 消息，收到 `device_update` 且 `room` 变化时对未自定义的布局重新 `GET`。

**屏保**
- `screensaver: {mode: "clock"|"wallpaper", wallpapers: [id], interval_s, night_dim, idle_s}`。无操作 `idle_s` 秒后进入；轻触任意处返回控制页（这一次轻触不触发设备动作）。
- 时钟模式：保留现有防烧屏漂移时钟。
- 壁纸模式：照片铺满（`object-fit: cover`），左下角时间、日期与前两个读数，底部渐变暗角保证文字对比度；多张按 `interval_s` 交叉淡入轮播（`prefers-reduced-motion` 时直接切换）；右下角圆点表示进度。
- `night_dim` 为 true 时 22:00–07:00 改用暖色低亮度时钟（预览 `#night`），不显示照片。
- 图片地址：直接用壁纸对象里的 `url`（后端签名地址，24 小时有效，不含令牌；`GET /api/wallpapers` 或 `GET /api/wallpapers/{id}/info` 会返回新的）。**不要**拼 `?token=`（壁纸接口会拒绝）。地址过期（401）时重新拉列表。预加载下一张。

**屏保与壁纸设置面板**（编辑模式内）
- 模式切换、进入屏保时间、轮播间隔、夜间调暗开关。
- 壁纸库：`GET /api/wallpapers` 缩略网格；上传 `POST /api/wallpapers?name=<文件名>`，请求体直接是文件（`Content-Type` 用文件的 MIME，不用 multipart），仅 JPG/PNG/WebP，≤ 10 MB（前端先校验，后端 413/415/409 提示）；勾选哪些用于本房间轮播；删除壁纸需确认（会从所有房间移除）。

**验收**
- 在终端上删除一个设备、添加另一个房间的设备、添加一个读数并保存，同房间另一台平板 1 秒内同步；恢复默认有效。
- 上传两张照片并选为壁纸，空闲后进入轮播；夜间时段显示暖色时钟。
- Vitest：布局编辑状态机、上传前校验、下一个定时的选择逻辑；Playwright：1280×800 深浅色截图（控制页、编辑、壁纸屏保、夜间）。

### 13.13 AI 管家（Gemini）（2026-12-03 新增）
完整接口、错误码与策略见 `backend/README.md` 的 “AI assistant (Gemini)” 段落。先调 `GET /api/assistant/status`（`{enabled, name, requests_today, daily_limit, speaker_playback}`）：`enabled=false` 时所有 AI 入口隐藏或显示“未配置 Gemini”，其余功能不受影响。

**对话面板**（手机：底部导航之外的浮动按钮/首页入口；平板终端：左栏底部一个大按钮）
- 文字：`POST /api/assistant/chat {conversation_id?, text, speak?, target?}` → `{conversation_id, reply_text, actions_done[], pending[], audio_url?, played_on?, audio_error?}`。保存 `conversation_id` 继续多轮；“新对话”清空。
- 按住说话：`MediaRecorder` 录音（优先 `audio/ogg;codecs=opus` 或 `audio/webm;codecs=opus`，按浏览器支持选择；≤ 5 MB，约 60 秒上限并在 UI 计时），松手后 `POST /api/assistant/voice?conversation_id=&speak=true` 请求体直接是音频（`Content-Type` 用录音 MIME）。返回多一个 `transcript`，显示为用户气泡（为 null 时显示“（语音）”）。麦克风权限被拒、无麦克风、HTTPS 要求都要有明确提示。
- 播放：有 `audio_url` 就用 `<audio>` 自动播放（签名地址，不拼令牌）；`audio_error` 只显示一个小提示，回复文字照常显示。设置里可选“同时在音箱播放”（`target` = 某个 media_player alias；`speaker_playback=false` 时不显示该选项）。
- 状态：请求中显示“思考中”动画并禁用发送；409 `assistant_busy`、429 `assistant_quota`（“今日 AI 次数已用完”）、502/504（“AI 服务暂时不可用，请稍后再试”）分别提示。
- `actions_done` 以小标签显示在回复下（例如“已打开 床头灯”）。

**确认卡片**
- `pending[]` 与 WS `{"type":"assistant_pending","event","pending":{id,kind,summary,status,created_at,expires_at}}`：在对话里和首页顶部显示卡片（`summary` 是后端生成的中文说明），按钮“确认”→ `POST /api/assistant/pending/{id}/confirm`，“取消”→ `/reject`；显示剩余有效时间，过期（410）自动变灰。其他设备上确认后通过 WS 同步状态。`GET /api/assistant/pending` 用于刷新。

**推荐**
- 自动化页（或场景页）新增“AI 推荐”区：`GET /api/assistant/suggestions`；每条显示标题、理由、类型（场景/定时/自动触发）与将创建的内容摘要；“采用”→ `/accept`（创建后跳到对应编辑器可再改），“忽略”→ `/dismiss`；“重新分析”→ `POST /api/assistant/suggestions/refresh`（有加载态，耗时可能 10–30 秒）。WS `assistant_suggestions` 到达时刷新。

**验收**：无 key 时界面无 AI 入口且无报错；文字对话能开灯并显示“已打开”；插座类动作出现确认卡片，另一台设备确认后两边同步；按住说话可用（Chrome/Safari 各测一次）；推荐卡片采用后在场景/定时列表出现。Vitest 覆盖录音 MIME 选择、确认卡片过期、错误码提示；Playwright 用后端 mock 跑一次文字对话。

### 13.14 实时语音对话（Gemini Live）（2026-12-03 新增）
在 §13.13 的基础上新增“实时对话”模式。按住说话（REST）保留不变。协议、结束原因、配额等完整说明见 `backend/README.md` 的 “Live voice (Gemini Live)” 段落。

**两个入口**
1. **点一下开始**：对话面板里的大麦克风按钮，平板终端放在左栏底部。点击后进入实时对话；再点一次结束。自动结束的条件见下方“会话规则”。
2. **唤醒词**：唤醒词检测器是用户另外部署的设备。它调用后端接口后，后端在 `/ws` 上广播 `{"type":"assistant.wake","room","terminal"}`。前端收到后：
   - 只有满足以下任一条件才响应：`terminal` 等于本机的终端标识；或者 `terminal` 为空、而 `room` 等于本终端当前房间。终端标识在设置里配置，保存在 localStorage。
   - 响应时自动开启实时对话，并播放一声短提示音。
   - 页面在后台、麦克风权限未授予、或已在对话中时，不响应。

**连接**
- 打开 `WS /ws/assistant/live?token=`，鉴权方式和 `/ws` 一样。
- 先发 `{"type":"start","conversation_id"?, "room"?, "client_id"?}`，收到 `ready` 后才开始发送音频。
- `client_id`：首次使用时随机生成 8–64 位 `[A-Za-z0-9_-]`，永久存在 localStorage。同一身份加同一 `client_id` 再次开始时，后端会顶掉旧连接（旧连接收到 `ended` `replaced`），避免页面刷新后卡在“AI 正忙”。
- 在 `ready` 之前发送的音频会被丢弃。打字输入限每秒 1 条，超出时返回 `error` `rate_limited`。
- 用户那句话的最终文本（`final:true`）在她回答完（`turn_complete`）或用户再次开口时才到达，在此之前先显示 `final:false` 片段。
- 带入 `conversation_id` 只会把新的对话轮次追加到原对话里；Gemini 看不到之前的上下文。
- 后端现在会检查 WebSocket 的 `Origin`，`/ws` 也一样。开发时 Vite（`http://localhost:5173`）必须写进后端的 `ALLOWED_ORIGINS`，否则返回 403。

**会话规则（实时对话）**
- 一次连接就是一段实时对话。连接期间可以连续多轮对话，也可以随时打断她。连接内的内容 Gemini 都记得，太长时后端会自动压缩最早的部分。
- 后端在以下情况结束对话，前端不需要自己计时：
  - `ready` 后 8 秒内用户没开口也没打字（`idle`）。`ready` 时播放一声“我在听”提示音。
  - 她说完后，用户 10 秒没开口或没有任何操作（`idle`）。她说话期间、执行设备操作期间不计时。如果她超过 10 秒没有任何输出，就恢复计时。
  - 用户明确道别（例如“好了”“谢谢，没事了”“拜拜”），她说完最后一句后结束（`farewell`）。
  - 单次对话满 5 分钟，或者 Gemini 要求断开（`max_duration`）。剩 30 秒时收到 `{"type":"warning","code":"max_duration"|"quota","seconds_left"}`，显示轻提示并播放提示音（她不会开口提醒）。
  - 同一设备重新开始（`replaced`）。
  - 用户点“结束”、离开页面，或页面在后台超过 5 秒（`client`）。
  - 今日时长用完（`quota`）、网络或 Gemini 出错（`upstream_error`）、hub 关闭（`unavailable`）。
  - 连接后 15 秒内没有发送 `start`（`idle`）。
- 下一次是继续原对话，还是新开对话，由前端按以下规则决定：
  - **唤醒词**：总是新开对话，不带 `conversation_id`。
  - **点麦克风**：如果对话面板里当前对话的最后一条消息在 10 分钟内，带上它的 `conversation_id` 继续，新消息接在同一条对话记录下面；否则新开对话。
  - **“新对话”按钮**：清空当前对话，下一次一定新开。
  - 继续对话时，在记录里插入一条分隔线“语音对话 · HH:mm”。Gemini Live 收不到之前的内容，所以分隔线下方再显示一行小字“她不记得这条线以上的内容”。
  - 实时对话结束后，在同一面板里打字，会继续同一个 `conversation_id`。文字对话会读取整段记录，包括刚才语音里说的话。
  - 切换房间或终端，或者屏保 / 夜间模式超过 10 分钟后，视为新对话。

**音频**
- 麦克风：
  - 用 `getUserMedia`，开启 `echoCancellation`、`noiseSuppression`、`autoGainControl`。
  - 用 AudioWorklet 重采样为 16 kHz、单声道、PCM16 小端。
  - 每 20–100 ms 发送一个二进制帧，每帧不超过 64 KB。
- 播放：
  - 收到的二进制帧是 24 kHz PCM16，用 AudioWorklet 或 AudioBufferSourceNode 排队、无缝连续播放。
  - 收到 `interrupted` 时立刻清空播放队列，这样用户可以随时打断她。
- 实时音频只在发起对话的设备上播放，不发到音箱。

**界面**
- 对话状态：连接中 → 聆听中（显示随麦克风音量变化的波形）→ 她在说话（显示播放波形）→ 已结束。
- `transcript`：
  - `final:false` 的片段追加到当前气泡。
  - `final:true` 用完整文本替换当前气泡。
  - 用户和她的话分两侧显示。
- `action` 显示为小标签，例如“已打开 床头灯”。`ok:false` 的不显示“已打开”：模型偶尔会先用错误的参数调用一次，再自动重试，所以失败的调用要么不显示，要么只显示一个灰色小标签。
- `pending` 复用 §13.13 的确认卡片。
- `ended` 按 `reason` 显示提示：

| reason | 提示 |
|---|---|
| `idle` | 安静收起，播放轻微收尾音效 |
| `farewell` | 安静收起，播放轻微收尾音效 |
| `max_duration` | “对话已达 5 分钟上限”，播放收尾音效 |
| `quota` | “今日实时语音时长已用完，可以改用按住说话或打字”，并直接显示这两个入口（按住说话使用另一套按次额度） |
| `replaced` | 不提示（是本机的新连接顶替了旧连接） |
| `busy` | “AI 正在其他设备上通话” |
| `unavailable` | “AI 暂不可用” |
| `upstream_error` | “连接中断，请重试” |
| `client` | 不提示 |

- 麦克风权限被拒、没有 HTTPS 时，要有明确提示。
- 离开页面时立即发送 `{"type":"end"}` 并释放麦克风。切到后台或锁屏时启动 5 秒计时，5 秒内切回则不断开，否则发送 `end`。iOS 在后台可能冻结页面，这时由后端的静默规则兜底。
- 屏保或夜间模式下被唤醒时，先唤醒屏幕再开始对话。

**验收**
- 无 key 时不出现入口。
- 点击开始后能连续对话，并且能打断她。
- 说“打开床头灯”后，设备执行，并显示“已打开”。
- 插座类动作出现确认卡片。
- 用 curl 调唤醒接口，对应终端会自动开始对话，其他终端不响应。
- `ready` 后 8 秒不说话、她说完后 10 秒不说话，都会自动结束并播放收尾音效。
- 说“好了，拜拜”后，她回答完就结束；说“谢谢，再把灯调暗点”则不结束。
- 刷新页面后立即重新开始，不会出现“AI 正忙”。
- Chrome 和 Safari 各测一次。
- Vitest 覆盖：
  - PCM 重采样与编码。
  - transcript 片段合并。
  - `interrupted` 清空播放队列。
  - wake 匹配规则。
  - 各 `ended` 原因的提示。

### 13.15 令牌绑定到人 与 平板唤醒词（2026-12-04 新增）
完整接口见 `backend/README.md` 的 “Person-bound tokens” 与 “Wake word (openWakeWord)” 两段。

**令牌绑定到人（设置 → 设备配对，仅管理员）**
- `GET /api/tokens` 的每一行多了 `person` 字段（`null` 表示“家庭共用”）。
- 配对时可以选填“使用者”：`POST /api/tokens {name, person?}`，长度 1–32 字。
- 列表里每行显示使用者，可以修改或清空：`PATCH /api/tokens/{id} {person: string|null}`。
- 说明文案：“使用者只用于 AI 称呼和操作记录，不代表任何权限。”
- `GET /api/me` 返回 `{name, person, admin}`：
  - AI 面板标题可以显示“你好，<person>”。
  - 是否显示管理入口改用 `admin` 判断，替代原来“调一次 `GET /api/tokens`、403 就隐藏”的做法。
- 活动记录里 `ai:<person>` 显示为“AI（<person>）”。

**平板唤醒词（“Hey Jarvis”，在 NAS 上识别）**
- 设置里新增开关“唤醒词（仅本机）”，默认关闭，状态保存在 localStorage。建议只在墙上平板上开启，手机上的开关旁要说明“需要页面保持在前台，耗电”。
- 开启后连接 `WS /ws/assistant/wake?token=`：
  - 先发 `{"type":"hello","terminal","room"}`。
  - 然后持续发送麦克风音频：16 kHz、PCM16、单声道，每帧 20–100 ms，与实时对话复用同一个 AudioWorklet。
- 收到 `{"type":"wake"}` 时：
  1. 若在屏保或夜间模式，先唤醒屏幕。
  2. 播放“我在听”提示音，开启实时对话。
  3. 同时对唤醒连接发送 `{"type":"pause"}`；实时对话结束后发送 `{"type":"resume"}`。
  - 麦克风只打开一次，两个连接共用，避免重复申请权限。
- `status`：
  - `ok`：显示一个小小的“正在聆听唤醒词”指示，带麦克风图标，满足隐私可见性。
  - `unavailable`：显示“唤醒词服务暂不可用”。
  - `disabled`：隐藏开关，并说明“后端未启用唤醒词”。
- 连接断开（`idle`、网络中断）时，自动重连，间隔逐步加长，最长 30 秒。
- `error` `too_many_streams`：提示“同时开启唤醒词的设备太多”。
- 页面切到后台时暂停：发送 `pause` 并停止采集音频；回到前台时发送 `resume`。
- 原来经 `/ws` 广播的 `assistant.wake`（外接检测器）继续支持。

**验收**
- 平板开启唤醒词后，说 “Hey Jarvis” 会自动开始实时对话，对话结束后恢复聆听。
- 关闭开关后麦克风释放，浏览器的麦克风指示灯熄灭。
- 后端未配置唤醒词时没有开关。
- Vitest 覆盖以下状态切换：wake → pause，结束 → resume，后台 → pause，`status` 提示，以及重连退避。

### 13.16 新设备自动发现与一键添加（2026-12-07 新增，用户已确认方案 A）
完整接口见 `backend/README.md` 的 “Device discovery” 段落。HA 里新配对、但还没收进 hub 的设备会成为“候选设备”，管理员确认后立即生效，不用重启。

**数据与接口（全部需要管理员令牌；非管理员不显示任何入口）**
- `GET /api/discovery`：`{candidates: [{entity_id, type, alias, name, room, area, device_id, device_name, manufacturer, model, first_seen, state}], ignored: [{entity_id, name}], last_scan_at, scan_mode: "event"|"poll", scan_error}`。`alias / name / room` 是建议值；同一个 `device_id` 的候选是同一台物理设备的不同实体（例如插座的开关和功率）。
- `POST /api/discovery/refresh`：立即重新扫描，返回同上。
- `POST /api/discovery/{entity_id}/add`，请求体 `{alias?, name?, room?, type?}`：省略 `room` = 用建议房间，`null` = 不分房间；省略 `name` = 用建议名字。返回 201 + 完整设备对象（含 `discovered: true`）。错误：404 已不是候选（刷新列表），409 别名已被占用，422 字段无效（别名格式 `^[a-z0-9_]+\.[a-z0-9_]+$`、房间不存在、类型不适用于该实体、名字 1–64 字）。
- `POST /api/discovery/{entity_id}/ignore` / `DELETE` 同路径：忽略 / 取消忽略，返回发现列表。
- `DELETE /api/devices/{alias}`：只对 `discovered: true` 的设备可用，204。409 时 `detail` 里有 `scenes / schedules / kiosk` 列表，要告诉用户“先从这些场景 / 定时 / 平板布局中移除”。devices.yaml 里的设备不显示删除按钮。
- 关闭发现功能时，发现相关接口返回 503 `discovery_disabled`：隐藏入口即可。

**WS**
- 管理员连接的 snapshot 多一个 `discovery: {count, candidates}`；候选变化时推送 `{type: "discovery", count, candidates}`。非管理员收不到。
- 所有客户端：`{type: "device_added", alias, state}` 把新设备加入列表 / 房间；`{type: "device_removed", alias}` 把它移除（若正在看它的详情页，退回上一页并提示“设备已移除”）。
- 活动日志新增 kind `device_add`、`device_remove`。

**UI**
- 首页或设置入口显示“发现 N 个新设备”角标（N = `count`，0 时不显示）。
- 新设备页：按 `device_id` 分组成卡片（标题 `device_name`，副标题厂商/型号与 HA 区域），组内列出实体（类型图标、建议名字、当前状态）。主实体（灯/开关/空调等）默认勾选，传感器类默认不勾选。
- 添加确认：可改名字（预填建议）、选房间（`GET /api/rooms`，预选建议，允许“不分房间”）、类型（通常不用改，折叠在“高级”里）、别名（折叠在“高级”里，说明“自动化脚本用的固定名称，添加后不能改”）。支持一组多选批量添加（逐个调用 add，任一失败要逐条显示原因）。
- 每个候选有“忽略”；页底“已忽略 (N)”可展开并取消忽略。顶部“刷新”按钮和“上次扫描时间”；`scan_error` 非空时显示“无法读取 HA 设备列表”。
- 设备详情页：`discovered: true` 时在设置区底部加“从系统移除”（确认对话框）。

**验收**
- 在 HA 新配对一台设备后，几秒内（HA 令牌不能订阅事件时最多 5 分钟）管理员看到角标；添加后所有已打开的浏览器 1 秒内出现该设备且可控制，无需刷新。
- 忽略 / 取消忽略、移除（含 409 引用提示）都正确；非管理员看不到任何发现入口。
- Vitest 覆盖：按 `device_id` 分组、默认勾选规则、WS `device_added`/`device_removed`/`discovery` 对 store 的更新、409 引用提示。

#### 13.16 补充（2026-12-07，真实 HA 上发现的问题）
- **问题**：米家（xiaomi_miot）设备把每个属性都做成单独实体（提示音、童锁、左右摇头、挂灯的双击/长按/延时关等开关），而且没有标为诊断/配置类。批量添加后，一台塔扇、一盏挂灯变成了很多张卡片。
- **后端新增字段**（README “Device discovery”）：每个候选有 `primary: boolean` 和 `parent_alias: string | null`；`count` 现在只数 `primary` 候选（= 新的物理设备数），`total` 是全部候选数。
  - 同一 `device_id` 只有一个 `primary`（按 空调 > 风扇 > 窗帘 > 灯 > 媒体 > 摄像头 > 开关 > 传感器 选）。
  - 该物理设备的主实体已经在 hub 里时，它的所有剩余候选都是 `primary: false`，`parent_alias` = 已有设备的别名。
- **UI 要求**：
  - 角标用 `count`。
  - 每张设备卡片只显示 `primary` 实体并默认勾选；非 primary 实体收进“更多实体（N）”折叠区，**永不默认勾选**。
  - `parent_alias` 非空的候选不单独成卡，放在页面底部“已有设备的附属实体”分组里（标题写已有设备名字），默认折叠，并提供“全部忽略”按钮。
- **前端 bug，必须修**：`DiscoveryView.vue` 在 add 成功后调用 `devicesStore.applyDeviceAdded(created.alias, created)`，用 HTTP 返回体覆盖设备。如果 WS 的 `device_added` / `device_update` 已经先到，这会把较新的在线状态覆盖成旧的“离线”。
  - 修法：设备已存在于 store 时不要用 HTTP 返回体覆盖，以 WS 为准。
  - 另外检查 `api/session.ts` 收到未知 alias 的 `device_update` 时的处理：应当忽略，等待 `device_added`，不能报错。
  - 后端也改为添加时最多等 2 秒拿到首个状态再返回，但前端仍要按上面修。
- 验收：在真实 HA 上打开“新设备”，塔扇、挂灯这类已有设备的附属开关不再作为新设备出现在角标和主列表里；添加任意设备后卡片 1 秒内显示真实状态，不是“离线”。

### 13.17 设备详情页：同一物理设备的附属实体（2026-12-08 新增，用户已确认：通用方案、只读）
- **背景**：米家设备把每个属性做成单独实体，例如领普人体存在传感器有“存在状态”“人体距离”“有人/无人持续时长”等 8 个传感器，塔扇有童锁、提示音开关。用户要求：一台物理设备只保留一张卡片，其余实体作为这台设备的附属数据显示在详情页里。
- **后端接口**（README 中的 “Attached entities”）：`GET /api/devices/{alias}/entities`，返回 `{alias, device_id, entities: [{entity_id, domain, name, state, unit, device_class, entity_category, last_changed, alias}]}`。
  - 只读，不提供任何控制动作。
  - 列表已排好序：普通实体在前，诊断/配置类在后。
  - 不走 WS 推送。
  - 非 HA 设备（如充电桩）或 HA 设备没有 device_id 时，返回 `entities: []`。
  - HA 不可用时返回 502。
- **UI 要求**：
  - 在 `DeviceDetailView` 主控制面板下方加一个分组，标题为“更多数据（N）”，N 是附属实体的数量。`entities` 为空时不显示这个分组。
  - 每行显示名称和值。值的格式是“state + unit”。开关类（`switch`、`binary_sensor`、`input_boolean`）显示“开 / 关”。`unavailable` / `unknown` 显示“—”。
  - 显示名称前去掉与主设备名称重复的前缀，例如“领普人体存在传感器 * Factory Settings ”。
  - `entity_category` 为 diagnostic/config 的实体放进“设备设置与诊断”子组，默认折叠。
  - 一律只读，不显示开关按钮。
  - `alias` 非空表示该实体也是 hub 里的一张独立卡片，这一行可以点击，跳转到 `/device/{alias}`。
  - 详情页打开时加载，之后每 15 秒刷新一次。页面隐藏（`visibilitychange`）或离开时停止刷新。502 时显示“暂时无法读取”，不弹错误提示。
- **验收**：打开领普人体存在传感器的详情页，能看到距离、有人/无人持续时长等数值。打开塔扇的详情页，能看到童锁、提示音的状态，并且只读。打开充电桩的详情页，不显示这个分组。

#### 13.17 补充：hub 内同一物理设备的卡片归组（2026-12-08，用户要求）
- **问题**：空气净化器的温度、湿度、PM2.5 传感器在 hub 里各是一张卡片，领普人体存在传感器也是好几张。用户要求把它们归到主设备下。这些传感器仍然是真实的 hub 设备，平板房间读数和自动化都要用，**不能删**，只是不在网格里单独成卡。
- **后端**：每个设备新增 `parent: string | null` 字段。
  - 同一台 HA 物理设备上，hub 里的多个设备会选出一个主卡片，其余设备的 `parent` 为主卡片的别名。
  - 自动选主卡片的优先顺序：空调 / 风扇 / 窗帘 / 媒体 / 摄像头 / 灯（“indicator”指示灯除外） > 人体、水浸、门窗等二元传感器 > 开关 > PM2.5、温度、湿度等传感器。
  - 只有比主卡片低一类的设备才会归组。和主卡片同一类的设备仍是独立卡片，`parent` 为 null。例如 MOES 三路开关的 3 路灯都保持独立，只有它的功率传感器归到第一路灯下面。
  - 管理员可以改选主卡片：`POST /api/devices/{alias}/main`。
  - 第一次扫描完成前调用该接口返回 503 `discovery_not_ready`。
  - `parent` 变化时通过 `device_update` 推送。发现功能关闭时一律为 null。
- **UI 要求**：
  - 首页、房间页、收藏等设备网格里，`parent` 非空、且父设备在 store 中的设备不单独显示。父设备不在 store 时照常显示，不能让设备消失。
  - 主卡片副标题可以追加最多 2 个子设备的读数，例如净化器显示“PM2.5 25 · 77%”。优先 pm25 / temperature / humidity / occupancy。
  - 详情页“更多数据”分两部分，都只读：
    - 上半部分是 hub 子设备，`parent === 当前 alias`，从 store 实时显示，点击进入子设备的详情页。
    - 下半部分是 §13.17 接口返回的其余 HA 实体。已经作为子设备显示过的 alias 要去重。
    - `unavailable` / `unknown` 的实体默认隐藏，放进“显示全部（N）”。
  - 子设备的详情页顶部显示“属于：<主卡片名称>”，可点击返回主卡片。管理员在这里看到“设为主卡片”按钮，调用上面的接口，成功后由 WS 更新界面。
  - 平板房间页的读数选择器仍然列出子设备（例如温度传感器），不受归组影响。
- **验收**：首页的净化器只剩一张卡片，温度、湿度、PM2.5 在它的详情页里实时显示。人体存在传感器只剩一张卡片（主卡片应为“占用状态”二元传感器）。平板房间读数仍正常显示温湿度。

### 13.18 无线按钮（event 设备）与按钮触发场景（2026-12-08 新增，用户已确认 1+2 都做）
- **背景**：小米 V5 无线一键开关（BLE）在 HA 里是 3 个 `event` 实体，分别对应单击、双击、长按。没有开关状态，按下时产生事件。
- **后端**（README 中 “event” 类型和 scene auto 段落）：
  - 新设备类型 `event`，没有任何控制动作。字段如下：
    - `last_event`：最近一次的事件类型，例如 `"Double Click"`；从未按过时为 null。
    - `last_event_at`：ISO 时间或 null。
    - `event_types`：可选的事件类型列表。
    - `device_class`：例如 `"button"`。
  - 从未按过时设备仍为在线，只有 HA 报告 unavailable 时才离线。
  - 归组：同一个按钮的 3 个 event 实体归成一张卡片。主卡片是 entity_id 最小的那个，其余的 `parent` 指向它。
  - 场景自动触发新增 `{device, kind: "event", event_type?: string | null}`。`event_type` 为 null 表示任何按法都触发。这种触发不支持 `for_minutes`。
- **UI 要求**：
  - **卡片**：只读，不显示电源按钮。图标用按钮或遥控器（mdi `gesture-tap-button`）。
    - 副标题显示“上次：双击 · 2 分钟前”，用现有的相对时间工具；从未按过显示“尚未按过”。
    - 事件类型的显示名：Click 显示单击，Double Click 显示双击，Long Press 显示长按，其他原样显示。
    - 按下时卡片轻微高亮约 1 秒，收到 `device_update` 且 `last_event_at` 变化时触发。必须遵守 `prefers-reduced-motion`。
  - **详情页**：显示最近一次事件和时间，“更多数据”照常显示，同按钮的其他 event 子设备在这里显示。
  - **发现页**：主实体是 event 的设备卡片，同一设备的其他 event 候选默认也勾选，这样一次就能添加全部按法。这是 §13.16“非 primary 永不默认勾选”的唯一例外。
  - **场景编辑 → 自动触发**：新增“按钮被按下”。
    - 选设备：列出所有 event 设备，包括被归组隐藏的子设备，显示为“主卡片名 · 单击 / 双击 / 长按”。
    - 选按法：从该设备的 `event_types` 中选，或选“任意”。
    - 摘要文案示例：“V5 无线开关 单击时”。没有“持续 N 分钟”选项。
  - 场景动作的设备选择器、平板磁贴选择器、“全部关闭”都要排除 event 设备。它们不能被控制。平板房间读数也不提供 event 设备。
- **验收**：在发现页添加 V5 按钮后，首页只出现一张卡片。按一下实体按钮，卡片 1 秒内显示“上次：单击 · 刚刚”。新建场景“单击 V5 开游戏室灯”，按一下按钮，灯打开。

### 13.19 “未分配”房间与阳台图标（2026-12-08 新增，用户已确认）
- **问题**：`room` 为 null 的设备，首页、房间页都看不到。首页“全部”只显示收藏，房间标签按 `room` 过滤。“发现新设备”添加时，HA 区域如果和 hub 的房间对不上，设备就是 null 房间。实际例子：阳台的领普水浸传感器。
- **UI 要求**：
  - 首页房间标签的最后加一个“未分配”标签，只在存在 `room === null` 的可见设备时显示，并带数量，例如“未分配 · 1”。点开后显示这些设备，照常应用 `parent` 归组规则。
  - 设备详情页的房间选择器照常可用，用户在这里把设备移到正确的房间。移走后，“未分配”标签自动消失。
  - 房间概览卡片和平板房间页不需要“未分配”。
- **图标**：`config.home` 新增房间 `balcony`（Balcony，`mdi:balcony`）。在 `MDI_NAME_MAP` 里加上 `mdi:balcony`，从 `@mdi/js` 导入 `mdiBalcony`，否则会退回成默认的房子图标。
- **验收**：部署后，首页能在“未分配”里找到水浸传感器。把它移到“Balcony”后，它出现在阳台标签下，“未分配”标签消失。

### 13.20 AI 推荐：区分“没有规律”和“建议不可用”（2026-12-09 新增）
- **问题**：在真实 NAS 上点“重新分析”，Gemini 返回了 1 条建议，但这条没通过校验被丢掉了。界面只显示“暂无新推荐”，用户以为没有结果输出。
- **后端**：
  - 被丢掉的建议会把原因发回给 Gemini，让它修正一次。
  - `GET /api/assistant/status` 新增 `suggestions_last_refresh`，格式为 `{at, returned, valid, dropped, repaired, reasons[]} | null`。`reasons` 里出现 `"not_enough_data"` 表示操作记录太少，后端没有调用 AI。
  - 刷新接口仍然返回建议列表，格式不变。
- **UI 要求**（AI 推荐卡片）：
  - 刷新完成后重新拉取 status。
  - 列表为空时，按 `suggestions_last_refresh` 显示：
    - `reasons` 含 `not_enough_data`：显示“操作记录还不够多，多用几天 hub 控制设备后再试”。
    - `returned > 0 && valid === 0`：显示“AI 给出了 N 条建议，但都无法使用”，下面附一行折叠的原因，供排查用。
    - `returned === 0`：显示“分析完成，暂未发现可自动化的规律”。
    - `null`：沿用现在的“暂无新推荐，可点击右上角「重新分析」…”。
  - 时间显示用相对时间，例如“上次分析：3 分钟前”。
  - 刷新中显示进度，按钮禁用。刷新失败（429、502 等）时，在卡片里显示错误文案，不能静默。

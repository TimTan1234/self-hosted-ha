---
name: "家"
description: "灯把房间照亮，界面只负责让开"
colors:
  bg: "#0A0B0D"
  bg-light: "#EEF0F3"
  ink: "#F4F5F7"
  ink-light: "#121417"
  ink-muted: "#A3A8B0"
  ink-muted-light: "#5B616A"
  ink-muted-float: "#B4B9C1"
  ink-muted-float-light: "#50565F"
  surface: "rgb(255 255 255 / 7.5%)"
  surface-light: "rgb(255 255 255 / 66%)"
  surface-active: "rgb(255 255 255 / 15%)"
  surface-active-light: "rgb(255 255 255 / 96%)"
  glass-float: "rgb(24 27 34 / 68%)"
  glass-float-light: "rgb(252 253 255 / 74%)"
  glass-liquid: "rgb(30 34 44 / 54%)"
  glass-liquid-light: "rgb(255 255 255 / 62%)"
  cool: "#9FD8FF"
  cool-light: "#0B5F93"
  warm: "#FFB27A"
  warm-light: "#A2470B"
  ok: "#5BE38A"
  ok-light: "#12733A"
  danger: "#FF8A7C"
  danger-light: "#B3261E"
typography:
  display:
    fontFamily: "Home Digits, HarmonyOS Sans SC, MiSans, PingFang SC, system-ui"
    fontSize: "88px"
    fontWeight: 300
    lineHeight: 1
  headline:
    fontFamily: "HarmonyOS Sans SC, MiSans, PingFang SC, Hiragino Sans GB, Noto Sans SC, Microsoft YaHei, system-ui"
    fontSize: "28px"
    fontWeight: 600
    lineHeight: 1.25
  title:
    fontFamily: "HarmonyOS Sans SC, MiSans, PingFang SC, Hiragino Sans GB, Noto Sans SC, Microsoft YaHei, system-ui"
    fontSize: "20px"
    fontWeight: 500
  body:
    fontFamily: "HarmonyOS Sans SC, MiSans, PingFang SC, Hiragino Sans GB, Noto Sans SC, Microsoft YaHei, system-ui"
    fontSize: "17px"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "HarmonyOS Sans SC, MiSans, PingFang SC, Hiragino Sans GB, Noto Sans SC, Microsoft YaHei, system-ui"
    fontSize: "15px"
    fontWeight: 500
rounded:
  sm: "12px"
  input: "16px"
  md: "22px"
  lg: "24px"
  xl: "30px"
  sheet: "34px"
  pill: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  page-phone: "16px"
  page-wall: "44px"
components:
  tile:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "96px"
  tile-on:
    backgroundColor: "{colors.surface-active}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
  tile-wall:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.md}"
    height: "168px"
  button-solid:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ink-light}"
    rounded: "{rounded.pill}"
    height: "52px"
  sheet:
    backgroundColor: "{colors.glass-float}"
    textColor: "{colors.ink}"
    rounded: "{rounded.xl}"
  list-row:
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    height: "52px"
---

# 设计系统：家

视觉来源是 `../FRONTEND_V2_PLAN.md` 第 3 节，数值来源是 `src/styles/tokens.css`。两者与本文不一致时，以 `tokens.css` 的实际值为准，并更新本文。

## Overview

**Creative North Star：“灯把房间照亮，界面只负责让开。”**

这是 2 到 3 位家人每天要用很多次的控制界面，不是展示页，也不是后台。底色只有中性的黑和灰，画面里的彩色全部来自正在亮着的灯，以及四种状态：制冷、制热、充电、故障。没有灯亮的时候，界面就是安静的。

材质是薄玻璃：半透明底色、上沿一条高光、一圈极淡的描边。玻璃不是装饰，它说明“这一层可以操作”。

**主要特征**

- 状态先用光、颜色、图标、数字和位置表达，说不清才写字。
- 图标就是开关，其他位置打开详情。同一个手势在全站含义相同。
- 正常不写字。异常只写一次，用一句中文说明发生了什么。
- 手机、平板、墙屏用同一套令牌，只有尺寸不同。

## Colors

底色和文字都是中性色，深浅两套一一对应。状态色只在对应的状态出现，不能用来装饰。

### Primary

没有品牌色。主要操作是文字色的实心按钮（`--color-ink` 底，`--color-accent-ink` 字）。

### 状态色

- **制冷** `--color-cool`（#9FD8FF / #0B5F93）：空调正在制冷时的大数字、图标底色。
- **制热** `--color-warm`（#FFB27A / #A2470B）：空调正在制热。提醒也用它（`--color-warn`）。
- **充电** `--color-ok`（#5BE38A / #12733A）：充电中，操作成功的对勾。
- **故障** `--color-danger`（#FF8A7C / #B3261E）：故障、失败、删除和退出。

### 灯色

灯亮时，方块的填充是这盏灯的真实颜色，宽度是亮度。填充上的文字用 `--lamp-ink`；灯色太暗时自动换成 `--lamp-highlight`。只有灯能发光，空调、电视和风扇开启时只让方块变亮。

### Neutral

- **主文字** `--color-ink`、**次文字** `--color-ink-muted`；玻璃浮层里的次文字用 `--ink-muted-float`，保证最差情况下仍有 4.6:1。
- **控件描边** `--color-border-control` 用在开关、选择框，满足 3:1。
- **屏保文字** `--clock-ink`、`--clock-muted`，夜间换成偏暖的 `--clock-night-ink`、`--clock-night-muted`。

### 写死的颜色

组件里只允许物体本身的颜色：色温轨道、取色环、窗帘的布料和天空、照片屏保的暗角、充电光束的高光。每处都有一行注释说明原因，全站不超过 10 处。其他颜色一律用令牌。

### Named Rules

**只有光有颜色。** 除灯色和四种状态色以外，不引入任何彩色。
**颜色不单独说话。** 离线有斜线，故障有文字，开和关在读屏里有状态。

## Typography

**数字字体：** Home Digits（Inter 的子集，只含数字和单位，字重 200 到 600）
**文字字体：** Apple SF Pro / PingFang SC 优先，兼顾各系统自带中文字体，顺序见 `--font-sans`

大数字细而大，是页面里唯一的“标题图”；其他文字只有四档。

### Hierarchy

- **Display**（300，52 / 88 / 124 / 176 px）：室外温度、灯的亮度和墙屏时间、手机电量、墙屏电量。没有读数时写 `--`。
- **Headline**（600，28 px）：页面标题、弹层标题。超过 20 个字符的弹层标题用 22 px，最多四行。
- **Title**（500，20 px）：墙屏上的正文和名称。
- **Body**（400 到 600，17 px）：设备名、列表行、按钮。
- **Label**（400 到 500，15 px）：分组小标题、第二行、时间。这是最小字号。

### Named Rules

**15 px 是下限。** 墙屏的下限是 20 px。输入框和选择框不小于 16 px，否则 iOS 会放大页面。

## Layout

- 手机页边距 16 px，墙屏 44 px。方块在手机上两列、间距 10 px；墙屏四列、间距 16 px。
- 手机底栏四项：首页、房间、车库、更多。960 px 以上换成左侧 64 px 宽的图标胶囊。墙屏没有导航。
- 列表类页面（动态、设置、添加设备）在平板上是居中的 680 px 一栏，标题也在这一栏里。自动化只有在两边都有内容时才分两栏。
- 宽度 959 px 以内时，3D 房间的视图切换放进标题行，读数排成一行。高度不超过 800 px 或宽度的 1.2 倍时，场景和“其他设备”再并排，把高度留给模型。换排法时模型不会突然变小。
- 3D 房间里靠得太近的圆点自动错开，按钮大小不变。圆点移到墙沿上方时，用一条短线连回墙沿。
- 触控区：手机不小于 44×44 px，墙屏不小于 52×52 px（`--touch-min`）。
- 墙屏 22:00 到 7:00 固定用深色，并整体调暗；手机和平板只调暗，不换主题。
- 弹层在手机上从底部升起，最高到离顶 60 px；平板和墙屏是右侧抽屉，左边的房间仍然看得见。
- 内容不能露出半截。手机底栏上沿往上 16 px 开始渐隐到页面底色；弹层内容在底部 20 px 渐隐，滚到底时最后一行不受影响。
- 平板上，场景圆钮的第一个和下面的方块左边对齐；名字比圆钮宽时向两侧伸出，保持一行。

## Elevation & Depth

- **环境画布（L0）**：无灯开启时叠加极克制的天光径向梯度（`--sky-backdrop`，夜间关闭），有灯时叠加最多两处来自当前亮灯颜色的柔和环境光（`AmbientLight`）与 2% 灰噪点消色带。
- **瓷质薄玻璃（L1，方块与列表组）**：`--surface-sheen` 顶面微光泽 + `--color-surface` + `--glass-shadow`（上沿高光、内细环、深浅双层接触影）。不做实时模糊，确保墙屏与长列表零 GPU 负担。
- **液态玻璃（L2，`.glass-float` / `.glass-liquid`）**：仅用于底栏/侧栏、弹层、确认框、提示条、视图切换、3D 控制坞与墙屏操控栏，严控每屏 ≤ 3 层实时模糊。采用纯 CSS 四层光学结构（100% 兼容 Chromium 114 / Safari 17）：透色基质 + `backdrop-filter: blur(26–32px) saturate(1.9–2.1) brightness(--liquid-bright)` + `--liquid-sheen` 液面穹顶光泽 + `--liquid-rim` 135° 斜向镜面高光环（`border: 1px solid transparent` 配 `padding-box` / `border-box`）+ `--liquid-shadow` 悬浮双层投影。`.glass-float` 偏向文字密集浮层（弹层、菜单、提示条、确认框），`.glass-liquid` 偏向晶莹浮空操控栏（底栏、视图切换、3D 坞与悬浮按钮）。
- **液态透镜（L3，Liquid Lens）**：底栏激活态、分段控件与视图切换的滑动选中胶囊使用 `--lens-bg` + `--lens-sheen` + `--lens-shadow`。
- 系统开启“降低透明度”时，全部实时模糊浮层退化为高对比度不透明底色（`--color-surface-elevated`）与 `--color-border-control` 描边。

## Shapes

同心圆角阶梯：12 px（`--radius-sm`）、16 px（`--radius-input` 输入框/内嵌按钮）、22 px（`--radius-md` 设备方块/菜单项）、24 px（`--radius-lg` 列表组/回顾卡）、30 px（`--radius-xl` 菜单/操控栏/确认框）、34 px（`--radius-sheet` 弹层）、全圆（`--radius-pill` 按钮、底栏、分段、开关、滑轨）。嵌套元素遵循“内圆角 = 外圆角 - 内边距”。

## Components

| 组件 | 位置 | 规则 |
|---|---|---|
| 设备方块 | `tiles/DeviceTile.vue` | 点图标开关，点其他位置开详情，横向拖动调主数值。带亮度/进度填充时右侧百分比置于独立未裁切的高对比磨砂胶囊 `.tile-value-pill` 中，避免被填充边缘腰斩。等待时图标外圈脉动，文字不动。离线变暗加斜线 |
| 场景方块 | `views/ScenesView.vue`、`tiles/tile.css` | 点图标执行，点其他位置看详情。右上角只显示一样：N 项未完成、自动执行失败、自动图标 |
| 弹层 | `components/Sheet.vue` | 液态玻璃浮层，标题、右侧动作、底部按钮三个插槽。同一时间只看得见一张：上面一张打开时下面那张淡出，遮罩始终一层。平板和墙屏从第二层起，左上角是返回箭头。关闭后焦点回到打开它的按钮 |
| 提示条 | `components/ToastHost.vue` | 结果已经在画面上看得到时不提示，只报失败、部分失败和看不到结果的操作。永远在弹层和遮罩上面，点它不会关掉弹层；右侧抽屉打开时在左边剩下的区域居中；屏保盖着时不显示 |
| 确认框 | `components/ConfirmationDialog.vue` | 液态玻璃弹窗，只用于会断电、会影响全家、不能恢复的操作。标题是一个问句，正文一句后果。不算弹层，弹出时下面的弹层照常显示 |
| 滑杆 | `controls/ValueSlider.vue` | 凹槽玻璃滑轨，高度就是触控区。拖动时每 250 ms 最多发一次，松手时发最后一次。目标电量用 `commitOnly`：拖动时只预览，松手发一次。拖动被系统打断时，画面回到设备的真实值 |
| 开关 | `.sdk-switch` | iOS 风格翡翠绿开启轨道（`--switch-on-track`）配纯白立体投影圆钮，按住时液滴微拉宽 |
| 分段控件 | `.segments` | 凹槽底配液态透镜滑动指示胶囊，两到四个互斥选项，立即生效 |
| 列表组 | `.page-group` | 瓷质薄玻璃圆角组；带前导图标的行按 iOS 设置页规范将分割线内缩至文字起始位（40 px） |
| 预设按钮 | `details/detail.css` | 选中的那个填色。设备关着时只留一圈描边，因为它没有在运行 |
| 选择行 | `controls/SelectRow.vue` | 整行可点的系统原生选择 |
| 折叠 | `<details>` 加 `.list-row` | 右侧一个右箭头，展开时转 90°，样式在 `base.css` |
| 视图切换 | `ViewSwitch.vue` | 两个图标：立方体是 3D，四宫格是卡片。房间和车库共用一个选择，首页单独记住；未保存选择时宽屏（≥ 768 px）默认 3D，手机默认卡片 |
| 页面类 | `styles/base.css` | `.control-page`、`.page-label`、`.page-group`、`.page-empty`、`.page-action`、`.page-error` |

焦点环是 `--ring-focus`，两圈，任何底色上都看得见。

## Spatial Command Bento（首页驾驶舱）

首页默认（卡片）视图采用面向手机与平板的非对称 **Spatial Command Bento** 驾驶舱，全部数据取自家庭实时状态（零模拟数据、零额外 3D 预加载）：

- **静止零帧与墙屏禁用**：全站共用根元素 `data-motion-idle="true"` 开关，在最后一次触摸、按键、滚动或滚轮操作 10 秒后暂停全部循环动画（`aurora-drift`、`fan-spin`、`cmd-ping`、`bento-ping`、`ev-arc-pulse`，含伪元素）并撤销 `will-change`；下次操作接着播放。墙屏模式（`data-kiosk="true"`）从头到尾不播放。
- **动态极光氛围（`AmbientLight` `aurora`）**：无灯开启时呈现克制的深浅色极光流体底色（`--aurora-1/2/3`，夜间自动熄灭），开灯后与真实灯色 `--amb1/2` 融变，为液态玻璃与瓷质 Bento 卡片提供可折射的纵深光源。
- **状态胶囊带（`.command-pills`）**：胶囊最小高度 44 px，聚合空气等级/PM2.5、主功率传感器读数（带与“环境与能源”页一致的传感器名称，不含充电桩）、有人雷达与充电进度；仅在有遥测时显示，在卡片与 3D 驾驶舱视图下均可见。`≥ 1024 px` 时通过正常 flex 布局排在头部湿度右侧，放不下自动换行，切换视图时胶囊不动。
- **Bento 模块（`components/dashboard/`，统一 `.bento-card` 瓷质斜光边框，零实时模糊严控 GPU 预算）**：
  - `EvEnergyCard`：240° 精密 SVG 电量弧形仪表 + 目标刻度 + 续航/充电功率/本次充电量；充电功率只留在此卡；充电中但不知道电量时画空圈。
  - `ClimateAirCard`：PM2.5 空气质量色谱光条 + 净化器滤芯进度环 + 有人雷达 + 温湿度/照度芯片。
  - `EnergyNasCard`：无主机数据时标题只写“能源”，有主机数据时写“能源与主机”。标题数字与 24h 曲线绑定同一个传感器并显示与“环境与能源”页一致的名称，旁边的电量（kWh）也附传感器名称。功率/电量/照度等步进单位的曲线在两次读数之间保持前值，不做平滑。首页重新显示、切回前台或持续可见时，每 10 分钟（以及上次加载失败后）自动重新拉取。
  - `RoomsMatrixCard`：手机端横滑（`scroll-padding-inline: 16px` 对齐页边距）、平板/桌面网格的空间传送门，实时叠加房间最亮灯色光晕与运行数；无设备开启时不显示“静默”；支持一键切入 3D 全景。
  - `HomePulseCard`：下一个即将执行的定时 + 最近 3 条聚合动态，直接读取 session 启动 1 秒后拉取的 store，不在首页单独截断历史请求。
- **3D 首页舞台（“全屋 / 大房间 + 几个小房间”）**：
  - 布局里带 `rooms` 数组的全屋模型会排在第一位（名称“全屋”，占最多 8 个模型中的一个），不对应中枢里的同名房间，失败时消失且不变成胶囊。没有全屋模型时，初始大房间按“有人 → 开启最多 → 第一个”选择；只有全屋模型时也能切到 3D 并占满宽度。
  - 宽屏（`≥ 768 px`）默认 3D（若未保存 `ha_home_view`）：左侧大画面（全屋在标题行与舞台底边之间垂直居中，避免宽屏受限时碰到左下角胶囊），右侧一列玻璃底小房间方块（宽 `clamp(196px, 33% W, 236px)`，方块不低于 72 px，全屋有独立缩放比例不压小其他房间）；手机未保存时默认卡片并保持 0 字节 3D 下载，切到 3D 后小房间在下方一行 4 个（正好 5 个小房间时一行 5 个且大画面高为 `min(290px, 82% W)`）。
  - 全屋状态只写“N 开启”（取自页头运行数，圆点用 `--color-ink`，0 台不写）。每个有设备的房间通过真实镜头 `onPicture` 在 SVG 层生成地面多边形链接（每边透明描边外扩 7 px，`role="group"`“全屋”，Tab 顺序按中枢房间顺序，焦点框 2.5 px 画在多边形上，悬停/按下仅该房间变色 10%/20% 且不缩放整个模型；“全屋”标题不可点击，互换时点选区立即隐藏）。
  - 点小房间与大画面 560 ms `--ease-spring` 清晰互换（变大的先按大尺寸画好再移动，变小的到位后重画），不重建画布；全屋变成小方块后名称为“放大全屋”，点它可换回。单个房间做大画面时，点模型进入详情、点空白无反应。
  - 状态文字只写“有人”“N 开启”及车库状态（不含温度与 PM2.5），用 `aria-describedby` 关联（全屋链接指向对应小方块已有的状态文字，无小方块不加）。彩色仅来自灯色（淡入淡出 280 ms）与车库状态色。
  - 3D 与卡片视图共用同一段常用设备 `.tile-grid`（3D 下不显示“常用设备”标题与“编辑”按钮）和右侧 4 张 Bento 遥测卡，切换视图只淡入淡出 `.bento-main`。
- **响应节奏**：手机端（`< 768px`）优先将常用设备网格置顶，确保无场景时首屏 8 个方块完整可见；平板竖屏（`768–1023px`）侧栏遥测自动排为双列 Bento；横屏与桌面（`≥ 1024px`）呈现 `7:5` 非对称主控驾驶舱。

## 3D 视图

房间、车库和首页各有一个 3D 视图，与卡片视图功能相同。规则的完整版本在 `../FRONTEND_V2_PLAN.md` 第 4 到第 7 节，这里只写界面层面的约定。

- **白模加真实的光。** 房间全部是哑光白，颜色只来自正在亮着的灯。只有车漆和玻璃有反射。
- **白天也看得出灯开没开。** 深色主题的白天，日光和天空减到 35%，灯光减到 80%；浅色主题日光不减，灯光减到 55%。夜里两种主题都不减。
- **设备是按钮，不是画上去的点。** 圆点实心是开，空心是关，斜线是离线，空调显示设定温度。手机不小于 44 px，墙屏不小于 52 px，点到两个之间时取最近的一个。
- **点一下的含义固定。** 灯和风扇立即开关并选中；空调、窗帘、电视、音箱和带断电保护的插座只选中；长按任何设备都只选中。点空白处取消。
- **数字和操控栏永远是普通界面。** 它们浮在画面上，用浮层玻璃，不画进 3D。操控栏没有选中设备时显示场景。墙屏上，只能开关的设备操控栏宽 420 px，居中。
- **静止时不绘制。** 状态变了才画，画完就停。充电流动每秒最多 30 帧，屏保和后台完全停止。
- **画不了就给卡片。** 没有布局文件、没有 WebGL 2 或只有软件渲染时直接显示卡片，不出现切换图标，也不弹错误。
- 灯线就是电量刻度：从充电线一侧亮到车头，短横是目标电量。充电时变绿，故障时变红。只有车辆离线时，电量变灰，续航的位置写“离线”，不画目标短横。

## Motion

按下 90 ms（松手 360 ms 弹簧回弹），常规微交互 160 ms，灯光/填充与色温 280 ms，退场 180 ms，弹层 320 ms。常规变化使用长尾减速 `cubic-bezier(0.22, 1, 0.36, 1)`，支持 `linear()` 的浏览器在开关、按压回弹、分段胶囊与菜单入场叠加轻微过冲的物理弹簧（`--ease-spring` / `--ease-spring-snappy`），否则平滑回退到减速曲线。

- **色值与环境光融变**：通过 CSS `@property` 注册 `--c`、`--amb1`、`--amb2` 为 `<color>`，灯色切换与环境光渐变平滑过渡；灯灭时环境光 320 ms 淡出（开启 420 ms 淡入）。
- **无重排核心控件**：亮度/温度/音量/目标电量滑杆、窗帘开合、语音波形均通过合成器属性（`translate` / `scaleX` / `scaleY` / `clip-path`）过渡；大数字统一使用 `tabular-nums`，拖动不抖动。
- **分段控件与浮层**：2 至 4 项 `.segments` / 视图切换使用滑动指示胶囊；确认框与“更多”菜单从触发点微缩弹出；车库操控栏在手机端平滑展开、桌面与墙屏悬浮弹起；3D 房间操控栏与镜头聚焦协同过渡；堆叠弹层退让时叠加轻微景深缩放与位移（底部上移、右侧左退，不干涉 `@ui-sdk` 自身的 `translate` 拖拽）；提示条按顶部/底部方向微移弹入并支持列表 `.toast-move` 补位与详情平滑展开。
- **精细控件手感**：开关 `.sdk-switch` 圆钮按住时液滴微拉宽（右端锚定在轨道内）；滑动确认 `SwipeConfirm` 拖动中提示文字随进度渐隐，达阈值后视觉锁定终点并弹入对勾，下一次操作立即解锁。
- **网格拖拽重排**：场景页与墙屏编辑态拖动排序时，被抓卡片实时 `translate3d` + `scale(1.04)` 跟手并带浮层阴影，其余卡片冻结格位快照后平滑让位，落位与取消及键盘换位均通过 FLIP 动画平滑归位。
- **3D 物理驱动**：`spatial/motion.ts` 提供解析式阻尼弹簧与软限幅橡皮筋曲线。房间聚焦用临界阻尼弹簧（支持打断并继承速度），拖拽旋转边界带橡皮筋阻力，松手后带惯性停在新角度，点“复位视角”或双击空白处回正；车库 3D 灯光/SOC 过渡 340 ms `easeOutQuart`，车可以自由转动，双击回正。静止画面依然保持 0 帧渲染，屏保每分钟换一次位置，其余时间不动。
- **减弱动态效果**：不再用通配符强制抹掉颜色或图标反馈，而是仅去除位移、缩放、旋转与循环动画，保留 120 ms 的 `opacity` / 颜色状态反馈，等待环与加载图标改为静态高对比提示。
- **进出房间**：一间房只有一块画布，在首页和房间页之间来回搬，不换成截图，也不重建。进入时模型从原位长大，返回时缩回原位，都用临界阻尼弹簧（响应 0.46 s 和 0.40 s），中途反向时接着当前的大小、速度和角度走。大画面是全屋时，起止矩形按房间在全屋画面里的投影位置和比例计算，首页缩放中心也对准这里：进入时 140 ms 淡入并从对应 `angle` 转到房间默认角度；返回时快到位（剩余约 4%）即开始 140 ms 淡出并转回 `angle`，随后在小方块里 220 ms 淡入。切到其他房间再返回会落回新房间位置（不在全屋里或无模型时沿用原规则）。其余内容 120 ms 淡出，邻近的房间向外退开。
- **切换房间**：两间房并排平移 560 ms，方向按房间顺序，镜头各转 12°，两间都是实心的，不重影。
- **3D 与卡片互换**：亮着的设备，卡片从自己的圆点里长出来（480 ms），返回时缩进圆点（340 ms）；其余卡片原地淡入。切换按钮不移动。
- **首页和车库切换视图**：按钮当帧响应。旧视图先淡出（首页 120 ms，车 200 ms），新视图在 240 ms 内淡入，页面不横移。
- **车库登场**：1.25 s 内灯线走到当前电量，车身随后显出，镜头停稳。控件第一帧就能用。
- **车库画布只建一次**：离开后带着图形上下文停放，下次进来直接用。车模在首页画完、浏览器空闲时提前加载；省流量模式下不提前加载。
- **转场不挡点击。** 开启“减弱动态效果”，或浏览器已经放过自己的返回动画时，直接换页。
- 屏保 400 ms 淡入，300 ms 淡出；防烧屏换位时只过渡透明度。

## Do's and Don'ts

**要**

- 写界面文字之前先问：光、颜色、图标、数字或位置能不能说明？
- 失败时写清楚哪台设备、为什么，并给出下一步。
- 读屏名称写完整的中文，包括设备、动作和状态。
- 读数的名字用次要色，数值用正文色。按设备设置的精度显示；没有设置时最多两位小数，去掉末尾的 0。100 kWh 以上最多一位。照度、功率和电量的曲线在两次读数之间保持前一个数值，不画斜线。
- 新页面先用现有的页面类和弹层拼，不够再加。

**不要**

- 不要均分的卡片加“图标、标题、副标题”三件套，不要彩色渐变、发光边框和徽章。
- 不要解释性小字、欢迎语、状态标签、内部编号和英文字段名。
- 不要在容器的悬停样式里用 `filter` 或 `transform`：它会让绝对定位的子元素换参照物，位置跳动。
- 不要依赖 Chromium 114 和 Safari 17 之后才有的特性。
- 不要用基础几何体拼家具或车身，不要在 3D 画面上写说明文字。

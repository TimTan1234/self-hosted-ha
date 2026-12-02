---
name: "家 — 智能家居控制面板"
description: "暖木声学与器物志 — 基于 Headless HA 的家庭日常控制面板设计系统"
colors:
  hearth-terracotta: "#E85D2A"
  hearth-terracotta-hover: "#F06D3D"
  hearth-terracotta-text: "#F48358"
  kiln-ember: "#C2410C"
  kiln-ember-hover: "#A83709"
  kiln-ember-text: "#A53408"
  walnut-charcoal: "#151311"
  espresso-subtle: "#1D1A17"
  espresso-surface: "#221F1C"
  espresso-surface-active: "#2B2622"
  espresso-elevated: "#27231F"
  walnut-hairline: "#38322C"
  walnut-control-border: "#73685D"
  oat-parchment: "#F5F0E8"
  stone-muted: "#B8AEA1"
  stone-subtle: "#9A8F82"
  warm-oat: "#F3EFE7"
  stoneware-subtle: "#E9E3D8"
  stoneware-surface: "#FDFBF7"
  stoneware-surface-active: "#FFFFFF"
  stoneware-hairline: "#DDD5C8"
  stoneware-control-border: "#8C8276"
  charcoal-ink: "#1C1916"
  umber-muted: "#574F46"
  umber-subtle: "#5F574D"
  cool-glaze: "#4FAEC2"
  deep-glaze: "#156E82"
  amber-heat: "#ECA043"
  ochre-heat: "#A85C08"
  sage-ok: "#4BB57D"
  forest-ok: "#16663F"
  honey-warn: "#E6A832"
  bronze-warn: "#7D4D00"
  vermilion-danger: "#F57B72"
  crimson-danger: "#B0241B"
  circadian-night-bg: "#110F0D"
  circadian-night-accent: "#DC5827"
  circadian-light-bg: "#EAE3D5"
typography:
  kiosk-clock:
    fontFamily: '"HarmonyOS Sans SC", "MiSans", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "5rem"
    fontWeight: 500
    lineHeight: 1.05
    letterSpacing: "-0.03em"
    fontFeature: '"tnum" 1'
  display:
    fontFamily: '"HarmonyOS Sans SC", "MiSans", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "2.25rem"
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: "-0.02em"
    fontFeature: '"tnum" 1'
  headline:
    fontFamily: '"HarmonyOS Sans SC", "MiSans", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: 1.25
  title:
    fontFamily: '"HarmonyOS Sans SC", "MiSans", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "1.1875rem"
    fontWeight: 600
    lineHeight: 1.35
  body:
    fontFamily: '"HarmonyOS Sans SC", "MiSans", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: '"HarmonyOS Sans SC", "MiSans", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "0.875rem"
    fontWeight: 600
    lineHeight: 1.3
  mono:
    fontFamily: '"SF Mono", ui-monospace, "Cascadia Code", Menlo, Consolas, monospace'
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.4
    fontFeature: '"tnum" 1'
rounded:
  xs: "6px"
  sm: "10px"
  md: "16px"
  lg: "22px"
  xl: "28px"
  pill: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  base: "16px"
  lg: "20px"
  xl: "24px"
  2xl: "32px"
  3xl: "40px"
  4xl: "48px"
components:
  button-primary:
    backgroundColor: "{colors.hearth-terracotta}"
    textColor: "{colors.walnut-charcoal}"
    typography: "label"
    rounded: "{rounded.pill}"
    padding: "0 18px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "{colors.hearth-terracotta-hover}"
  button-ghost:
    backgroundColor: "{colors.espresso-subtle}"
    textColor: "{colors.oat-parchment}"
    typography: "label"
    rounded: "{rounded.pill}"
    padding: "0 16px"
    height: "44px"
  device-tile:
    backgroundColor: "{colors.espresso-surface}"
    textColor: "{colors.oat-parchment}"
    rounded: "{rounded.md}"
    padding: "14px"
  device-tile-active:
    backgroundColor: "{colors.espresso-surface-active}"
    textColor: "{colors.oat-parchment}"
    rounded: "{rounded.md}"
    padding: "14px"
  scene-chip:
    backgroundColor: "{colors.espresso-surface}"
    textColor: "{colors.oat-parchment}"
    typography: "label"
    rounded: "{rounded.pill}"
    height: "44px"
  nav-item:
    backgroundColor: "{colors.espresso-surface}"
    textColor: "{colors.oat-parchment}"
    typography: "label"
    rounded: "{rounded.sm}"
    padding: "0 14px"
    height: "44px"
  input-field:
    backgroundColor: "{colors.espresso-subtle}"
    textColor: "{colors.oat-parchment}"
    typography: "body"
    rounded: "{rounded.sm}"
    padding: "8px 12px"
    height: "48px"
  segmented-item-active:
    backgroundColor: "{colors.espresso-surface-active}"
    textColor: "{colors.oat-parchment}"
    typography: "label"
    rounded: "{rounded.xs}"
    padding: "0 12px"
    height: "44px"
  slider-thumb:
    backgroundColor: "{colors.hearth-terracotta}"
    rounded: "{rounded.pill}"
    width: "28px"
    height: "28px"
---

# Design System: 家 — 智能家居控制面板

## Overview

**Creative North Star: "暖木声学与器物志"**

本系统以居家日常操控（Operate 模式）为唯一中心，把智能家居面板打造成一件贴合掌心或挂在墙面的哑光器物：夜间不刺眼、日间不发灰、待机状态自然退后，仅将当下正在点亮、制冷、制热或移动中的物理设备温和地推到视觉前景。

界面不模仿极客运维后台，拒绝密集仪表盘、霓虹光环和无止境的数据堆砌；它服务于家中的每一位成员——在 1 秒内看清哪些灯开着、空调设在多少度、中枢是否在线，并在单指轻触后立即给出与物理设备一致的即时反馈与可信纠错。工程上采用原生 CSS 自定义属性、`@ui-sdk/vue` 无头原语桥接层与 Vue Scoped CSS，无 Tailwind 运行时依赖，全量初始入口产物控制在 80 KB gzip 以内。

**Key Characteristics:**

- **双极温润材质**：深色采用核桃木炭底色（#151311），浅色采用温润陶石器面（#F3EFE7），并借助 CSS `light-dark()` 与显式 `[data-theme]` 同步切换。
- **活跃聚焦（Active-Trace Emphasis）**：熄灭与待机设备沉入安静卡面，唯开启设备提亮至激活表面并叠加柔光或状态底色，让全屋状态一扫即明。
- **米家式拆分热区（Split Hit Area）**：列表卡片整面点击进入二级物理级控制详情页，右上角独立圆形开关（`≥ 44px × 44px`）一键直控且绝不嵌套按钮。
- **真实物理映射模型**：二级页内建灯光束光角、空调导风叶与扇形刻度弧、双开窗帘日照透光量、风扇叶片转速 SVG 模型，随拖拽平滑联动。
- **壁挂 Kiosk 与夜间生理节律**：支持 `2–3m` 视距放大（`1.25×`）、防烧屏微幅漂移时钟屏保及深浅双主题夜间柔和衰减。

## Colors

以低饱和暖灰阶铺陈安静底座，将炽陶橙留给主操作与活跃状态，将釉青与琥珀严格锁定为空调制冷/制热的物理热学语义。

### Primary
- **Hearth Terracotta** (`hearth-terracotta`, `#E85D2A`): 深色主题下的核心主强调色，用于已开启设备开关按钮、高亮进度条、主提交按钮与灯光开启热源焦点；悬停态提升至 **Hearth Terracotta Hover** (`#F06D3D`)，正文级强调文本使用 **Hearth Terracotta Text** (`#F48358`) 确保深底对比度。
- **Kiln Ember** (`kiln-ember`, `#C2410C`): 浅色陶石器主题下的深窑橙主强调色，保证白纸陶底与亮按钮上的 WCAG AA 文本对比度；悬停态收深至 **Kiln Ember Hover** (`#A83709`)，正文与链接文字采用 **Kiln Ember Text** (`#A53408`)。

### Secondary
- **Cool Glaze** (`cool-glaze`, `#4FAEC2`) / **Deep Glaze** (`deep-glaze`, `#156E82`): 专用于空调制冷模式（`mode === 'cool'` / `hvac_action === 'cooling'`）的风叶气流、刻度弧、温度滑轨与活跃芯片，严禁挪作普通按钮装饰。
- **Amber Heat** (`amber-heat`, `#ECA043`) / **Ochre Heat** (`ochre-heat`, `#A85C08`): 专用于空调制热模式及暖色温预设点缀。
- **Semantic Status** (`sage-ok` `#4BB57D` / `forest-ok` `#16663F`；`honey-warn` `#E6A832` / `bronze-warn` `#7D4D00`；`vermilion-danger` `#F57B72` / `crimson-danger` `#B0241B`): 专用于中枢在线点、部分失败提示、指令执行失败徽章与退出确认提示，深浅双套均满足 4.5:1 以上文本可读性。

### Neutral
- **Walnut Charcoal** (`walnut-charcoal`, `#151311`) 与深棕分层（`espresso-subtle` `#1D1A17`、`espresso-surface` `#221F1C`、`espresso-surface-active` `#2B2622`、`espresso-elevated` `#27231F`）：构建深色环境零眩光的层级景深，线框采用 **Walnut Hairline** (`#38322C`)，交互控件描边提升至 **Walnut Control Border** (`#73685D`)。
- **Warm Oat** (`warm-oat`, `#F3EFE7`) 与浅陶分阶（`stoneware-subtle` `#E9E3D8`、`stoneware-surface` `#FDFBF7`、`stoneware-surface-active` `#FFFFFF`、`stoneware-hairline` `#DDD5C8`）：构建强光下温润耐看的浅色界面，次要文本 **Umber Muted** (`#574F46`) 与 **Umber Subtle** (`#5F574D`) 在浅石器底上维持高对比度。
- **Circadian Shifts** (`circadian-night-bg` `#110F0D`、`circadian-night-accent` `#DC5827`、`circadian-light-bg` `#EAE3D5`): 夜间生理柔光时段（`[data-circadian="night"]`）在深色与浅色模式下同步压低纸面刺眼白点与蓝光峰值。

### Named Rules
- **The Active-Trace Emphasis Rule.** 首页与房间网格中的关闭或只读卡片保持扁平静置，唯开启中的灯光、运行中的空调、运动中的窗帘或运行中风扇启用激活表面与局部氛围光斑，且单屏高饱和强调色面积严格克制在 10% 以下。
- **The Contrast-Locked Status Badge Rule.** 动态列表与 Toast 中的状态徽章绝不把低透明彩色字直接叠在同色浅底上产生糊边；失败卡片内的徽章固定回落至实心器皿表层背景（`var(--color-surface)`）搭配锁定对比度的语义文字色。
- **The Circadian Attenuation Rule.** 生理柔光模式同时支持深色（降低峰值对比至 `#E5DDD2`/`#110F0D`）与浅色（收敛刺眼纯白至羊皮纸 `#EAE3D5`/`#F6F1E6`），确保夜间任何主题开关均产生可感降眩效果。

## Typography

**Display Font:** `"HarmonyOS Sans SC", "MiSans", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
**Body Font:** 同 Display Font（系统内建中文无衬线家族，零 WebFont 首屏阻塞）
**Label / Mono Font:** `"SF Mono", ui-monospace, "Cascadia Code", Menlo, Consolas, monospace`

**Character:** 以国产硬件系统字体（HarmonyOS Sans SC / MiSans / PingFang SC）展现中文方正稳重的现代器物比例，并强制所有温度、亮度、百分比、时钟与功耗数字启用 `font-variant-numeric: tabular-nums` 等宽数字特性。

### Hierarchy
- **Kiosk Clock** (`500`, `5rem` / 屏保内响应式 `clamp(4.25rem, 8vw, 5.5rem)`, line-height `1.05`): 仅用于全屏壁挂 Kiosk 防烧屏时钟屏保主时刻。
- **Display** (`600`, `2.25rem`, line-height `1.1`): 设备二级控制页物理读数核心（目标温度 `21.0°`、开合度 `70%`、灯光亮度 `72%`）。
- **Headline** (`600`, `1.5rem`, line-height `1.25`): 页面主标题（`早上好`、`系统设置`、房间名称、设备名称）。
- **Title** (`600`, `1.1875rem`, line-height `1.35`): 区块二级标题与对话框标题。
- **Body** (`400`, `1rem`, line-height `1.45`): 设备名称、场景动作摘要、对话框正文。
- **Label** (`600`, `0.875rem`, line-height `1.3`): 按钮标签、胶囊选项卡、副状态短句与指标说明；辅标签及刻度下限使用 `0.75rem`。
- **Mono** (`500`, `0.75rem`, line-height `1.4`): Kiosk 访问 URL 与诊断明细项。

### Named Rules
- **The Tabular Live-Readout Rule.** 所有会随滑动、计时或 WebSocket 推送高频变化的数字（室温、目标温度、亮度%、色温 K、开合%、时钟、功耗与诊断率）必须声明 `tabular-nums`，杜绝数值跳变引发左右抖动或核心指标布局偏移。

## Layout

采用移动优先的无壳式渐进容器：`< 900px` 视口底部固定 `64px` 五栏导航栏；`≥ 900px` 切换为左侧固定 `220px` 导航轨（含品牌点阵与底部持久连接状态 pill），右侧主内容区设最大宽度 `1160px` 居中，内置跳转链接（`#main-content`）。首页在移动端与平板端采用上下单列流（常用场景横向滚动条附右侧渐变遮罩提示，常用设备 `2` 列 → `640px` 以上 `3` 列），在桌面端切换为 `1.15fr : 0.85fr` 非对称双栏（常用设备在左，房间概览与能耗入口在右）。设备二级详情页在移动端纵向堆叠，桌面端按 `1.05fr : 1fr` 并列排布物理交互舞台与能力控制卡片。进入壁挂终端模式（`?kiosk=1&room=<id>`）后隐藏侧轨与底栏，应用 `[data-kiosk="true"]` 将字体基准放大 `1.25×`、触控最小热区抬升至 `52px`、卡片最小高度锁定 `120px`。

### Named Rules
- **The Fixed-Cell State Glyphs Rule.** 卡片右上角电源按钮/状态位宽度与位置固定（`min-width: var(--touch-min)`，`flex-shrink: 0`），状态文字更新、Pending 呼吸印记（通过 `::after` 伪元素描边实现）或能力徽标切换绝不改变兄弟节点几何尺寸（实测核心路由 Lighthouse `CLS = 0`）。
- **The Mi Home Split Hit-Area Rule.** 控制类设备卡片内部严格划分为两个平级 `<button>`——主信息区负责导航进入详情，右上角独立开关按钮（`@click.stop`）负责即时切换，严禁出现 `<button>` 内嵌 `<button>` 的非法语义或误触冲突。

## Elevation & Depth

本系统采用「静置扁平分段，操作/聚焦轻浮起」的克制空间秩序：默认静止的卡片与分段框依赖色彩表面差异（`--color-bg` → `--color-bg-subtle` → `--color-surface`）和 `1px` 极细线框建立前后关系，不普遍投射重阴影；仅已开启的活跃设备卡片、固定悬浮的 Kiosk 退出条与弹出对话框启用柔和的环境光影以表达物理脱离层级。

### Shadow Vocabulary
- **Active Tile Dark** (`box-shadow: 0 8px 24px -8px rgba(0, 0, 0, 0.45)`): 深色主题下活跃设备卡片及登录面板的环境底影。
- **Active Tile Light** (`box-shadow: 0 8px 20px -10px rgba(28, 25, 22, 0.16)`): 浅色陶石器主题下激活卡片的微弱投影，避免白底灰脏。
- **Sheet Elevation** (`box-shadow: 0 20px 48px -12px rgba(0, 0, 0, 0.65)` 深色 / `0 20px 44px -14px rgba(28, 25, 22, 0.24)` 浅色): 模态对话框与底部弹出面板。
- **Focus Ring** (`box-shadow: 0 0 0 2px var(--color-bg), 0 0 0 4px var(--color-accent)`): 全站统一双圈高可见焦点环，深浅与夜间主题下均保持清晰隔离度（登录输入框额外搭配透明 `2px` outline 适配系统高对比度模式）。

### Named Rules
- **The Tonal Calm Rule.** 静态信息卡、诊断折叠框、设置列表条目、次级胶囊在静止态不使用阴影，通过浅色层差与 `1px solid var(--color-border)` 维持器皿般的平整桌感。

## Shapes

圆角随容器尺寸递进收敛，建立一致的温润石器倒角轮廓：分段指示块使用微圆角 `6px`（`xs`）；表单输入、内嵌分组面板及导航条目使用 `10px`（`sm`）；普通设备卡片与周能耗卡片使用 `16px`（`md`）；房间氛围卡、二级详情物理舞台、模态弹窗使用 `22px`（`lg`）；局部强调容器可用 `28px`（`xl`）；所有独立行动按钮、开关、场景芯片、分段选项与状态胶囊统一使用全圆胶囊 `9999px`（`pill`）。所有真实接口边界描边为实线，唯有前端占位演示功能（“模拟数据 · 后端待扩”标签及“新建场景”按钮）明确使用虚线框标示，不误导成员。

## Components

- **Buttons**: 主行动按钮采用胶囊圆角（`9999px`）、高对比实心填充（`#E85D2A` 配 `#151311`，或浅色 `#C2410C` 配 `#FDFBF7`）、至少 `44px` 触控高（登录/保存核心提交钮提升至 `max(48px, var(--touch-min))`）；幽灵辅助按钮使用次级底面（`bg-subtle`）与清晰控件描边。
- **Chips & Segmented Controls**: 常用场景芯片内置「左触发执行 + 右 `...` 详情弹窗」双热区，聚焦态禁裁阴影；设置页主题切换器使用 `@ui-sdk/vue/segmented-control` 并将滑动指示层绑定 `transform: translate3d(...)` 实现纯合成器过渡。
- **Cards / Containers**: 设备瓷砖严格维持右上固定角标与左下标题/状态字对齐，顶部光晕（Lights/Climate）跟随状态或色彩变量过渡；故障态卡片使用语义红柔底与清晰边框标出“失败”并禁止只靠灰度表示离线。
- **Inputs / Fields**: 密码/令牌输入框采用原生语义 `<label>` + `<input>`，外框高度 `48px`，内置 `44×44px` 明暗切换眼型按钮，错误信息经 `aria-describedby` 与 `role="alert"` 实时播报。
- **Navigation**: 桌面端 `220px` 侧栏与移动端 `64px` 底部标签栏共享单组导航元信息，`aria-current="page"` 明确标出当前激活路由；房间切换条语义化为 `<nav>` 链接组。
- **Hardware Stage SVGs & TickSlider**: 灯光台灯/吸顶灯模型改用无滤镜径向光罩渐变表现色温与 RGB；空调导风叶与风扇扇叶旋转在动画挂起与速度变化间通过 `animation-play-state` / `updatePlaybackRate()` 连续平滑过渡；所有 `TickSlider` 在拖拽回原点松手、窗口失焦或组件销毁时通过捕获阶段全局清理确保乐观锁 100% 释放。
- **Motion & Reduced-Motion Discipline**: 全部微交互严格限定在 `140ms` / `200ms` / `240ms` 与 `cubic-bezier(0.16, 1, 0.3, 1)` 内，动画仅驱动 `transform` 与 `opacity`（不动画 `width`/`left`/`box-shadow`）；在 `@media (prefers-reduced-motion: reduce)` 下仅取消纯装饰持续运动（屏保漂移按钮隐藏、叶片/光晕平滑插值关闭、滑动/弹窗时长归零），保留状态色彩切换。

## Do's and Don'ts

### Do:
- **Do** 对所有交互控件强制保底 `min-height: var(--touch-min)`（日常 `44px`，Kiosk `52px`），长文本容器配置 `min-width: 0; overflow-wrap: anywhere;`。
- **Do** 在离线（`ha_connected === false` 或 `available === false`）与失败态展示明确文本印记和可点击“重试/重新加载”路径，区分加载骨架、无数据和网络报错三类状态。
- **Do** 为所有异步渲染图表（`SensorHistoryChart` uPlot）通过 DOM 探针解析 CSS `light-dark()` 变量，并监听主题、夜间模式与容器尺寸实时重绘。
- **Do** 使用 `tabular-nums` 对齐所有数值、读数、时钟与百分比进度标签。

### Don't:
- **Don't** 在卡片外层交互按钮内部嵌套另一个 `<button>`（如开关圆钮或场景细节热区）。
- **Don't** 对整张离线卡片强加 `opacity: 0.48` 整体半透明导致名称与图标低于对比度下限；改用暗沉表面+虚线框配合柔和图标衰减。
- **Don't** 在侧栏、底栏、设置卡片或卡片内容区使用截断重点信息或隐藏焦点的 `overflow: hidden`；焦点环必须完整可见。
- **Don't** 使用 `border-left: 4px solid` 作为卡片/Toast 强调条纹，改用完整闭合描边与克制柔底色表达状态。
- **Don't** 在生产源码中使用任何 `entity_id`、底层运维缩写或虚假连续轮询（全部动作经统一别名与能力表驱动）。

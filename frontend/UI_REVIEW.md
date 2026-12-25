# 家庭大屏 UI 审查与升级计划

> 本文记录 2026-12-22 以前的旧界面。旧截图和桌面验收图册已从仓库删除，下面的链接指向当时的提交 f583f75。新界面见 `FRONTEND_V2_PLAN.md`，新截图在 `screenshots/`。

建议先修正批量控制反馈，再用游戏室试点。保留 Vue 3、Pinia、ui-sdk、现有路由和设备通信层。大屏以 1280×800 为基准，兼顾 1920×1080。窄屏保留独立详情页。

[互动样稿](wireframes/room-review.html) · [截图](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/wireframes/room-review.png) · [旧版首页参考](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/home-1280-dark.png) · [旧版墙屏参考](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/kiosk-v2-control-1280-light.png)

依据为仓库截图、当前源码与 config.home 的静态配置。旧截图中的空调、窗帘等是演示内容，不能代表当前部署。样稿用断网 Chromium 渲染，读数与设备状态均为模拟，导航仅示意。初审后已在模拟环境运行升级版应用。未连接真实 HA 或验证实机延迟。

## 第十三轮 · 手机 PWA

| 375 × 812 | 首页 | 房间 | 环境与能源 |
| --- | --- | --- | --- |
| 浅色 | [首页](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/mobile/home-light.png) | [房间](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/mobile/gaming_room-light.png) | [环境](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/mobile/insights-light.png) |
| 深色 | [首页](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/mobile/home-dark.png) | [房间](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/mobile/gaming_room-dark.png) | [环境](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/mobile/insights-dark.png) |

首页将温湿度来源与指标分行，房间页自动滚动到当前标签，离线提示换行。环境页使用双列读数和独立的时间范围控件。底栏保留七个入口，助手缩成图标。

在 frontend 目录运行 `npx playwright test mobile.spec.ts`。使用模拟设备和 Chromium 触屏模式，检查 13 个页面在 320×568、375×812、430×932、844×390 下的整页宽度及关键控件溢出。另测灯光清单、常用设备编辑、断线提示、趋势切换。真机仍需检查加入主屏幕后安全区、软键盘和后台恢复。

## 第十二轮实现记录

[桌面验收图册](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/wireframes/release.html) · [夜间登录预览](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/release/login-dark-1280.png) · [发布与回退](release/README.md)

**桌面设计框架**　以家庭成员每天反复使用的固定屏幕为主。侧栏宽 220px，常规内容最大宽度 1120px，洞察页放宽到 1440px。页面标题 28px，首页问候语按屏幕使用 32px 或 38px。读数用等宽数字减少跳动，墙屏主要触控目标至少 52px。

日间底色 #f1f4f6 配深色正文 #1a2937。深色底 #161c21、卡面 #253038，夜间进一步压暗至 #10171d。暖金 #ffca7e 标记重点动作，绿色 #73d7a1 表示正常，离线与等待同时使用文字反馈。

- 登录页改为住宅景观与登录表单双栏，统一日夜主题和页面标题。提高深色在线状态对比度。
- 设备卡、传感器、灯具模型和电源按钮的读屏名称保留可见文字。标签页支持方向键、Home 和 End。墙屏设置的提示与可配置的闲置时间一致。
- 生产构建覆盖 13 个页面或状态、日夜两套主题和两种桌面尺寸，共 52 张模拟截图。键盘焦点与横向溢出检查通过。axe 未报告明确违规，背景图上的文字对比度及部分控件名称仍需人工复核，不能据此宣称完全符合 WCAG。
- 142 项单元测试通过。常规浏览器回归与截图共 44 项，首次有 1 项因读屏名称空格匹配失败，修正测试后相关 3 项全部通过。另两组生产验收通过。PWA 专项验证了离线缓存、4 张设备卡锁定及模拟后端重启后的自动恢复。
- 已生成并隔离验证 Linux amd64 前端候选镜像。未替换家庭服务。真实设备反馈延迟、墙屏休眠唤醒、无线重连和 72 小时连续运行仍需实机确认。

## 第十一轮实现记录

[交互式验收报告](wireframes/stability.html) · [报告截图](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/stability.png) · [复测方法](soak/README.md)

在本地 Chromium 运行前端生产构建，连接内存数据库与模拟中枢。每轮访问七个侧栏页面，再打开并关闭一次设备抽屉，同时保留一个空闲的墙屏窗口。两次运行各自启动，均未使用实际家庭设备。

| 实测项目 | 初测 | 常亮恢复修复后 |
|---|---:|---:|
| 循环及唤醒实际用时 | 136 秒 | 181 秒 |
| 侧栏页面切换 | 1,512 | 1,953 |
| 抽屉开合 | 216 | 279 |
| 桌面与墙屏各自收到的心跳响应 | 5 | 7 |
| 浏览及唤醒发出的 WebSocket 设备控制帧 | 0 | 0 |
| 结束时桌面 JS 已用堆 | 10.12 MiB | 10.53 MiB |
| 唤醒后墙屏 JS 已用堆 | 3.96 MiB | 3.94 MiB |

- 复测从第 17 秒到第 181 秒，桌面采样均为 1,073 个 DOM 节点、131 个事件监听器。主动回收垃圾后，JS 堆从第 96 秒的 9.94 MiB 增至结束时的 10.53 MiB。墙屏唤醒后节点与监听器恢复到屏保前的 495 和 110。两端各使用一条 WebSocket 连接，未捕获未处理的页面脚本错误。
- 常亮锁被系统收回且页面仍可见时，2 秒后尝试恢复。连续短时释放时等待时间加倍，最长 60 秒。页面隐藏或退出时清除定时器，旧锁的释放事件不影响新锁。权限申请被拒绝后不持续轮询。
- 三个浏览器上下文同时访问模拟客厅灯。两端并发设置不同亮度，第三端断网后重连，随后第一端关灯。5 轮均与中枢状态一致，三端分别发出 10、5、0 个 WebSocket 控制帧。
- 加速测试独立覆盖 24 次逐小时跳时与屏保唤醒、72 小时心跳、100 次断线重连。模拟时间不能替代实机长测。短时结果无法排除缓慢的内存增长。建议在目标终端保留 72 小时运行记录，验证常亮、休眠、发热、网络切换和浏览器进程总内存。
- 通过 142 项单元测试、43 项浏览器交互测试、1 项截图回归、3 项生产构建专项测试及类型检查。

## 第十轮实现记录

[桌面导航与家庭动态](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/shell-activity.png) · [慢请求加载状态](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/shell-loading.png)

- 侧栏分为家庭与管理两组，当前页面有色条和底色。低高度窗口可单独滚动导航。打开设备抽屉时收起悬浮助手入口，返回时保留原页面。
- 超过 180 毫秒的页面切换显示顶部进度条。新页面打开时淡入，键盘从导航进入时焦点转到主内容。开启减少动态效果后省略淡入和加载动画。被取消的切换不会改写当前标题或终止语音会话。
- 家庭动态、场景、自动化、设备发现共用加载占位。通知在鼠标悬停、键盘聚焦或详情展开时暂停倒计时，三个条件都解除后继续剩余时间。通知列表仍最多保留五条。
- 动态按日期归组，可筛选自动化与定时记录或失败操作。多人共用终端时将用户操作标为“手动操作”，不推断具体家庭成员。历史加载期间接收的实时事件按 ID 去重保留，退出会话后丢弃晚到的旧响应。
- 截图使用模拟活动，未操作真实设备。自动化检查覆盖慢请求、切换中断、短窗口、减少动态效果、实时记录与历史重叠、通知计时和会话重置。
- 第十轮通过 140 项单元测试、43 项浏览器交互测试、1 项截图回归和生产构建。

## 第九轮实现记录

[环境与能源 · 夜间 1280×800](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/insights-night.png) · [环境与能源 · 日间 1920×1080](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/insights-day.png)

从侧栏进入「环境与能源」，路由为 `/insights`。页面分为房间环境、单个传感器的历史趋势、设备用电、车辆与充电四个区域。日夜插画跟随系统已有的昼夜设置，山景仅作装饰。

- 房间切换仅影响环境读数。优先展示有温度读数的房间，可点选温度、湿度、PM2.5 和照度。缺少对应传感器的房间不展示该指标。根据别名排除家庭配置中的 NAS 温度。
- 功率（W、kW）、电量（Wh、kWh）和本次充电量分别保留来源与单位。现有配置没有全屋总表，也没有用电结算周期。页面不汇总功率，不推算今日耗电或电费。
- 当前家庭配置通过两个传感器提供充电状态和本次充电量。另支持独立车辆及充电桩驱动，按各自的连接状态判断读数是否可信。仅查看页面、切换房间或曲线不会发送设备操作。
- 当前值随设备推送变化。历史使用现有接口，在打开、切换数据源、切换时间范围或手动刷新时读取。保留最近采样日期与时间，离线时实时值显示待确认。显式关闭 history 的数据源不会请求历史。桌面打开详情抽屉再返回，选中的曲线和时间范围保持不变。
- 截图采用家庭配置的房间和设备类型，模拟名称、数据点和设备状态。现有实机的历史留存、测量精度及充电状态文本仍需在部署环境核对。
- 第九轮通过 137 项单元测试、41 项浏览器交互测试、1 项截图回归和生产构建。覆盖快速切换时的延迟响应、按房间切换、详情返回、独立驱动连接状态和传感器离线。

## 第八轮实现记录

[灯带调色](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/detail-palette.png) · [风扇控制](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/detail-breeze.png) · [空气与滤芯](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/detail-air.png) · [照明功率](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/detail-power.png)

- 灯光、风扇和净化器共用深蓝主控区。标题栏播报同步状态。自定义颜色在本地预览，预览期间切换色板也不会触发设备。确认才发送一次，取消、离线或换灯清除草稿。平时点预设色仍会直接应用。
- 六档以内保留逐档按钮，更多档位提供四个按设备步长取整的快捷值。风速未上报时显示横线并隐藏微调。净化器按同房间的 PM2.5 和 purifier_filter 传感器显示读数，离线隐藏旧值。若将来同房间有多台净化器，需为滤芯增加明确的设备关联。
- 功率和电量传感器默认请求历史，显式关闭 history 时不请求。提供 1、6、24 小时范围和悬停读数。采样高低值只代表接口返回的数据，后端可能已分桶平均。服务失败可重试，少于两个有效时间点时显示暂无历史数据。
- 预览采用家庭配置中的设备类型和房间关系，能力、状态、历史点均为模拟。未操作家庭设备，未验证真实灯具显色、传感器精度或历史覆盖率。
- 第八轮通过 134 项单元测试、40 项浏览器测试（含截图回归）和生产构建。

## 第七轮实现记录

[全屋夜间 1280×800](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/home-family-night.png) · [全屋日间 1920×1080](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/home-family-day.png) · [客厅筛选](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/home-living-focus.png) · [全屋灯光清单](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/home-light-list.png)

- 首页保留左侧常用设备、右侧房间概览和收藏顺序。桌面设备卡在图标和电源键之间显示灯具、风扇与净化器模型。模型不接收点击。客厅、游戏室和两间卧室的卡片与详情页共用插画，灯光、气流和扇叶以已确认状态为准。其他房间使用文字摘要。
- 在“全部”下，首页标出温湿度数据的来源房间。点击读数可打开对应设备。切换房间后，概览、设备列表和本地场景同步切换，无本地传感器时不借用其他房间的读数。通过“进入房间”可以打开完整的房间页。
- 点击“全屋灯光”可按当前房间归属查看灯具。使用配置的显示类型判断灯具，待确认与离线状态不计入已开启数量。点击清单中的灯只打开详情，关闭详情后保留清单。全屋离线提示放在房间概览标题旁，避免提示出现时移动左侧常用开关。
- 第七轮通过 132 项单元测试、39 项浏览器测试（含单独运行的截图回归）及生产构建。验证了清单中 11 路灯的分组、灯带离线后的待确认状态、打开详情与返回时保留清单、房间筛选和查看操作不发送控制指令。
- 在 frontend 下运行 `HA_UI_PREVIEW=1 npx playwright test family-rooms.spec.ts -g "home light inventory"` 更新本轮截图。示例沿用第六轮模拟环境，客厅筛选截图中刻意将游戏室灯带设为离线。未连接实际家庭设备或部署。日夜截图使用模拟时间，实际墙屏仍需核对可读性和长期运行表现。

## 第六轮实现记录

[游戏室](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/family-studio.png) · [客厅](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/family-living.png) · [带彩灯的卧室](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/family-bedroom.png) · [另一间卧室](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/family-second-bedroom.png)

- 空间视图按房间用途安排主画面。游戏室采用深蓝色工作台，客厅采用青绿色客厅窗景，两间卧室使用暖紫色背景和不同的床品配色。窗景根据页面夜间设置变化，属于示意插画，房间内物品的位置和室外景色不代表真实住宅。可切回简洁视图。
- 游戏室把常用设备、房间照明、其他设备和读数分组。温度、湿度与 PM2.5 可点击查看详情。桌沿灯带与屏幕灯分别响应设备回报，灯带颜色同时体现在机箱装饰和卡片亮度条。机箱灯效不表示电脑电源状态。
- 场景只在全部目标属于当前房间时显示。简单的灯光、风扇开关动作会在旁边显示数量，其他动作以总数概括，通过省略号查看明细。按本次配置，“游戏模式”开 2 盏灯、关 3 盏灯并开风扇，“离开游戏室”关 8 盏灯和风扇。两者都没有操作电脑插座。跨房间的“睡觉”仍从场景中心或首页进入。
- 客厅优先显示 PM2.5、滤芯和净化器状态。两间卧室分别读取所在房间的灯和风扇，彩灯只在配置了该设备的房间出现。设备卡复用详情页模型，模型不接收点击。点击卡片打开详情，电源键仍是独立操作。离线和未确认读数不用于点亮插画，系统减少动态效果时停止风扇和气流动效。
- 在 frontend 下运行 `HA_UI_PREVIEW=1 npx playwright test family-rooms.spec.ts` 生成以上预览。测试从 config.home 读取房间、设备归属、类型、收藏和场景，以模拟中文设备名、状态与时钟渲染。正式界面沿用用户配置的房间名和中枢返回的设备名。未修改家庭配置、连接真实 HA 或部署。
- 132 项单元测试、38 项浏览器测试和生产构建通过。浏览器测试首轮在截图期间中断，重启模拟服务后分批完成，按用例去重计数。Vite 代理有连接重置日志。新增测试覆盖设备换房后场景撤下、灯带离线时屏幕灯保持独立、滤芯与净化器区分，以及 1280 和 1920 宽度下长设备名与模型的间距。
- 后续验收建议在真实平板上检查英文长名称、设备亮度回报、观看距离与触控命中范围。真实设备长期运行的验证仍按第五轮清单进行。

## 第五轮实现记录

[游戏室墙屏同步中](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/wall-sync.png) · [同一布局恢复后](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/wall-restored.png)

- 桌面和墙屏分别提示中枢离线、重连和同步。显示上次接收状态的本机时间，断开时可立即重连。状态未确认时隐藏墙屏旧读数，设备显示“待确认”。同步提示放在墙屏左侧插画位置，减少设备按钮移动。
- 从建立连接开始，12 秒内没有完整快照会自动重试。网页隐藏至少 30 秒后返回会重新获取快照，短暂切换只做心跳检查。以上为本轮选取的默认值。网络中断时取消未完成的本地请求跟踪，不自动重发。中枢仍有可能已经执行，应以重新同步后的读数为准。
- 控制面板只将中枢回报值写入离线缓存。滑动预览、等待回执时的本地显示值和其他终端早先回报的状态不能作为本次动作的成功依据。改名、收藏、移动房间和改变显示方式的响应只更新相关字段，避免覆盖其他终端刚更新的设备读数。
- 连接中断或等待快照时暂停手动执行自动规则与每周定时。服务端已有计划继续按原配置运行。仅 Home Assistant 离线时，保留独立驱动的车辆和充电桩控制。
- 第五轮通过 132 项单元测试、36 项 Playwright 测试和生产构建。模拟时间覆盖 72 小时共 10368 次心跳，退出后计时器数量恢复原值。浏览器测试覆盖延迟快照、离线刷新、换端同步、执行确认中断和墙屏恢复。1280×800 下比较了首张设备卡片恢复前后的坐标和尺寸。
- 运行 `HA_UI_PREVIEW=1 npx playwright test recovery.spec.ts` 更新两张截图。模拟设备沿用游戏室部分别名和设备类型，读数与名称为测试样例。未连接真实家庭、修改家庭配置或部署。仍需实机验证 72 小时发热和内存、系统休眠唤醒、Wi-Fi 切换与观看距离。

## 第四轮实现记录

[自动化中心](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/automation-center.png) · [异常规则 1920×1080](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/rule-issues.png) · [设置中心](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/settings-center.png) · [AI 管家](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/assistant-start.png)

- 自动化保留独立导航，方便家人直接调整每周定时。概览从已启用定时中选出最近的未来执行时间，按浏览器时区显示。时间来自中枢，页面每 15 秒排除已过期的值，切回页面时重新获取。没有有效时间时显示等待更新或无启用定时。
- 自动规则可以按名称、标识和触发条件搜索。加载失败的规则单独计入“需关注”，最近一次执行失败的规则也会出现在这里。启用状态与执行结果可以同时成立。筛选仅作用于列表，保留手动运行确认。
- 设置在 1120px 及以上分两栏。左侧依次是外观、墙屏和 AI，右侧是诊断、设备管理和充电桩链接。配对和新设备发现沿用管理员权限。键盘导航为控件留出滚动间距，系统高对比度模式下保留焦点轮廓。
- AI 示例根据房间数据提供查询入口，点击后填入草稿并聚焦输入框。已有自定义草稿时禁用示例，避免误覆盖。主动发送后的开关灯、风扇操作仍可能立即执行。实时语音和按住说话沿用原流程。
- 第四轮通过 126 项单元测试、33 项 Playwright 测试与生产构建。1920×1080 截图使用模拟的中文异常规则，覆盖加载失败禁用操作和执行失败提示。
- 在 frontend 下用 `HA_UI_PREVIEW=1 npx playwright test management.spec.ts assistant.spec.ts` 生成截图。示例使用 FakeHA 和模拟 Gemini，英文规则描述来自测试配置。未修改家庭配置或部署服务。
- 下一轮优先验证断网恢复、长时间挂屏、多人操作和真实观看距离。建议保留简单的家庭任务清单，分别记录误触、重复发令、反馈延迟和失败后的恢复步骤。

## 第三轮实现记录

[白天首页](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/overview-day.png) · [夜间首页](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/overview-night.png) · [场景范围与结果](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/scene-scope.png) · [夜间墙屏](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/wall-night.png) · [设备模型](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/device-models.png)

- 首页顶部将日期、时间、读数来源和全屋灯光放在一起。建筑插画随柔光时段变化，有已知开灯状态时窗户发亮。插画仅作整体提示，具体房间和灯数以文字为准。离线列表可以打开对应设备，管理员的设备发现入口移到页面下方。
- 场景页展开动作可按房间查看设备名称、动作和不可用数量。设备数量按别名去重，操作数量按场景动作计算。手动执行结果只保留在当前会话，重试时清除该场景的上次提示。结果来自服务端的指令回执，实际开关状态仍以设备回报为准。
- 风扇模型呈现护网、扇叶、方向与摇头。净化器使用金属机身和进气孔，灯光颜色变化平滑过渡。系统启用减少动态效果时，关闭这些动画。离线设备不展示正在运行的动画。
- 夜间按浏览器本地时间 22:00 至次日 07:00 生效。墙屏在该时段切换低亮度深色界面，普通页面保留所选主题。设置里手动切换仅影响当前会话，可点“恢复自动”或刷新。此功能改变页面配色，不改变显示器背光。
- 第三轮通过 126 项单元测试、29 项 Playwright 测试与生产构建。浏览器测试期间 Vite 代理记录到连接重置，相关测试通过，未做长期网络稳定性验证。
- 截图使用模拟家庭和组件展示页，夜间截图使用模拟时钟。用 `HA_UI_PREVIEW=1 npx playwright test overview.spec.ts room-layout.spec.ts` 更新。未连接实际家庭设备，真实夜间观看效果和长期稳定性仍待验证。

## 第二轮实现记录

[客厅墙屏](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/wall-control.png) · [灯光详情抽屉](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/light-drawer.png)

- 视口宽度达到 960px 时，从首页、房间或墙屏打开设备，原页面留在抽屉下方。可点击返回、遮罩或按 Esc 退出。直接打开或刷新设备链接显示独立详情页。布局按打开时的宽度决定。
- 墙屏左侧展示房间、时间、设备摘要和场景，右侧保留设备控制。调节图标可直接打开详情，原长按操作仍可用。自定义布局可继续包含其他房间的场景，会标出影响范围并要求确认。
- 支持调光的设备可按 1 个百分点微调，色温按 100 K 微调，边界按设备范围截断。拖动仍会节流发送指令，预览值单独保留在灯光面板中。已发出的指令不会因关闭抽屉而撤销。
- 本轮生产构建与 PWA 生成通过，126 项单元测试、24 项浏览器测试分批通过。覆盖抽屉焦点恢复、嵌套弹窗、独立链接、亮度调节、色温边界、双端同步、故障恢复与墙屏操作。
- 两张截图均来自 1280×800 的 Chromium 和模拟设备。可用 `HA_UI_PREVIEW=1 npx playwright test drawer.spec.ts` 重新生成。实机墙屏的观看距离、触控手感和长时间运行仍需实测。

## 第一轮实现记录

[游戏室深色界面](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/gaming-night.png) · [客厅浅色界面](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/living-day.png) · [首页](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/overview-day.png) · [跨房间确认](https://github.com/TimTan1234/self-hosted-ha/blob/f583f75/frontend/screenshots/scene-confirm.png)

以上四张来自 Vue 应用的 Chromium 截图。游戏室使用精简的 WebSocket 模拟数据，其余使用项目 FakeHA。图中设备数量、读数和名称仅用于验证。

- 新房间布局默认启用。房间页右上角可在空间视图和简洁视图间切换，偏好保存在当前浏览器。简洁视图只切换房间布局，保留新配色和控制保护。
- 墙屏保留自定义布局和长按详情。批量关闭限当前房间面板，跳过电脑插座、跨房间、离线和忙碌设备，充电桩与车辆不参与。失败时保留清单，可关闭提示。等待状态回报超时后需复查，设备仍可能稍后响应。
- 手动跨房间场景需确认，已有定时和自动化不变。场景确认基于浏览器已同步的目标，后端未增加版本锁。电脑插座按配置别名 gaming_room.pc_socket 识别。
- 验证通过生产构建、125 项单元测试和 21 项浏览器测试（分批运行）。Node 26 下用 `NODE_OPTIONS=--no-webstorage npm test` 让 happy-dom 提供测试存储。用 `HA_UI_PREVIEW=1 npx playwright test room-layout.spec.ts` 可刷新本轮截图。
- 仍待验证实际设备名称与距离可读性、72 小时连续运行、真实墙屏休眠恢复。管理入口合并和场景改名仍属后续工作。

## 先解决家人会误判的地方

|优先级|依据与影响|改法与验收|
|---|---|---|
|P0|src/components/kiosk/KioskRoomView.vue 的 turnOffAllRoomDevices 从 tileEntries 取目标，跳过离线设备，等待 dispatchAction 后按目标数报成功。src/stores/devices.ts 的 WS 路径能先返回 accepted，之后才收到结果。|按钮明确标为“关闭面板上的设备”，展开目标与跳过项。按 requestId 跟踪受理、回执和设备状态。只对已回报目标状态的设备计成功。模拟 5 台中 3 成功、1 超时、1 离线，保留三种结果，允许复查。|
|P0|HomeView.vue 的房间选择只过滤部分内容，常用场景遍历全部 scenes。SceneChip.vue 主按钮直接执行，墙屏也有独立执行入口。选游戏室仍可能关掉卧室灯。|统一场景入口，按动作目标解析房间。房间页只给本房间快捷操作。跨房间或目标未知时先展示影响清单并确认。场景页、详情和墙屏复用同一判断。|
|P1|HomeView.vue 的 envOverview 取遇到的首个室内温湿度，按房名含“室外”识别室外。灯数为零就写“全部关闭”，没有单列不可用设备。|指定环境传感器来源，明确写“游戏室温度”。NAS 温度不能补位。测试全部断线、部分离线、没有灯和全关四种情况，分别显示状态未知、已知数量加未知数量、隐藏该项、已全部关闭。|
|P1|旧首页深色截图中房间概览、设备和场景同时争夺注意力。浅色墙屏的时钟区接近四成宽。首页卡片提示点卡进详情，墙屏的 onViewTileClick对可切换设备直接操作。|固定开关和详情位置。带详情的设备用独立开关与文字详情入口，纯开关可整块点击。详情从右侧打开，关闭恢复焦点与滚动位置。墙屏降低时钟占比。|

## 按这套住宅安排内容

静态清单共 35 个设备条目，其中游戏室 22 个。以房间为入口能避免游戏室的传感器挤走客厅日常操作。显示名可本地化，保留原始别名及用户改名。

|位置|首屏|按需展开|
|---|---|---|
|全屋|固定房间顺序、正在运行的灯和风扇、失联提示、跨房间场景|异常清单和最近操作。没有可用设备的阳台从日常入口隐藏|
|客厅|风扇、净化器、PM2.5|滤芯余量。仅提供开关能力时不画风速调节|
|游戏室|灯带、屏幕灯、风扇、游戏模式、离开游戏室|其余照明、影音、空气与能耗分组。电脑插座独立并确认断电，摄像头默认收起|
|两间卧室|各自灯和风扇，按配置加入彩灯|调光、定时。共享屏保不展示摄像头画面|
|管理|设置入口内放自动化、配对、布局编辑|保留原有页面和访问路径。日常动态保留在顶栏|

对照 scenes.yaml，“睡觉”关闭游戏室和两间卧室的 11 路灯。“全部关闭”在此基础上再关客厅和游戏室风扇，卧室风扇和电脑插座保持原状。建议改显示名为“睡前关灯”和“关灯及客厅、游戏室风扇”，确认页按实际动作生成摘要，避免硬编码数量。有人在游戏室时可提示存在传感器状态，读数未知时不推断无人。

## 视觉与组件规范

保留现有暖光记忆。将整页多色描边收敛到设备的开关状态，把最强视觉放在房间插画上。游戏室桌沿和屏幕灯分别映射两路灯，客厅可用扇叶和净化器轮廓。插画缺失时文字与开关位置保持不变。只在真实状态更新后改变光线，未知时去掉光效并显示文字。

- 夜间基底 #161C21，面板 #253038，正文 #F3F5F6，次要信息 #B4C2CB，暖光 #FFCF89，异常 #FF9990。白天沿用 DESIGN.md 浅色语义，做同布局对照。状态同时使用文字和形状。
- 本地思源黑体或系统中文黑体。房间名 40px，分组 21px，控制 18px，辅助 16px。墙屏远距模式把控制提高至 22px。数字等宽，长名称最多两行，详情保留全名。
- 左侧 185px 房间栏，内容左对齐，常用设备三列，场景两列。宽屏增加留白和详情区，避免自动重排常用按钮。触控区至少 48px，焦点轮廓 2px。反馈过渡 160ms，支持减少动态效果。
- RoomSummary 只读房间状态，DeviceControl 复用现有设备能力判断，ScenePreview 按动作计算影响，ActionResult 展示可追溯结果。设备状态只从现有 store 派生。多端冲突时显示最新确认状态，旧请求不得覆盖新值。断线显示最后同步时间，重连完成快照后恢复操作，禁止自动重放。
- 页面固定操作反馈区，成功可短暂显示，失败保留到处理或关闭。部分成功只重试仍需改变且能安全重复的目标。若现有场景接口只支持整体重跑，先提供失败设备详情，不重复执行整组。

## 发布顺序与验收

1. 修正状态与范围。用 FakeHA 覆盖延迟、拒绝、超时、离线、乱序、两端同时操作、不同房间场景。任何一次误报全成功或误控卧室都阻止发布。
2. 新布局用本地开关启用，先放游戏室。保留原墙屏布局和收藏。两位家人分别完成开屏幕灯、进入游戏模式、离开且保持电脑供电。无需口头提示，单设备一步完成，操作后 300ms 内看到反馈。
3. 扩展客厅、卧室和全屋。做两种分辨率、日夜主题、长名称和异常状态截图回归。夜间在实际观看距离核对可读性。运行 72 小时，测试休眠唤醒、断网恢复和页面更新。确保无重复发令、无永久等待、无布局漂移。
4. 通过后切换默认布局。若出现误触或无法恢复，关闭新布局开关回退，保留第一阶段修复。上线前另行确认新配色和导航变更，再同步 DESIGN.md 与项目规范。

# 制作房间模型

一个房间由两个同名文件组成：`<房间 id>.bin` 是形状和预先算好的光照，`<房间 id>.json` 是设备位置和镜头。示例放在 `src/assets/rooms/`。自己家的放在 `src/assets/rooms/local/`，这个文件夹不进 git，同名时优先使用，部署时要另外复制到服务器。

需要 x86 处理器和 GCC，第一次运行会自动编译 `light.c`。

## 1. 量房间

页面从斜上方看进房间，只画地面、后墙和左墙，靠近镜头的两面墙和天花板不画。选两面相邻的墙，最好包括窗户，把主要家具留在里面。单位是米，y 向上：

- x 沿后墙，从左墙量起；z 从后墙向外量。
- 长、宽、高必须是 0.02 的整数倍。
- 记下窗户的四条边、每件家具的位置和尺寸、每盏灯的发光点。

## 2. 写场景

复制 `bedroom.mjs` 改。它是一个返回场景的函数：

| 写法 | 作用 |
|---|---|
| `scene({ size, layers })` | 房间尺寸和灯的名称。最多 9 盏灯，有窗帘动画时最多 3 盏 |
| `s.shell({ window, floor, sun })` | 地面、墙、踢脚线和窗洞。`sun` 是从房间指向太阳的方向 |
| `s.add(名称, 形状, 灰度, 选项)` | 一件物体。灰度 0 到 1。`sheet: true` 用于布料、叶子和灯罩，光可以透过。`glow` 返回 `[灯名, 强度]`，表示会发亮的部分 |
| `s.plane(…)` | 大而平的面，例如地毯和桌面。上面的影子更清楚 |
| `s.lamp(灯名, 光源, 标记)` | 光源用 `ball(中心, 半径, 强度)`。带有同一 `flag` 的灯罩不会挡住自己的灯 |
| `s.fan(名称, 位置, 机身, 叶片, 转轴)` | 风扇。关闭时显示叶片，开启时显示半透明圆盘。一个房间一台 |

形状在 `kit.mjs`：`box`、`lathe`（旋转体）、`tube`、`sheet`（任意曲面）、`pillow`，以及读取现成模型的 `furniture`。`pose` 负责转动、移动和缩放，`fine` 把大三角形切细，光照才准确。家具尽量用现成的真实商品模型或曲面，不要只拼方块。

窗帘：文件导出 `morph = 'curtain'`，函数会被调用两次，参数 0 是拉开，1 是拉上，两次的顶点数量必须相同。见 `living_room.mjs`。

## 3. 计算光照

```sh
QUICK=1 npm run room -- tools/spatial/bedroom.mjs src/assets/rooms/bedroom.bin   # 草稿
npm run room -- tools/spatial/bedroom.mjs src/assets/rooms/bedroom.bin           # 正式
```

8 个线程算卧室约 10 秒，算客厅约 2 分钟。`THREADS=4` 可以少占处理器。结束时会显示三角面数和文件大小，页面最多接受 35 万个三角面和 3 MB。

输出“……% 的顶点埋在别的物体里”时，看一下那件物体是否陷进了墙或家具。靠墙的窗框、藏在灯罩里的灯泡属于正常情况。

## 4. 写布局

```json
{
  "room": "bedroom",
  "size": [3.8, 2.6, 3.4],
  "wall": { "azimuth": 36, "elevation": 32 },
  "phone": { "azimuth": 36, "elevation": 38 },
  "devices": [
    { "alias": "bedroom.bed_light", "at": [3.16, 1.1, 0.22], "layers": { "lamp": 1.5 } }
  ]
}
```

| 字段 | 说明 |
|---|---|
| `room`、`size` | 房间 id 和宽、高、深，与场景相同 |
| `wall`、`phone` | 墙屏和手机的镜头方向（度）。`azimuth` 从 0 到 90，越大越正对左墙；`elevation` 是俯角 |
| `night` | 可选，晚上没开灯时的环境亮度 `[红, 绿, 蓝]`。房间里没有智能灯时写，否则整间是暗的 |
| `alias`、`at` | 设备别名和模型中的位置（米），点选后镜头对准这里 |
| `markerOffset` | 可选，用 `[x, y]` 微调按钮位置（CSS 像素，向右、向下为正）。投影后相邻按钮会自动错开，向上移出墙沿的圆点会用短线连回墙沿。镜头对焦、光源和出风口仍使用原坐标 |
| `layers` | 这个设备点亮哪盏灯，以及全亮时的强度，一般在 1.5 到 2.4 之间，看着调 |
| `kelvin`、`level`、`tint` | 设备不报告颜色或亮度时用的固定色温、亮度百分比、颜色 |
| `tap` | 开关类设备写 `true` 后可以点一下切换。受保护的插座始终不能 |
| `show` | `"temperature"`：圆点显示空调的设定温度 |
| `air` | 空调气流：出风口中点 `at`、宽度 `width`、吹出的方向和距离 `to` |
| `fan` | `true`：这个设备控制模型里的风扇 |
| `morph` | `"curtain"`：这个设备控制窗帘 |

保存后刷新页面。开发服务没有发现新文件时，重新启动它。

### 全屋布局（首页专用）

全屋模型也是同名 `<id>.bin` 和 `<id>.json`。只要布局里带有 `rooms` 数组，它就会被识别为全屋模型（不依赖编号 `house`），首页默认先展示它；它不会对应到中枢里的同名房间，也不会变成胶囊。

```json
{
  "room": "house",
  "size": [12, 1.5, 14],
  "phone": { "azimuth": 12, "elevation": 56 },
  "devices": [
    { "alias": "living_room.ceiling_light", "at": [2, 1.2, 2.5], "layers": { "living": 1.8 } }
  ],
  "rooms": [
    { "id": "living_room", "area": [[0, 0], [4, 0], [4, 5], [0, 5]], "angle": { "azimuth": 12, "elevation": 56 } },
    { "id": "garage", "area": [[4, 0], [8, 0], [8, 6], [4, 6]] }
  ]
}
```

- `rooms[].id`：中枢里的房间 id。
- `rooms[].area`：房间地面多边形顶点 `[x, z]`（单位米，高度为 0，支持凹多边形）。
- `rooms[].angle`：可选，从该房间自己的模型看时与全屋视角一致的镜头角度；朝向不一致的房间可省略。

## 5. 示例客厅的家具

客厅用了六件下载的模型，不放进仓库。下载到一个文件夹，再加上 `MODELS=<文件夹>` 运行。

- [Amazon Berkeley Objects](https://amazon-berkeley-objects.s3.amazonaws.com/index.html)（CC BY 4.0）：`3dmodels/original/` 下的 `1/B07B4M6CN1.glb`、`J/B07B4MRLRJ.glb`、`B/B07VLHKN8B.glb`、`1/B073772DH1.glb`、`5/B082DNZZD5.glb`。
- [Potted Plant 02](https://polyhaven.com/a/potted_plant_02)（CC0）：下载 glTF 格式，解压后的文件都要保留，把 `.gltf` 改名为 `potted_plant_02.gltf`。

用了新的外部模型时，把来源和许可写进 `src/assets/models/NOTICE.json`。

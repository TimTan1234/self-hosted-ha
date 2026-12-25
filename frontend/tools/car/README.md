# 更换车库模型

## 1. 准备 GLB 并查看部件

在 `frontend/` 下运行 `npm run car -- --list car.glb`。请用单车、Y 轴向上、资源内嵌的 GLB。导出时把三角带和三角扇转为独立三角面。工具会跳过点和描边线。

列表按三角面数降序显示“节点名/材质名”和原模型世界坐标的 x、y、z 范围。同名项合并统计。沿 x、z 中车身跨度较大的轴，比较前灯和尾灯的位置。下例的前灯 z 为 2.10 到 2.27，尾灯 z 为 −1.62 到 −1.53，车头朝 z 增大方向，填 `+z`。反向填 `-z`，沿 x 同理。名字不明确时，在建模软件中对照车头和坐标轴，注意导入时的轴向转换。

## 2. 写 car.json

```json
{
  "length": 4.36,
  "front": "+z",
  "port": { "x": 1.02, "y": 0.83, "side": "left" },
  "paint": { "dark": "#C6CAD0", "light": "#C6CAD0", "metalness": 0.55, "roughness": 0.36 },
  "roles": [
    ["hide", "Wipers|^Interior|Pedal|Steering|License|Engine|/Interior|/Dashboard|/Floormat|/Hardware"],
    ["lamp", "/Headlight"],
    ["tail", "/Brakelight|/Signallight"],
    ["glass", "/Glass|/Mirror"],
    ["rim", "/Rim|/Disc"],
    ["rubber", "/Tire"],
    ["paint", "/Paint"],
    ["trim", "."]
  ],
  "remove": [["^Badge$", [-0.2, 0.3, 2.0, 0.2, 0.8, 2.3]]],
  "triangles": 200000,
  "crease": 0
}
```

- `length` 填实车长度（米）。从侧面量车头最前端到充电口中心的水平距离，减去半个车长就是 `x`，前负后正。例中 3.20 − 4.36 ÷ 2 = 1.02 米。`y` 是地面到口中心的垂直距离（米）。面向行驶方向选左侧 `left` 或右侧 `right`。用正侧视图量像素时，先把各距离乘以实车长度再除以图中车长。无需量横向深度。
- 按列表改 `roles`。正则区分大小写，按顺序取首个匹配项。车漆 `paint` 和轮胎 `rubber` 都要匹配。末行把其余零件归入饰件，去掉末行可列出并跳过未归类部件。有些模型（常见于 SketchUp 导出）每个面都有正反两层，背面材质会把车身盖成黑色。先把背面材质归入 `hide`，仍有大片黑色说明这个模型的面朝向混乱，换一个模型。
- 可删掉 `remove`。每条用节点名正则和原坐标范围 `[最小x, 最小y, 最小z, 最大x, 最大y, 最大z]` 删除中心落在盒内的三角面。
- 金属度和粗糙度取 0 到 1。超过 `triangles` 才简化，默认 20 万面。`crease` 是重建法线时的平滑夹角（度），填 0 或省略时优先使用原法线，缺少法线时建议填 38。

## 3. 转换并检查

转换需要一到三分钟，期间没有输出。

```sh
npm run car -- car.glb car.json
npm run car -- --check src/assets/models/local/car.bin
```

第一条默认覆盖本地车模，可在末尾另指定输出文件。检查通过后刷新车库。删除本地车模即可恢复默认车。

重建默认 MPV 用 `node tools/car/mpv.mjs mpv.glb src/assets/models/local/car.bin`，该脚本会按专用参数去件并拉长车厢。

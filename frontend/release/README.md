# 家庭大屏前端候选版 2d57eaa0ba5f

[桌面验收图册](../wireframes/release.html) · [设计与审查记录](../UI_REVIEW.md) · [稳定性复测](../soak/README.md)

本次只打包前端。镜像适用于 Linux amd64，沿用现有后端、数据库与 HA。隔离容器已通过 Nginx 配置、10 个页面入口和静态资源检查。以下切换、回退命令留给部署时使用，未在家庭环境执行。

## 离线文件

本目录中的 gallery.zip、镜像压缩包和校验文件仅保存在本地，Git 忽略这三项。图册需完整解压后打开 wireframes/release.html。没有压缩包时也可直接打开仓库内的图册。

在目标主机确认架构并从本目录校验镜像，校验成功才导入。发布包 SHA256 为 `eda96a5746e092e1d27b1b2c561fbaeed7df336036c979ce2a5fe13deea89b52`。

```sh
docker info --format '{{.Architecture}}'
sha256sum -c ha-web-linux-amd64-2d57eaa0ba5f.tar.gz.sha256 &&
  docker image load -i ha-web-linux-amd64-2d57eaa0ba5f.tar.gz
docker image inspect ha-web:rc-2d57eaa0ba5f --format '{{.Id}} {{.Os}}/{{.Architecture}}'
```

镜像 ID 应以 `sha256:2d57eaa0ba5f` 开头。若仅有源码或使用 ARM 主机，可在目标机仓库根目录执行 `docker build -f frontend/Dockerfile -t ha-web:local-review .`。新构建需要独立验收，并在下文使用对应标签。

## 切换前

确认使用本仓库默认 Compose 项目、hub-web 正在运行、后端健康且无人操作设备。以下命令均在仓库根目录运行。先记录旧镜像 ID 并保存回退标签，仅首次切换前执行一次。若标签已存在，请先核对来源，避免覆盖。

```sh
previous=$(docker inspect --format '{{.Image}}' hub-web) &&
  echo "$previous" &&
  docker image tag "$previous" ha-web:before-2d57eaa0ba5f
```

## 切换与验收

确认已保存旧版本再单独重建 web 容器，期间网页可能短暂断开。

```sh
HA_UI_IMAGE=ha-web:rc-2d57eaa0ba5f docker compose -f docker-compose.yml -f frontend/release/web.yaml up -d --no-build --no-deps --pull never web
docker inspect --format '{{.Image}} {{.State.Status}}' hub-web
```

- 每台常用屏幕按更新提示重新加载，检查登录、首页、房间和设备详情。核对设备读数与 HA 一致。
- 选择一盏可安全操作的灯，确认等待反馈、最终状态和活动记录。断开测试屏网络时操作应锁定，恢复后应同步最新状态，不能重放旧命令。
- 检查日夜主题、墙屏唤醒与 Wi-Fi 恢复。在实际终端连续观察 72 小时，记录温度、内存、响应延迟及异常。通过后再清理旧镜像。
- 覆盖文件只对指定它的 Compose 命令生效。后续维护时沿用选定的标签和两个配置文件，避免意外换版。

## 回退

遇到白屏、状态不一致、断线后仍可操作或重复指令时，停止操作并恢复旧版。

```sh
HA_UI_IMAGE=ha-web:before-2d57eaa0ba5f docker compose -f docker-compose.yml -f frontend/release/web.yaml up -d --no-build --no-deps --pull never web
docker inspect --format '{{.Image}} {{.State.Status}}' hub-web
```

比对之前记录的镜像 ID，关闭并重新打开所有墙屏和已安装的 PWA，确认加载旧版并重新核对实际设备状态。回退网页不会撤销已发出的设备指令。

## 从源码复测

在 frontend 目录安装依赖，准备 Chromium 和模拟后端环境，详见[复测方法](../soak/README.md)。本次 Node 26 环境使用以下命令。

```sh
npm ci
NODE_OPTIONS=--no-webstorage npm test -- --maxWorkers=2 --minWorkers=1
npx playwright test
node scripts/verify-pwa-lighthouse.mjs --desktop --pwa-only
HA_UI_PREVIEW=1 npm run test:release
```

常规截图用例会写入 screenshots。生产验收输出在 test-results/release，需在下一次 Playwright 运行前另存。确认视觉变化后再更新图册对应的 screenshots/release。

# NAS 部署指南

架构：`web`（nginx，对外 `WEB_PORT`，默认 8080）提供前端 PWA，并把 `/api`、`/health`、`/ws` 反向代理到 `backend:8000`。`backend` 默认只绑定 NAS 本机的 `127.0.0.1:8007`（容器内仍是 8000），不对局域网开放。

## 1. 前置条件
- NAS 已装 Docker 与 Docker Compose v2（`docker compose version`）、git。
- 一台可访问的 Home Assistant（例如 `http://192.168.3.34:8123`）。

## 2. 获取代码
```bash
git clone <仓库地址> /srv/self-hosted-ha && cd /srv/self-hosted-ha
```

## 3. 创建 `.env`
```bash
cp .env.example .env
python3 -c "import secrets;print(secrets.token_urlsafe(32))"   # 生成管理员令牌
```
必填项：
- `HA_URL=http://192.168.3.34:8123`（使用已有 HA；使用自带演示 HA 则保持默认 `http://host.docker.internal:8123`，并加 `--profile ha`）。
- `HA_TOKEN`：在 HA 界面「个人资料 -> 安全 -> 长期访问令牌」为 hub 单独创建一个，便于单独撤销。
- `API_TOKENS=admin:<上面生成的令牌>`（格式 `名称:令牌`，逗号分隔）。
- `TZ`，按需设置 `WEB_PORT`。保持 `BACKEND_BIND=127.0.0.1`。

充电桩（可选，使用已在运行的 Feyree 服务）：
- `FEYREE_URL=http://<NAS局域网IP>:<端口>` 或 `https://nas-1.tail07027b.ts.net`
- `FEYREE_TOKEN`：充电桩服务设置了 `API_TOKEN` 时填同一个值，没有设置时留空。打开 `<FEYREE_URL>/api/health` 可以查看，`auth_required` 为 `true` 就必须填。
- 注意：`FEYREE_TOKEN` 非空只对自带的 `ev` profile 是必须的；自带充电桩不要与现有服务同时连接同一设备。

## 4. 设备配置
真实家庭的设备与场景在 `config.home/`（`.env` 设 `CONFIG_PATH=./config.home`）。仓库里的 `config/` 是 demo，测试会用到，不要改。下面的生成工具用于以后重新生成草稿。

家庭部署使用 `automations.demo_rules: false`。确认没有通过环境变量 `AUTOMATIONS_DEMO_RULES=true` 重新启用演示规则。若 NAS 挂载的是自有配置副本，在对应电脑插座的 `type: switch` 下同级加入 `protect_power: true`。此项只保护经过本中控的操作。HA 自身的自动化、其他应用和实体开关还需单独检查。

### 重新生成草稿
只有要重新发现设备时才需要生成草稿。完成第 3 步后，可用后端镜像从 HA 生成草稿。
```bash
docker compose build backend
mkdir -p data
docker compose run --rm --no-deps -T backend \
  python -m app.tools.gen_devices --include-unassigned > data/devices.draft.yaml
```
（工具读取 `.env` 里的 `HA_URL` / `HA_TOKEN`。不要在 NAS 上 `pip install -e ".[dev]"`：`[dev]` 只是测试依赖，部署用不到。）
对照实际挂载目录中的 `devices.yaml`，仅合并需要的新增条目。保留已有别名、房间、常用顺序和电脑插座的 `protect_power: true`，以免界面中的定时或场景失去目标。家庭部署一般修改 `config.home/devices.yaml`。

`config.home/devices.yaml` 已启用 `garage` 房间、`garage.charger` 和 `garage.car`（`source: feyree`），数据来自 `.env` 的 `FEYREE_URL`。该值为空时车库仍会显示，但充电桩和车辆一直是离线；没有充电桩服务的家庭把这三项注释掉。

### 自己家的 3D 房间和车（可选）
自己家的房间和车模型是私人数据，不在仓库里。没有这些文件时，房间页显示卡片，车库显示默认车型。需要 3D 时，在构建 `web` 之前把文件复制到 NAS 的代码目录：

- 房间：开发电脑上 `.dev-ha/rooms/` 里的 `*.bin` 和 `*.json`，复制到 `frontend/src/assets/rooms/local/`。每个房间两个同名文件，文件名是房间 id。
- 车：转换后的 `car.bin`，复制到 `frontend/src/assets/models/local/`。转换步骤见 `frontend/tools/car/README.md`。

这两个目录被 git 忽略，`git pull` 不会改动它们。换了文件以后重新构建 `web` 才生效。能打开中控网页的人都能看到这些房间。

## 5. 启动
```bash
docker compose up -d --build                  # 使用外部 HA（推荐）
docker compose --profile ha up -d --build     # 同时启动自带演示 HA
docker compose --profile ev up -d --build     # 同时启动自带充电桩（需 ../feyree-ev-charger 与 FEYREE_TOKEN）
```

## 6. 验证
```bash
curl http://127.0.0.1:8007/health          # 在 NAS 上直接查后端
curl http://<NAS-IP>:8080/health           # 经 web 代理
docker compose ps
docker compose exec -T backend python -m app.tools.check_proxy
```
容器健康检查只验证进程和代理能否响应。HA 暂时离线时 HTTP 仍返回 200，后端会自动重连，无需反复重启。最后一条命令在容器内部使用已配置的中控令牌，经 web 检查 `/health`、`ha_connected=true` 和新建的 `/ws` 快照及设备数，不发送控制命令。若只使用配对令牌，可手动在已配对的浏览器核对连接、实际设备数和新状态。首次登录时打开 `http://<NAS-IP>:8080`，在「设置」里分别配对手机。

管理员在「设置 › 诊断」查看断电保护提示，逐项核对涉及电脑插座的旧场景、定时和规则。动态生成的 Python 目标可能不会出现在清单中。旧版页面提示需要确认时，先更新手机和墙板上的页面。不要对运行中的电脑做断电测试。首页若显示「停机期间可能错过了定时」，先检查设备实际状态，再点「已核对」。这会清除全家的对应提示，不会补发命令。

更新后请刷新手机和墙板，让所有终端都使用带版本校验的新页面。家人日常使用可参考[家庭中控使用小抄](FAMILY_GUIDE.md)。

### 终端要求和平板流畅度自测

- iPhone 和 iPad 需要 iOS 17 或更新，安卓和电脑浏览器需要 Chrome 114 或更新。华为平板的自带浏览器在 HarmonyOS 4.0 及更早的版本上内核太旧，需要升级系统，或者装一个较新的浏览器。
- 部署后在墙上平板测一次流畅度：在平板的地址栏打开 `http://<中枢地址>/?kiosk=1&room=gaming_room&perf=1`。管理员也可以从「设置 › 诊断 › 更多数据 › 3D 流畅度」进入。画面会自己转动约 20 秒，不会控制任何设备，然后显示一张结果卡。左边的大数字是绿色（不超过 17 ms）就是流畅。是橙色时，在房间页右上角改用卡片视图。

### 墙板唤醒词（可选，默认关闭）

1. 仅需手动控制时，保持 `WAKEWORD_URI` 为空即可。启用前先确认实时语音、HTTPS 访问和墙板浏览器的麦克风权限均正常。在 NAS 启动 [openWakeWord 服务](backend/README.md#wake-word-openwakeword) 后，确认检测服务在局域网内。默认唤醒词为 “Hey Jarvis”。自定义模型时按实际配置发音。
2. 在选定的墙板打开「设置 › AI 管家 › 唤醒词」，阅读收音提示后确认，只对这一台浏览器生效。前台页面和应用内屏保都会持续收音并显示状态。音频经中控送往配置的检测服务。进入实时对话后才转发给 Gemini，结束对话后重新等待唤醒。每台浏览器单独开启，手机如无需要请保持关闭。
3. 切到后台暂停监听，返回前台自动恢复。点一下麦克风图标就停止本机监听。退出登录、换配对或吊销本机访问后需重新开启。拒绝权限时先在浏览器中允许访问，再手动开启。服务掉线时会自动重连，额度不足时暂停等待，仍可点按设备卡片。
4. 现场用正常说话距离测一次唤醒、夜间屏保、误唤醒和结束后恢复。关闭开关并核对麦克风指示灯熄灭。操作系统锁屏或浏览器休眠时无法保证唤醒。

## 7. 远程访问（Tailscale）
NAS 安装 Tailscale 后，可用 `tailscale serve --bg 8080` 提供 HTTPS 的 tailnet 地址（PWA 安装与 WebSocket 建议用 HTTPS）。可选的 Tailscale 身份校验见 `backend/README.md`（`TAILSCALE_AUTH_ENABLED`、`TAILSCALE_TRUSTED_PROXIES`）。

## 8. 防火墙
HA 的 8123 端口应只允许 hub 所在主机与管理设备访问，规则示例见 `backend/README.md` 的 ufw 一节。

## 9. 备份与恢复
先核对 NAS 运行时挂载。例子假定使用外部 HA 和家庭配置。若路径不同，请传实际的宿主机目录。可用以下只读命令记录镜像和挂载。
```bash
git rev-parse HEAD
docker inspect hub-backend hub-web --format '{{.Name}} {{.Image}} {{range .Mounts}}{{.Source}} -> {{.Destination}} {{end}}'
```

脚本优先使用 `--config-dir`，其次是环境变量 `CONFIG_PATH`，最后是仓库根目录 `.env` 的字面路径。后两种相对路径从仓库根目录解析。没有可用路径时会报错。使用 Compose 变量插值或其他环境文件时，直接指定实际目录。输出目录请放在源码、配置和数据目录以外。

```bash
python3 scripts/backup.py --external-ha --output-dir /var/backups/self-hosted-ha --retention-days 14
# 用上一步输出的实际归档名替换示例文件名
python3 scripts/backup.py --verify /var/backups/self-hosted-ha/hub-backup-YYYYMMDDTHHMMSSffffffZ.tar.gz
```

使用本地 HA 时把 `--external-ha` 换成 `--ha-config-dir /实际路径/ha`。外部 HA 需在其自身做好备份。以下是每天 03:15 的 crontab 示例，安装前先手动确认实际源目录和写权限。
```cron
15 3 * * * /usr/bin/python3 /srv/self-hosted-ha/scripts/backup.py --external-ha --output-dir /var/backups/self-hosted-ha --retention-days 14
```

- 归档包括 `config/`、`data/hub.db` 和库中引用的 `data/wallpapers/`。仓库根目录的 `.env`、外部 HA 和独立充电桩数据需另行保存。归档可能含凭据，连同单独保存的密钥一起加密，并至少留一份在 NAS 外。定期核对最近一次成功时间。
- 备份及手动校验会在中控数据库旁原子更新 `backup-status.json`，只记录最近一次结果、检查时间和上次成功时间。默认是 `data/backup-status.json`。自定义数据库时，备份和校验都传入同一个 `--db-path`。管理员可在设置页点“一键检查”读取结果。缺少记录或文件不可读时显示“未知”。备份进程应能写入数据目录，中控进程应能读取该文件。单独演练其他版本时加 `--no-status`，避免覆盖当前记录。归档内不含这份运行记录。
- 脚本完成归档后会自动读回整个压缩包，核对压缩校验信息、设备文件与当前配置、数据库完整性、壁纸条目及长度。通过后才会发布归档并按保留天数清理。使用 `--verify` 可在传输后再次检查，临时目录需要容纳一份中控数据库。若恢复旧版，传入对应版本的 `--config-dir`。演练时另将可信归档解到空目录，保持所有驱动断开，核对设备、界面编辑过的场景、定时、配对和壁纸。场景初始化后以数据库为准。
- 正式恢复先停后端，保留当前配置、数据库及同名 WAL、SHM 和壁纸目录的完整副本。将归档的 `config/` 内容还原到实际挂载目录（家庭部署通常是 `config.home/`），在干净的数据目录恢复数据库和壁纸，不混用旧 WAL、SHM。核对恢复点之后的令牌吊销、定时和规则后再接入真实设备。不要同时运行两套中控。

## 10. 更新与回滚
先按第 9 节备份并核对实际挂载，确认可以还原。以下命令在仓库根目录运行。先给**运行中的镜像**加本地标签，记下输出的标签和版本。保留这些镜像，暂缓清理。
```bash
stamp=$(date -u +%Y%m%dT%H%M%SZ)
git rev-parse HEAD
echo "$stamp"
docker image tag "$(docker inspect -f '{{.Image}}' hub-backend)" "self-hosted-ha-backend:rollback-$stamp" &&
docker image tag "$(docker inspect -f '{{.Image}}' hub-web)" "self-hosted-ha-web:rollback-$stamp"
```
标签都成功后再更新。保留单个后端进程，确认现有家庭配置没有被覆盖。先构建成功再替换，随后按第 6 节核对，测试两端同步和普通灯。Nginx 通过 Docker 内置 DNS 每 5 秒重新解析后端地址，换址后可短暂断线。
```bash
git pull --ff-only &&
docker compose config -q &&
docker compose build backend web &&
docker compose up -d --no-build --pull never backend web
```

更新后刷新手机和墙板，核对墙板仍显示原来的房间。使用「家庭共享」的手机应显示同一份常用列表，选择「仅本机」的浏览器保留自己的顺序。滤芯提醒和无人关灯均由家人确认保存后启用，详见[家庭中控使用小抄](FAMILY_GUIDE.md)。

回滚前先确认上版兼容当前数据库和设备配置。**若旧版不识别 `vacancy_room`，先在当前版本的「场景」页逐个点开无人关灯场景，关掉「自动执行」，确认方块上的闪电图标变淡。** 旧版可能把它当成普通场景，缺少房间检查和断线取消计时的保护。回滚期间保持暂停，避免在旧版编辑这些场景。重新升级后核对传感器、房间和灯，再按需恢复。

若旧版没有电脑插座保护，先在独立控制层隔离该插座并停用相关任务。需要恢复配置时使用配套的已验证副本。用刚才记录的 `stamp` 恢复本地镜像，代理配置已在 web 镜像中。
```bash
HUB_BACKEND_IMAGE="self-hosted-ha-backend:rollback-${stamp:?请填写记录的时间}" \
HUB_WEB_IMAGE="self-hosted-ha-web:rollback-$stamp" \
docker compose up -d --no-build --pull never backend web
docker compose ps
```
以上镜像选择仅对当次命令有效。回滚期间如需再次执行 `up`，应沿用相同的镜像变量。再用第 6 节的浏览器和健康检查核对，旧镜像可能没有 `check_proxy`。仅在确实需要时按第 9 节恢复数据库。重新核对已取消配对的设备和错过的定时。

## 11. 日志
```bash
docker compose logs -f backend
docker compose logs -f web
```

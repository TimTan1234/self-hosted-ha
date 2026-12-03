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
- `FEYREE_TOKEN` 留空（该服务无令牌）。
- 注意：`FEYREE_TOKEN` 非空只对自带的 `ev` profile 是必须的；自带充电桩不要与现有服务同时连接同一设备。

## 4. 设备配置
真实家庭的设备与场景在 `config.home/`（`.env` 设 `CONFIG_PATH=./config.home`）。仓库里的 `config/` 是 demo，测试会用到，不要改。下面的生成工具用于以后重新生成草稿。

### 重新生成草稿
仓库自带的是 demo 实体，需要换成真实家庭的。先完成第 3 步的 `.env`，然后直接用后端镜像从真实 HA 生成草稿（不需要在 NAS 上装 Python 环境）：
```bash
docker compose build backend
docker compose run --rm --no-deps -T backend \
  python -m app.tools.gen_devices --include-unassigned > config/devices.draft.yaml
```
（工具读取 `.env` 里的 `HA_URL` / `HA_TOKEN`。不要在 NAS 上 `pip install -e ".[dev]"`：`[dev]` 只是测试依赖，部署用不到。）
然后编辑草稿：调整 `rooms`、设备别名 `name`、`room`、`favorite`，确认后覆盖 `config/devices.yaml`（`--include-diagnostic` 可保留诊断类实体）。

充电桩条目：先在 `rooms:` 加 `garage`，再取消 `config/devices.yaml` 末尾 `garage.charger` / `garage.car`（`source: feyree`）的注释。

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
```
浏览器打开 `http://<NAS-IP>:8080`，用管理员令牌登录；在「设置」里为每台手机配对，生成其专属令牌。

## 7. 远程访问（Tailscale）
NAS 安装 Tailscale 后，可用 `tailscale serve --bg 8080` 提供 HTTPS 的 tailnet 地址（PWA 安装与 WebSocket 建议用 HTTPS）。可选的 Tailscale 身份校验见 `backend/README.md`（`TAILSCALE_AUTH_ENABLED`、`TAILSCALE_TRUSTED_PROXIES`）。

## 8. 防火墙
HA 的 8123 端口应只允许 hub 所在主机与管理设备访问，规则示例见 `backend/README.md` 的 ufw 一节。

## 9. 备份
`scripts/backup.py` 备份 `config/`、HA 配置与 `hub.db`（细节见 `backend/README.md` 的 Daily backups）：
```bash
python3 scripts/backup.py --output-dir /var/backups/self-hosted-ha --retention-days 14
```
crontab 示例（每天 03:15）：
```cron
15 3 * * * /usr/bin/python3 /srv/self-hosted-ha/scripts/backup.py --output-dir /var/backups/self-hosted-ha --retention-days 14
```
使用外部 HA 时没有本地 `ha/` 配置，备份只包含 hub 数据；HA 请用其自身备份。

## 10. 更新与回滚
```bash
git pull && docker compose up -d --build
```
回滚：
```bash
git log --oneline -5
git checkout <上一个提交> && docker compose up -d --build
```
`data/hub.db` 如需回滚，从备份 tar.gz 中恢复 `data/hub.db`（先 `docker compose stop backend`）。

## 11. 日志
```bash
docker compose logs -f backend
docker compose logs -f web
```

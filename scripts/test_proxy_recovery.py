#!/usr/bin/env python3
"""Exercise the production proxy against two disposable, offline Docker backends.

Run on a development host with nginx:alpine already present. No ports are published.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import tempfile
import time
import uuid
from contextlib import ExitStack
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
IMAGE = "nginx:alpine"


def docker(*args: str, check: bool = True) -> str:
    return subprocess.run(["docker", *args], text=True, stdout=subprocess.PIPE,
                          check=check, timeout=20).stdout.strip()


def check_web_files(web: str) -> None:
    """Check a real web image, including deep links and files served by the nginx worker."""
    def read(uri: str) -> str:
        return docker("exec", web, "wget", "-q", "-T", "3", "-O", "-", "http://127.0.0.1" + uri)

    page = read("/")
    assets = re.findall(r'(?:src|href)="(/assets/[^"]+\.(?:js|css))"', page)
    if not assets or read("/settings") != page:
        raise RuntimeError("missing PWA entry assets or deep-link fallback")
    if not json.loads(read("/manifest.webmanifest")).get("start_url"):
        raise RuntimeError("missing web app manifest start URL")
    for uri in ["/sw.js", *assets]:
        docker("exec", web, "wget", "-q", "-T", "3", "-O", "/dev/null", "http://127.0.0.1" + uri)
    print(f"PWA entry, deep link, manifest, service worker and {len(assets)} entry assets OK")


def exercise(proxy: Path, backend_image: str | None = None, web_image: str | None = None) -> None:
    name = "hub-proxy-check-" + uuid.uuid4().hex[:12]
    with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
        docker("network", "create", "--internal", name)
        stack.callback(docker, "network", "rm", name, check=False)

        def start(suffix: str, config: Path) -> str:
            alias = ["--network-alias", "web" if suffix == "web" else "backend"]
            image = [web_image] if web_image and suffix == "web" else [
                "-v", f"{config.resolve()}:/etc/nginx/conf.d/default.conf:ro", IMAGE,
            ]
            cid = docker("run", "--pull=never", "-d", "--network", name, *alias,
                         "--name", f"{name}-{suffix}", *image)
            stack.callback(docker, "rm", "-f", cid, check=False)
            return cid

        def backend(label: str) -> str:
            path = Path(tmp) / f"{label}.conf"
            path.write_text('server { listen 8000; location / { default_type application/json; '
                            'return 200 \'{"node":"' + label + '","uri":"$request_uri","upgrade":"$http_upgrade"}\'; } }')
            return start(label, path)

        def check(label: str, deadline: float) -> None:
            paths = ("/health", "/api/devices", "/api/wallpapers", "/api/assistant/voice",
                     "/ws?token=dummy", "/ws/assistant/live", "/ws/assistant/wake")
            # Each nginx worker has its own DNS cache. One successful probe may
            # land on an idle worker while other workers still use the old IP.
            while time.monotonic() < deadline:
                for uri in paths:
                    headers = ["--header=Upgrade: websocket"] if uri.startswith("/ws") else []
                    body = docker("exec", web, "wget", "-q", "-T", "2", "-O", "-", *headers,
                                  "http://127.0.0.1" + uri, check=False)
                    if not body:
                        break
                    data = json.loads(body)
                    if data["uri"] != uri or (headers and data["upgrade"] != "websocket"):
                        raise RuntimeError("incorrect proxy request URI or Upgrade header")
                    if data["node"] != label:
                        break
                else:
                    if time.monotonic() < deadline:
                        return
                time.sleep(0.4)
            raise RuntimeError(f"proxy did not reach {label} within the recovery window")

        first = backend("first")
        web = start("web", proxy)
        check("first", time.monotonic() + 12)
        if web_image:
            check_web_files(web)
        # Both exist briefly so Docker must assign a distinct IP. The proxy stays running.
        second = backend("second")
        ips = docker("inspect", "-f", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", first, second).splitlines()
        if len(set(ips)) != 2:
            raise RuntimeError("expected two distinct backend addresses")
        print("Replacing backend", *ips, flush=True)
        docker("network", "disconnect", name, first)
        start_time = time.monotonic()
        check("second", start_time + 15)
        print(f"Proxy recovered without restarting web in {time.monotonic() - start_time:.1f}s")
        if backend_image:
            docker("network", "disconnect", name, second)
            check_live_stack(stack, name, backend_image)


def check_live_stack(stack: ExitStack, network: str, image: str) -> None:
    """Only the demo YAML and fake HA code are visible to this isolated instance."""
    launch = """
import asyncio, uvicorn
from app.main import create_app
from fake_ha import FakeHA, VALID_TOKEN
from app.settings import Settings

async def run():
    async with FakeHA(port=8124) as ha:
        settings = Settings(ha_url=ha.http_url, ha_token=VALID_TOKEN, db_path=":memory:")
        await uvicorn.Server(uvicorn.Config(create_app(settings), host="0.0.0.0", port=8000)).serve()

asyncio.run(run())
"""
    backend = docker("run", "--pull=never", "-d", "--network", network, "--network-alias", "backend",
                     "-v", f"{ROOT}/backend/tests/fake_ha.py:/srv/fake_ha.py:ro",
                     "-v", f"{ROOT}/config/devices.yaml:/config/devices.yaml:ro",
                     "-v", f"{ROOT}/config/scenes.yaml:/config/scenes.yaml:ro",
                     "-e", "API_TOKENS=test:local-check", image, "python", "-c", launch)
    stack.callback(docker, "rm", "-f", backend, check=False)
    probe = """
import httpx, time

def wait(online):
    end = time.monotonic() + 15
    while time.monotonic() < end:
        try:
            response = httpx.get("http://web/health", timeout=3)
            if response.status_code == 200 and response.json().get("ha_connected") is online:
                return
        except httpx.HTTPError:
            pass
        time.sleep(0.4)
    raise RuntimeError(f"expected ha_connected={online}")

wait(True)
action = httpx.post("http://web/api/devices/bedroom.bed_light/actions/turn_on",
                    headers={"Authorization":"Bearer local-check"}, json={})
assert action.raise_for_status().json()["ok"]
for command in ["accepting?enabled=0", "drop"]:
    httpx.post("http://127.0.0.1:8124/_dev/" + command).raise_for_status()
wait(False)
httpx.post("http://127.0.0.1:8124/_dev/accepting?enabled=1").raise_for_status()
wait(True)
assert httpx.get("http://web/health").json()["calls_total"] == 1
"""
    docker("exec", backend, "python", "-c", probe)
    print(docker("exec", backend, "python", "-m", "app.tools.check_proxy"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    web = parser.add_mutually_exclusive_group()
    web.add_argument("--config", type=Path, default=ROOT / "deploy/nginx.conf")
    web.add_argument("--web-image", help="test a built web image with its bundled proxy configuration and PWA")
    parser.add_argument("--backend-image", help="also test HA restart and a fresh WebSocket using a local hub image")
    args = parser.parse_args()
    exercise(args.config, args.backend_image, args.web_image)

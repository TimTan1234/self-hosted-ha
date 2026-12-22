#!/usr/bin/env python3
"""Run the optional Home Assistant tests on a disposable, network-isolated demo.

The host needs Docker and local HA and backend-test images. See backend/README.md.
No credentials, ports or persistent HA configuration are taken from the host.
"""

from __future__ import annotations

import argparse
import os
import secrets
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
URL = "http://127.0.0.1:8123"


def run_suite() -> int:
    """Called only by the test container, which shares the demo's loopback."""
    import httpx

    with httpx.Client(base_url=URL, timeout=10, trust_env=False) as api:
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            try:
                response = api.get("/api/onboarding")
                if response.status_code == 200 and isinstance(response.json(), list):
                    break
            except (httpx.HTTPError, ValueError):
                pass
            time.sleep(1)
        else:
            raise RuntimeError("demo onboarding did not start")

        client_id = URL + "/"
        user = {"client_id": client_id, "name": "Demo", "username": "hubtest",
                "password": secrets.token_urlsafe(24), "language": "en"}
        code = api.post("/api/onboarding/users", json=user).raise_for_status().json()["auth_code"]
        token = api.post("/auth/token", data={
            "grant_type": "authorization_code", "code": code, "client_id": client_id,
        }).raise_for_status().json()["access_token"]
        api.headers["Authorization"] = f"Bearer {token}"
        for _ in range(75):
            states = api.get("/api/states").raise_for_status().json()
            if {"climate.ecobee", "sun.sun"}.issubset({s["entity_id"] for s in states}):
                break
            time.sleep(1)
        else:
            raise RuntimeError("demo entities did not appear")

    env = dict(os.environ, HA_REAL_URL=URL, HA_REAL_TOKEN=token,
               HA_REAL_ALLOW_CONTROL="1", HA_REAL_CONFIG_DIR="/config")
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-rs", "-o", "faulthandler_timeout=60",
         "--tb=line", "tests/test_real_ha.py"],
        env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=240,
    )
    print(result.stdout.replace(token, "[omitted]"))
    return result.returncode


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ha-image", default="ghcr.io/home-assistant/home-assistant:2025.1.4")
    parser.add_argument("--test-image", default="self-hosted-ha-backend:test")
    args = parser.parse_args()
    # Bind only the demo YAML. The surrounding HA directory may contain real state.
    name = "hub-demo-" + secrets.token_hex(6)
    test_name = name + "-tests"
    demo = subprocess.check_output([
        "docker", "run", "--pull=never", "--name", name, "-d", "--network", "none",
        "--tmpfs", "/config:rw,size=192m",
        "-v", f"{ROOT}/ha/configuration.yaml:/config/configuration.yaml:ro", args.ha_image,
    ], text=True, timeout=30).strip()
    try:
        return subprocess.run([
            "docker", "run", "--pull=never", "--name", test_name, "--network", f"container:{demo}",
            "-v", f"{ROOT}/backend/tests:/srv/tests:ro", "-v", f"{ROOT}/config:/config:ro",
            "-v", f"{Path(__file__).resolve()}:/srv/demo_runner.py:ro",
            args.test_image, "python", "-c", "from demo_runner import run_suite; raise SystemExit(run_suite())",
        ], timeout=480).returncode
    finally:
        subprocess.run(["docker", "rm", "-f", test_name, demo], stdout=subprocess.DEVNULL, timeout=30)


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Chrome Native Messaging host that launches/stops notegpt_bridge.py on demand."""

import json
import os
import struct
import subprocess
import sys
import time
import urllib.request

sys.dont_write_bytecode = True

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
BRIDGE_SCRIPT = os.path.join(BASE_DIR, "notegpt_bridge.py")
DEFAULT_PORT = int(os.environ.get("NOTEGPT_BRIDGE_PORT", "38421"))


def read_native_message(stream=None):
    buf = stream or sys.stdin.buffer
    raw_len = buf.read(4)
    if not raw_len or len(raw_len) < 4:
        return None
    msg_len = struct.unpack("<I", raw_len)[0]
    if msg_len == 0:
        return {}
    raw_body = buf.read(msg_len)
    return json.loads(raw_body.decode("utf-8"))


def write_native_message(payload, stream=None):
    buf = stream or sys.stdout.buffer
    encoded = json.dumps(payload).encode("utf-8")
    buf.write(struct.pack("<I", len(encoded)))
    buf.write(encoded)
    buf.flush()


def check_health(port=DEFAULT_PORT, timeout=1.0):
    url = f"http://127.0.0.1:{port}/health"
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            if resp.status == 200:
                return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None
    return None


def start_bridge_server(port=DEFAULT_PORT, idle_timeout=300):
    existing = check_health(port=port, timeout=0.8)
    if existing and existing.get("ok"):
        return {"ok": True, "alreadyRunning": True, "health": existing}

    if not os.path.exists(BRIDGE_SCRIPT):
        return {"ok": False, "error": f"notegpt_bridge.py not found at {BRIDGE_SCRIPT}"}

    log_dir = os.path.join(os.environ.get("LOCALAPPDATA", BASE_DIR), "FoundryLore")
    os.makedirs(log_dir, exist_ok=True)
    log_path = os.path.join(log_dir, "bridge.log")

    env = os.environ.copy()
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["PYTHONUNBUFFERED"] = "1"

    creationflags = 0
    if sys.platform == "win32":
        creationflags = (
            getattr(subprocess, "DETACHED_PROCESS", 0)
            | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            | getattr(subprocess, "CREATE_NO_WINDOW", 0)
        )

    cmd = [
        sys.executable,
        "-B",
        BRIDGE_SCRIPT,
        "--host",
        "127.0.0.1",
        "--port",
        str(port),
        "--idle-timeout",
        str(idle_timeout),
    ]

    with open(log_path, "w", encoding="utf-8", errors="replace") as log_f:
        proc = subprocess.Popen(
            cmd,
            cwd=BASE_DIR,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=log_f,
            stderr=subprocess.STDOUT,
            close_fds=True,
            creationflags=creationflags,
        )

    deadline = time.time() + 6.0
    while time.time() < deadline:
        if proc.poll() is not None:
            detail = ""
            try:
                with open(log_path, "r", encoding="utf-8", errors="replace") as f:
                    detail = f.read().strip()[-500:]
            except Exception:
                pass
            return {
                "ok": False,
                "error": f"Bridge exited immediately (code {proc.returncode}): {detail or 'Check bridge.log'}",
            }
        health = check_health(port=port, timeout=0.6)
        if health and health.get("ok"):
            return {"ok": True, "started": True, "pid": proc.pid, "health": health}
        time.sleep(0.2)

    return {
        "ok": False,
        "error": f"Bridge started (PID {proc.pid}) but /health did not respond within 6s. Check {log_path}",
    }


def stop_bridge_server(port=DEFAULT_PORT):
    url = f"http://127.0.0.1:{port}/shutdown"
    req = urllib.request.Request(
        url,
        data=b"{}",
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=2.0) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        return {"ok": True, "alreadyStopped": True, "note": str(exc)}


def handle_request(msg):
    action = (msg or {}).get("action") or "ping"
    port = int((msg or {}).get("port") or DEFAULT_PORT)

    if action == "ping":
        return {"ok": True, "host": "com.foundry_lore.bridge", "bridgeScript": BRIDGE_SCRIPT}
    if action == "start_server":
        idle = int((msg or {}).get("idleTimeoutSec") or 300)
        return start_bridge_server(port=port, idle_timeout=idle)
    if action == "stop_server":
        return stop_bridge_server(port=port)
    return {"ok": False, "error": f"Unknown native action: {action}"}


def main():
    try:
        msg = read_native_message()
        if msg is None:
            return
        res = handle_request(msg)
        write_native_message(res)
    except Exception as exc:
        try:
            write_native_message({"ok": False, "error": str(exc)})
        except Exception:
            pass


if __name__ == "__main__":
    main()

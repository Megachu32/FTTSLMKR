#!/usr/bin/env python3
"""Local HTTP bridge that lets the Foundry Lore extension invoke notegpt.py."""

import argparse
import base64
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.dont_write_bytecode = True

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
NOTEGPT_SCRIPT = os.path.join(BASE_DIR, "notegpt.py")

DATA_URL_RE = re.compile(r"^data:([^;]+);base64,(.+)$", re.DOTALL)

MIME_TO_EXT = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/webp": ".webp",
    "image/bmp": ".bmp",
}

_JOB_LOCK = threading.Lock()
_ACTIVE_JOBS = {}  # job_id -> { proc, stage, started_at, cancelled }
_RAG_LOCK = threading.Lock()
_RAG_MODULE = None
_LAST_ACTIVITY_AT = time.time()
_SERVER_REF = None
_IDLE_TIMEOUT_SEC = 0


def touch_activity():
    global _LAST_ACTIVITY_AT
    _LAST_ACTIVITY_AT = time.time()


def request_server_shutdown():
    cancel_job()
    srv = _SERVER_REF
    if srv is not None:
        threading.Thread(target=srv.shutdown, daemon=True).start()


def get_rag_module():
    global _RAG_MODULE
    if _RAG_MODULE is None:
        if BASE_DIR not in sys.path:
            sys.path.insert(0, BASE_DIR)
        import rag as rag_mod
        _RAG_MODULE = rag_mod
    return _RAG_MODULE


def decode_reference_images(reference_images, temp_dir):
    """Writes base64 data URLs to temp files and returns file paths (or existing paths/URLs)."""
    paths = []
    if not isinstance(reference_images, list):
        return paths

    for idx, item in enumerate(reference_images, start=1):
        if not isinstance(item, str) or not item.strip():
            continue
        raw = item.strip()
        match = DATA_URL_RE.match(raw)
        if match:
            mime = match.group(1).lower()
            b64_data = match.group(2)
            ext = MIME_TO_EXT.get(mime, ".jpg")
            out_path = os.path.join(temp_dir, f"ref_{idx}{ext}")
            with open(out_path, "wb") as f:
                f.write(base64.b64decode(b64_data))
            paths.append(out_path)
        elif raw.startswith("http://") or raw.startswith("https://") or os.path.exists(raw):
            paths.append(raw)
    return paths


def build_notegpt_command(
    *,
    python_exe,
    script_path,
    prompt_text,
    prompt_file=None,
    aspect_ratio="16:9",
    model="gpt2",
    prefix="",
    suffix="",
    ref_paths=None,
    output_path="output.png",
    resolution=None,
    output_format=None,
    enhance=False,
    verbose=False,
):
    """Builds a CLI invocation matching notegpt.py's argument syntax."""
    cmd = [python_exe, script_path]

    if prefix:
        if prefix.startswith("-"):
            cmd.append(f"--prefix={prefix}")
        else:
            cmd.extend(["-pre", prefix])

    if prompt_file:
        cmd.append(prompt_file)
    else:
        safe_prompt = (prompt_text or "").strip()
        if safe_prompt.startswith("-"):
            safe_prompt = " " + safe_prompt
        cmd.append(safe_prompt)

    if suffix:
        if suffix.startswith("-"):
            cmd.append(f"--suffix={suffix}")
        else:
            cmd.extend(["-suf", suffix])

    if aspect_ratio:
        cmd.extend(["-a", str(aspect_ratio)])

    if model:
        cmd.extend(["-m", str(model)])

    if resolution:
        cmd.extend(["-r", str(resolution)])

    if output_format:
        cmd.extend(["-f", str(output_format)])

    if enhance:
        cmd.append("-enh")

    if verbose:
        cmd.append("-v")

    # Place -i after flags/prompt so notegpt.py's os.path.exists() check in -i never swallows prompt_file
    if ref_paths:
        cmd.extend(["-i", ",".join(ref_paths)])

    if output_path:
        cmd.extend(["-o", output_path])

    return cmd


def parse_progress_line(line):
    """Extracts a short readable stage description from notegpt.py verbose output."""
    text = (line or "").strip()
    if not text:
        return None
    for marker in (
        "[1/5]",
        "[1.5/5]",
        "[2/5]",
        "[3/5]",
        "[4/5]",
        "[5/5]",
        "[AI ENHANCE]",
        "[PYTHON Poll",
        "[DOWNLOADING]",
        "[SUKSES]",
        "[ERROR]",
    ):
        if marker in text:
            return text[:140]
    return None


def terminate_process_tree(proc):
    if proc is None or proc.poll() is not None:
        return
    try:
        if sys.platform == "win32":
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                capture_output=True,
                timeout=5,
            )
        else:
            proc.terminate()
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def cancel_job(job_id=None):
    cancelled_ids = []
    with _JOB_LOCK:
        targets = [job_id] if job_id and job_id in _ACTIVE_JOBS else list(_ACTIVE_JOBS.keys())
        for jid in targets:
            info = _ACTIVE_JOBS.get(jid)
            if not info:
                continue
            info["cancelled"] = True
            info["stage"] = "Cancelling NoteGPT..."
            terminate_process_tree(info.get("proc"))
            cancelled_ids.append(jid)
    return cancelled_ids


def get_status(job_id=None):
    with _JOB_LOCK:
        if job_id and job_id in _ACTIVE_JOBS:
            info = _ACTIVE_JOBS[job_id]
            return {
                "running": True,
                "jobId": job_id,
                "stage": info["stage"],
                "elapsedSec": int(time.time() - info["started_at"]),
                "cancelled": info["cancelled"],
            }
        if _ACTIVE_JOBS:
            jid, info = next(iter(_ACTIVE_JOBS.items()))
            return {
                "running": True,
                "jobId": jid,
                "stage": info["stage"],
                "elapsedSec": int(time.time() - info["started_at"]),
                "cancelled": info["cancelled"],
            }
    return {"running": False, "jobId": None, "stage": None, "elapsedSec": 0, "cancelled": False}


def run_notegpt_job(payload):
    """Runs notegpt.py inside an isolated temporary folder and returns a base64 data URL."""
    if not os.path.exists(NOTEGPT_SCRIPT):
        raise FileNotFoundError(f"notegpt.py not found at {NOTEGPT_SCRIPT}")

    prompt_text = (payload.get("prompt") or "").strip()
    if not prompt_text:
        raise ValueError("Prompt cannot be empty.")

    job_id = str(payload.get("jobId") or f"job_{int(time.time() * 1000)}")
    mode = (payload.get("mode") or "file").lower()
    aspect_ratio = (payload.get("aspectRatio") or "16:9").strip()
    model = (payload.get("model") or "gpt2").strip()
    prefix = payload.get("prefix") or ""
    suffix = payload.get("suffix") or ""
    resolution = payload.get("resolution") or None
    output_format = (payload.get("outputFormat") or "png").lower()
    enhance = bool(payload.get("enhance", False))
    reference_images = payload.get("referenceImages") or []

    ext = output_format if output_format in ("png", "svg", "gif") else "png"

    with tempfile.TemporaryDirectory(prefix="notegpt_bridge_") as temp_dir:
        prompt_file = None
        if mode == "file":
            prompt_file = os.path.join(temp_dir, "prompt.txt")
            with open(prompt_file, "w", encoding="utf-8") as f:
                f.write(prompt_text)

        ref_paths = decode_reference_images(reference_images, temp_dir)
        output_path = os.path.join(temp_dir, f"result.{ext}")

        cmd = build_notegpt_command(
            python_exe=sys.executable,
            script_path=NOTEGPT_SCRIPT,
            prompt_text=prompt_text,
            prompt_file=prompt_file,
            aspect_ratio=aspect_ratio,
            model=model,
            prefix=prefix,
            suffix=suffix,
            ref_paths=ref_paths,
            output_path=output_path,
            resolution=resolution,
            output_format=output_format if model in ("gpt26", "gpt2.6", "gpt-2.6", "34") else None,
            enhance=enhance,
            verbose=True,
        )

        env = os.environ.copy()
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        env["PYTHONUNBUFFERED"] = "1"

        proc = subprocess.Popen(
            cmd,
            cwd=BASE_DIR,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
        )

        with _JOB_LOCK:
            _ACTIVE_JOBS[job_id] = {
                "proc": proc,
                "stage": "Starting NoteGPT...",
                "started_at": time.time(),
                "cancelled": False,
            }

        output_lines = []
        timed_out = False

        def _timeout_watcher():
            nonlocal timed_out
            if proc.poll() is None:
                timed_out = True
                terminate_process_tree(proc)

        timer = threading.Timer(240.0, _timeout_watcher)
        timer.daemon = True
        timer.start()

        try:
            if proc.stdout:
                for line in proc.stdout:
                    output_lines.append(line)
                    stage = parse_progress_line(line)
                    if stage:
                        with _JOB_LOCK:
                            if job_id in _ACTIVE_JOBS:
                                _ACTIVE_JOBS[job_id]["stage"] = stage
            proc.wait()
        finally:
            timer.cancel()
            with _JOB_LOCK:
                was_cancelled = bool(_ACTIVE_JOBS.get(job_id, {}).get("cancelled"))
                _ACTIVE_JOBS.pop(job_id, None)

        if was_cancelled:
            raise RuntimeError("Cancelled by user.")
        if timed_out:
            raise RuntimeError("notegpt.py timed out after 240 seconds.")

        if proc.returncode != 0 or not os.path.exists(output_path):
            detail = "".join(output_lines).strip()
            raise RuntimeError(
                f"notegpt.py failed (exit {proc.returncode}): {detail[-600:] if detail else 'No output file created.'}"
            )

        with open(output_path, "rb") as f:
            raw_bytes = f.read()

        mime = "image/svg+xml" if ext == "svg" else ("image/gif" if ext == "gif" else "image/png")
        b64 = base64.b64encode(raw_bytes).decode("ascii")
        return {
            "ok": True,
            "imageDataUrl": f"data:{mime};base64,{b64}",
            "bytes": len(raw_bytes),
            "command": " ".join(cmd),
        }


def find_claude_cli():
    found = shutil.which("claude")
    if found:
        return found
    candidate = os.path.expanduser("~/.local/bin/claude.exe" if sys.platform == "win32" else "~/.local/bin/claude")
    if os.path.exists(candidate):
        return candidate
    return None


def build_claude_cli_command(claude_exe, model="", system_prompt=""):
    cmd = [
        claude_exe,
        "-p",
        "--output-format",
        "text",
        "--tools",
        "",
        "--no-session-persistence",
    ]
    if model and str(model).strip():
        cmd.extend(["--model", str(model).strip()])
    if system_prompt and str(system_prompt).strip():
        cmd.extend(["--system-prompt", str(system_prompt).strip()])
    return cmd


def run_claude_cli_job(payload):
    """Runs the genuine installed Claude Code CLI in non-interactive print mode."""
    claude_exe = find_claude_cli()
    if not claude_exe:
        raise FileNotFoundError("Claude Code CLI ('claude') was not found on PATH.")

    prompt_text = (payload.get("prompt") or "").strip()
    if not prompt_text:
        raise ValueError("Prompt cannot be empty.")

    job_id = str(payload.get("jobId") or f"claude_{int(time.time() * 1000)}")
    model = (payload.get("model") or "").strip()
    system_prompt = (payload.get("systemPrompt") or "").strip()
    base_url = (payload.get("baseUrl") or "").strip()
    api_key = (payload.get("apiKey") or "").strip()

    cmd = build_claude_cli_command(claude_exe, model=model, system_prompt=system_prompt)
    env = os.environ.copy()
    if base_url:
        # AgentRouter's Claude Code docs use root URL (e.g. https://agentrouter.org) without /v1
        clean_base = re.sub(r"/v1/?$", "", base_url.rstrip("/"))
        env["ANTHROPIC_BASE_URL"] = clean_base
    if api_key:
        env["ANTHROPIC_AUTH_TOKEN"] = api_key

    proc = subprocess.Popen(
        cmd,
        cwd=BASE_DIR,
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )

    with _JOB_LOCK:
        _ACTIVE_JOBS[job_id] = {
            "proc": proc,
            "stage": f"Running Claude Code CLI{f' ({model})' if model else ''}...",
            "started_at": time.time(),
            "cancelled": False,
        }

    timed_out = False

    def _timeout_watcher():
        nonlocal timed_out
        if proc.poll() is None:
            timed_out = True
            terminate_process_tree(proc)

    timer = threading.Timer(180.0, _timeout_watcher)
    timer.daemon = True
    timer.start()

    try:
        stdout, stderr = proc.communicate(input=prompt_text)
    finally:
        timer.cancel()
        with _JOB_LOCK:
            was_cancelled = bool(_ACTIVE_JOBS.get(job_id, {}).get("cancelled"))
            _ACTIVE_JOBS.pop(job_id, None)

    if was_cancelled:
        raise RuntimeError("Cancelled by user.")
    if timed_out:
        raise RuntimeError("Claude Code CLI timed out after 180 seconds.")

    clean_out = (stdout or "").strip()
    clean_err = (stderr or "").strip()

    if proc.returncode != 0 or not clean_out:
        detail = clean_err or clean_out or f"Exit code {proc.returncode}"
        raise RuntimeError(f"Claude Code CLI error: {detail[-600:]}")

    return {
        "ok": True,
        "text": clean_out,
        "model": model or "default",
    }


def find_codex_cli():
    if sys.platform == "win32":
        found = shutil.which("codex.cmd") or shutil.which("codex")
    else:
        found = shutil.which("codex")
    if found:
        return found
    candidate = os.path.expanduser("~/AppData/Roaming/npm/codex.cmd") if sys.platform == "win32" else None
    if candidate and os.path.exists(candidate):
        return candidate
    return None


def normalize_openai_v1_url(raw_url):
    url = (raw_url or "").strip().rstrip("/")
    if not url:
        return ""
    if url.endswith("/v1"):
        return url
    return f"{url}/v1"


def build_codex_config_toml(model, base_url, api_key=""):
    safe_model = (model or "gpt-6.2-astra").replace('"', "")
    safe_url = normalize_openai_v1_url(base_url or "https://agentrouter.org/v1").replace('"', "")
    safe_key = (api_key or "").replace('"', "").replace("\n", "").replace("\r", "").strip()
    lines = [
        f'model = "{safe_model}"',
        'model_provider = "agentrouter"',
        "",
        "[model_providers.agentrouter]",
        'name = "AgentRouter"',
        f'base_url = "{safe_url}"',
        'wire_api = "responses"',
    ]
    if safe_key:
        lines.append(f'http_headers = {{ "Authorization" = "Bearer {safe_key}" }}')
    lines.append("")
    return "\n".join(lines)


def build_codex_cli_command(codex_exe, model="", output_path="last_message.txt", ref_paths=None):
    cmd = [
        codex_exe,
        "exec",
        "--skip-git-repo-check",
        "--ephemeral",
        "--sandbox",
        "read-only",
        "--color",
        "never",
    ]
    if model and str(model).strip():
        cmd.extend(["-m", str(model).strip()])
    if ref_paths:
        for rp in ref_paths:
            cmd.extend(["-i", rp])
    cmd.extend(["-o", output_path, "-"])
    return cmd


def run_codex_cli_job(payload):
    """Runs the genuine installed OpenAI Codex CLI in non-interactive exec mode."""
    codex_exe = find_codex_cli()
    if not codex_exe:
        raise FileNotFoundError("OpenAI Codex CLI ('codex') was not found. Install via: npm install -g @openai/codex")

    prompt_text = (payload.get("prompt") or "").strip()
    if not prompt_text:
        raise ValueError("Prompt cannot be empty.")

    job_id = str(payload.get("jobId") or f"codex_{int(time.time() * 1000)}")
    model = (payload.get("model") or "").strip()
    base_url = (payload.get("baseUrl") or "").strip()
    api_key = (payload.get("apiKey") or "").strip()
    system_prompt = (payload.get("systemPrompt") or "").strip()
    reference_images = payload.get("referenceImages") or []

    full_prompt = f"{system_prompt}\n\n{prompt_text}" if system_prompt else prompt_text

    with tempfile.TemporaryDirectory(prefix="codex_bridge_") as temp_dir:
        out_file = os.path.join(temp_dir, "last_message.txt")
        ref_paths = decode_reference_images(reference_images, temp_dir)
        env = os.environ.copy()

        if base_url or api_key:
            codex_home = os.path.join(temp_dir, "codex_home")
            os.makedirs(codex_home, exist_ok=True)
            cfg_toml = build_codex_config_toml(
                model or "gpt-6.2-astra",
                base_url or "https://agentrouter.org/v1",
                api_key=api_key,
            )
            with open(os.path.join(codex_home, "config.toml"), "w", encoding="utf-8") as f:
                f.write(cfg_toml)
            env["CODEX_HOME"] = codex_home

        cmd = build_codex_cli_command(
            codex_exe,
            model=model,
            output_path=out_file,
            ref_paths=ref_paths,
        )

        proc = subprocess.Popen(
            cmd,
            cwd=BASE_DIR,
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
        )

        with _JOB_LOCK:
            _ACTIVE_JOBS[job_id] = {
                "proc": proc,
                "stage": f"Running Codex CLI{f' ({model})' if model else ''}...",
                "started_at": time.time(),
                "cancelled": False,
            }

        timed_out = False

        def _timeout_watcher():
            nonlocal timed_out
            if proc.poll() is None:
                timed_out = True
                terminate_process_tree(proc)

        timer = threading.Timer(180.0, _timeout_watcher)
        timer.daemon = True
        timer.start()

        try:
            stdout, stderr = proc.communicate(input=full_prompt)
        finally:
            timer.cancel()
            with _JOB_LOCK:
                was_cancelled = bool(_ACTIVE_JOBS.get(job_id, {}).get("cancelled"))
                _ACTIVE_JOBS.pop(job_id, None)

        if was_cancelled:
            raise RuntimeError("Cancelled by user.")
        if timed_out:
            raise RuntimeError("Codex CLI timed out after 180 seconds.")

        last_msg = ""
        if os.path.exists(out_file):
            with open(out_file, "r", encoding="utf-8", errors="replace") as f:
                last_msg = f.read().strip()

        clean_text = last_msg or (stdout or "").strip()
        clean_err = (stderr or "").strip()

        if proc.returncode != 0 or not clean_text:
            detail = clean_err or clean_text or f"Exit code {proc.returncode}"
            raise RuntimeError(f"Codex CLI error: {detail[-600:]}")

        return {
            "ok": True,
            "text": clean_text,
            "model": model or "default",
        }


def find_agy_cli():
    if sys.platform == "win32":
        found = shutil.which("agy.exe") or shutil.which("agy")
    else:
        found = shutil.which("agy")
    if found:
        return found
    candidate = os.path.expanduser("~/AppData/Local/agy/bin/agy.exe") if sys.platform == "win32" else None
    if candidate and os.path.exists(candidate):
        return candidate
    return None


def build_agy_cli_command(agy_exe, prompt_text, model="", effort=""):
    cmd = [
        agy_exe,
        "--dangerously-skip-permissions",
        "--disable-slash-commands",
        "--output-format",
        "text",
    ]
    if model and str(model).strip():
        cmd.extend(["--model", str(model).strip()])
    if effort and str(effort).strip():
        cmd.extend(["--effort", str(effort).strip()])
    cmd.extend(["-p", prompt_text])
    return cmd


def run_agy_cli_job(payload):
    """Opens a cmd window calling `agy --dangerously-skip-permissions -p ...` and returns its reply."""
    agy_exe = find_agy_cli()
    if not agy_exe:
        raise FileNotFoundError("Agy CLI ('agy') was not found on PATH.")

    prompt_text = (payload.get("prompt") or "").strip()
    if not prompt_text:
        raise ValueError("Prompt cannot be empty.")

    job_id = str(payload.get("jobId") or f"agy_{int(time.time() * 1000)}")
    model = (payload.get("model") or "").strip()
    effort = (payload.get("effort") or "").strip()
    system_prompt = (payload.get("systemPrompt") or "").strip()
    open_cmd = bool(payload.get("openCmd", False))

    full_prompt = (
        f"{system_prompt}\n\n"
        "IMPORTANT: Reply directly with the finished story text only. Do not run tools or modify files.\n\n"
        f"{prompt_text}"
    ) if system_prompt else prompt_text

    # Keep prompt within Windows CreateProcess 32K argument limit
    if len(full_prompt) > 24000:
        full_prompt = full_prompt[:24000]

    with tempfile.TemporaryDirectory(prefix="agy_bridge_") as temp_dir:
        prompt_path = os.path.join(temp_dir, "prompt.txt")
        out_path = os.path.join(temp_dir, "agy_out.txt")
        rc_path = os.path.join(temp_dir, "agy_rc.txt")

        with open(prompt_path, "w", encoding="utf-8") as f:
            f.write(full_prompt)

        if sys.platform == "win32" and open_cmd:
            runner_py = os.path.join(temp_dir, "run_agy.py")
            runner_code = (
                "import os, subprocess, sys\n"
                "prompt = open(sys.argv[1], 'r', encoding='utf-8').read()\n"
                "out_file, rc_file, agy_exe = sys.argv[2], sys.argv[3], sys.argv[4]\n"
                "model = sys.argv[5] if len(sys.argv) > 5 else ''\n"
                "cmd = [agy_exe, '--dangerously-skip-permissions', '--disable-slash-commands', '--output-format', 'text']\n"
                "if model:\n"
                "    cmd.extend(['--model', model])\n"
                "cmd.extend(['-p', prompt])\n"
                "print('[Foundry Lore] Running: agy --dangerously-skip-permissions -p ...', flush=True)\n"
                "p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace')\n"
                "chunks = []\n"
                "for line in p.stdout:\n"
                "    sys.stdout.write(line)\n"
                "    sys.stdout.flush()\n"
                "    chunks.append(line)\n"
                "rc = p.wait()\n"
                "open(out_file, 'w', encoding='utf-8').write(''.join(chunks))\n"
                "open(rc_file, 'w', encoding='utf-8').write(str(rc))\n"
            )
            with open(runner_py, "w", encoding="utf-8") as f:
                f.write(runner_code)

            bat_path = os.path.join(temp_dir, "launch_agy.cmd")
            with open(bat_path, "w", encoding="utf-8") as f:
                f.write(
                    "@echo off\r\n"
                    "title Foundry Lore - Agy CLI\r\n"
                    "chcp 65001 >nul\r\n"
                    f'"{sys.executable}" -B "{runner_py}" "{prompt_path}" "{out_path}" "{rc_path}" "{agy_exe}" "{model}"\r\n'
                )

            creationflags = getattr(subprocess, "CREATE_NEW_CONSOLE", 0)
            proc = subprocess.Popen(
                ["cmd.exe", "/c", bat_path],
                cwd=temp_dir,
                creationflags=creationflags,
            )
        else:
            cmd = build_agy_cli_command(agy_exe, full_prompt, model=model, effort=effort)
            creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
            proc = subprocess.Popen(
                cmd,
                cwd=temp_dir,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                encoding="utf-8",
                errors="replace",
                creationflags=creationflags,
            )

        with _JOB_LOCK:
            _ACTIVE_JOBS[job_id] = {
                "proc": proc,
                "stage": f"Running Agy CLI in background{f' ({model})' if model else ''}...",
                "started_at": time.time(),
                "cancelled": False,
            }

        timed_out = False

        def _timeout_watcher():
            nonlocal timed_out
            if proc.poll() is None:
                timed_out = True
                terminate_process_tree(proc)

        timer = threading.Timer(180.0, _timeout_watcher)
        timer.daemon = True
        timer.start()

        stdout = ""
        stderr = ""
        try:
            if sys.platform == "win32" and open_cmd:
                proc.wait()
            else:
                stdout, stderr = proc.communicate()
        finally:
            timer.cancel()
            terminate_process_tree(proc)
            with _JOB_LOCK:
                was_cancelled = bool(_ACTIVE_JOBS.get(job_id, {}).get("cancelled"))
                _ACTIVE_JOBS.pop(job_id, None)

        if was_cancelled:
            raise RuntimeError("Cancelled by user.")
        if timed_out:
            raise RuntimeError("Agy CLI timed out after 180 seconds.")

        captured_text = stdout
        rc = proc.returncode
        if os.path.exists(out_path):
            with open(out_path, "r", encoding="utf-8", errors="replace") as f:
                captured_text = f.read()
        if os.path.exists(rc_path):
            try:
                rc = int(open(rc_path, "r", encoding="utf-8").read().strip())
            except Exception:
                pass

        clean_text = (captured_text or "").strip()
        clean_err = (stderr or "").strip()
        if rc != 0 or not clean_text:
            detail = clean_err or clean_text or f"Exit code {rc}"
            raise RuntimeError(f"Agy CLI error: {detail[-600:]}")

        return {
            "ok": True,
            "text": clean_text,
            "model": model or "agy-default",
        }


class BridgeHandler(BaseHTTPRequestHandler):
    def _send_json(self, status_code, data):
        body = json.dumps(data).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._send_json(200, {"ok": True})

    def do_GET(self):
        touch_activity()
        path = self.path.split("?", 1)[0].rstrip("/")
        if path == "/health":
            self._send_json(200, {
                "ok": True,
                "pid": os.getpid(),
                "idleTimeoutSec": _IDLE_TIMEOUT_SEC,
                "scriptExists": os.path.exists(NOTEGPT_SCRIPT),
                "scriptPath": NOTEGPT_SCRIPT,
            })
            return
        if path == "/status":
            job_id = None
            if "?" in self.path:
                for pair in self.path.split("?", 1)[1].split("&"):
                    if pair.startswith("jobId="):
                        job_id = pair.split("=", 1)[1]
            self._send_json(200, get_status(job_id))
            return
        if path == "/rag/status":
            try:
                rag_mod = get_rag_module()
                self._send_json(200, rag_mod.get_rag_status())
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
            return
        if path == "/claude/status":
            cli_path = find_claude_cli()
            self._send_json(200, {"ok": True, "available": bool(cli_path), "path": cli_path})
            return
        if path == "/codex/status":
            cli_path = find_codex_cli()
            self._send_json(200, {"ok": True, "available": bool(cli_path), "path": cli_path})
            return
        if path == "/agy/status":
            cli_path = find_agy_cli()
            self._send_json(200, {"ok": True, "available": bool(cli_path), "path": cli_path})
            return
        self._send_json(404, {"ok": False, "error": "Not found"})

    def do_POST(self):
        touch_activity()
        path = self.path.rstrip("/")
        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            payload = json.loads(raw.decode("utf-8")) if raw else {}
        except Exception as exc:
            self._send_json(400, {"ok": False, "error": f"Invalid JSON payload: {exc}"})
            return

        if path == "/shutdown":
            self._send_json(200, {"ok": True, "shuttingDown": True})
            request_server_shutdown()
            return

        if path == "/cancel":
            cancelled = cancel_job(payload.get("jobId"))
            self._send_json(200, {"ok": True, "cancelled": cancelled})
            return

        if path == "/rag/sync-homebrew":
            try:
                with _RAG_LOCK:
                    rag_mod = get_rag_module()
                    out_path = rag_mod.sync_homebrew_items(payload.get("homebrewItems"))
                self._send_json(200, {"ok": True, "filePath": out_path})
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
            return

        if path == "/rag/formulate":
            try:
                with _RAG_LOCK:
                    rag_mod = get_rag_module()
                    result = rag_mod.formulate_chat(
                        query=payload.get("query") or "",
                        session_context=payload.get("sessionContext") or "",
                        homebrew_items=payload.get("homebrewItems"),
                        api_key=payload.get("cohereApiKey") or "",
                        top_k=int(payload.get("topK") or 6),
                        force_rebuild=bool(payload.get("forceRebuild", False)),
                    )
                self._send_json(200, result)
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
            return

        if path == "/claude/generate":
            try:
                result = run_claude_cli_job(payload)
                self._send_json(200, result)
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
            return

        if path == "/codex/generate":
            try:
                result = run_codex_cli_job(payload)
                self._send_json(200, result)
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
            return

        if path == "/agy/generate":
            try:
                result = run_agy_cli_job(payload)
                self._send_json(200, result)
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
            return

        if path == "/export/pdf":
            try:
                if BASE_DIR not in sys.path:
                    sys.path.insert(0, BASE_DIR)
                import pdf_exporter
                session_data = payload.get("session") or payload
                result = pdf_exporter.export_session_pdf(session_data)
                self._send_json(200, result)
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
            return

        if path != "/generate":
            self._send_json(404, {"ok": False, "error": "Not found"})
            return

        try:
            result = run_notegpt_job(payload)
            self._send_json(200, result)
        except Exception as exc:
            self._send_json(500, {"ok": False, "error": str(exc)})

    def log_message(self, fmt, *args):
        sys.stdout.write(f"[notegpt_bridge] {self.address_string()} - {fmt % args}\n")
        sys.stdout.flush()


def main():
    global _SERVER_REF, _IDLE_TIMEOUT_SEC
    parser = argparse.ArgumentParser(description="Foundry Lore <-> notegpt.py local bridge")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=int(os.environ.get("NOTEGPT_BRIDGE_PORT", "38421")))
    parser.add_argument("--idle-timeout", type=int, default=0, help="Auto-exit after N idle seconds (0 = stay open)")
    args = parser.parse_args()

    _IDLE_TIMEOUT_SEC = max(0, int(args.idle_timeout))
    server = ThreadingHTTPServer((args.host, args.port), BridgeHandler)
    _SERVER_REF = server
    touch_activity()

    if _IDLE_TIMEOUT_SEC > 0:
        def _idle_watchdog():
            while True:
                time.sleep(5)
                with _JOB_LOCK:
                    busy = len(_ACTIVE_JOBS) > 0
                if not busy and (time.time() - _LAST_ACTIVITY_AT) >= _IDLE_TIMEOUT_SEC:
                    print(f"[notegpt_bridge] Idle timeout ({_IDLE_TIMEOUT_SEC}s) reached. Shutting down.", flush=True)
                    request_server_shutdown()
                    break
        threading.Thread(target=_idle_watchdog, daemon=True).start()

    print(f"[notegpt_bridge] Listening on http://{args.host}:{args.port}", flush=True)
    print(f"[notegpt_bridge] Target script: {NOTEGPT_SCRIPT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[notegpt_bridge] Shutting down.", flush=True)
    finally:
        cancel_job()
        server.server_close()


if __name__ == "__main__":
    main()

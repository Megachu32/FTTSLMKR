import base64
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.request
from unittest import mock

sys.dont_write_bytecode = True

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT_DIR)

import install_native_host  # noqa: E402
import native_host  # noqa: E402
import notegpt  # noqa: E402
import notegpt_bridge  # noqa: E402


class TestNoteGptBridge(unittest.TestCase):
    def test_file_prompt_command_matches_notegpt_parser(self):
        with tempfile.TemporaryDirectory() as tmp:
            prompt_file = os.path.join(tmp, "prompt.md")
            with open(prompt_file, "w", encoding="utf-8") as f:
                f.write("A misty goblin ambush in the pine woods")

            out_file = os.path.join(tmp, "hasil_seedream.png")
            cmd = notegpt_bridge.build_notegpt_command(
                python_exe=sys.executable,
                script_path=os.path.join(ROOT_DIR, "notegpt.py"),
                prompt_text="",
                prompt_file=prompt_file,
                aspect_ratio="3:4",
                model="seedream",
                output_path=out_file,
            )

            parsed = notegpt.smart_parse_args(cmd[2:])
            prompt_text, aspect, model_info, raw_images, custom_output, source_file, *_ = parsed
            self.assertEqual(prompt_text, "A misty goblin ambush in the pine woods")
            self.assertEqual(aspect, "3:4")
            self.assertEqual(model_info["sub_type"], 28)
            self.assertEqual(custom_output, out_file)
            self.assertEqual(source_file, prompt_file)
            self.assertEqual(raw_images, [])

    def test_inline_prefix_suffix_command_matches_notegpt_parser(self):
        cmd = notegpt_bridge.build_notegpt_command(
            python_exe=sys.executable,
            script_path=os.path.join(ROOT_DIR, "notegpt.py"),
            prompt_text="seekor kucing oranye",
            prompt_file=None,
            aspect_ratio="16:9",
            model="gpt2",
            prefix="masterpiece, ",
            suffix=", 8k resolution",
            output_path="out.png",
        )

        parsed = notegpt.smart_parse_args(cmd[2:])
        prompt_text, aspect, model_info, _, _, _, _, _, _, prefix, suffix, *_ = parsed
        self.assertEqual(prompt_text, "seekor kucing oranye")
        self.assertEqual(aspect, "16:9")
        self.assertEqual(prefix, "masterpiece, ")
        self.assertEqual(suffix, ", 8k resolution")
        self.assertEqual(model_info["sub_type"], 19)

    def test_multi_reference_images_and_file_prompt(self):
        with tempfile.TemporaryDirectory() as tmp:
            tiny_png = base64.b64encode(b"\x89PNG\r\n\x1a\nfake").decode("ascii")
            data_url_1 = f"data:image/png;base64,{tiny_png}"
            data_url_2 = f"data:image/jpeg;base64,{tiny_png}"

            refs = notegpt_bridge.decode_reference_images([data_url_1, data_url_2], tmp)
            self.assertEqual(len(refs), 2)
            self.assertTrue(os.path.exists(refs[0]))
            self.assertTrue(os.path.exists(refs[1]))

            prompt_file = os.path.join(tmp, "gabungkan_konsep.txt")
            with open(prompt_file, "w", encoding="utf-8") as f:
                f.write("Combine the battlemap scene with heroic fantasy lighting")

            cmd = notegpt_bridge.build_notegpt_command(
                python_exe=sys.executable,
                script_path=os.path.join(ROOT_DIR, "notegpt.py"),
                prompt_text="",
                prompt_file=prompt_file,
                aspect_ratio="1:1",
                model="nanopro",
                ref_paths=refs,
                output_path=os.path.join(tmp, "merged.png"),
            )

            parsed = notegpt.smart_parse_args(cmd[2:])
            prompt_text, aspect, model_info, raw_images, *_ = parsed
            self.assertEqual(aspect, "1:1")
            self.assertEqual(model_info["sub_type"], 11)
            self.assertEqual(len(raw_images), 1)
            self.assertIn(",", raw_images[0])
            self.assertEqual(prompt_text, "Combine the battlemap scene with heroic fantasy lighting")

    def test_progress_line_parser_and_idle_status(self):
        self.assertIn("[1/5]", notegpt_bridge.parse_progress_line("[1/5] Menginisialisasi Sesi NoteGPT AI..."))
        self.assertIn("[PYTHON Poll #3]", notegpt_bridge.parse_progress_line("[PYTHON Poll #3] Status: running"))
        self.assertIsNone(notegpt_bridge.parse_progress_line("   "))

        status = notegpt_bridge.get_status("missing-job")
        self.assertEqual(status["running"], False)

    def test_claude_cli_command_builder(self):
        cmd = notegpt_bridge.build_claude_cli_command(
            "claude",
            model="sonnet",
            system_prompt="Narrate concisely",
        )
        self.assertEqual(cmd[:6], ["claude", "-p", "--output-format", "text", "--tools", ""])
        self.assertIn("--no-session-persistence", cmd)
        self.assertIn("--model", cmd)
        self.assertIn("sonnet", cmd)
        self.assertIn("--system-prompt", cmd)

    def test_codex_cli_config_and_command_builder(self):
        cfg = notegpt_bridge.build_codex_config_toml("gpt-6.2-astra", "https://agentrouter.org", "sk-demo-123")
        self.assertIn('model = "gpt-6.2-astra"', cfg)
        self.assertIn('base_url = "https://agentrouter.org/v1"', cfg)
        self.assertIn('wire_api = "responses"', cfg)
        self.assertIn('http_headers = { "Authorization" = "Bearer sk-demo-123" }', cfg)

        cmd = notegpt_bridge.build_codex_cli_command(
            "codex.cmd",
            model="gpt-6.2-astra",
            output_path="out.txt",
            ref_paths=["scene.jpg"],
        )
        self.assertEqual(cmd[:2], ["codex.cmd", "exec"])
        self.assertIn("--skip-git-repo-check", cmd)
        self.assertIn("-m", cmd)
        self.assertIn("gpt-6.2-astra", cmd)
        self.assertIn("-i", cmd)
        self.assertIn("scene.jpg", cmd)
        self.assertEqual(cmd[-3:], ["-o", "out.txt", "-"])

    def test_agy_cli_command_builder(self):
        cmd = notegpt_bridge.build_agy_cli_command(
            "agy.exe",
            "Tell the story",
            model="gemini-pro",
        )
        self.assertEqual(cmd[0], "agy.exe")
        self.assertIn("--dangerously-skip-permissions", cmd)
        self.assertIn("--disable-slash-commands", cmd)
        self.assertEqual(cmd[-2:], ["-p", "Tell the story"])
        self.assertIn("--model", cmd)
        self.assertIn("gemini-pro", cmd)

    def test_native_host_framing_and_actions(self):
        buf = io.BytesIO()
        payload = {"action": "ping", "port": 38421}
        native_host.write_native_message(payload, stream=buf)
        buf.seek(0)
        decoded = native_host.read_native_message(stream=buf)
        self.assertEqual(decoded, payload)

        ping_res = native_host.handle_request({"action": "ping"})
        self.assertTrue(ping_res["ok"])
        self.assertEqual(ping_res["host"], "com.foundry_lore.bridge")

        bad_res = native_host.handle_request({"action": "unknown_op"})
        self.assertFalse(bad_res["ok"])
        self.assertIn("Unknown native action", bad_res["error"])

    def test_install_native_host_writes_manifest_and_bat(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake_winreg = mock.MagicMock()
            fake_key = mock.MagicMock()
            fake_winreg.CreateKey.return_value.__enter__.return_value = fake_key
            fake_winreg.HKEY_CURRENT_USER = object()
            fake_winreg.REG_SZ = 1
            with mock.patch.dict(os.environ, {"LOCALAPPDATA": tmp}), mock.patch.dict(
                sys.modules, {"winreg": fake_winreg}
            ):
                res = install_native_host.install_native_host(["abcdefghijklmnopabcdefghijklmnop"])
                self.assertTrue(os.path.exists(res["batPath"]))
                self.assertTrue(os.path.exists(res["manifestPath"]))
                with open(res["manifestPath"], "r", encoding="utf-8") as f:
                    manifest = json.load(f)
                self.assertEqual(manifest["name"], "com.foundry_lore.bridge")
                self.assertEqual(
                    manifest["allowed_origins"],
                    ["chrome-extension://abcdefghijklmnopabcdefghijklmnop/"],
                )
                self.assertEqual(len(res["registered"]), 3)

    def test_bridge_health_and_shutdown_endpoints(self):
        server = notegpt_bridge.ThreadingHTTPServer(("127.0.0.1", 0), notegpt_bridge.BridgeHandler)
        port = server.server_address[1]
        prev_ref = notegpt_bridge._SERVER_REF
        notegpt_bridge._SERVER_REF = server
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=2) as resp:
                health = json.loads(resp.read().decode("utf-8"))
            self.assertTrue(health["ok"])
            self.assertIn("pid", health)

            req = urllib.request.Request(
                f"http://127.0.0.1:{port}/shutdown",
                data=b"{}",
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=2) as resp:
                shut = json.loads(resp.read().decode("utf-8"))
            self.assertTrue(shut["ok"])
            self.assertTrue(shut["shuttingDown"])
            t.join(timeout=2)
            self.assertFalse(t.is_alive())
        finally:
            notegpt_bridge._SERVER_REF = prev_ref
            server.server_close()


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""Registers the Foundry Lore Native Messaging host for Chrome, Edge, and Brave on Windows."""

import argparse
import json
import os
import sys

sys.dont_write_bytecode = True

HOST_NAME = "com.foundry_lore.bridge"
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
NATIVE_HOST_PY = os.path.join(BASE_DIR, "native_host.py")


def detect_unpacked_extension_ids() -> list[str]:
    """Scans local Chrome/Edge/Brave profile Preferences to auto-find Foundry Lore's unpacked ID."""
    local_app = os.environ.get("LOCALAPPDATA", "")
    if not local_app:
        return []

    target_norm = os.path.normcase(os.path.realpath(BASE_DIR))
    user_data_roots = [
        os.path.join(local_app, "Google", "Chrome", "User Data"),
        os.path.join(local_app, "Microsoft", "Edge", "User Data"),
        os.path.join(local_app, "BraveSoftware", "Brave-Browser", "User Data"),
    ]

    found_ids = []
    for root in user_data_roots:
        if not os.path.isdir(root):
            continue
        for entry in os.listdir(root):
            prof_dir = os.path.join(root, entry)
            if not os.path.isdir(prof_dir):
                continue
            for pref_name in ("Secure Preferences", "Preferences"):
                pref_path = os.path.join(prof_dir, pref_name)
                if not os.path.exists(pref_path):
                    continue
                try:
                    with open(pref_path, "r", encoding="utf-8", errors="replace") as f:
                        data = json.load(f)
                    settings = data.get("extensions", {}).get("settings", {})
                    for ext_id, info in settings.items():
                        ext_path = info.get("path")
                        if not ext_path:
                            continue
                        if os.path.normcase(os.path.realpath(ext_path)) == target_norm:
                            if ext_id not in found_ids:
                                found_ids.append(ext_id)
                except Exception:
                    continue
    return found_ids


def install_native_host(extension_ids: list[str]) -> dict:
    clean_ids = [eid.strip() for eid in extension_ids if eid and eid.strip()]
    if not clean_ids:
        raise ValueError("At least one extension ID is required.")

    install_dir = os.path.join(os.environ.get("LOCALAPPDATA", BASE_DIR), "FoundryLore")
    os.makedirs(install_dir, exist_ok=True)

    bat_path = os.path.join(install_dir, "native_host.bat")
    with open(bat_path, "w", encoding="utf-8") as f:
        f.write(
            "@echo off\r\n"
            "set PYTHONDONTWRITEBYTECODE=1\r\n"
            f'"{sys.executable}" -B "{NATIVE_HOST_PY}" %*\r\n'
        )

    manifest_path = os.path.join(install_dir, f"{HOST_NAME}.json")
    manifest = {
        "name": HOST_NAME,
        "description": "Foundry Lore on-demand local bridge launcher",
        "path": bat_path,
        "type": "stdio",
        "allowed_origins": [f"chrome-extension://{eid}/" for eid in clean_ids],
    }
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)

    registered = []
    if sys.platform == "win32":
        import winreg
        reg_paths = [
            rf"Software\Google\Chrome\NativeMessagingHosts\{HOST_NAME}",
            rf"Software\Microsoft\Edge\NativeMessagingHosts\{HOST_NAME}",
            rf"Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\{HOST_NAME}",
        ]
        for reg_path in reg_paths:
            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, reg_path) as key:
                winreg.SetValueEx(key, "", 0, winreg.REG_SZ, manifest_path)
            registered.append(rf"HKCU\{reg_path}")

    return {
        "manifestPath": manifest_path,
        "batPath": bat_path,
        "extensionIds": clean_ids,
        "registered": registered,
    }


def main():
    parser = argparse.ArgumentParser(description="Install Foundry Lore Native Messaging Host")
    parser.add_argument("--id", action="append", default=[], help="Extension ID (repeatable)")
    args = parser.parse_args()

    ids = list(args.id)
    if not ids:
        detected = detect_unpacked_extension_ids()
        if detected:
            print(f"[OK] Auto-detected Foundry Lore Extension ID(s): {', '.join(detected)}")
            ids = detected
        else:
            entered = input("Paste your Foundry Lore Extension ID (from Settings -> Bridge): ").strip()
            if entered:
                ids = [entered]

    if not ids:
        print("[ERROR] No Extension ID provided. Aborting.")
        sys.exit(1)

    res = install_native_host(ids)
    print(f"[OK] Installed native host manifest -> {res['manifestPath']}")
    print(f"[OK] Launcher script              -> {res['batPath']}")
    for reg in res["registered"]:
        print(f"[OK] Registered                   -> {reg}")


if __name__ == "__main__":
    main()

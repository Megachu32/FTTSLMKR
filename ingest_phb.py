#!/usr/bin/env python3
"""Downloads and cleans the D&D 5e PHB basis text from AnyFlip into data/phb/."""

import gzip
import json
import os
import re
import sys
import time
import urllib.request

try:
    import requests
except ImportError:
    requests = None

sys.dont_write_bytecode = True

DEFAULT_PHB_URL = "https://online.anyflip.com/yyxst/zutv/mobile/javascript/search_config.js"
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PHB_DIR = os.path.join(BASE_DIR, "data", "phb")
HOMEBREW_DIR = os.path.join(BASE_DIR, "data", "homebrew")


def clean_anyflip_page_text(raw_text: str) -> str:
    if not raw_text:
        return ""
    lines = []
    for line in raw_text.splitlines():
        # Collapse wide two-column OCR padding while preserving line breaks
        collapsed = re.sub(r"[ \t]{2,}", " | ", line.strip())
        if collapsed:
            lines.append(collapsed)
    return "\n".join(lines).strip()


def parse_anyflip_search_config(js_text: str) -> list:
    anchor = js_text.find("textForPages")
    start = js_text.find("[", anchor if anchor != -1 else 0)
    if start == -1:
        raise ValueError("Could not locate textForPages JSON array in AnyFlip search_config.js")
    pages, _ = json.JSONDecoder().raw_decode(js_text, start)
    if not isinstance(pages, list):
        raise ValueError("Expected list of pages in AnyFlip search_config.js")
    return pages


def ingest_phb(url: str = DEFAULT_PHB_URL, output_dir: str = PHB_DIR) -> dict:
    os.makedirs(output_dir, exist_ok=True)
    os.makedirs(HOMEBREW_DIR, exist_ok=True)

    headers = {"User-Agent": "Mozilla/5.0 (compatible; FoundryLoreRAG/1.0)"}
    if requests is not None:
        resp = requests.get(url, headers=headers, timeout=45)
        resp.raise_for_status()
        raw_js = resp.text
    else:
        req = urllib.request.Request(url, headers={**headers, "Accept-Encoding": "gzip"})
        with urllib.request.urlopen(req, timeout=45) as resp:
            raw_bytes = resp.read()
            if resp.headers.get("Content-Encoding", "").lower() == "gzip":
                raw_bytes = gzip.decompress(raw_bytes)
            raw_js = raw_bytes.decode("utf-8", errors="replace")

    pages = parse_anyflip_search_config(raw_js)
    cleaned_blocks = []
    non_empty_pages = 0

    for idx, page_text in enumerate(pages):
        cleaned = clean_anyflip_page_text(page_text)
        if not cleaned:
            continue
        non_empty_pages += 1
        cleaned_blocks.append(f"=== PHB PAGE {idx + 1} ===\n{cleaned}")

    out_txt = os.path.join(output_dir, "dnd5e_phb.txt")
    with open(out_txt, "w", encoding="utf-8") as f:
        f.write("\n\n".join(cleaned_blocks))

    meta = {
        "source_url": url,
        "total_pages": len(pages),
        "non_empty_pages": non_empty_pages,
        "output_file": out_txt,
        "ingested_at": int(time.time()),
    }
    meta_path = os.path.join(output_dir, "source_meta.json")
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)

    return meta


def ensure_homebrew_seed(homebrew_dir: str = HOMEBREW_DIR) -> str:
    os.makedirs(homebrew_dir, exist_ok=True)
    seed_path = os.path.join(homebrew_dir, "custom_homebrew.txt")
    if not os.path.exists(seed_path):
        with open(seed_path, "w", encoding="utf-8") as f:
            f.write(
                "# Homebrew Source of Truth\n"
                "# Add custom items, spells, or house rules here.\n"
                "# Captured Foundry VTT homebrew items are synced automatically to foundry_homebrew.txt.\n"
            )
    return seed_path


if __name__ == "__main__":
    ensure_homebrew_seed()
    info = ingest_phb()
    print(
        f"[OK] Ingested D&D 5e PHB: {info['non_empty_pages']}/{info['total_pages']} pages -> {info['output_file']}"
    )

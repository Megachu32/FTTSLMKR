# Foundry Lore

A Manifest V3 browser extension and local Python bridge for **Foundry VTT** that records tabletop sessions—combat interactions, chat history, dwell-verified fog-of-war scene snapshots, and homebrew item awareness—and turns them into illustrated campaign chronicles and reader-friendly PDFs.

## Features

- **Foundry VTT Session Recorder** (`src/content-main.js`, `src/content-isolated.js`, `src/background.js`):
  - Automatically detects Foundry VTT game state, active scene, players, combat events, and chat rolls.
  - Tracks **dwell-verified fog-of-war exploration** (`src/fog-tracker.js`) using token vision/LOS bounds so snapshots reflect areas the party actually lingered in.
  - Captures homebrew items from actors and the world directory and syncs them as a source of truth.
- **Grounded Narrative & Illustration Generation** (`src/llm-client.js`, `notegpt_bridge.py`, `rag.py`, `notegpt.py`):
  - Supports OpenAI, Google Gemini, Custom OpenAI-compatible endpoints, local RAG (`rag.py` with D&D 5e PHB + Homebrew truth tables), or local CLI bridges (Claude Code CLI, OpenAI Codex CLI, Agy CLI).
  - Supports image generation via OpenAI/Gemini or the local NoteGPT runner (`notegpt.py`).
- **Storybook Viewer & PDF Export** (`src/storybook.html`, `src/storybook.js`, `pdf_exporter.py`):
  - Renders an illustrated chronicle view and exports clean, reader-friendly A4 PDFs via PyMuPDF.
- **On-Demand Native Messaging Host** (`native_host.py`, `install_native_host.py`):
  - Optional Windows native host registration so the extension can start/stop the local Python bridge automatically.

## Project Structure

- `manifest.json` — Chrome/Edge Manifest V3 extension configuration
- `src/` — Extension service worker, content scripts, popup UI, LLM client, fog tracker, and storybook viewer
- `icons/` — Extension icons
- `notegpt_bridge.py` — Local HTTP bridge (`127.0.0.1:38421` by default) for NoteGPT, RAG, PDF export, and local CLI providers
- `rag.py` & `ingest_phb.py` — Dual-source D&D 5e PHB + Homebrew RAG indexing (local FAISS fallback or optional Cohere API)
- `pdf_exporter.py` — Illustrated PDF storybook generator
- `native_host.py` & `install_native_host.py` — Chrome/Edge/Brave Native Messaging host setup (Windows)
- `data/` — PHB text basis (`data/phb/`) and homebrew truth files (`data/homebrew/`)
- `tests/` — Node.js and Python `unittest` suites

## Setup

### 1. Load the Browser Extension

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this repository folder.

### 2. Install Python Dependencies (for Local Bridge / RAG / PDF Export)

Requires Python 3.10+ and (for JS tests) Node.js 20+.

```bash
pip install -r requirements.txt
```

### 3. Configure API Keys (Optional)

- **In the Extension UI**: Open the extension popup -> **Settings** tab to enter your provider, model, and API key (stored locally in `chrome.storage.local`).
- **Via `.env` (for `rag.py`)**: Copy `.env.example` to `.env` and fill in `COHERE_API_KEY` if you want Cohere embeddings/reranking. If omitted, `rag.py` uses its free local FAISS + hashed embedding mode automatically.

> **Security Note:** `.env`, `.env.*`, and `.env.txt` are git-ignored. Never commit real API keys.

### 4. Start the Local Bridge (Optional)

Run manually:

```bash
python -B notegpt_bridge.py
```

Or on Windows, double-click `start_notegpt_bridge.bat`, or run `install_native_host.bat` once to let the extension launch the bridge on demand.

## Running Tests

JavaScript tests:

```bash
node --test tests/shared.test.js tests/fog-and-llm.test.js
```

Python tests:

```bash
python -B -m unittest discover -s tests
```

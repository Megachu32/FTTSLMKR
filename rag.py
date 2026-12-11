import argparse
import hashlib
import json
import os
import re
import sys
import urllib.error
import urllib.request
import numpy as np

sys.dont_write_bytecode = True

# Coba import FAISS (Facebook AI Similarity Search)
try:
    import faiss
    HAS_FAISS = True
except ImportError:
    HAS_FAISS = False

# Konfigurasi Encoding Console Windows ke UTF-8
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stdin, "reconfigure"):
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

# Konfigurasi Cohere API
EMBED_URL = "https://api.cohere.com/v2/embed"
RERANK_URL = "https://api.cohere.com/v2/rerank"
CHAT_URL = "https://api.cohere.com/v2/chat"

# Model konfigurasi
EMBED_MODEL = os.environ.get("COHERE_EMBED_MODEL", "embed-multilingual-v3.0")
RERANK_MODEL = os.environ.get("COHERE_RERANK_MODEL", "rerank-v3.5")
CHAT_MODEL = os.environ.get("COHERE_CHAT_MODEL", "command-a-plus-05-2026")

# Parameter chunking: 512 karakter/data dengan overlapping 64
CHUNK_SIZE = 512
CHUNK_OVERLAP = 64
LOCAL_DIM = 512
CACHE_FILE = os.path.join(BASE_DIR, "rag_embeddings_cache.npz")

# System instruction: Grounded strictly in D&D 5e PHB Truth Table + Homebrew Source of Truth
RAG_SYSTEM_INSTRUCTION = (
    "You are the Foundry Lore chronicler & rules-grounded narrator for a D&D 5e campaign.\n"
    "ABSOLUTE RULES:\n"
    "1. Ground every mechanic, spell, condition, weapon, and custom item strictly in the provided "
    "D&D 5e PHB Truth Table and Homebrew Source of Truth.\n"
    "2. Whenever a Homebrew entry defines or modifies an item, spell, creature, or house rule, "
    "the Homebrew Source of Truth takes precedence over standard PHB text.\n"
    "3. When formulating session chat or story logs, stay faithful to the recorded session chat, "
    "combat interactions, and narrator perspective—never invent unrecorded outcomes.\n"
    "4. If a rule or item detail is not present in either truth source, state clearly and briefly "
    "that it was not found in the PHB or Homebrew truth sources."
)


def load_api_key(explicit_key: str = "") -> str:
    """Reads optional Cohere API Key from explicit argument, env vars, .env, or .env.txt."""
    if explicit_key and explicit_key.strip():
        return re.sub(r'["\'\{\}\s]', "", explicit_key)

    for env_var in ["COHERE_API_KEY", "CO_API_KEY", "APIKEY", "API_KEY"]:
        key = os.environ.get(env_var)
        if key:
            clean_key = re.sub(r'["\'\{\}\s]', "", key)
            if clean_key:
                return clean_key

    for filename in [os.path.join(BASE_DIR, ".env"), os.path.join(BASE_DIR, ".env.txt")]:
        if os.path.exists(filename):
            try:
                with open(filename, "r", encoding="utf-8") as f:
                    for line in f:
                        line = line.strip()
                        if not line or line.startswith("#"):
                            continue
                        if "=" in line:
                            _, val = line.split("=", 1)
                            clean_val = re.sub(r'["\'\{\}\s]', "", val)
                            if clean_val:
                                return clean_val
            except Exception:
                pass

    return ""


def get_data_sources() -> list:
    """Returns configured (source_type, dir_path) pairs for PHB and Homebrew truth tables."""
    sources = []
    phb_dir = os.path.join(BASE_DIR, "data", "phb")
    homebrew_dir = os.path.join(BASE_DIR, "data", "homebrew")

    if os.path.isdir(phb_dir):
        sources.append(("phb", phb_dir))
    if os.path.isdir(homebrew_dir):
        sources.append(("homebrew", homebrew_dir))

    # Legacy fallback directories if present
    for legacy in ["infostasis_", "infostatis_"]:
        lp = os.path.join(BASE_DIR, legacy)
        if os.path.isdir(lp):
            sources.append(("phb", lp))

    return sources


def sync_homebrew_items(items) -> str:
    """Writes Foundry VTT homebrew items into data/homebrew/foundry_homebrew.txt as a source of truth."""
    homebrew_dir = os.path.join(BASE_DIR, "data", "homebrew")
    os.makedirs(homebrew_dir, exist_ok=True)
    out_path = os.path.join(homebrew_dir, "foundry_homebrew.txt")

    if isinstance(items, dict):
        item_list = list(items.values())
    elif isinstance(items, list):
        item_list = items
    else:
        item_list = []

    blocks = []
    for item in item_list:
        if not isinstance(item, dict):
            continue
        name = item.get("name") or "Unnamed Homebrew Item"
        item_type = item.get("type") or "item"
        rarity = item.get("rarity") or "custom"
        owner = item.get("ownerName") or "World"
        mechanics = item.get("mechanics") or ""
        desc = item.get("description") or item.get("shortLine") or ""
        lines = [
            f"Homebrew Item: {name}",
            f"Type: {item_type} | Rarity: {rarity} | Carrier: {owner}",
        ]
        if mechanics:
            lines.append(f"Mechanics: {mechanics}")
        if desc:
            lines.append(f"Description: {desc}")
        blocks.append("\n".join(lines))

    with open(out_path, "w", encoding="utf-8") as f:
        if blocks:
            f.write("\n\n---\n\n".join(blocks))
        else:
            f.write("# No Foundry session homebrew items synced yet.\n")

    return out_path


def smart_split_text(
    text: str,
    doc_name: str,
    chunk_size: int = CHUNK_SIZE,
    chunk_overlap: int = CHUNK_OVERLAP,
    source_type: str = "phb",
) -> list:
    """Sentence- and word-boundary-aware chunking (512 chars, 64 overlap)."""
    text = " ".join(text.split()).strip()
    if not text:
        return []

    prefix = "Homebrew" if source_type == "homebrew" else "PHB"
    chunks = []
    start = 0

    while start < len(text):
        if len(text) - start <= chunk_size:
            chunk_slice = text[start:].strip()
            chunks.append({
                "source": f"{doc_name}.txt",
                "source_type": source_type,
                "doc_title": doc_name,
                "text": f"[{prefix}: {doc_name}] {chunk_slice}",
                "raw": chunk_slice,
                "start": start,
                "end": len(text),
            })
            break

        target_end = start + chunk_size
        best_break = -1
        for sep in ["; ", ". ", " - ", ", ", " "]:
            pos = text.rfind(sep, target_end - chunk_overlap, target_end)
            if pos != -1:
                best_break = pos + len(sep)
                break

        if best_break == -1 or best_break <= start:
            best_break = target_end

        chunk_slice = text[start:best_break].strip()
        chunks.append({
            "source": f"{doc_name}.txt",
            "source_type": source_type,
            "doc_title": doc_name,
            "text": f"[{prefix}: {doc_name}] {chunk_slice}",
            "raw": chunk_slice,
            "start": start,
            "end": best_break,
        })

        overlap_target = max(start + 1, best_break - chunk_overlap)
        space_pos = text.find(" ", overlap_target, best_break)
        if space_pos != -1:
            start = space_pos + 1
        else:
            start = overlap_target

    return chunks


def load_and_split_documents(
    sources: list,
    chunk_size: int = CHUNK_SIZE,
    chunk_overlap: int = CHUNK_OVERLAP,
) -> list:
    """Loads .txt/.md documents from PHB and Homebrew directories into chunks."""
    unstructured_list = []

    for source_type, directory in sources:
        if not os.path.exists(directory):
            continue
        for fname in sorted(os.listdir(directory)):
            if not (fname.endswith(".txt") or fname.endswith(".md")):
                continue
            file_path = os.path.join(directory, fname)
            try:
                with open(file_path, "r", encoding="utf-8", errors="replace") as f:
                    content = f.read()
            except Exception as exc:
                print(f"[!] Failed reading {file_path}: {exc}")
                continue

            if not content.strip():
                continue

            doc_name = os.path.splitext(fname)[0]
            doc_chunks = smart_split_text(
                content,
                doc_name,
                chunk_size=chunk_size,
                chunk_overlap=chunk_overlap,
                source_type=source_type,
            )
            unstructured_list.extend(doc_chunks)

    return unstructured_list


def compute_corpus_fingerprint(sources: list) -> str:
    h = hashlib.sha256()
    for source_type, directory in sources:
        if not os.path.isdir(directory):
            continue
        for fname in sorted(os.listdir(directory)):
            if not (fname.endswith(".txt") or fname.endswith(".md")):
                continue
            fp = os.path.join(directory, fname)
            st = os.stat(fp)
            h.update(f"{source_type}:{fname}:{st.st_size}:{int(st.st_mtime)}".encode("utf-8"))
    return h.hexdigest()


def api_call_json(url: str, api_key: str, payload: dict) -> dict:
    headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "Authorization": f"Bearer {api_key}",
    }
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=45) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Cohere API HTTP {exc.code}: {err_body}")
    except Exception as exc:
        raise RuntimeError(f"Network error: {exc}")


def get_cohere_embeddings(api_key: str, texts: list, input_type: str = "search_document", batch_size: int = 90) -> np.ndarray:
    all_embeddings = []
    total = len(texts)

    for i in range(0, total, batch_size):
        batch = texts[i : i + batch_size]
        payload = {
            "model": EMBED_MODEL,
            "texts": batch,
            "input_type": input_type,
            "embedding_types": ["float"],
        }
        res = api_call_json(EMBED_URL, api_key, payload)
        batch_embs = res.get("embeddings", {}).get("float", [])
        all_embeddings.extend(batch_embs)

    return np.array(all_embeddings, dtype=np.float32)


def compute_local_embeddings(texts: list, dim: int = LOCAL_DIM) -> np.ndarray:
    """
    Deterministic offline hashed-feature embeddings (word unigrams + bigrams + char 4-grams)
    so FAISS similarity search runs cleanly even without a Cohere API key.
    """
    mat = np.zeros((len(texts), dim), dtype=np.float32)
    for row_idx, text in enumerate(texts):
        tokens = re.findall(r"[a-z0-9]+", (text or "").lower())
        if not tokens:
            continue
        features = list(tokens)
        for i in range(len(tokens) - 1):
            features.append(f"{tokens[i]}_{tokens[i + 1]}")
        for tok in tokens:
            if len(tok) >= 4:
                for j in range(len(tok) - 3):
                    features.append(tok[j : j + 4])

        vec = mat[row_idx]
        for feat in features:
            digest = hashlib.blake2b(feat.encode("utf-8"), digest_size=8).digest()
            val = int.from_bytes(digest, "little")
            bucket = val % dim
            sign = 1.0 if ((val >> 16) & 1) == 0 else -1.0
            vec[bucket] += sign

        norm = float(np.linalg.norm(vec))
        if norm > 0.0:
            vec /= norm

    return mat


def prepare_or_load_knowledge_base(api_key: str = "", force_rebuild: bool = False) -> tuple:
    """
    Loads or builds the PHB + Homebrew vector index.
    Uses Cohere embeddings if api_key is provided, otherwise local FAISS embeddings.
    Returns (chunks, embeddings, mode_str).
    """
    sources = get_data_sources()
    if not sources:
        import ingest_phb
        ingest_phb.ensure_homebrew_seed()
        ingest_phb.ingest_phb()
        sources = get_data_sources()

    mode = "cohere" if api_key else "local-faiss"
    fingerprint = compute_corpus_fingerprint(sources)

    if os.path.exists(CACHE_FILE) and not force_rebuild:
        try:
            data = np.load(CACHE_FILE, allow_pickle=True)
            cached_mode = str(data["mode"].item()) if "mode" in data else ""
            cached_fp = str(data["fingerprint"].item()) if "fingerprint" in data else ""
            if cached_mode == mode and cached_fp == fingerprint:
                embeddings = data["embeddings"]
                chunks = [dict(c) for c in data["chunks"]]
                return chunks, embeddings, mode
        except Exception:
            pass

    chunks = load_and_split_documents(sources, CHUNK_SIZE, CHUNK_OVERLAP)
    if not chunks:
        raise RuntimeError("No documents found in data/phb or data/homebrew.")

    texts_to_embed = [item["text"] for item in chunks]
    if mode == "cohere":
        embeddings = get_cohere_embeddings(api_key, texts_to_embed, input_type="search_document")
    else:
        embeddings = compute_local_embeddings(texts_to_embed)

    np.savez_compressed(
        CACHE_FILE,
        embeddings=embeddings,
        chunks=np.array(chunks, dtype=object),
        mode=np.array(mode),
        fingerprint=np.array(fingerprint),
    )
    return chunks, embeddings, mode


def extract_query_keywords(query: str) -> set:
    q_words = set(re.findall(r"\w+", (query or "").lower()))
    stop_words = {
        "the", "and", "for", "with", "that", "this", "from", "what", "when", "where",
        "how", "who", "are", "was", "were", "have", "has", "had", "can", "could",
        "into", "about", "does", "did", "not", "but", "you", "your", "their", "they",
        "yang", "di", "dan", "ke", "dari", "ini", "itu", "untuk", "pada", "adalah",
        "apa", "siapa", "berapa", "bagaimana", "dimana", "apakah", "ada", "bisa", "tolong",
    }
    keywords = q_words - stop_words
    return keywords if keywords else q_words


def compute_lexical_score(query: str, text: str) -> float:
    keywords = extract_query_keywords(query)
    if not keywords:
        return 0.0
    text_words = set(re.findall(r"\w+", (text or "").lower()))
    matches = sum(1 for kw in keywords if kw in text_words)
    return matches / len(keywords)


def search_nearest_chunks(
    query_vec: np.ndarray,
    doc_embeddings: np.ndarray,
    chunks: list,
    query: str = "",
    top_k: int = 10,
    mode: str = "cohere",
) -> list:
    """FAISS IndexFlatIP + Lexical + Homebrew Source-of-Truth priority scoring."""
    if not HAS_FAISS:
        raise RuntimeError("FAISS library missing. Install with: pip install faiss-cpu")

    d = doc_embeddings.shape[1]
    norm_docs = doc_embeddings.copy().astype(np.float32)
    faiss.normalize_L2(norm_docs)

    index = faiss.IndexFlatIP(d)
    index.add(norm_docs)

    q_vec = query_vec.reshape(1, -1).copy().astype(np.float32)
    faiss.normalize_L2(q_vec)

    candidate_k = min(len(chunks), max(top_k * 4, 40))
    distances, indices = index.search(q_vec, candidate_k)

    # Also evaluate exact lexical hits across all homebrew chunks so custom items never get buried by 2000+ PHB pages
    candidate_idx_set = {int(idx) for idx in indices[0] if idx >= 0}
    for i, ch in enumerate(chunks):
        if ch.get("source_type") == "homebrew":
            candidate_idx_set.add(i)

    sim_map = {int(idx): float(sim) for idx, sim in zip(indices[0], distances[0]) if idx >= 0}

    scored_candidates = []
    sem_weight = 0.80 if mode == "cohere" else 0.55
    lex_weight = 1.0 - sem_weight

    for idx in candidate_idx_set:
        chunk_obj = chunks[idx]
        sim_val = sim_map.get(idx)
        if sim_val is None:
            sim_val = float(np.dot(norm_docs[idx], q_vec[0]))
        lex_score = compute_lexical_score(query, chunk_obj["text"])

        # Boost Homebrew source of truth when keywords match
        hb_boost = 0.15 if (chunk_obj.get("source_type") == "homebrew" and lex_score > 0) else 0.0
        hybrid_score = (sem_weight * sim_val) + (lex_weight * lex_score) + hb_boost

        scored_candidates.append({
            "index": idx,
            "similarity": sim_val,
            "distance": 1.0 - sim_val,
            "lexical": lex_score,
            "hybrid_score": hybrid_score,
            "chunk": chunk_obj,
        })

    scored_candidates.sort(key=lambda x: x["hybrid_score"], reverse=True)
    top_results = scored_candidates[:top_k]

    results = []
    for rank, item in enumerate(top_results, 1):
        results.append({
            "rank": rank,
            "index": item["index"],
            "distance": item["distance"],
            "similarity": item["similarity"],
            "lexical": item["lexical"],
            "hybrid_score": item["hybrid_score"],
            "metric_name": f"FAISS ({mode})",
            "score_display": f"FAISS: {item['similarity']:.4f} | Lex: {item['lexical']*100:.0f}%",
            "chunk": item["chunk"],
        })
    return results


def rerank_with_cohere(api_key: str, query: str, search_results: list, top_n: int = 5) -> list:
    documents = [res["chunk"]["text"] for res in search_results]
    payload = {
        "model": RERANK_MODEL,
        "query": query,
        "documents": documents,
        "top_n": min(top_n, len(documents)),
    }

    try:
        res = api_call_json(RERANK_URL, api_key, payload)
        rerank_results = []
        for r in res.get("results", []):
            orig_idx = r["index"]
            rerank_results.append({
                "original_rank": orig_idx + 1,
                "rerank_score": float(r["relevance_score"]),
                "chunk": search_results[orig_idx]["chunk"],
            })
        return rerank_results
    except Exception:
        return [
            {
                "original_rank": i + 1,
                "rerank_score": 1.0 / (i + 1),
                "chunk": res["chunk"],
            }
            for i, res in enumerate(search_results[:top_n])
        ]


def retrieve_truth_chunks(
    query: str,
    api_key: str = "",
    top_k: int = 8,
    force_rebuild: bool = False,
) -> dict:
    """Retrieves top PHB and Homebrew chunks for a query."""
    chunks, embeddings, mode = prepare_or_load_knowledge_base(api_key=api_key, force_rebuild=force_rebuild)

    if mode == "cohere":
        query_vec = get_cohere_embeddings(api_key, [query], input_type="search_query")[0]
    else:
        query_vec = compute_local_embeddings([query])[0]

    candidates = search_nearest_chunks(
        query_vec,
        embeddings,
        chunks,
        query=query,
        top_k=max(top_k, 10),
        mode=mode,
    )

    if mode == "cohere":
        reranked = rerank_with_cohere(api_key, query, candidates, top_n=top_k)
        selected = [r["chunk"] for r in reranked]
    else:
        selected = [r["chunk"] for r in candidates[:top_k]]

    phb_chunks = [c for c in selected if c.get("source_type") != "homebrew"]
    homebrew_chunks = [c for c in selected if c.get("source_type") == "homebrew"]

    return {
        "mode": mode,
        "totalIndexedChunks": len(chunks),
        "phbChunks": phb_chunks,
        "homebrewChunks": homebrew_chunks,
        "selectedChunks": selected,
    }


def format_truth_context(retrieval: dict) -> str:
    parts = []
    if retrieval.get("homebrewChunks"):
        hb_lines = [c["text"] for c in retrieval["homebrewChunks"]]
        parts.append("### Homebrew Source of Truth (Overrides PHB)\n" + "\n\n".join(hb_lines))
    if retrieval.get("phbChunks"):
        phb_lines = [c["text"] for c in retrieval["phbChunks"]]
        parts.append("### D&D 5e PHB Truth Table\n" + "\n\n".join(phb_lines))
    return "\n\n".join(parts).strip()


def generate_cohere_rag_answer(api_key: str, query: str, truth_context: str, session_context: str = "") -> str:
    session_block = f"\n\nSession Events & Chat:\n{session_context}" if session_context else ""
    user_prompt = (
        f"Truth Sources (ONLY use these rules & custom items):\n{truth_context}"
        f"{session_block}\n\n"
        f"Request / Question: {query}\n\n"
        f"Respond clearly, humanly, and concisely grounded strictly in the truth sources above."
    )

    payload = {
        "model": CHAT_MODEL,
        "temperature": 0.2,
        "thinking": {"type": "disabled"},
        "messages": [
            {"role": "system", "content": RAG_SYSTEM_INSTRUCTION},
            {"role": "user", "content": user_prompt},
        ],
    }

    res = api_call_json(CHAT_URL, api_key, payload)
    content_blocks = res.get("message", {}).get("content", [])
    reply_texts = [b.get("text", "") for b in content_blocks if b.get("type") == "text"]
    reply = "\n".join(reply_texts).strip()
    return reply.replace("<EOS_TOKEN>", "").strip()


def formulate_local_grounded_reply(query: str, retrieval: dict, session_context: str = "") -> str:
    """Formulates a readable, grounded response locally when no external LLM key is active."""
    lines = ["# Grounded D&D 5e + Homebrew Formulation", ""]
    if session_context:
        lines.append("## Session Highlights")
        for line in session_context.splitlines()[:12]:
            if line.strip():
                lines.append(line.strip())
        lines.append("")

    if retrieval.get("homebrewChunks"):
        lines.append("## Matched Homebrew Truth")
        for c in retrieval["homebrewChunks"][:3]:
            lines.append(f"- {c['raw']}")
        lines.append("")

    if retrieval.get("phbChunks"):
        lines.append("## Matched D&D 5e PHB Truth")
        for c in retrieval["phbChunks"][:3]:
            snippet = c["raw"][:320] + ("..." if len(c["raw"]) > 320 else "")
            lines.append(f"- {snippet}")
        lines.append("")

    if not retrieval.get("homebrewChunks") and not retrieval.get("phbChunks"):
        lines.append("No matching PHB or Homebrew truth entries were found for this query.")

    return "\n".join(lines).strip()


def formulate_chat(
    query: str,
    session_context: str = "",
    homebrew_items=None,
    api_key: str = "",
    top_k: int = 6,
    force_rebuild: bool = False,
) -> dict:
    """
    Main entrypoint for Foundry Lore + CLI:
    1. Syncs any provided Homebrew items into data/homebrew/foundry_homebrew.txt.
    2. Retrieves matching D&D 5e PHB + Homebrew truth chunks via FAISS.
    3. Formulates chat using Cohere (if api_key present) or local grounded formulation.
    """
    if homebrew_items:
        sync_homebrew_items(homebrew_items)

    resolved_key = load_api_key(api_key)
    combined_query = f"{query}\n{session_context}".strip() if session_context else query
    retrieval = retrieve_truth_chunks(
        combined_query,
        api_key=resolved_key,
        top_k=top_k,
        force_rebuild=force_rebuild,
    )
    truth_context = format_truth_context(retrieval)

    if resolved_key:
        answer = generate_cohere_rag_answer(resolved_key, query, truth_context, session_context=session_context)
    else:
        answer = formulate_local_grounded_reply(query, retrieval, session_context=session_context)

    return {
        "ok": True,
        "mode": retrieval["mode"],
        "totalIndexedChunks": retrieval["totalIndexedChunks"],
        "phbCount": len(retrieval["phbChunks"]),
        "homebrewCount": len(retrieval["homebrewChunks"]),
        "phbChunks": retrieval["phbChunks"],
        "homebrewChunks": retrieval["homebrewChunks"],
        "truthContext": truth_context,
        "answer": answer,
    }


def get_rag_status(api_key: str = "") -> dict:
    sources = get_data_sources()
    phb_meta_path = os.path.join(BASE_DIR, "data", "phb", "source_meta.json")
    phb_meta = None
    if os.path.exists(phb_meta_path):
        try:
            with open(phb_meta_path, "r", encoding="utf-8") as f:
                phb_meta = json.load(f)
        except Exception:
            phb_meta = None

    homebrew_files = []
    hb_dir = os.path.join(BASE_DIR, "data", "homebrew")
    if os.path.isdir(hb_dir):
        homebrew_files = sorted(f for f in os.listdir(hb_dir) if f.endswith(".txt") or f.endswith(".md"))

    resolved_key = load_api_key(api_key)
    return {
        "ok": True,
        "hasFaiss": HAS_FAISS,
        "mode": "cohere" if resolved_key else "local-faiss",
        "phbReady": bool(phb_meta),
        "phbMeta": phb_meta,
        "homebrewFiles": homebrew_files,
        "sourceCount": len(sources),
    }


def main():
    parser = argparse.ArgumentParser(description="Foundry Lore D&D 5e PHB + Homebrew RAG (FAISS)")
    parser.add_argument("--query", "-q", type=str, help="Query or chat prompt to formulate")
    parser.add_argument("--rebuild", action="store_true", help="Force rebuild of embeddings cache")
    parser.add_argument("--ingest-phb", action="store_true", help="Download/refresh D&D 5e PHB from AnyFlip")
    parser.add_argument("--key", type=str, default="", help="Optional Cohere API key")
    args = parser.parse_args()

    if args.ingest_phb:
        import ingest_phb
        ingest_phb.ensure_homebrew_seed()
        meta = ingest_phb.ingest_phb()
        print(f"[OK] Ingested {meta['non_empty_pages']}/{meta['total_pages']} PHB pages.")

    if args.query:
        res = formulate_chat(args.query, api_key=args.key, force_rebuild=args.rebuild)
        print(f"[Mode: {res['mode']} | Indexed: {res['totalIndexedChunks']} chunks | PHB: {res['phbCount']} | Homebrew: {res['homebrewCount']}]")
        print("=" * 70)
        print(res["answer"])
        print("=" * 70)
        return

    status = get_rag_status(api_key=args.key)
    print(f"Foundry Lore RAG Ready | Mode: {status['mode']} | FAISS: {status['hasFaiss']} | PHB Ready: {status['phbReady']}")
    while True:
        try:
            user_input = input("\nAsk PHB/Homebrew RAG (or 'quit'): ").strip()
            if not user_input:
                continue
            if user_input.lower() in ("exit", "quit", "q"):
                break
            res = formulate_chat(user_input, api_key=args.key)
            print("\n" + res["answer"] + "\n")
        except (KeyboardInterrupt, EOFError):
            break


if __name__ == "__main__":
    main()

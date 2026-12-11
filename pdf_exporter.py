#!/usr/bin/env python3
"""Generates a reader-friendly illustrated storybook PDF from a Foundry Lore session."""

import base64
import html
import io
import re
import sys
import urllib.request
from datetime import datetime

sys.dont_write_bytecode = True

import pymupdf

DATA_URL_RE = re.compile(r"^data:([^;]+);base64,(.+)$", re.DOTALL)


def decode_image_bytes(source: str) -> bytes | None:
    if not source or not isinstance(source, str):
        return None
    raw = source.strip()
    m = DATA_URL_RE.match(raw)
    if m:
        try:
            return base64.b64decode(m.group(2))
        except Exception:
            return None
    if raw.startswith("http://") or raw.startswith("https://"):
        try:
            req = urllib.request.Request(raw, headers={"User-Agent": "FoundryLorePDF/1.0"})
            with urllib.request.urlopen(req, timeout=15) as resp:
                return resp.read()
        except Exception:
            return None
    return None


def safe_filename(title: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", (title or "foundry_chronicle").strip()).strip("_")
    return f"{slug[:60] or 'foundry_chronicle'}.pdf"


def extract_title_and_body(session: dict) -> tuple[str, str]:
    world = session.get("worldTitle") or "Foundry Chronicle"
    tale = (session.get("tale") or "").strip()
    if not tale:
        return f"Chronicle of {world}", ""

    lines = tale.splitlines()
    if lines and lines[0].lstrip().startswith("#"):
        title = lines[0].lstrip("#").strip() or f"Chronicle of {world}"
        body = "\n".join(lines[1:]).strip()
        return title, body

    return f"Chronicle of {world}", tale


def format_inline_markdown(text: str) -> str:
    escaped = html.escape(text)
    escaped = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", escaped)
    escaped = re.sub(r"\*(.+?)\*", r"<i>\1</i>", escaped)
    return escaped


def markdown_to_html(md_text: str) -> str:
    if not md_text:
        return "<p class='muted'>No story narrative has been generated for this session yet. See the key turning points and explored scenes below.</p>"

    blocks = []
    for para in re.split(r"\n\s*\n", md_text.strip()):
        part = para.strip()
        if not part:
            continue
        if part.startswith("### "):
            blocks.append(f"<h3>{format_inline_markdown(part[4:].strip())}</h3>")
        elif part.startswith("## "):
            blocks.append(f"<h2>{format_inline_markdown(part[3:].strip())}</h2>")
        elif part.startswith("# "):
            blocks.append(f"<h2>{format_inline_markdown(part[2:].strip())}</h2>")
        elif part.startswith("- ") or part.startswith("* "):
            items = []
            for line in part.splitlines():
                clean = re.sub(r"^[-*]\s+", "", line.strip())
                if clean:
                    items.append(f"<li>{format_inline_markdown(clean)}</li>")
            blocks.append(f"<ul>{''.join(items)}</ul>")
        else:
            joined = "<br/>".join(format_inline_markdown(l.strip()) for l in part.splitlines() if l.strip())
            blocks.append(f"<p>{joined}</p>")
    return "\n".join(blocks)


def collect_cast_names(session: dict) -> list[str]:
    names = []
    seen = set()

    def add_name(val):
        clean = (val or "").strip()
        if not clean or clean.lower() in ("unknown", "the party chronicler"):
            return
        if clean.lower() not in seen:
            seen.add(clean.lower())
            names.append(clean)

    narrator = session.get("narrator") or {}
    add_name(narrator.get("actorName") or narrator.get("name"))

    for inter in session.get("interactions") or []:
        add_name(inter.get("sourceName"))
        add_name(inter.get("targetName"))

    for chat in session.get("chatMessages") or []:
        add_name(chat.get("speaker"))

    return names[:12]


def clean_moment_for_reader(summary: str) -> str:
    # Strip raw dice brackets and internal markers so non-D&D readers can read effortlessly
    text = re.sub(r"\[[^\]]*\]", "", summary or "")
    text = re.sub(r"\s{2,}", " ", text).strip()
    return text


def build_storybook_html(session: dict, archive: pymupdf.Archive | None = None) -> tuple[str, str]:
    title, body_md = extract_title_and_body(session)
    world = session.get("worldTitle") or "A Fantasy Realm"
    narrator_name = (session.get("narrator") or {}).get("name") or "The Party Chronicler"
    started_at = session.get("startedAt")
    date_label = ""
    if isinstance(started_at, (int, float)) and started_at > 0:
        date_label = datetime.fromtimestamp(started_at / 1000.0).strftime("%B %d, %Y")

    cast = collect_cast_names(session)
    homebrew_items = list((session.get("homebrewItems") or {}).values())
    key_moments = session.get("keyMoments") or []
    scenes = list((session.get("scenes") or {}).values())

    cover_img_html = ""
    if archive is not None and session.get("generatedImage"):
        img_bytes = decode_image_bytes(session.get("generatedImage"))
        if img_bytes:
            archive.add(img_bytes, "cover_art.png")
            cover_img_html = "<div class='art-wrap'><img src='cover_art.png' width='480'/></div>"

    scene_cards = []
    for idx, sc in enumerate(scenes, start=1):
        img_tag = ""
        if archive is not None and sc.get("imageDataUrl"):
            sc_bytes = decode_image_bytes(sc.get("imageDataUrl"))
            if sc_bytes:
                fname = f"scene_{idx}.png"
                archive.add(sc_bytes, fname)
                img_tag = f"<img src='{fname}' width='440'/>"
        coverage = ((sc.get("stats") or {}).get("coveragePercent")) or 0
        sc_name = html.escape(sc.get("sceneName") or f"Scene {idx}")
        scene_cards.append(
            f"<div class='scene-box'>{img_tag}<p class='caption'><b>{sc_name}</b> — {coverage}% of this area was explored by the characters.</p></div>"
        )

    cast_html = ""
    if cast:
        cast_html = f"<p class='meta-line'><b>Characters in this chapter:</b> {html.escape(', '.join(cast))}</p>"

    relics_html = ""
    notable_items = [i for i in homebrew_items if (i.get("description") or "").strip()]
    if notable_items:
        lis = []
        for item in notable_items[:8]:
            iname = html.escape(item.get("name") or "Custom Relic")
            idesc = html.escape((item.get("description") or "").strip())
            owner = item.get("ownerName")
            owner_txt = f" (carried by {html.escape(owner)})" if owner and owner != "World Directory" else ""
            lis.append(f"<li><b>{iname}</b>{owner_txt}: {idesc}</li>")
        relics_html = f"<div class='box'><h3>Notable Items &amp; Lore</h3><ul>{''.join(lis)}</ul></div>"

    moments_html = ""
    if key_moments:
        m_items = []
        for m in key_moments[:10]:
            cleaned = clean_moment_for_reader(m.get("summary") or "")
            if cleaned:
                reasons = m.get("reasons") or []
                tag = f"<b>[{html.escape(reasons[0])}]</b> " if reasons else ""
                m_items.append(f"<li>{tag}{html.escape(cleaned)}</li>")
        if m_items:
            moments_html = f"<div class='box'><h3>Key Turning Points</h3><ul>{''.join(m_items)}</ul></div>"

    body_html = markdown_to_html(body_md)
    sub_parts = [f"Setting: {html.escape(world)}", f"Told by {html.escape(narrator_name)}"]
    if date_label:
        sub_parts.append(date_label)

    doc_html = f"""
    <html>
    <head>
      <style>
        body {{
          font-family: Georgia, 'Times New Roman', serif;
          color: #1e293b;
          font-size: 11pt;
          line-height: 1.55;
        }}
        .header {{
          border-bottom: 2px solid #cbd5e1;
          padding-bottom: 10px;
          margin-bottom: 14px;
        }}
        h1 {{
          font-size: 22pt;
          color: #0f172a;
          margin: 0 0 4px 0;
        }}
        .subtitle {{
          font-family: sans-serif;
          font-size: 9.5pt;
          color: #475569;
          margin: 0;
        }}
        .meta-line {{
          font-family: sans-serif;
          font-size: 9.5pt;
          color: #334155;
          margin: 8px 0 12px 0;
        }}
        .art-wrap {{
          text-align: center;
          margin: 12px 0 16px 0;
        }}
        h2 {{
          font-size: 14pt;
          color: #0f172a;
          margin-top: 16px;
          margin-bottom: 6px;
        }}
        h3 {{
          font-family: sans-serif;
          font-size: 10.5pt;
          color: #1e293b;
          text-transform: uppercase;
          letter-spacing: 0.5px;
          margin: 0 0 6px 0;
        }}
        p {{
          margin: 0 0 10px 0;
        }}
        .muted {{
          color: #64748b;
          font-style: italic;
        }}
        .box {{
          background-color: #f8fafc;
          border: 1px solid #cbd5e1;
          padding: 10px 12px;
          margin: 14px 0;
        }}
        ul {{
          margin: 4px 0 0 0;
          padding-left: 18px;
        }}
        li {{
          margin-bottom: 4px;
          font-size: 10pt;
        }}
        .scene-box {{
          margin: 12px 0;
          padding: 8px;
          border: 1px solid #cbd5e1;
          background-color: #f8fafc;
          text-align: center;
        }}
        .caption {{
          font-family: sans-serif;
          font-size: 9pt;
          color: #475569;
          margin: 6px 0 0 0;
        }}
      </style>
    </head>
    <body>
      <div class='header'>
        <h1>{html.escape(title)}</h1>
        <p class='subtitle'>{' • '.join(sub_parts)}</p>
      </div>
      {cast_html}
      {cover_img_html}
      <div class='tale-body'>
        {body_html}
      </div>
      {moments_html}
      {relics_html}
      {''.join(scene_cards)}
    </body>
    </html>
    """
    return title, doc_html


def export_session_pdf(session: dict) -> dict:
    archive = pymupdf.Archive()
    title, doc_html = build_storybook_html(session, archive=archive)

    story = pymupdf.Story(html=doc_html, archive=archive)
    buf = io.BytesIO()
    writer = pymupdf.DocumentWriter(buf)
    mediabox = pymupdf.paper_rect("a4")
    where = mediabox + (48, 48, -48, -54)

    more = True
    while more:
        dev = writer.begin_page(mediabox)
        more, _ = story.place(where)
        story.draw(dev, None)
        writer.end_page()
    writer.close()

    raw_pdf = buf.getvalue()
    # Stamp subtle page footer
    doc = pymupdf.open(stream=raw_pdf, filetype="pdf")
    total_pages = len(doc)
    for idx, page in enumerate(doc, start=1):
        footer = f"Foundry Lore Chronicle  •  Page {idx} of {total_pages}"
        page.insert_text(
            pymupdf.Point(48, mediabox.height - 26),
            footer,
            fontsize=8.5,
            color=(0.45, 0.5, 0.58),
        )
    final_buf = io.BytesIO()
    doc.save(final_buf)
    doc.close()

    pdf_bytes = final_buf.getvalue()
    b64 = base64.b64encode(pdf_bytes).decode("ascii")
    return {
        "ok": True,
        "filename": safe_filename(title),
        "bytes": len(pdf_bytes),
        "pages": total_pages,
        "pdfDataUrl": f"data:application/pdf;base64,{b64}",
    }

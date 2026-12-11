(() => {
  'use strict';

  const shared = globalThis.FoundryLoreShared;
  const params = new URLSearchParams(window.location.search);
  const historyId = params.get('historyId');
  const sessionId = params.get('sessionId');

  const els = {
    title: document.getElementById('book-title'),
    subtitle: document.getElementById('book-subtitle'),
    cast: document.getElementById('book-cast'),
    art: document.getElementById('book-art'),
    tale: document.getElementById('book-tale'),
    momentsBox: document.getElementById('book-moments'),
    momentsList: document.getElementById('book-moments-list'),
    relicsBox: document.getElementById('book-relics'),
    relicsList: document.getElementById('book-relics-list'),
    scenes: document.getElementById('book-scenes'),
    downloadPdfBtn: document.getElementById('download-pdf-btn'),
    printBtn: document.getElementById('print-btn')
  };

  let currentSession = null;

  function cleanMomentForReader(summary) {
    return (summary || '').replace(/\[[^\]]*\]/g, '').replace(/\s{2,}/g, ' ').trim();
  }

  function extractTitleAndBody(session) {
    const world = session.worldTitle || 'Foundry Chronicle';
    const tale = (session.tale || '').trim();
    if (!tale) {
      return { title: `Chronicle of ${world}`, body: '' };
    }
    const lines = tale.split(/\r?\n/);
    if (lines[0] && lines[0].trim().startsWith('#')) {
      return {
        title: lines[0].replace(/^#+\s*/, '').trim() || `Chronicle of ${world}`,
        body: lines.slice(1).join('\n').trim()
      };
    }
    return { title: `Chronicle of ${world}`, body: tale };
  }

  function appendFormattedText(parent, text) {
    const parts = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g);
    for (const part of parts) {
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        const strong = document.createElement('strong');
        strong.textContent = part.slice(2, -2);
        parent.appendChild(strong);
      } else if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
        const em = document.createElement('em');
        em.textContent = part.slice(1, -1);
        parent.appendChild(em);
      } else {
        parent.appendChild(document.createTextNode(part));
      }
    }
  }

  function renderTale(mdText) {
    els.tale.innerHTML = '';
    if (!mdText) {
      const p = document.createElement('p');
      p.textContent = 'No story narrative generated yet. See the turning points and explored scenes below.';
      els.tale.appendChild(p);
      return;
    }
    const blocks = mdText.split(/\n\s*\n/);
    for (const raw of blocks) {
      const block = raw.trim();
      if (!block) continue;
      if (block.startsWith('### ')) {
        const h3 = document.createElement('h3');
        appendFormattedText(h3, block.slice(4).trim());
        els.tale.appendChild(h3);
      } else if (block.startsWith('## ') || block.startsWith('# ')) {
        const h2 = document.createElement('h2');
        appendFormattedText(h2, block.replace(/^#+\s*/, '').trim());
        els.tale.appendChild(h2);
      } else {
        const p = document.createElement('p');
        const lines = block.split(/\r?\n/);
        lines.forEach((line, idx) => {
          if (idx > 0) p.appendChild(document.createElement('br'));
          appendFormattedText(p, line.trim());
        });
        els.tale.appendChild(p);
      }
    }
  }

  function collectCast(session) {
    const out = [];
    const seen = new Set();
    const add = (name) => {
      const clean = (name || '').trim();
      if (!clean || ['unknown', 'the party chronicler'].includes(clean.toLowerCase())) return;
      if (!seen.has(clean.toLowerCase())) {
        seen.add(clean.toLowerCase());
        out.push(clean);
      }
    };
    add(session.narrator?.actorName || session.narrator?.name);
    for (const i of session.interactions || []) {
      add(i.sourceName);
      add(i.targetName);
    }
    for (const c of session.chatMessages || []) {
      add(c.speaker);
    }
    return out.slice(0, 12);
  }

  async function init() {
    const data = await chrome.storage.local.get([shared.STORAGE_KEYS.HISTORIES]);
    const histories = Array.isArray(data[shared.STORAGE_KEYS.HISTORIES])
      ? data[shared.STORAGE_KEYS.HISTORIES]
      : [];

    const hist = histories.find((h) => h.id === historyId) || histories[0];
    const sess = hist?.sessions?.find((s) => s.id === sessionId) || hist?.sessions?.[0];
    if (!sess) {
      els.title.textContent = 'Session not found';
      return;
    }
    currentSession = sess;

    const { title, body } = extractTitleAndBody(sess);
    document.title = title;
    els.title.textContent = title;

    const dateStr = sess.startedAt ? new Date(sess.startedAt).toLocaleDateString(undefined, {
      year: 'numeric', month: 'long', day: 'numeric'
    }) : '';
    const subParts = [
      `Setting: ${sess.worldTitle || 'Fantasy Realm'}`,
      `Told by ${sess.narrator?.name || 'The Party Chronicler'}`
    ];
    if (dateStr) subParts.push(dateStr);
    els.subtitle.textContent = subParts.join(' • ');

    const cast = collectCast(sess);
    if (cast.length > 0) {
      els.cast.textContent = `Characters in this chapter: ${cast.join(', ')}`;
      els.cast.classList.remove('hidden');
    }

    if (sess.generatedImage) {
      const img = document.createElement('img');
      img.src = sess.generatedImage;
      img.alt = title;
      els.art.appendChild(img);
      els.art.classList.remove('hidden');
    }

    renderTale(body);

    const moments = Array.isArray(sess.keyMoments) && sess.keyMoments.length > 0
      ? sess.keyMoments
      : shared.scoreAndExtractKeyMoments(sess, 12).keyMoments;
    if (moments.length > 0) {
      els.momentsList.innerHTML = '';
      for (const m of moments.slice(0, 10)) {
        const cleaned = cleanMomentForReader(m.summary);
        if (!cleaned) continue;
        const li = document.createElement('li');
        if (m.reasons?.[0]) {
          const b = document.createElement('strong');
          b.textContent = `[${m.reasons[0]}] `;
          li.appendChild(b);
        }
        li.appendChild(document.createTextNode(cleaned));
        els.momentsList.appendChild(li);
      }
      if (els.momentsList.children.length > 0) {
        els.momentsBox.classList.remove('hidden');
      }
    }

    const relics = Object.values(sess.homebrewItems || {}).filter((i) => i.description?.trim());
    if (relics.length > 0) {
      els.relicsList.innerHTML = '';
      for (const item of relics.slice(0, 8)) {
        const li = document.createElement('li');
        const b = document.createElement('strong');
        b.textContent = item.name;
        li.appendChild(b);
        const owner = item.ownerName && item.ownerName !== 'World Directory' ? ` (carried by ${item.ownerName})` : '';
        li.appendChild(document.createTextNode(`${owner}: ${item.description}`));
        els.relicsList.appendChild(li);
      }
      els.relicsBox.classList.remove('hidden');
    }

    els.scenes.innerHTML = '';
    for (const sc of Object.values(sess.scenes || {})) {
      const card = document.createElement('div');
      card.className = 'scene-card';
      if (sc.imageDataUrl) {
        const img = document.createElement('img');
        img.src = sc.imageDataUrl;
        img.alt = sc.sceneName || 'Scene';
        card.appendChild(img);
      }
      const cap = document.createElement('div');
      cap.className = 'scene-caption';
      cap.textContent = `${sc.sceneName || 'Explored Scene'} — ${sc.stats?.coveragePercent ?? 0}% of this area was explored by the characters.`;
      card.appendChild(cap);
      els.scenes.appendChild(card);
    }
  }

  els.printBtn.addEventListener('click', () => window.print());

  els.downloadPdfBtn.addEventListener('click', async () => {
    if (!currentSession) return;
    els.downloadPdfBtn.disabled = true;
    els.downloadPdfBtn.textContent = 'Building PDF...';
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'EXPORT_SESSION_PDF',
        session: currentSession
      });
      if (!res?.ok || !res?.pdfDataUrl) {
        throw new Error(res?.error || 'PDF bridge offline — use Print / Save PDF instead.');
      }
      const a = document.createElement('a');
      a.href = res.pdfDataUrl;
      a.download = res.filename || 'foundry_chronicle.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      alert(`${err?.message || 'PDF export failed.'}\n\nTip: Click "Print / Save PDF" to save via browser print.`);
    } finally {
      els.downloadPdfBtn.disabled = false;
      els.downloadPdfBtn.textContent = 'Download PDF';
    }
  });

  init();
})();

(function (root) {
  'use strict';

  const MESSAGE_SOURCE = 'foundry-lore-main';
  const MAX_LOGS = 100;
  const STORAGE_KEYS = {
    TAB_STATES: 'tabStates',
    ACCESS_LOGS: 'accessLogs',
    HISTORIES: 'histories',
    ACTIVE_HISTORY_ID: 'activeHistoryId',
    ACTIVE_RECORDING: 'activeRecording',
    SELECTED_IMPORTANT_CHARS: 'selectedImportantChars',
    AI_SETTINGS: 'aiSettings'
  };

  const DEFAULT_AI_SETTINGS = {
    provider: 'openai',
    apiKey: '',
    customBaseUrl: 'https://api.openai.com/v1',
    textModel: 'gpt-4o-mini',
    imageProvider: 'notegpt',
    imageModel: 'dall-e-3',
    notegptUrl: 'http://127.0.0.1:38421',
    notegptModel: 'gpt2',
    notegptAspectRatio: '16:9',
    notegptPrefix: '',
    notegptSuffix: '',
    notegptPromptMode: 'file',
    notegptUseSceneRef: true,
    notegptEnhance: false,
    tone: 'humane-novel',
    useRagTruth: true,
    autoGenerateOnStop: true,
    generateImages: true,
    minFogDwellSeconds: 2.0
  };

  function safeParseUrl(rawUrl) {
    try {
      return new URL(rawUrl);
    } catch {
      return null;
    }
  }

  function formatHost(rawUrl) {
    const parsed = safeParseUrl(rawUrl);
    return parsed ? parsed.host || parsed.origin || rawUrl : (rawUrl || 'unknown');
  }

  function pathnameEndsWith(rawUrl, suffix) {
    const parsed = safeParseUrl(rawUrl);
    if (!parsed) return false;
    const clean = parsed.pathname.replace(/\/+$/, '');
    return clean === suffix || clean.endsWith(suffix);
  }

  function stripHtml(html) {
    if (!html || typeof html !== 'string') return '';
    return html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/[ \t]+/g, ' ')
      .replace(/\n\s*\n+/g, '\n')
      .trim();
  }

  function truncateText(text, maxLen = 280) {
    if (!text || text.length <= maxLen) return text || '';
    return `${text.slice(0, maxLen - 1).trimEnd()}…`;
  }

  function classifyFoundrySnapshot(snapshot) {
    const url = snapshot?.url || '';
    const parsedUrl = safeParseUrl(url);
    const origin = parsedUrl ? parsedUrl.origin : '';
    const dom = snapshot?.dom || {};
    const main = snapshot?.main || null;
    const bodyClasses = Array.isArray(dom.bodyClasses) ? dom.bodyClasses : [];

    const detectedVia = [];

    const hasMainRuntime = Boolean(
      main &&
      (
        (main.hasFoundryGlobal && (main.hasGameGlobal || main.hasHooksGlobal || main.hasFoundryConfig)) ||
        (main.hasGameGlobal && main.hasHooksGlobal)
      )
    );

    if (main?.hasFoundryGlobal) detectedVia.push('window.foundry');
    if (main?.hasGameGlobal) detectedVia.push('window.game');
    if (main?.hasHooksGlobal) detectedVia.push('window.Hooks');
    if (main?.hasFoundryConfig) detectedVia.push('window.CONFIG');

    const hasDomFoundry = Boolean(
      (dom.hasVttBody && (
        dom.hasFoundryScript ||
        dom.hasBoardCanvas ||
        dom.hasUiLayout ||
        dom.hasJoinForm ||
        dom.hasSetupForm
      )) ||
      (dom.hasBoardCanvas && dom.hasUiLayout && dom.hasChatLog)
    );

    if (dom.hasVttBody) detectedVia.push('body.vtt');
    if (dom.hasBoardCanvas) detectedVia.push('#board');
    if (dom.hasUiLayout) detectedVia.push('#ui-layout');
    if (dom.hasChatLog) detectedVia.push('#chat-log');
    if (dom.hasJoinForm) detectedVia.push('#join-form');
    if (dom.hasSetupForm) detectedVia.push('#setup');
    if (dom.hasFoundryScript) detectedVia.push('foundry-script');

    const isFoundry = hasMainRuntime || hasDomFoundry;

    if (!isFoundry) {
      return {
        isFoundry: false,
        phase: 'none',
        worldTitle: null,
        worldId: null,
        systemId: null,
        systemTitle: null,
        userName: null,
        isGM: null,
        foundryVersion: null,
        sceneId: null,
        sceneName: null,
        url,
        origin,
        host: formatHost(url),
        detectedVia: [],
        updatedAt: snapshot?.timestamp || Date.now()
      };
    }

    let phase = 'foundry-other';
    const isJoin = bodyClasses.includes('join') || dom.hasJoinForm || pathnameEndsWith(url, '/join');
    const isSetup = bodyClasses.includes('setup') || bodyClasses.includes('auth') || dom.hasSetupForm || pathnameEndsWith(url, '/setup') || pathnameEndsWith(url, '/auth');

    if (main?.hasGameGlobal) {
      if (main.gameReady) {
        phase = 'game-ready';
      } else if (isJoin) {
        phase = 'join';
      } else if (isSetup) {
        phase = 'setup';
      } else {
        phase = 'game-loading';
      }
    } else if (isJoin) {
      phase = 'join';
    } else if (isSetup) {
      phase = 'setup';
    } else if (bodyClasses.includes('game') || dom.hasBoardCanvas || pathnameEndsWith(url, '/game')) {
      phase = 'game-loading';
    }

    return {
      isFoundry: true,
      phase,
      worldTitle: main?.worldTitle || null,
      worldId: main?.worldId || null,
      systemId: main?.systemId || null,
      systemTitle: main?.systemTitle || null,
      userName: main?.userName || null,
      isGM: typeof main?.isGM === 'boolean' ? main.isGM : null,
      foundryVersion: main?.foundryVersion || null,
      sceneId: main?.sceneId || null,
      sceneName: main?.sceneName || null,
      url,
      origin,
      host: formatHost(url),
      detectedVia,
      updatedAt: snapshot?.timestamp || Date.now()
    };
  }

  function formatGameMeta(state) {
    const parts = [];
    if (state.systemId) {
      parts.push(state.systemId);
    } else if (state.systemTitle) {
      parts.push(state.systemTitle);
    }
    if (state.userName) {
      const role = state.isGM === true ? 'GM: ' : '';
      parts.push(`${role}${state.userName}`);
    }
    if (parts.length === 0 && state.host) {
      parts.push(state.host);
    }
    return parts.join(' • ');
  }

  function createAccessLogEntry(prevState, nextState, nowMs) {
    const timestamp = nowMs || Date.now();
    const wasFoundry = Boolean(prevState && prevState.isFoundry);
    const isFoundry = Boolean(nextState && nextState.isFoundry);

    if (!wasFoundry && !isFoundry) {
      return null;
    }

    if (wasFoundry && !isFoundry) {
      return {
        id: `${timestamp}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp,
        kind: 'left',
        phase: 'none',
        message: `Left Foundry page (${prevState.host || formatHost(prevState.url)})`
      };
    }

    const host = nextState.host || formatHost(nextState.url);
    const worldLabel = nextState.worldTitle ? `"${nextState.worldTitle}"` : 'Foundry game';
    const meta = formatGameMeta(nextState);
    const suffix = meta ? ` (${meta})` : '';

    if (!wasFoundry && isFoundry) {
      let message;
      switch (nextState.phase) {
        case 'game-ready':
          message = `Accessed ${worldLabel}${suffix}`;
          break;
        case 'game-loading':
          message = `Foundry game loading (${host})`;
          break;
        case 'join':
          message = `Accessed Foundry join screen (${host})`;
          break;
        case 'setup':
          message = `Accessed Foundry setup (${host})`;
          break;
        default:
          message = `Accessed Foundry page (${host})`;
      }

      return {
        id: `${timestamp}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp,
        kind: 'accessed',
        phase: nextState.phase,
        message
      };
    }

    const samePhase = prevState.phase === nextState.phase;
    const sameWorld = prevState.worldId === nextState.worldId && prevState.worldTitle === nextState.worldTitle;
    const sameUser = prevState.userName === nextState.userName;
    const sameHost = prevState.host === host;

    if (samePhase && sameWorld && sameUser && sameHost) {
      return null;
    }

    let message;
    if (nextState.phase === 'game-ready') {
      message = prevState.phase === 'game-loading'
        ? `Game ready: ${worldLabel}${suffix}`
        : `Accessed ${worldLabel}${suffix}`;
    } else if (nextState.phase === 'game-loading') {
      message = prevState.phase === 'join'
        ? `Joining Foundry game (${host})`
        : `Foundry game loading (${host})`;
    } else if (nextState.phase === 'join') {
      message = `Switched to join screen (${host})`;
    } else if (nextState.phase === 'setup') {
      message = `Switched to setup (${host})`;
    } else {
      message = `Updated Foundry page (${host})`;
    }

    return {
      id: `${timestamp}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp,
      kind: 'updated',
      phase: nextState.phase,
      message
    };
  }

  function getBadgeForState(state, isRecording = false) {
    if (isRecording) {
      return { text: 'REC', color: '#dc2626' };
    }
    if (!state || !state.isFoundry) {
      return { text: '', color: '#64748b' };
    }
    switch (state.phase) {
      case 'game-ready':
        return { text: 'ON', color: '#16a34a' };
      case 'game-loading':
        return { text: '...', color: '#d97706' };
      case 'join':
      case 'setup':
        return { text: 'VTT', color: '#2563eb' };
      default:
        return { text: 'VTT', color: '#475569' };
    }
  }

  function formatTimeShort(timestampMs) {
    const date = new Date(timestampMs);
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    const ss = String(date.getSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  }

  function formatDurationShort(ms) {
    const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function summarizeChatMessage(raw) {
    const speaker = raw?.speakerName || raw?.authorName || 'Unknown';
    const cleanFlavor = stripHtml(raw?.flavor || '');
    const cleanText = stripHtml(raw?.content || '');
    const rolls = Array.isArray(raw?.rolls) ? raw.rolls : [];
    const isCrit = rolls.some((r) => Boolean(r?.isCrit));
    const isFumble = rolls.some((r) => Boolean(r?.isFumble));
    const rollText = rolls
      .map((r) => {
        const base = r.formula ? `${r.formula} = ${r.total}` : String(r.total ?? '');
        if (!base) return '';
        if (r.isCrit) return `${base} NAT 20!`;
        if (r.isFumble) return `${base} NAT 1!`;
        return base;
      })
      .filter(Boolean)
      .join(', ');

    const targets = Array.isArray(raw?.targets) ? raw.targets.filter(Boolean) : [];
    const targetNote = targets.length > 0 ? ` -> ${targets.join(', ')}` : '';
    const whisperNote = raw?.isWhisper ? '[Whisper] ' : '';

    let body = cleanText;
    if (!body && cleanFlavor) {
      body = cleanFlavor;
    } else if (cleanFlavor && body && !body.toLowerCase().includes(cleanFlavor.toLowerCase())) {
      body = `${cleanFlavor}: ${body}`;
    }

    if (rollText) {
      body = body ? `${body} [${rollText}]` : `[Roll: ${rollText}]`;
    }

    const summary = truncateText(`${whisperNote}${speaker}${targetNote}: ${body || '(empty message)'}`, 240);

    return {
      id: raw?.id || `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: raw?.timestamp || Date.now(),
      speaker,
      authorName: raw?.authorName || null,
      isGM: Boolean(raw?.isGM),
      isWhisper: Boolean(raw?.isWhisper),
      isCrit,
      isFumble,
      flavor: cleanFlavor,
      text: truncateText(cleanText, 400),
      rolls,
      targets,
      itemName: raw?.itemName || null,
      summary
    };
  }

  function summarizeHomebrewItem(raw) {
    const name = raw?.name || 'Unnamed Item';
    const type = raw?.type || 'item';
    const rarity = raw?.rarity || null;
    const ownerName = raw?.ownerName || null;
    const description = truncateText(stripHtml(raw?.description || ''), 320);

    const mechParts = [];
    if (raw?.damage) mechParts.push(`Dmg: ${raw.damage}`);
    if (raw?.save) mechParts.push(`Save: ${raw.save}`);
    if (raw?.range) mechParts.push(`Range: ${raw.range}`);
    if (raw?.activation) mechParts.push(`Use: ${raw.activation}`);
    if (raw?.uses) mechParts.push(`Uses: ${raw.uses}`);
    if (Array.isArray(raw?.properties) && raw.properties.length > 0) {
      mechParts.push(`Props: ${raw.properties.slice(0, 5).join(', ')}`);
    }

    const mechanics = mechParts.join(' | ');
    const badge = [type, rarity].filter(Boolean).join(' • ');
    const shortLine = `${name} (${badge || 'custom'})${ownerName ? ` [${ownerName}]` : ''}${mechanics ? ` — ${mechanics}` : ''}`;

    return {
      id: raw?.id || name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      name,
      type,
      rarity,
      ownerName,
      description,
      mechanics,
      isHomebrew: raw?.isHomebrew !== false,
      shortLine: truncateText(shortLine, 220),
      updatedAt: raw?.updatedAt || Date.now()
    };
  }

  function findMatchingToken(tokens, character) {
    if (!Array.isArray(tokens) || !character) return null;
    if (character.tokenId) {
      const byToken = tokens.find((t) => t && t.tokenId === character.tokenId);
      if (byToken) return byToken;
    }
    if (character.actorId) {
      const byActor = tokens.find((t) => t && t.actorId === character.actorId);
      if (byActor) return byActor;
    }
    return null;
  }

  function resolveNarratorPerspective(recording) {
    if (recording?.importantCharacter && (recording.importantCharacter.actorName || recording.importantCharacter.tokenName)) {
      const char = recording.importantCharacter;
      const name = char.actorName || char.tokenName;
      return {
        name,
        source: 'important-character',
        label: `${name} (Highlighted Important Character)`,
        actorName: char.actorName || null,
        tokenName: char.tokenName || null,
        tokenId: char.tokenId || null,
        actorId: char.actorId || null,
        userName: char.userName || null
      };
    }

    if (recording?.firstJoinedPlayer && (recording.firstJoinedPlayer.characterName || recording.firstJoinedPlayer.userName)) {
      const p = recording.firstJoinedPlayer;
      const name = p.characterName || p.userName;
      return {
        name,
        source: 'first-joined-player',
        label: `${name} (First Joined Player: ${p.userName})`,
        actorName: p.characterName || null,
        tokenName: p.characterName || null,
        tokenId: p.tokenId || null,
        actorId: p.actorId || null,
        userName: p.userName || null
      };
    }

    if (recording?.fallbackPlayer && (recording.fallbackPlayer.characterName || recording.fallbackPlayer.userName)) {
      const f = recording.fallbackPlayer;
      const name = f.characterName || f.userName;
      return {
        name,
        source: 'active-player-fallback',
        label: `${name} (Default Party Fallback)`,
        actorName: f.characterName || null,
        tokenName: f.tokenName || f.characterName || null,
        tokenId: f.tokenId || null,
        actorId: f.actorId || null,
        userName: f.userName || null
      };
    }

    return {
      name: 'The Party Chronicler',
      source: 'chronicle-fallback',
      label: 'The Party Chronicler (No player joined yet)',
      actorName: null,
      tokenName: null,
      tokenId: null,
      actorId: null,
      userName: null
    };
  }

  function buildInteractionSummary(recording) {
    const interactions = Array.isArray(recording?.interactions) ? recording.interactions : [];
    if (interactions.length === 0) {
      return [];
    }

    const grouped = new Map();
    for (const item of interactions) {
      const actor = item.sourceName || 'Unknown';
      const target = item.targetName || 'Unknown';
      const key = `${actor} -> ${target}`;
      if (!grouped.has(key)) {
        grouped.set(key, {
          actor,
          target,
          actions: [],
          totalDamage: 0,
          totalHealing: 0,
          defeatedCount: 0
        });
      }
      const entry = grouped.get(key);
      if (item.summary && !entry.actions.includes(item.summary)) {
        entry.actions.push(item.summary);
      }
      if (typeof item.damage === 'number' && item.damage > 0) {
        entry.totalDamage += item.damage;
      }
      if (typeof item.healing === 'number' && item.healing > 0) {
        entry.totalHealing += item.healing;
      }
      if (item.defeated) {
        entry.defeatedCount += 1;
      }
    }

    const lines = [];
    for (const g of grouped.values()) {
      const stats = [];
      if (g.totalDamage > 0) stats.push(`${g.totalDamage} dmg`);
      if (g.totalHealing > 0) stats.push(`+${g.totalHealing} heal`);
      if (g.defeatedCount > 0) stats.push('defeated target');
      const statStr = stats.length > 0 ? ` [${stats.join(', ')}]` : '';
      const actionStr = g.actions.slice(0, 4).join('; ');
      lines.push(`${g.actor} -> ${g.target}${statStr}: ${actionStr}`);
    }
    return lines;
  }

  /**
   * Scores recorded chat, combat, and scene events by narrative salience, filters out
   * routine turn/movement filler when higher-value moments exist, and returns top beats
   * sorted chronologically.
   */
  function scoreAndExtractKeyMoments(recording, maxMoments = 18) {
    const narrator = resolveNarratorPerspective(recording);
    const narratorNames = [
      narrator?.name,
      narrator?.actorName,
      narrator?.tokenName,
      narrator?.userName
    ].filter(Boolean).map((n) => n.toLowerCase());

    const homebrewNames = Object.values(recording?.homebrewItems || {})
      .map((i) => i?.name?.toLowerCase())
      .filter(Boolean);

    const mentionsNarrator = (text) => {
      const lower = (text || '').toLowerCase();
      return narratorNames.some((n) => n && lower.includes(n));
    };

    const mentionsHomebrew = (text, itemName) => {
      const lower = `${text || ''} ${itemName || ''}`.toLowerCase();
      return homebrewNames.some((hb) => hb && lower.includes(hb));
    };

    const candidates = [];

    for (const c of (recording?.chatMessages || [])) {
      let score = 0;
      const reasons = [];

      if (c.isCrit || c.isFumble || /NAT (20|1)!/i.test(c.summary || '')) {
        score += 8;
        reasons.push(c.isFumble ? 'Critical fumble' : 'Critical hit');
      }
      if (mentionsHomebrew(c.summary, c.itemName)) {
        score += 5;
        reasons.push('Homebrew item');
      } else if (c.itemName) {
        score += 3;
        reasons.push('Ability/item used');
      }
      if (mentionsNarrator(`${c.speaker} ${c.summary}`)) {
        score += 4;
        reasons.push('Narrator POV');
      }
      if (c.isWhisper) {
        score += 4;
        reasons.push('Secret whisper');
      }
      if (Array.isArray(c.targets) && c.targets.length > 0) {
        score += 3;
        reasons.push('Targeted action');
      }
      if ((c.text || '').length >= 25) {
        score += 3;
        reasons.push('Roleplay dialogue');
      }
      if (score === 0) {
        score = 1;
        reasons.push('Minor chat');
      }

      candidates.push({
        timestamp: c.timestamp || 0,
        kind: 'chat',
        score,
        reasons,
        summary: c.summary
      });
    }

    for (const e of (recording?.combatEvents || [])) {
      let score = 0;
      const reasons = [];
      const sum = e.summary || '';
      const type = e.type || '';

      if (/\[DOWN\]/i.test(sum)) {
        score += 10;
        reasons.push('Character downed');
      }
      if (type === 'combat-start' || type === 'combat-end') {
        score += 5;
        reasons.push(type === 'combat-start' ? 'Combat began' : 'Combat ended');
      } else if (type === 'damage' || type === 'healing') {
        const amtMatch = /[+-](\d+)\s*HP/i.exec(sum);
        const amt = amtMatch ? Number(amtMatch[1]) : 0;
        if (amt >= 10) {
          score += 6;
          reasons.push(type === 'damage' ? 'Heavy damage' : 'Major heal');
        } else {
          score += 4;
          reasons.push(type === 'damage' ? 'Damage' : 'Healing');
        }
      } else if (type === 'effect-added') {
        score += 5;
        reasons.push('Condition applied');
      } else if (type === 'player-joined') {
        score += 3;
        reasons.push('Player joined');
      } else if (type === 'turn' || type === 'move') {
        score += 1;
        reasons.push('Routine turn/move');
      } else {
        score += 2;
        reasons.push('Combat event');
      }

      if (score >= 3 && mentionsNarrator(sum)) {
        score += 3;
        reasons.push('Narrator POV');
      }

      candidates.push({
        timestamp: e.timestamp || 0,
        kind: 'combat',
        score,
        reasons,
        summary: sum
      });
    }

    for (const sc of Object.values(recording?.scenes || {})) {
      if ((sc?.stats?.coveragePercent || 0) > 0) {
        candidates.push({
          timestamp: sc.capturedAt || 0,
          kind: 'scene',
          score: 4,
          reasons: ['Fog-verified exploration'],
          summary: `Explored "${sc.sceneName || 'Scene'}" (${sc.stats.coveragePercent}% seen by party)`
        });
      }
    }

    // Deduplicate identical summaries keeping highest score
    const dedup = new Map();
    for (const item of candidates) {
      const key = `${item.kind}:${item.summary}`;
      const existing = dedup.get(key);
      if (!existing || item.score > existing.score) {
        dedup.set(key, item);
      }
    }

    const unique = Array.from(dedup.values());
    const highSignal = unique.filter((u) => u.score >= 3);
    const pool = highSignal.length > 0 ? highSignal : unique;
    const filteredFillerCount = Math.max(0, unique.length - pool.length);

    pool.sort((a, b) => (b.score - a.score) || (a.timestamp - b.timestamp));
    const selected = pool.slice(0, maxMoments);
    selected.sort((a, b) => a.timestamp - b.timestamp);

    return {
      keyMoments: selected,
      filteredFillerCount
    };
  }

  function buildRagQueryFromSession(recording) {
    const terms = [];
    for (const item of Object.values(recording?.homebrewItems || {}).slice(0, 12)) {
      if (item?.name) terms.push(item.name);
    }
    const { keyMoments } = scoreAndExtractKeyMoments(recording, 10);
    for (const m of keyMoments) {
      if (m?.summary) terms.push(truncateText(m.summary, 90));
    }
    for (const c of (recording?.chatMessages || []).slice(-10)) {
      if (c?.itemName) terms.push(c.itemName);
      if (c?.flavor) terms.push(c.flavor);
    }
    return truncateText(terms.join(' | '), 600) || (recording?.worldTitle || 'D&D 5e combat and spellcasting');
  }

  function buildNarrativePrompt(recording, settings, truthContext = '') {
    const narrator = resolveNarratorPerspective(recording);
    const tone = settings?.tone || 'humane-novel';
    const toneGuide = {
      'humane-novel': 'Write in a deeply human, emotionally grounded literary fantasy voice—notice body language, fatigue, hesitation, camaraderie, sensory details, and the weight of choices.',
      'gritty-dark': 'Write in a tense, grounded dark-fantasy style—emphasize danger, mud, blood, hard-won survival, and quiet dread.',
      'heroic-chronicle': 'Write as a vivid, stirring adventure chronicle with dramatic pacing and memorable heroic beats.',
      'short-punchy': 'Write a crisp, punchy, atmospheric short story (3–5 tight paragraphs) capturing only the sharpest emotional and tactical moments.'
    }[tone] || 'Write in a natural, human, vivid storytelling voice.';

    const { keyMoments, filteredFillerCount } = scoreAndExtractKeyMoments(recording, 18);
    const keyMomentLines = keyMoments.map(
      (m) => `- [${formatTimeShort(m.timestamp)}] (Importance ${m.score}: ${m.reasons.join(', ')}) ${m.summary}`
    );

    const chatLines = (recording?.chatMessages || [])
      .slice(-60)
      .map((c) => `- [${formatTimeShort(c.timestamp)}] ${c.summary}`);

    const combatLines = (recording?.combatEvents || [])
      .filter((e) => e.type !== 'turn' && e.type !== 'move')
      .slice(-50)
      .map((e) => `- [${formatTimeShort(e.timestamp)}] ${e.summary}`);

    const interactionLines = buildInteractionSummary(recording);

    const homebrewLines = Object.values(recording?.homebrewItems || {})
      .slice(0, 25)
      .map((item) => `- ${item.name} (${item.type}${item.rarity ? `, ${item.rarity}` : ''}${item.ownerName ? `, carried by ${item.ownerName}` : ''}): ${item.mechanics ? `[${item.mechanics}] ` : ''}${item.description || 'Custom item'}`);

    const sceneLines = Object.values(recording?.scenes || {})
      .map((s) => `- ${s.sceneName || 'Unknown Scene'} (player-seen area: ${s.stats?.coveragePercent ?? 0}% verified by dwell time)`);

    const sections = [
      `World: ${recording?.worldTitle || 'Foundry VTT'} (${recording?.systemTitle || recording?.systemId || 'RPG'})`,
      `Narrator POV: Tell the story from the perspective of "${narrator.name}" (${narrator.source === 'important-character' ? 'highlighted important character' : narrator.source === 'first-joined-player' ? 'first player who joined this session' : 'party perspective'}).`,
      `Tone & Style: ${toneGuide}`,
      '',
      'Rules:',
      '1. Center the story around the Most Important Story Beats below (turning points, crits, defeats, homebrew gear, and narrator choices), treating minor routine steps as background pacing.',
      '2. Ground the story strictly in the events, dialogue, combat interactions, and custom items provided—do not invent unrelated plot twists or fake dice outcomes.',
      '3. Treat the Narrator POV authentically: reflect what this character experienced, felt, witnessed, and only describe areas/enemies that fit the revealed scene perspective.',
      '4. Respect the D&D 5e PHB Truth Table and Homebrew Source of Truth (Homebrew overrides PHB whenever both appear).',
      '5. Give the tale a compelling title on the first line (`# Title`).',
      '',
      `Most Important Story Beats (${keyMoments.length} selected, ${filteredFillerCount} routine turn/movement filler events filtered):`,
      keyMomentLines.length > 0 ? keyMomentLines.join('\n') : '- (No key story beats recorded yet)',
      '',
      'Scenes Visited:',
      sceneLines.length > 0 ? sceneLines.join('\n') : '- (No battlemap scenes captured)',
      '',
      'Character Interactions:',
      interactionLines.length > 0 ? interactionLines.join('\n') : '- (No direct character-to-character combat/effect interactions recorded)',
      '',
      'Significant Combat Events:',
      combatLines.length > 0 ? combatLines.join('\n') : '- (No significant combat events recorded)',
      '',
      'Session Chat History:',
      chatLines.length > 0 ? chatLines.join('\n') : '- (No chat messages recorded)',
      '',
      'Homebrew / Custom Items:',
      homebrewLines.length > 0 ? homebrewLines.join('\n') : '- (None captured)'
    ];

    if (truthContext && truthContext.trim()) {
      sections.push('', 'Verified Rules & Homebrew Truth (PHB + Homebrew RAG):', truthContext.trim());
    }

    return sections.join('\n');
  }

  function buildIllustrationPrompt(recording, taleText) {
    const narrator = resolveNarratorPerspective(recording);
    const scenes = Object.values(recording?.scenes || {});
    const primaryScene = scenes[scenes.length - 1]?.sceneName || recording?.worldTitle || 'fantasy battleground';
    const interactions = buildInteractionSummary(recording).slice(0, 3).join('; ');
    const homebrewNames = Object.values(recording?.homebrewItems || {})
      .slice(0, 4)
      .map((i) => `${i.name}${i.description ? ` (${truncateText(i.description, 80)})` : ''}`)
      .join('; ');

    const taleExcerpt = truncateText(
      (taleText || '').replace(/^#[^\n]*\n/, '').trim(),
      420
    );

    return [
      `Painterly dark-fantasy RPG scene illustration, cinematic lighting, rich atmosphere, no text or UI overlays.`,
      `Setting: ${primaryScene} in "${recording?.worldTitle || 'a fantasy realm'}".`,
      `Focal character (POV): ${narrator.name}.`,
      interactions ? `Key action: ${interactions}.` : '',
      homebrewNames ? `Distinctive gear visible: ${homebrewNames}.` : '',
      taleExcerpt ? `Moment to depict: ${taleExcerpt}` : ''
    ].filter(Boolean).join(' ');
  }

  const api = {
    MESSAGE_SOURCE,
    MAX_LOGS,
    STORAGE_KEYS,
    DEFAULT_AI_SETTINGS,
    stripHtml,
    truncateText,
    classifyFoundrySnapshot,
    createAccessLogEntry,
    getBadgeForState,
    formatTimeShort,
    formatDurationShort,
    formatHost,
    summarizeChatMessage,
    summarizeHomebrewItem,
    findMatchingToken,
    resolveNarratorPerspective,
    buildInteractionSummary,
    scoreAndExtractKeyMoments,
    buildRagQueryFromSession,
    buildNarrativePrompt,
    buildIllustrationPrompt
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.FoundryLoreShared = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);

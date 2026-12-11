(() => {
  'use strict';

  if (window.__FOUNDRY_LORE_MAIN_INIT__) {
    return;
  }
  window.__FOUNDRY_LORE_MAIN_INIT__ = true;

  const MAIN_SOURCE = 'foundry-lore-main';
  const ISOLATED_SOURCE = 'foundry-lore-isolated';
  const FogLib = globalThis.FoundryLoreFog;

  let readyHookRegistered = false;
  let recordingHooksRegistered = false;
  let isRecording = false;
  let recordingConfig = {
    id: null,
    importantCharacter: null,
    minFogDwellMs: 2000
  };

  let fogTrackers = new Map(); // sceneId -> DwellFogTracker
  let fogSampleTimer = null;
  let lastSampleTime = 0;
  let lastHpMap = new Map(); // actorId -> number
  let lastTokenPosMap = new Map(); // tokenId -> { x, y, ts }
  let recentActionContext = null; // { actorId, actorName, targets, itemName, flavor, timestamp }
  let currentCombatant = null; // { actorId, name }
  let importantHaloGraphic = null;
  let importantHaloTokenId = null;

  function hasAnyFoundryPresence() {
    if (typeof window.foundry !== 'undefined' || typeof window.game !== 'undefined') {
      return true;
    }
    if (document.body && document.body.classList.contains('vtt')) {
      return true;
    }
    return Boolean(
      document.querySelector(
        'canvas#board, #join-game, #setup-configuration, script[src*="foundry.js"], script[src*="foundry.mjs"]'
      )
    );
  }

  function readMainSnapshot() {
    let hasFoundryGlobal = false;
    let hasGameGlobal = false;
    let hasHooksGlobal = false;
    let hasFoundryConfig = false;
    let gameReady = false;
    let worldTitle = null;
    let worldId = null;
    let systemId = null;
    let systemTitle = null;
    let userName = null;
    let isGM = null;
    let foundryVersion = null;
    let sceneId = null;
    let sceneName = null;

    try {
      hasFoundryGlobal = typeof window.foundry !== 'undefined' && window.foundry !== null;
      hasHooksGlobal = typeof window.Hooks !== 'undefined' && typeof window.Hooks?.once === 'function';
      hasFoundryConfig = Boolean(
        typeof window.CONFIG !== 'undefined' &&
        window.CONFIG &&
        (window.CONFIG.Actor || window.CONFIG.Canvas || window.CONFIG.ui)
      );

      const g = window.game;
      if (g && typeof g === 'object') {
        hasGameGlobal = true;
        gameReady = Boolean(g.ready);
        worldTitle = g.world?.title || g.world?.data?.title || null;
        worldId = g.world?.id || g.world?.data?.name || null;
        systemId = g.system?.id || null;
        systemTitle = g.system?.title || g.system?.data?.title || null;
        userName = g.user?.name || null;
        isGM = typeof g.user?.isGM === 'boolean' ? g.user.isGM : null;
        foundryVersion = g.version || g.release?.version || g.data?.version || null;
        sceneId = window.canvas?.scene?.id || g.scenes?.active?.id || null;
        sceneName = window.canvas?.scene?.name || g.scenes?.active?.name || null;
      }
    } catch {
      // Ignore partial init errors
    }

    return {
      hasFoundryGlobal,
      hasGameGlobal,
      hasHooksGlobal,
      hasFoundryConfig,
      gameReady,
      worldTitle,
      worldId,
      systemId,
      systemTitle,
      userName,
      isGM,
      foundryVersion,
      sceneId,
      sceneName
    };
  }

  function postToIsolated(type, payload = {}, requestId = null) {
    window.postMessage(
      {
        source: MAIN_SOURCE,
        type,
        requestId,
        ...payload
      },
      window.location.origin
    );
  }

  function postSnapshot() {
    const main = readMainSnapshot();
    postToIsolated('FOUNDRY_MAIN_SNAPSHOT', { main });
    return main;
  }

  function emitRecordEvent(payload) {
    if (!isRecording) return;
    postToIsolated('FOUNDRY_RECORD_EVENT', { payload });
  }

  function formatTokenInfo(token) {
    if (!token) return null;
    const doc = token.document || token;
    const actor = token.actor || (doc.actorId ? window.game?.actors?.get(doc.actorId) : null);
    const ownerUser = window.game?.users?.find(
      (u) => !u.isGM && (u.character?.id === actor?.id || actor?.testUserPermission?.(u, 'OWNER'))
    );
    return {
      tokenId: token.id || doc.id,
      actorId: actor?.id || doc.actorId || null,
      tokenName: token.name || doc.name || actor?.name || 'Token',
      actorName: actor?.name || token.name || doc.name || 'Character',
      userName: ownerUser?.name || null,
      isPlayerOwned: Boolean(actor?.hasPlayerOwner || doc.disposition === 1)
    };
  }

  function getSceneTokens() {
    try {
      const placeables = window.canvas?.tokens?.placeables || [];
      return placeables.map(formatTokenInfo).filter(Boolean);
    } catch {
      return [];
    }
  }

  function getSelectedToken() {
    try {
      const controlled = window.canvas?.tokens?.controlled || [];
      if (controlled.length > 0) {
        return formatTokenInfo(controlled[0]);
      }
      return null;
    } catch {
      return null;
    }
  }

  function clearImportantHalo() {
    try {
      if (importantHaloGraphic && importantHaloGraphic.parent) {
        importantHaloGraphic.parent.removeChild(importantHaloGraphic);
        importantHaloGraphic.destroy();
      }
    } catch {
      // Ignore cleanup errors
    }
    importantHaloGraphic = null;
    importantHaloTokenId = null;
  }

  function applyImportantHalo(character) {
    clearImportantHalo();
    if (!character || !window.PIXI || !window.canvas?.ready) return;

    try {
      const placeables = window.canvas.tokens.placeables || [];
      const token =
        (character.tokenId ? placeables.find((t) => t.id === character.tokenId) : null) ||
        (character.actorId ? placeables.find((t) => t.actor?.id === character.actorId) : null);
      if (!token) return;

      const g = new window.PIXI.Graphics();
      const radius = Math.max(token.w, token.h) * 0.56;
      g.lineStyle(4, 0xf59e0b, 0.95);
      g.drawCircle(token.w / 2, token.h / 2, radius);
      g.lineStyle(1.5, 0xfef08a, 0.85);
      g.drawCircle(token.w / 2, token.h / 2, radius + 5);
      token.addChild(g);
      importantHaloGraphic = g;
      importantHaloTokenId = token.id;
    } catch {
      // PIXI version differences ignored safely
    }
  }

  function extractItemDigest(item, ownerName = null) {
    if (!item) return null;
    try {
      const sys = item.system || item.data?.data || {};
      const desc = sys.description?.value || sys.description?.chat || '';
      const rarity = sys.rarity || null;

      let damage = null;
      if (Array.isArray(sys.damage?.parts) && sys.damage.parts.length > 0) {
        damage = sys.damage.parts.map((p) => p.filter(Boolean).join(' ')).join(' + ');
      } else if (sys.damage?.base?.number && sys.damage?.base?.denomination) {
        damage = `${sys.damage.base.number}d${sys.damage.base.denomination}`;
      }

      let save = null;
      if (sys.save?.ability) {
        save = `${sys.save.ability.toUpperCase()}${sys.save.dc ? ` DC ${sys.save.dc}` : ''}`;
      }

      let range = null;
      if (sys.range?.value) {
        range = `${sys.range.value}${sys.range.units ? ` ${sys.range.units}` : ''}`;
      }

      let activation = null;
      if (sys.activation?.type) {
        activation = `${sys.activation.cost || 1} ${sys.activation.type}`;
      }

      let uses = null;
      if (sys.uses?.max) {
        uses = `${sys.uses.value ?? sys.uses.max}/${sys.uses.max}${sys.uses.per ? ` per ${sys.uses.per}` : ''}`;
      }

      // Support dnd5e v4+ activities
      if (sys.activities && typeof sys.activities.forEach === 'function') {
        sys.activities.forEach((act) => {
          if (!damage && act.damage?.parts?.length) {
            damage = act.damage.parts
              .map((p) => `${p.number || ''}d${p.denomination || ''} ${Array.from(p.types || []).join('/')}`.trim())
              .join(' + ');
          }
          if (!save && act.save?.ability?.size) {
            save = Array.from(act.save.ability).join('/').toUpperCase();
          }
        });
      }

      const properties = sys.properties
        ? Array.from(sys.properties instanceof Set ? sys.properties : Object.keys(sys.properties).filter((k) => sys.properties[k]))
        : [];

      const hasSourceFlag = Boolean(item._stats?.compendiumSource || item.flags?.core?.sourceId);
      const isInteresting = Boolean(
        !hasSourceFlag ||
        desc.trim().length > 0 ||
        (rarity && rarity !== 'common') ||
        item.type === 'weapon' ||
        item.type === 'spell' ||
        item.type === 'equipment' ||
        item.type === 'consumable' ||
        item.type === 'feat'
      );

      if (!isInteresting) return null;

      return {
        id: item.id,
        name: item.name,
        type: item.type,
        rarity,
        ownerName: ownerName || item.parent?.name || 'World Item',
        description: desc,
        damage,
        save,
        range,
        activation,
        uses,
        properties,
        isHomebrew: !hasSourceFlag || Boolean(item.flags?.['foundry-lore']?.homebrew)
      };
    } catch {
      return null;
    }
  }

  function collectRelevantHomebrewItems() {
    const collected = [];
    const seenIds = new Set();
    try {
      const worldItems = window.game?.items?.contents || Array.from(window.game?.items || []);
      for (const item of worldItems) {
        if (seenIds.has(item.id)) continue;
        const digest = extractItemDigest(item, 'World Directory');
        if (digest) {
          seenIds.add(item.id);
          collected.push(digest);
        }
      }

      const placeables = window.canvas?.tokens?.placeables || [];
      for (const token of placeables) {
        const actor = token.actor;
        if (!actor || !actor.hasPlayerOwner) continue;
        const items = actor.items?.contents || Array.from(actor.items || []);
        for (const item of items) {
          if (seenIds.has(item.id)) continue;
          const digest = extractItemDigest(item, actor.name);
          if (digest && (digest.isHomebrew || digest.description)) {
            seenIds.add(item.id);
            collected.push(digest);
          }
        }
      }
    } catch {
      // Ignore partial item reads
    }
    return collected.slice(0, 40);
  }

  function detectFallbackPlayer() {
    try {
      const activePlayerUser = window.game?.users?.find((u) => u.active && !u.isGM);
      if (activePlayerUser) {
        return {
          userId: activePlayerUser.id,
          userName: activePlayerUser.name,
          characterName: activePlayerUser.character?.name || activePlayerUser.name,
          actorId: activePlayerUser.character?.id || null
        };
      }
      const playerToken = (window.canvas?.tokens?.placeables || []).find((t) => t.actor?.hasPlayerOwner);
      if (playerToken) {
        return {
          userId: null,
          userName: null,
          characterName: playerToken.actor?.name || playerToken.name,
          actorId: playerToken.actor?.id || null,
          tokenId: playerToken.id
        };
      }
    } catch {
      // Ignore
    }
    return null;
  }

  function getOrCreateTrackerForCurrentScene() {
    const scene = window.canvas?.scene;
    if (!scene || !FogLib) return null;

    const existing = fogTrackers.get(scene.id);
    if (existing) {
      existing.minDwellMs = Math.max(0, Number(recordingConfig.minFogDwellMs ?? 2000));
      return existing;
    }

    const dims = window.canvas.dimensions || {};
    const tracker = new FogLib.DwellFogTracker({
      sceneId: scene.id,
      sceneName: scene.name,
      width: dims.width || scene.width || 2000,
      height: dims.height || scene.height || 2000,
      gridSize: dims.size || scene.grid?.size || 100,
      minDwellMs: recordingConfig.minFogDwellMs ?? 2000
    });
    fogTrackers.set(scene.id, tracker);
    return tracker;
  }

  function getPlayerObserverTokens() {
    const placeables = window.canvas?.tokens?.placeables || [];
    const players = placeables.filter(
      (t) => t.actor?.hasPlayerOwner || t.document?.disposition === 1
    );
    return players.map((t) => {
      const losPoints = t.vision?.los?.points || t.los?.points || null;
      const sightRange = Number(t.document?.sight?.range || 0);
      const gridDist = Number(window.canvas?.scene?.grid?.distance || 5);
      const gridSize = Number(window.canvas?.dimensions?.size || 100);
      const visionRadiusPx = sightRange > 0
        ? (sightRange / (gridDist || 5)) * gridSize
        : gridSize * 6;

      return {
        id: t.id,
        name: t.name,
        x: t.x,
        y: t.y,
        w: t.w || gridSize,
        h: t.h || gridSize,
        visionRadiusPx,
        losPoints: Array.isArray(losPoints) ? losPoints : null
      };
    });
  }

  function sampleFogNow() {
    if (!isRecording || !window.canvas?.ready) return;
    const tracker = getOrCreateTrackerForCurrentScene();
    if (!tracker) return;

    const now = Date.now();
    const dtMs = lastSampleTime > 0 ? Math.min(2000, now - lastSampleTime) : 500;
    lastSampleTime = now;

    const observers = getPlayerObserverTokens();
    if (observers.length > 0) {
      tracker.sample(observers, dtMs);
    }
  }

  function loadImageElement(src) {
    return new Promise((resolve, reject) => {
      if (!src) {
        reject(new Error('No source'));
        return;
      }
      const img = new Image();
      if (!src.startsWith(window.location.origin) && !src.startsWith('/')) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Image load failed'));
      img.src = src;
    });
  }

  async function renderFogLockedSceneImage() {
    if (!window.canvas?.ready || !window.canvas?.scene) {
      return null;
    }

    // Ensure one final sample before rendering
    sampleFogNow();

    const scene = window.canvas.scene;
    const tracker = getOrCreateTrackerForCurrentScene();
    if (!tracker) return null;

    const mask = tracker.exportMaskData();
    const bounds = mask.bounds;
    const dims = window.canvas.dimensions || {};
    const sceneOffsetX = Number(dims.sceneX || 0);
    const sceneOffsetY = Number(dims.sceneY || 0);
    const sceneW = Number(dims.sceneWidth || scene.width || mask.width);
    const sceneH = Number(dims.sceneHeight || scene.height || mask.height);

    // Output image capped at 1024px on longest axis
    const maxDim = 1024;
    const scale = Math.min(1, maxDim / Math.max(bounds.width, bounds.height));
    const outW = Math.max(160, Math.round(bounds.width * scale));
    const outH = Math.max(120, Math.round(bounds.height * scale));

    const offscreen = document.createElement('canvas');
    offscreen.width = outW;
    offscreen.height = outH;
    const ctx = offscreen.getContext('2d');
    if (!ctx) return null;

    // Base dark fog of war fill
    ctx.fillStyle = '#060912';
    ctx.fillRect(0, 0, outW, outH);

    // Prepare background source
    let bgSource = null;
    const bgSrc = scene.background?.src || scene.img;
    if (bgSrc) {
      try {
        bgSource = await loadImageElement(bgSrc);
      } catch {
        bgSource = null;
      }
    }

    if (!bgSource) {
      try {
        const texSource = window.canvas.background?.bg?.texture?.baseTexture?.resource?.source;
        if (texSource) bgSource = texSource;
      } catch {
        bgSource = null;
      }
    }

    if (bounds.hasSeen && mask.seenRegions.length > 0) {
      ctx.save();
      ctx.scale(scale, scale);
      ctx.translate(-bounds.x, -bounds.y);

      // Clip exclusively to dwell-verified seen regions
      ctx.beginPath();
      for (const region of mask.seenRegions) {
        if (region.type === 'polygon' && region.points.length >= 6) {
          ctx.moveTo(region.points[0], region.points[1]);
          for (let i = 2; i < region.points.length; i += 2) {
            ctx.lineTo(region.points[i], region.points[i + 1]);
          }
          ctx.closePath();
        } else if (region.type === 'circle') {
          ctx.moveTo(region.cx + region.radius, region.cy);
          ctx.arc(region.cx, region.cy, region.radius, 0, Math.PI * 2);
        }
      }
      ctx.clip('nonzero');

      if (bgSource) {
        ctx.drawImage(bgSource, sceneOffsetX, sceneOffsetY, sceneW, sceneH);
      } else {
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(sceneOffsetX, sceneOffsetY, sceneW, sceneH);
      }

      // Draw subtle grid inside revealed region
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.lineWidth = 1 / scale;
      const startGx = Math.floor(bounds.x / mask.gridSize) * mask.gridSize;
      const startGy = Math.floor(bounds.y / mask.gridSize) * mask.gridSize;
      for (let gx = startGx; gx <= bounds.x + bounds.width; gx += mask.gridSize) {
        ctx.beginPath();
        ctx.moveTo(gx, bounds.y);
        ctx.lineTo(gx, bounds.y + bounds.height);
        ctx.stroke();
      }
      for (let gy = startGy; gy <= bounds.y + bounds.height; gy += mask.gridSize) {
        ctx.beginPath();
        ctx.moveTo(bounds.x, gy);
        ctx.lineTo(bounds.x + bounds.width, gy);
        ctx.stroke();
      }

      // Draw tokens that players have actually seen (or party tokens)
      const placeables = window.canvas.tokens?.placeables || [];
      const imp = recordingConfig.importantCharacter;
      for (const t of placeables) {
        const isParty = Boolean(t.actor?.hasPlayerOwner || t.document?.disposition === 1);
        const cx = t.x + (t.w || mask.gridSize) / 2;
        const cy = t.y + (t.h || mask.gridSize) / 2;
        if (!isParty && (t.document?.hidden || !tracker.isPointSeen(cx, cy))) {
          continue;
        }

        const r = Math.max(12, Math.min(t.w || mask.gridSize, t.h || mask.gridSize) * 0.4);
        const isImportant = Boolean(
          imp && ((imp.tokenId && imp.tokenId === t.id) || (imp.actorId && imp.actorId === t.actor?.id))
        );

        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = isParty ? '#2563eb' : '#dc2626';
        ctx.fill();
        ctx.lineWidth = isImportant ? 5 : 2.5;
        ctx.strokeStyle = isImportant ? '#f59e0b' : '#f8fafc';
        ctx.stroke();

        // Short token nameplate
        const label = t.name || t.actor?.name || '';
        if (label) {
          ctx.font = `bold ${Math.max(12, Math.round(13 / scale))}px sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
          const textW = ctx.measureText(label).width + 10;
          ctx.fillRect(cx - textW / 2, cy + r + 4, textW, Math.max(16, Math.round(18 / scale)));
          ctx.fillStyle = isImportant ? '#fde68a' : '#f8fafc';
          ctx.fillText(label, cx, cy + r + Math.max(16, Math.round(18 / scale)));
        }
      }

      ctx.restore();
    } else {
      ctx.fillStyle = '#64748b';
      ctx.font = '14px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        `Fog of War: waiting for player dwell (>= ${(tracker.minDwellMs / 1000).toFixed(1)}s per space)`,
        outW / 2,
        outH / 2
      );
    }

    // Subtle badge overlay
    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    ctx.fillRect(8, 8, Math.min(outW - 16, 290), 24);
    ctx.fillStyle = '#e2e8f0';
    ctx.font = '12px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(
      `${scene.name} • Fog-locked (${mask.stats.coveragePercent}% seen)`,
      14,
      24
    );

    let imageDataUrl = null;
    try {
      imageDataUrl = offscreen.toDataURL('image/jpeg', 0.84);
    } catch {
      imageDataUrl = null;
    }

    return {
      sceneId: scene.id,
      sceneName: scene.name,
      capturedAt: Date.now(),
      stats: mask.stats,
      imageDataUrl
    };
  }

  function snapshotInitialActorHp() {
    lastHpMap.clear();
    lastTokenPosMap.clear();
    try {
      for (const actor of window.game?.actors || []) {
        const hp = actor.system?.attributes?.hp?.value ?? actor.data?.data?.attributes?.hp?.value;
        if (typeof hp === 'number') {
          lastHpMap.set(actor.id, hp);
        }
      }
      for (const token of window.canvas?.tokens?.placeables || []) {
        lastTokenPosMap.set(token.id, { x: token.x, y: token.y, ts: Date.now() });
      }
    } catch {
      // Ignore
    }
  }

  function inferActorSource(targetActor) {
    const now = Date.now();
    if (
      recentActionContext &&
      now - recentActionContext.timestamp <= 6000 &&
      recentActionContext.actorId !== targetActor?.id
    ) {
      const targetedMatch = recentActionContext.targets?.some(
        (t) => t.actorId === targetActor?.id || t.name === targetActor?.name
      );
      if (targetedMatch || recentActionContext.actorName) {
        return {
          name: recentActionContext.actorName,
          via: recentActionContext.itemName || recentActionContext.flavor || null
        };
      }
    }
    if (currentCombatant && currentCombatant.actorId !== targetActor?.id) {
      return {
        name: currentCombatant.name,
        via: 'combat turn'
      };
    }
    return null;
  }

  function ensureRecordingHooksRegistered() {
    if (recordingHooksRegistered || !window.Hooks || typeof window.Hooks.on !== 'function') {
      return;
    }
    recordingHooksRegistered = true;

    window.Hooks.on('createChatMessage', (msg) => {
      if (!isRecording) return;
      try {
        const author = msg.author || msg.user;
        const speakerActor = msg.speaker?.actor ? window.game?.actors?.get(msg.speaker.actor) : null;
        const speakerName = msg.speaker?.alias || speakerActor?.name || author?.name || 'Unknown';
        const targets = Array.from(window.game?.user?.targets || []).map((t) => ({
          id: t.id,
          actorId: t.actor?.id || null,
          name: t.name || t.actor?.name || 'Target'
        }));

        const itemId = msg.flags?.dnd5e?.roll?.itemId || msg.flags?.dnd5e?.item?.id;
        let itemName = msg.flags?.dnd5e?.item?.name || null;
        if (!itemName && itemId && speakerActor) {
          const usedItem = speakerActor.items?.get(itemId);
          if (usedItem) {
            itemName = usedItem.name;
            const digest = extractItemDigest(usedItem, speakerActor.name);
            if (digest) emitRecordEvent({ kind: 'homebrew', item: digest });
          }
        }

        const rolls = (msg.rolls || []).map((r) => {
          let isCrit = false;
          let isFumble = false;
          try {
            const d20Terms = (r.dice || []).filter((d) => d?.faces === 20);
            for (const d of d20Terms) {
              const active = (d.results || []).find((res) => res?.active !== false);
              if (active?.result === 20) isCrit = true;
              if (active?.result === 1) isFumble = true;
            }
          } catch {
            // Ignore dice inspection errors
          }
          return {
            formula: r.formula || '',
            total: r.total,
            isCrit,
            isFumble
          };
        });

        recentActionContext = {
          actorId: speakerActor?.id || null,
          actorName: speakerName,
          targets,
          itemName,
          flavor: msg.flavor || '',
          timestamp: Date.now()
        };

        emitRecordEvent({
          kind: 'chat',
          chat: {
            id: msg.id,
            timestamp: msg.timestamp || Date.now(),
            speakerName,
            authorName: author?.name || null,
            isGM: Boolean(author?.isGM),
            isWhisper: Array.isArray(msg.whisper) && msg.whisper.length > 0,
            flavor: msg.flavor || '',
            content: msg.content || '',
            rolls,
            targets: targets.map((t) => t.name),
            itemName
          }
        });

        if (targets.length > 0 && (rolls.length > 0 || itemName)) {
          for (const t of targets) {
            if (t.name && t.name !== speakerName) {
              emitRecordEvent({
                kind: 'interaction',
                sourceName: speakerName,
                targetName: t.name,
                actionType: itemName ? 'used-item' : 'targeted-roll',
                summary: `${itemName || msg.flavor || 'acted against'}${rolls[0] ? ` (${rolls[0].total})` : ''}`
              });
            }
          }
        }
      } catch {
        // Ignore hook read errors
      }
    });

    window.Hooks.on('createCombat', (combat) => {
      if (!isRecording) return;
      emitRecordEvent({
        kind: 'combat',
        eventType: 'combat-start',
        summary: `Combat started (${combat.combatants?.size || 0} combatants)`
      });
    });

    window.Hooks.on('deleteCombat', (combat) => {
      if (!isRecording) return;
      currentCombatant = null;
      emitRecordEvent({
        kind: 'combat',
        eventType: 'combat-end',
        summary: `Combat ended at Round ${combat.round || 1}`
      });
    });

    window.Hooks.on('updateCombat', (combat, changed) => {
      if (!isRecording) return;
      if (!('round' in changed) && !('turn' in changed)) return;
      const c = combat.combatant;
      if (c) {
        currentCombatant = { actorId: c.actorId, name: c.name };
        emitRecordEvent({
          kind: 'combat',
          eventType: 'turn',
          summary: `Round ${combat.round || 1}: ${c.name}'s turn`
        });
      }
    });

    window.Hooks.on('updateActor', (actor, changed) => {
      if (!isRecording || !actor) return;
      const newHp = actor.system?.attributes?.hp?.value ?? actor.data?.data?.attributes?.hp?.value;
      if (typeof newHp !== 'number') return;

      const prevHp = lastHpMap.get(actor.id);
      lastHpMap.set(actor.id, newHp);
      if (typeof prevHp !== 'number' || prevHp === newHp) return;

      const delta = newHp - prevHp;
      const source = inferActorSource(actor);
      const maxHp = actor.system?.attributes?.hp?.max ?? actor.data?.data?.attributes?.hp?.max;
      const hpSuffix = typeof maxHp === 'number' ? ` (${newHp}/${maxHp} HP)` : ` (${newHp} HP)`;

      if (delta < 0) {
        const dmg = Math.abs(delta);
        const defeated = newHp <= 0;
        const sourcePrefix = source ? `${source.name} dealt ${dmg} dmg to ` : '';
        emitRecordEvent({
          kind: 'combat',
          eventType: 'damage',
          summary: `${sourcePrefix}${actor.name} -${dmg} HP${hpSuffix}${defeated ? ' [DOWN]' : ''}`
        });
        if (source) {
          emitRecordEvent({
            kind: 'interaction',
            sourceName: source.name,
            targetName: actor.name,
            actionType: 'damage',
            damage: dmg,
            defeated,
            summary: `${source.via ? `${source.via}: ` : ''}-${dmg} HP${defeated ? ' (downed)' : ''}`
          });
        }
      } else if (delta > 0) {
        const sourcePrefix = source ? `${source.name} healed ` : '';
        emitRecordEvent({
          kind: 'combat',
          eventType: 'healing',
          summary: `${sourcePrefix}${actor.name} +${delta} HP${hpSuffix}`
        });
        if (source) {
          emitRecordEvent({
            kind: 'interaction',
            sourceName: source.name,
            targetName: actor.name,
            actionType: 'healing',
            healing: delta,
            summary: `${source.via ? `${source.via}: ` : ''}+${delta} HP`
          });
        }
      }
    });

    window.Hooks.on('createActiveEffect', (effect) => {
      if (!isRecording || !effect?.parent) return;
      const actor = effect.parent;
      const label = effect.name || effect.label;
      if (!label || actor.documentName !== 'Actor') return;

      const source = inferActorSource(actor);
      emitRecordEvent({
        kind: 'combat',
        eventType: 'effect-added',
        summary: `${actor.name} gained condition: ${label}`
      });
      if (source) {
        emitRecordEvent({
          kind: 'interaction',
          sourceName: source.name,
          targetName: actor.name,
          actionType: 'effect',
          summary: `applied ${label}`
        });
      }
    });

    window.Hooks.on('updateToken', (tokenDoc, changed) => {
      if (!isRecording || (!('x' in changed) && !('y' in changed))) return;
      const now = Date.now();
      const prev = lastTokenPosMap.get(tokenDoc.id);
      const nx = 'x' in changed ? changed.x : tokenDoc.x;
      const ny = 'y' in changed ? changed.y : tokenDoc.y;
      const gridSize = Number(window.canvas?.dimensions?.size || 100);

      if (prev) {
        const dist = Math.hypot(nx - prev.x, ny - prev.y);
        if (dist < gridSize * 1.2 && now - prev.ts < 2500) {
          return;
        }
      }
      lastTokenPosMap.set(tokenDoc.id, { x: nx, y: ny, ts: now });

      // Detect nearest visible token to reflect tactical positioning
      const placeables = window.canvas?.tokens?.placeables || [];
      let nearest = null;
      let bestDist = Infinity;
      for (const other of placeables) {
        if (other.id === tokenDoc.id || other.document?.hidden) continue;
        const d = Math.hypot(other.x - nx, other.y - ny);
        if (d < bestDist) {
          bestDist = d;
          nearest = other;
        }
      }

      if (nearest && bestDist <= gridSize * 2.2) {
        emitRecordEvent({
          kind: 'combat',
          eventType: 'move',
          summary: `${tokenDoc.name} moved near ${nearest.name}`
        });
      }
    });

    window.Hooks.on('createItem', (item) => {
      if (!isRecording) return;
      const digest = extractItemDigest(item, item.parent?.name);
      if (digest) {
        emitRecordEvent({ kind: 'homebrew', item: digest });
      }
    });

    window.Hooks.on('updateItem', (item) => {
      if (!isRecording) return;
      const digest = extractItemDigest(item, item.parent?.name);
      if (digest) {
        emitRecordEvent({ kind: 'homebrew', item: digest });
      }
    });

    window.Hooks.on('userConnected', (user, connected) => {
      if (!isRecording || !connected || !user || user.isGM) return;
      emitRecordEvent({
        kind: 'player-joined',
        player: {
          userId: user.id,
          userName: user.name,
          characterName: user.character?.name || user.name,
          actorId: user.character?.id || null
        }
      });
    });

    window.Hooks.on('canvasReady', () => {
      if (recordingConfig.importantCharacter) {
        applyImportantHalo(recordingConfig.importantCharacter);
      }
      if (!isRecording) return;
      getOrCreateTrackerForCurrentScene();
      sampleFogNow();
      renderFogLockedSceneImage().then((snap) => {
        if (snap) emitRecordEvent({ kind: 'scene-snapshot', scene: snap });
      });
    });
  }

  function startRecording(config) {
    recordingConfig = {
      id: config?.id || null,
      importantCharacter: config?.importantCharacter || null,
      minFogDwellMs: Math.max(0, Number(config?.minFogDwellMs ?? 2000))
    };
    isRecording = true;
    fogTrackers = new Map();
    recentActionContext = null;
    currentCombatant = null;
    lastSampleTime = Date.now();

    ensureRecordingHooksRegistered();
    snapshotInitialActorHp();
    getOrCreateTrackerForCurrentScene();
    sampleFogNow();

    if (recordingConfig.importantCharacter) {
      applyImportantHalo(recordingConfig.importantCharacter);
    }

    if (fogSampleTimer) {
      window.clearInterval(fogSampleTimer);
    }
    fogSampleTimer = window.setInterval(sampleFogNow, 500);

    return {
      ok: true,
      initialHomebrewItems: collectRelevantHomebrewItems(),
      fallbackPlayer: detectFallbackPlayer()
    };
  }

  async function stopRecording() {
    let sceneSnapshot = null;
    try {
      sceneSnapshot = await renderFogLockedSceneImage();
    } catch {
      sceneSnapshot = null;
    }

    const homebrewItems = collectRelevantHomebrewItems();
    isRecording = false;
    if (fogSampleTimer) {
      window.clearInterval(fogSampleTimer);
      fogSampleTimer = null;
    }
    clearImportantHalo();

    return {
      ok: true,
      sceneSnapshot,
      homebrewItems
    };
  }

  function attachFoundryHooksIfNeeded(main) {
    if (readyHookRegistered || main.gameReady) {
      return;
    }
    try {
      if (window.Hooks && typeof window.Hooks.once === 'function') {
        readyHookRegistered = true;
        window.Hooks.once('ready', () => {
          postSnapshot();
        });
      }
    } catch {
      // Hooks not ready yet
    }
  }

  function watchUntilReady() {
    const initial = postSnapshot();
    attachFoundryHooksIfNeeded(initial);

    if (initial.gameReady) {
      return;
    }

    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      const snap = postSnapshot();
      attachFoundryHooksIfNeeded(snap);
      if (snap.gameReady || attempts >= 12) {
        window.clearInterval(timer);
      }
    }, 500);
  }

  window.addEventListener('message', async (event) => {
    if (event.source !== window) return;
    if (!event.data || event.data.source !== ISOLATED_SOURCE) return;

    const { type, requestId } = event.data;

    if (type === 'FOUNDRY_MAIN_PING') {
      const snap = postSnapshot();
      attachFoundryHooksIfNeeded(snap);
      return;
    }

    if (type === 'GET_SCENE_TOKENS') {
      postToIsolated('FOUNDRY_RPC_RESPONSE', { tokens: getSceneTokens() }, requestId);
      return;
    }

    if (type === 'GET_SELECTED_TOKEN') {
      postToIsolated('FOUNDRY_RPC_RESPONSE', { token: getSelectedToken() }, requestId);
      return;
    }

    if (type === 'HIGHLIGHT_IMPORTANT_CHARACTER') {
      recordingConfig.importantCharacter = event.data.character || null;
      applyImportantHalo(recordingConfig.importantCharacter);
      postToIsolated('FOUNDRY_RPC_RESPONSE', { ok: true }, requestId);
      return;
    }

    if (type === 'START_FOUNDRY_RECORDING') {
      const result = startRecording(event.data.config);
      postToIsolated('FOUNDRY_RPC_RESPONSE', result, requestId);
      return;
    }

    if (type === 'SYNC_RECORDING_CONFIG') {
      const cfg = event.data.recording || {};
      if (!isRecording && cfg.id) {
        startRecording(cfg);
      } else {
        recordingConfig.importantCharacter = cfg.importantCharacter || null;
        recordingConfig.minFogDwellMs = Math.max(0, Number(cfg.minFogDwellMs ?? 2000));
        applyImportantHalo(recordingConfig.importantCharacter);
      }
      postToIsolated('FOUNDRY_RPC_RESPONSE', { ok: true }, requestId);
      return;
    }

    if (type === 'STOP_FOUNDRY_RECORDING') {
      const result = await stopRecording();
      postToIsolated('FOUNDRY_RPC_RESPONSE', result, requestId);
      return;
    }

    if (type === 'CAPTURE_SCENE_SNAPSHOT') {
      const sceneSnapshot = await renderFogLockedSceneImage();
      postToIsolated('FOUNDRY_RPC_RESPONSE', { sceneSnapshot }, requestId);
    }
  });

  if (hasAnyFoundryPresence()) {
    watchUntilReady();
  }
})();

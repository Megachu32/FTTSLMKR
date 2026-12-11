(() => {
  'use strict';

  const shared = globalThis.FoundryLoreShared;
  let activeTabId = null;
  let appState = null;
  let selectedHistoryId = null;
  let selectedSessionId = null;
  let timerInterval = null;
  let genTimerInterval = null;

  const urlParams = new URLSearchParams(window.location.search);
  const isFullView = urlParams.get('full') === '1';
  if (isFullView) {
    document.body.classList.add('full-view');
    const paramTabId = Number(urlParams.get('tabId'));
    if (Number.isFinite(paramTabId) && paramTabId > 0) {
      activeTabId = paramTabId;
    }
  }

  const els = {
    brandDot: document.getElementById('brand-dot'),
    statusPill: document.getElementById('status-pill'),
    expandBtn: document.getElementById('expand-btn'),
    tabBtns: Array.from(document.querySelectorAll('.tab-btn')),
    tabPanels: {
      record: document.getElementById('panel-record'),
      histories: document.getElementById('panel-histories'),
      settings: document.getElementById('panel-settings')
    },

    // Record tab
    statusTitle: document.getElementById('status-title'),
    statusSubtitle: document.getElementById('status-subtitle'),
    metaGrid: document.getElementById('meta-grid'),
    metaWorld: document.getElementById('meta-world'),
    metaScene: document.getElementById('meta-scene'),
    metaSystem: document.getElementById('meta-system'),
    metaUser: document.getElementById('meta-user'),
    recordHistorySelect: document.getElementById('record-history-select'),
    quickNewHistoryBtn: document.getElementById('quick-new-history-btn'),
    quickHistoryRow: document.getElementById('quick-history-row'),
    quickHistoryInput: document.getElementById('quick-history-input'),
    quickHistorySave: document.getElementById('quick-history-save'),
    importantCharSelect: document.getElementById('important-char-select'),
    useSelectedTokenBtn: document.getElementById('use-selected-token-btn'),
    clearImportantBtn: document.getElementById('clear-important-btn'),
    narratorHint: document.getElementById('narrator-hint'),
    recordToggleBtn: document.getElementById('record-toggle-btn'),
    recordTimer: document.getElementById('record-timer'),
    recordStats: document.getElementById('record-stats'),
    statChat: document.getElementById('stat-chat'),
    statCombat: document.getElementById('stat-combat'),
    statInteractions: document.getElementById('stat-interactions'),
    statHomebrew: document.getElementById('stat-homebrew'),
    statScenes: document.getElementById('stat-scenes'),
    recordingExtraActions: document.getElementById('recording-extra-actions'),
    snapSceneBtn: document.getElementById('snap-scene-btn'),
    recordFeedback: document.getElementById('record-feedback'),
    liveFeed: document.getElementById('live-feed'),

    // Histories tab
    historyManageSelect: document.getElementById('history-manage-select'),
    deleteHistoryBtn: document.getElementById('delete-history-btn'),
    newHistoryInput: document.getElementById('new-history-input'),
    createHistoryBtn: document.getElementById('create-history-btn'),
    sessionsList: document.getElementById('sessions-list'),
    sessionDetailCard: document.getElementById('session-detail-card'),
    detailTitle: document.getElementById('detail-title'),
    detailMeta: document.getElementById('detail-meta'),
    generateLoreBtn: document.getElementById('generate-lore-btn'),
    cancelLoreBtn: document.getElementById('cancel-lore-btn'),
    downloadPdfBtn: document.getElementById('download-pdf-btn'),
    openReaderBtn: document.getElementById('open-reader-btn'),
    detailProgressBox: document.getElementById('detail-progress-box'),
    detailProgressStage: document.getElementById('detail-progress-stage'),
    detailProgressTimer: document.getElementById('detail-progress-timer'),
    detailFeedback: document.getElementById('detail-feedback'),
    detailTale: document.getElementById('detail-tale'),
    detailAiImageWrap: document.getElementById('detail-ai-image-wrap'),
    detailKeyMomentsNote: document.getElementById('detail-key-moments-note'),
    detailKeyMoments: document.getElementById('detail-key-moments'),
    detailScenes: document.getElementById('detail-scenes'),
    detailInteractions: document.getElementById('detail-interactions'),
    detailChat: document.getElementById('detail-chat'),
    detailHomebrew: document.getElementById('detail-homebrew'),
    detailTruthBlock: document.getElementById('detail-truth-block'),
    detailTruth: document.getElementById('detail-truth'),
    deleteSessionBtn: document.getElementById('delete-session-btn'),

    // Settings tab
    setProvider: document.getElementById('set-provider'),
    setCustomUrlWrap: document.getElementById('set-custom-url-wrap'),
    setCustomUrl: document.getElementById('set-custom-url'),
    setApiKey: document.getElementById('set-api-key'),
    toggleKeyBtn: document.getElementById('toggle-key-btn'),
    setTextModel: document.getElementById('set-text-model'),
    setImageProvider: document.getElementById('set-image-provider'),
    setImageModelWrap: document.getElementById('set-image-model-wrap'),
    setImageModel: document.getElementById('set-image-model'),
    notegptSettingsWrap: document.getElementById('notegpt-settings-wrap'),
    setNotegptUrl: document.getElementById('set-notegpt-url'),
    toggleBridgeBtn: document.getElementById('toggle-bridge-btn'),
    checkBridgeBtn: document.getElementById('check-bridge-btn'),
    bridgeStatus: document.getElementById('bridge-status'),
    extIdDisplay: document.getElementById('ext-id-display'),
    copyExtIdBtn: document.getElementById('copy-ext-id-btn'),
    setNotegptModel: document.getElementById('set-notegpt-model'),
    setNotegptAspect: document.getElementById('set-notegpt-aspect'),
    setNotegptMode: document.getElementById('set-notegpt-mode'),
    setNotegptPrefix: document.getElementById('set-notegpt-prefix'),
    setNotegptSuffix: document.getElementById('set-notegpt-suffix'),
    setNotegptUseRef: document.getElementById('set-notegpt-use-ref'),
    setNotegptEnhance: document.getElementById('set-notegpt-enhance'),
    setTone: document.getElementById('set-tone'),
    setFogDwell: document.getElementById('set-fog-dwell'),
    setUseRagTruth: document.getElementById('set-use-rag-truth'),
    setAutoGenerate: document.getElementById('set-auto-generate'),
    setGenerateImages: document.getElementById('set-generate-images'),
    saveSettingsBtn: document.getElementById('save-settings-btn'),
    settingsFeedback: document.getElementById('settings-feedback'),
    accessLogList: document.getElementById('access-log-list'),
    clearLogsBtn: document.getElementById('clear-logs-btn')
  };

  if (isFullView) {
    els.expandBtn.classList.add('hidden');
  }

  function showFeedback(el, text, isError = false) {
    if (!text) {
      el.classList.add('hidden');
      return;
    }
    el.textContent = text;
    el.className = `feedback-msg${isError ? ' error' : ''}`;
    el.classList.remove('hidden');
  }

  function switchTab(tabName) {
    for (const btn of els.tabBtns) {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    }
    for (const [name, panel] of Object.entries(els.tabPanels)) {
      panel.classList.toggle('active', name === tabName);
    }
  }

  function renderFoundryStatus() {
    const state = appState?.state;
    const isRec = Boolean(appState?.activeRecording);
    const isFoundry = Boolean(state && state.isFoundry);
    const phase = state?.phase || 'none';

    els.brandDot.className = 'brand-dot';
    els.statusPill.className = 'status-pill';

    if (isRec) {
      els.brandDot.classList.add('is-recording');
      els.statusPill.classList.add('is-recording');
      els.statusPill.textContent = 'Recording';
    } else if (!isFoundry) {
      els.statusPill.textContent = 'Not Accessed';
    } else if (phase === 'game-ready') {
      els.brandDot.classList.add('is-ready');
      els.statusPill.classList.add('is-ready');
      els.statusPill.textContent = 'Accessed';
    } else if (phase === 'game-loading') {
      els.brandDot.classList.add('is-loading');
      els.statusPill.classList.add('is-loading');
      els.statusPill.textContent = 'Loading';
    } else {
      els.brandDot.classList.add('is-vtt');
      els.statusPill.classList.add('is-vtt');
      els.statusPill.textContent = 'Accessed';
    }

    if (!isFoundry) {
      els.statusTitle.textContent = 'Not a Foundry VTT page';
      els.statusSubtitle.textContent = 'Open an active Foundry VTT game tab to record.';
      els.metaGrid.classList.add('hidden');
    } else {
      els.statusTitle.textContent = state.worldTitle ? `Accessed: ${state.worldTitle}` : 'Accessed Foundry VTT';
      els.statusSubtitle.textContent = `${phase} • ${state.host || ''}`;
      els.metaWorld.textContent = state.worldTitle || '-';
      els.metaScene.textContent = state.sceneName || '-';
      els.metaSystem.textContent = state.systemTitle || state.systemId || '-';
      els.metaUser.textContent = state.userName ? (state.isGM ? `${state.userName} (GM)` : state.userName) : '-';
      els.metaGrid.classList.remove('hidden');
    }

    const canStart = isFoundry && phase === 'game-ready';
    els.recordToggleBtn.disabled = !isRec && !canStart;
  }

  function renderHistorySelectors() {
    const histories = appState?.histories || [];
    const activeId = appState?.activeHistoryId || '';
    if (!selectedHistoryId || !histories.some((h) => h.id === selectedHistoryId)) {
      selectedHistoryId = activeId || histories[0]?.id || null;
    }

    const fillSelect = (selectEl, chosenId) => {
      selectEl.innerHTML = '';
      if (histories.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = '(No histories yet — click + New)';
        selectEl.appendChild(opt);
        return;
      }
      for (const h of histories) {
        const opt = document.createElement('option');
        opt.value = h.id;
        opt.textContent = `${h.name} (${h.sessions?.length || 0})`;
        if (h.id === chosenId) opt.selected = true;
        selectEl.appendChild(opt);
      }
    };

    fillSelect(els.recordHistorySelect, activeId);
    fillSelect(els.historyManageSelect, selectedHistoryId);
    els.deleteHistoryBtn.disabled = histories.length === 0;
  }

  function renderImportantCharacterSelect(force = true) {
    if (!force && document.activeElement === els.importantCharSelect) {
      return;
    }

    const tokens = appState?.sceneTokens || [];
    const currentImp =
      appState?.activeRecording?.importantCharacter ??
      appState?.selectedImportantCharacter ??
      null;
    const matched = shared.findMatchingToken(tokens, currentImp);

    els.importantCharSelect.innerHTML = '';
    const defOpt = document.createElement('option');
    defOpt.value = '';
    defOpt.textContent = 'Default (First Joined Player)';
    els.importantCharSelect.appendChild(defOpt);

    for (const t of tokens) {
      const opt = document.createElement('option');
      opt.value = JSON.stringify(t);
      const labelName = t.tokenName && t.tokenName !== t.actorName
        ? `${t.actorName} — ${t.tokenName}`
        : t.actorName;
      opt.textContent = `${labelName}${t.isPlayerOwned ? ' (Player)' : ' (NPC)'}`;
      if (matched && matched.tokenId === t.tokenId) {
        opt.selected = true;
      }
      els.importantCharSelect.appendChild(opt);
    }

    if (currentImp) {
      const povName = currentImp.tokenName && currentImp.tokenName !== currentImp.actorName
        ? `${currentImp.actorName} (${currentImp.tokenName})`
        : (currentImp.actorName || currentImp.tokenName);
      els.narratorHint.textContent = `Narrator POV: ${povName}`;
    } else if (appState?.activeRecording?.firstJoinedPlayer) {
      const p = appState.activeRecording.firstJoinedPlayer;
      els.narratorHint.textContent = `Narrator POV: ${p.characterName || p.userName} (first joined)`;
    } else {
      els.narratorHint.textContent = 'Defaults to first player joined after recording starts';
    }
  }

  function renderRecordingBox() {
    const rec = appState?.activeRecording;
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }

    if (!rec) {
      els.recordToggleBtn.textContent = 'Start Record';
      els.recordToggleBtn.classList.remove('recording');
      els.recordTimer.textContent = '00:00';
      els.recordStats.classList.add('hidden');
      els.recordingExtraActions.classList.add('hidden');
      els.liveFeed.innerHTML = '<li class="muted-empty">Start recording on an active Foundry game to capture chat, combat, and homebrew events.</li>';
      return;
    }

    els.recordToggleBtn.textContent = 'Stop Record';
    els.recordToggleBtn.classList.add('recording');
    els.recordToggleBtn.disabled = false;
    els.recordStats.classList.remove('hidden');
    els.recordingExtraActions.classList.remove('hidden');

    const updateTimer = () => {
      els.recordTimer.textContent = shared.formatDurationShort(Date.now() - rec.startedAt);
    };
    updateTimer();
    timerInterval = setInterval(updateTimer, 1000);

    els.statChat.textContent = String(rec.chatMessages?.length || 0);
    els.statCombat.textContent = String(rec.combatEvents?.length || 0);
    els.statInteractions.textContent = String(rec.interactions?.length || 0);
    els.statHomebrew.textContent = String(Object.keys(rec.homebrewItems || {}).length);
    els.statScenes.textContent = String(Object.keys(rec.scenes || {}).length);

    const combined = [
      ...(rec.chatMessages || []).map((c) => ({ ts: c.timestamp, text: c.summary })),
      ...(rec.combatEvents || []).map((e) => ({ ts: e.timestamp, text: e.summary })),
      ...Object.values(rec.homebrewItems || {}).map((i) => ({ ts: i.updatedAt, text: `Item: ${i.shortLine}` }))
    ]
      .sort((a, b) => b.ts - a.ts)
      .slice(0, 25);

    els.liveFeed.innerHTML = '';
    if (combined.length === 0) {
      els.liveFeed.innerHTML = '<li class="muted-empty">Recording active — waiting for chat, combat, or exploration...</li>';
    } else {
      for (const item of combined) {
        const li = document.createElement('li');
        li.textContent = `[${shared.formatTimeShort(item.ts)}] ${item.text}`;
        els.liveFeed.appendChild(li);
      }
    }
  }

  function renderHistoriesTab() {
    const histories = appState?.histories || [];
    const currentHistory = histories.find((h) => h.id === selectedHistoryId) || null;
    const sessions = currentHistory?.sessions || [];

    els.sessionsList.innerHTML = '';
    if (!currentHistory) {
      els.sessionsList.innerHTML = '<div class="muted-empty">Create a history above to organize recordings.</div>';
      els.sessionDetailCard.classList.add('hidden');
      return;
    }

    if (sessions.length === 0) {
      els.sessionsList.innerHTML = '<div class="muted-empty">No recordings saved in this history yet.</div>';
      els.sessionDetailCard.classList.add('hidden');
      return;
    }

    if (!selectedSessionId || !sessions.some((s) => s.id === selectedSessionId)) {
      selectedSessionId = sessions[0].id;
    }

    for (const sess of sessions) {
      const div = document.createElement('div');
      div.className = `session-item${sess.id === selectedSessionId ? ' active' : ''}`;
      div.addEventListener('click', () => {
        selectedSessionId = sess.id;
        renderHistoriesTab();
      });

      const left = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'session-name';
      title.textContent = `${sess.worldTitle || 'Session'} (${shared.formatTimeShort(sess.startedAt)})`;

      const sub = document.createElement('div');
      sub.className = 'session-sub';
      sub.textContent = `POV: ${sess.narrator?.name || 'Chronicler'} • ${sess.chatMessages?.length || 0} chat • ${Object.keys(sess.scenes || {}).length} scenes`;

      left.appendChild(title);
      left.appendChild(sub);

      const right = document.createElement('div');
      right.className = 'session-right';

      const badge = document.createElement('span');
      badge.className = 'status-pill';
      badge.textContent = sess.generationStatus === 'generating'
        ? 'Writing...'
        : sess.tale ? 'Tale Ready' : 'Raw';

      const trashBtn = document.createElement('button');
      trashBtn.type = 'button';
      trashBtn.className = 'session-trash-btn';
      trashBtn.title = 'Delete this recorded session';
      trashBtn.textContent = '🗑';

      let hoverTimer = null;
      let confirmDelete = false;
      let confirmTimer = null;

      div.addEventListener('mouseenter', () => {
        if (hoverTimer) clearTimeout(hoverTimer);
        hoverTimer = setTimeout(() => {
          div.classList.add('trash-ready');
        }, 3000);
      });

      div.addEventListener('mouseleave', () => {
        if (hoverTimer) {
          clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        if (confirmTimer) {
          clearTimeout(confirmTimer);
          confirmTimer = null;
        }
        confirmDelete = false;
        trashBtn.textContent = '🗑';
        div.classList.remove('trash-ready');
      });

      trashBtn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        if (!confirmDelete) {
          confirmDelete = true;
          trashBtn.textContent = 'Confirm?';
          if (confirmTimer) clearTimeout(confirmTimer);
          confirmTimer = setTimeout(() => {
            confirmDelete = false;
            trashBtn.textContent = '🗑';
          }, 4000);
          return;
        }
        const res = await chrome.runtime.sendMessage({
          type: 'DELETE_SESSION',
          historyId: currentHistory.id,
          sessionId: sess.id
        });
        if (res?.ok) {
          appState.histories = res.histories;
          if (selectedSessionId === sess.id) {
            selectedSessionId = null;
          }
          renderHistorySelectors();
          renderHistoriesTab();
        }
      });

      right.appendChild(badge);
      right.appendChild(trashBtn);

      const hoverBar = document.createElement('div');
      hoverBar.className = 'session-hover-bar';

      div.appendChild(left);
      div.appendChild(right);
      div.appendChild(hoverBar);
      els.sessionsList.appendChild(div);
    }

    const activeSess = sessions.find((s) => s.id === selectedSessionId);
    if (!activeSess) {
      els.sessionDetailCard.classList.add('hidden');
      return;
    }

    detailDeleteArmed = false;
    if (detailDeleteConfirmTimer) {
      clearTimeout(detailDeleteConfirmTimer);
      detailDeleteConfirmTimer = null;
    }
    els.deleteSessionBtn.textContent = 'Delete Session';

    els.sessionDetailCard.classList.remove('hidden');
    els.detailTitle.textContent = `${activeSess.worldTitle || 'Recorded Session'} • ${shared.formatDurationShort(activeSess.durationMs)}`;
    els.detailMeta.textContent = `Narrator: ${activeSess.narrator?.label || 'Chronicler'}`;

    if (genTimerInterval) {
      clearInterval(genTimerInterval);
      genTimerInterval = null;
    }

    if (activeSess.generationStatus === 'generating') {
      els.generateLoreBtn.disabled = true;
      els.generateLoreBtn.textContent = 'Generating...';
      els.cancelLoreBtn.classList.remove('hidden');
      els.cancelLoreBtn.disabled = false;
      els.cancelLoreBtn.textContent = 'Cancel';
      els.detailProgressBox.classList.remove('hidden');
      els.detailProgressStage.textContent = activeSess.generationStage || 'Starting generation...';
      const genStart = activeSess.generationStartedAt || Date.now();
      const updateGenTimer = () => {
        els.detailProgressTimer.textContent = shared.formatDurationShort(Date.now() - genStart);
      };
      updateGenTimer();
      genTimerInterval = setInterval(updateGenTimer, 1000);
      showFeedback(els.detailFeedback, '');
    } else {
      els.generateLoreBtn.disabled = false;
      els.generateLoreBtn.textContent = activeSess.tale ? 'Regenerate Tale' : 'Generate Tale & Image';
      els.cancelLoreBtn.classList.add('hidden');
      els.detailProgressBox.classList.add('hidden');
      if (activeSess.generationError) {
        showFeedback(els.detailFeedback, activeSess.generationError, activeSess.generationError !== 'Generation cancelled.');
      } else {
        showFeedback(els.detailFeedback, '');
      }
    }

    els.detailTale.textContent = activeSess.tale || 'No tale generated yet. Add your API key in Settings and click "Generate Tale & Image".';

    els.detailAiImageWrap.innerHTML = '';
    if (activeSess.generatedImage) {
      const img = document.createElement('img');
      img.src = activeSess.generatedImage;
      img.alt = 'AI session illustration';
      els.detailAiImageWrap.appendChild(img);
      els.detailAiImageWrap.classList.remove('hidden');
    } else {
      els.detailAiImageWrap.classList.add('hidden');
    }

    // Key Moments (auto-scored salience)
    const computedMoments = shared.scoreAndExtractKeyMoments(activeSess, 18);
    const moments = Array.isArray(activeSess.keyMoments) && activeSess.keyMoments.length > 0
      ? activeSess.keyMoments
      : computedMoments.keyMoments;
    const fillerCount = typeof activeSess.filteredFillerCount === 'number'
      ? activeSess.filteredFillerCount
      : computedMoments.filteredFillerCount;

    els.detailKeyMomentsNote.textContent = moments.length > 0
      ? `Selected ${moments.length} high-salience beats (${fillerCount} routine turn/move lines filtered)`
      : 'No key moments scored yet.';
    els.detailKeyMoments.innerHTML = '';
    if (moments.length === 0) {
      els.detailKeyMoments.innerHTML = '<li class="muted-empty">No key moments recorded.</li>';
    } else {
      for (const m of moments) {
        const li = document.createElement('li');
        const reasonStr = Array.isArray(m.reasons) && m.reasons.length > 0 ? ` (${m.reasons.join(', ')})` : '';
        li.textContent = `[★${m.score}] [${shared.formatTimeShort(m.timestamp)}] ${m.summary}${reasonStr}`;
        els.detailKeyMoments.appendChild(li);
      }
    }

    // Scene Fog-of-War snapshots
    els.detailScenes.innerHTML = '';
    const sceneList = Object.values(activeSess.scenes || {});
    if (sceneList.length === 0) {
      els.detailScenes.innerHTML = '<div class="muted-empty">No battlemap scenes captured.</div>';
    } else {
      for (const sc of sceneList) {
        const card = document.createElement('div');
        card.className = 'scene-card';
        if (sc.imageDataUrl) {
          const img = document.createElement('img');
          img.src = sc.imageDataUrl;
          img.alt = sc.sceneName;
          card.appendChild(img);
        }
        const cap = document.createElement('div');
        cap.className = 'scene-caption';
        cap.textContent = `${sc.sceneName} • Player-seen fog coverage: ${sc.stats?.coveragePercent ?? 0}% (${sc.stats?.verifiedVantages ?? 0} verified vantage points)`;
        card.appendChild(cap);
        els.detailScenes.appendChild(card);
      }
    }

    // Interactions & Combat
    els.detailInteractions.innerHTML = '';
    const interLines = activeSess.interactionSummary || [];
    const combatLines = (activeSess.combatEvents || []).map((e) => `[${shared.formatTimeShort(e.timestamp)}] ${e.summary}`);
    const combinedCombat = [...interLines.map((l) => `Interaction: ${l}`), ...combatLines];
    if (combinedCombat.length === 0) {
      els.detailInteractions.innerHTML = '<li class="muted-empty">No combat or interactions recorded.</li>';
    } else {
      for (const line of combinedCombat) {
        const li = document.createElement('li');
        li.textContent = line;
        els.detailInteractions.appendChild(li);
      }
    }

    // Chat History
    els.detailChat.innerHTML = '';
    const chats = activeSess.chatMessages || [];
    if (chats.length === 0) {
      els.detailChat.innerHTML = '<li class="muted-empty">No chat messages recorded.</li>';
    } else {
      for (const c of chats) {
        const li = document.createElement('li');
        li.textContent = `[${shared.formatTimeShort(c.timestamp)}] ${c.summary}`;
        els.detailChat.appendChild(li);
      }
    }

    // Homebrew Items
    els.detailHomebrew.innerHTML = '';
    const items = Object.values(activeSess.homebrewItems || {});
    if (items.length === 0) {
      els.detailHomebrew.innerHTML = '<li class="muted-empty">No custom or homebrew items captured.</li>';
    } else {
      for (const item of items) {
        const li = document.createElement('li');
        li.textContent = `${item.shortLine}${item.description ? ` — ${item.description}` : ''}`;
        els.detailHomebrew.appendChild(li);
      }
    }

    if (activeSess.ragTruthContext) {
      els.detailTruth.textContent = activeSess.ragTruthContext;
      els.detailTruthBlock.classList.remove('hidden');
    } else {
      els.detailTruthBlock.classList.add('hidden');
    }
  }

  function updateImageProviderVisibility() {
    const useNotegpt = els.setImageProvider.value === 'notegpt';
    els.notegptSettingsWrap.classList.toggle('hidden', !useNotegpt);
    els.setImageModelWrap.classList.toggle('hidden', useNotegpt);
  }

  function updateProviderHints() {
    const p = els.setProvider.value;
    els.setCustomUrlWrap.classList.toggle('hidden', p !== 'custom' && p !== 'claude-cli' && p !== 'codex-cli');
    if (p === 'codex-cli') {
      els.setCustomUrl.placeholder = 'https://agentrouter.org/v1 (or https://co.agentrouter.org/v1)';
      els.setApiKey.placeholder = 'AgentRouter sk-... token';
      els.setTextModel.placeholder = 'gpt-6.2-astra or gpt-6.2-sol';
    } else if (p === 'agy-cli') {
      els.setApiKey.placeholder = 'Not required for Agy CLI (uses your agy login)';
      els.setTextModel.placeholder = 'Optional agy model (blank = agy default)';
    } else if (p === 'claude-cli') {
      els.setCustomUrl.placeholder = 'https://agentrouter.org (or blank to use existing Claude CLI config)';
      els.setApiKey.placeholder = 'Optional AgentRouter sk-... token (or blank if already configured)';
      els.setTextModel.placeholder = 'Optional model name (leave blank for Claude Code default)';
    } else if (p === 'rag') {
      els.setApiKey.placeholder = 'Optional Cohere API key (leave blank for free local FAISS)';
      els.setTextModel.placeholder = 'Not required for Local RAG';
    } else {
      els.setCustomUrl.placeholder = 'https://api.openai.com/v1';
      els.setApiKey.placeholder = 'sk-... or AIza...';
      els.setTextModel.placeholder = 'gpt-4o-mini / gemini-3.8-flash';
    }
  }

  function renderSettingsTab() {
    const s = appState?.aiSettings || shared.DEFAULT_AI_SETTINGS;
    els.setProvider.value = s.provider || 'openai';
    updateProviderHints();
    els.setCustomUrl.value = s.customBaseUrl || '';
    els.setApiKey.value = s.apiKey || '';
    els.setTextModel.value = s.textModel || '';
    els.setImageProvider.value = s.imageProvider || 'notegpt';
    els.setImageModel.value = s.imageModel || '';
    els.setNotegptUrl.value = s.notegptUrl || 'http://127.0.0.1:38421';
    if (els.extIdDisplay) {
      els.extIdDisplay.value = chrome.runtime?.id || '';
    }
    els.setNotegptModel.value = s.notegptModel || 'gpt2';
    els.setNotegptAspect.value = s.notegptAspectRatio || '16:9';
    els.setNotegptMode.value = s.notegptPromptMode || 'file';
    els.setNotegptPrefix.value = s.notegptPrefix || '';
    els.setNotegptSuffix.value = s.notegptSuffix || '';
    els.setNotegptUseRef.checked = s.notegptUseSceneRef !== false;
    els.setNotegptEnhance.checked = Boolean(s.notegptEnhance);
    updateImageProviderVisibility();
    els.setTone.value = s.tone || 'humane-novel';
    els.setFogDwell.value = String(s.minFogDwellSeconds ?? 2.0);
    els.setUseRagTruth.checked = s.useRagTruth !== false;
    els.setAutoGenerate.checked = Boolean(s.autoGenerateOnStop);
    els.setGenerateImages.checked = Boolean(s.generateImages);

    const logs = appState?.logs || [];
    els.accessLogList.innerHTML = '';
    if (logs.length === 0) {
      els.accessLogList.innerHTML = '<li class="muted-empty">No Foundry access events logged yet.</li>';
    } else {
      for (const entry of logs) {
        const li = document.createElement('li');
        li.textContent = `[${shared.formatTimeShort(entry.timestamp)}] ${entry.message}`;
        els.accessLogList.appendChild(li);
      }
    }
  }

  function renderAll() {
    renderFoundryStatus();
    renderHistorySelectors();
    renderImportantCharacterSelect();
    renderRecordingBox();
    renderHistoriesTab();
    renderSettingsTab();
  }

  async function refreshState() {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!isFullView || activeTabId === null) {
      activeTabId = activeTab?.id ?? null;
    }
    appState = await chrome.runtime.sendMessage({
      type: 'GET_APP_STATE',
      tabId: activeTabId
    });
    renderAll();
  }

  function updateBridgeUiState(res, customError = null) {
    if (els.extIdDisplay && (res?.extensionId || chrome.runtime?.id)) {
      els.extIdDisplay.value = res?.extensionId || chrome.runtime.id;
    }
    if (customError) {
      els.toggleBridgeBtn.dataset.running = 'false';
      els.toggleBridgeBtn.textContent = 'Turn On Bridge';
      els.bridgeStatus.textContent = customError;
      return;
    }
    if (res?.ok) {
      els.toggleBridgeBtn.dataset.running = 'true';
      els.toggleBridgeBtn.textContent = 'Turn Off Bridge';
      const modeLabel = res.managed ? 'auto-managed' : 'manual';
      const pidLabel = res.pid ? `, PID ${res.pid}` : '';
      const missingNote = res.scriptExists === false ? ' (warning: notegpt.py not found)' : '';
      els.bridgeStatus.textContent = `Running (${modeLabel}${pidLabel})${missingNote}`;
    } else {
      els.toggleBridgeBtn.dataset.running = 'false';
      els.toggleBridgeBtn.textContent = 'Turn On Bridge';
      els.bridgeStatus.textContent = res?.error
        ? `Offline — ${res.error}`
        : 'Offline — click Turn On Bridge, or it auto-starts on Generate / PDF';
    }
  }

  async function refreshBridgeStatus() {
    const res = await chrome.runtime.sendMessage({
      type: 'CHECK_NOTEGPT_BRIDGE',
      url: els.setNotegptUrl.value.trim()
    });
    updateBridgeUiState(res);
    return res;
  }

  // Event listeners
  for (const btn of els.tabBtns) {
    btn.addEventListener('click', () => {
      switchTab(btn.dataset.tab);
      if (btn.dataset.tab === 'settings') {
        refreshBridgeStatus().catch(() => {});
      }
    });
  }

  els.expandBtn.addEventListener('click', () => {
    const query = activeTabId ? `?full=1&tabId=${activeTabId}` : '?full=1';
    chrome.tabs.create({ url: chrome.runtime.getURL(`src/popup.html${query}`) });
  });

  els.quickNewHistoryBtn.addEventListener('click', () => {
    els.quickHistoryRow.classList.toggle('hidden');
    els.quickHistoryInput.focus();
  });

  els.quickHistorySave.addEventListener('click', async () => {
    const name = els.quickHistoryInput.value.trim();
    if (!name) return;
    const res = await chrome.runtime.sendMessage({ type: 'CREATE_HISTORY', name });
    appState.histories = res.histories;
    appState.activeHistoryId = res.activeHistoryId;
    selectedHistoryId = res.activeHistoryId;
    els.quickHistoryInput.value = '';
    els.quickHistoryRow.classList.add('hidden');
    renderHistorySelectors();
    renderHistoriesTab();
  });

  els.recordHistorySelect.addEventListener('change', async () => {
    const historyId = els.recordHistorySelect.value;
    if (!historyId) return;
    await chrome.runtime.sendMessage({ type: 'SELECT_HISTORY', historyId });
    appState.activeHistoryId = historyId;
    selectedHistoryId = historyId;
    renderHistorySelectors();
    renderHistoriesTab();
  });

  els.historyManageSelect.addEventListener('change', () => {
    selectedHistoryId = els.historyManageSelect.value || null;
    selectedSessionId = null;
    renderHistoriesTab();
  });

  els.createHistoryBtn.addEventListener('click', async () => {
    const name = els.newHistoryInput.value.trim();
    if (!name) return;
    const res = await chrome.runtime.sendMessage({ type: 'CREATE_HISTORY', name });
    appState.histories = res.histories;
    appState.activeHistoryId = res.activeHistoryId;
    selectedHistoryId = res.activeHistoryId;
    selectedSessionId = null;
    els.newHistoryInput.value = '';
    renderHistorySelectors();
    renderHistoriesTab();
  });

  els.deleteHistoryBtn.addEventListener('click', async () => {
    if (!selectedHistoryId) return;
    const res = await chrome.runtime.sendMessage({ type: 'DELETE_HISTORY', historyId: selectedHistoryId });
    appState.histories = res.histories;
    appState.activeHistoryId = res.activeHistoryId;
    selectedHistoryId = res.activeHistoryId;
    selectedSessionId = null;
    renderHistorySelectors();
    renderHistoriesTab();
  });

  els.importantCharSelect.addEventListener('change', async () => {
    const raw = els.importantCharSelect.value;
    const character = raw ? JSON.parse(raw) : null;
    appState.selectedImportantCharacter = character;
    if (appState.activeRecording) {
      appState.activeRecording.importantCharacter = character;
    }
    renderImportantCharacterSelect(true);
    await chrome.runtime.sendMessage({
      type: 'SET_IMPORTANT_CHARACTER',
      tabId: activeTabId,
      character
    });
  });

  els.useSelectedTokenBtn.addEventListener('click', async () => {
    const res = await chrome.runtime.sendMessage({
      type: 'SET_IMPORTANT_CHARACTER',
      tabId: activeTabId,
      fromSelected: true
    });
    if (!res?.ok) {
      showFeedback(els.recordFeedback, res?.error || 'Could not read selected token.', true);
      return;
    }
    appState.selectedImportantCharacter = res.character;
    if (appState.activeRecording) {
      appState.activeRecording.importantCharacter = res.character;
    }
    showFeedback(els.recordFeedback, `Highlighted "${res.character.tokenName || res.character.actorName}" as Narrator!`);
    renderImportantCharacterSelect(true);
  });

  els.clearImportantBtn.addEventListener('click', async () => {
    appState.selectedImportantCharacter = null;
    if (appState.activeRecording) {
      appState.activeRecording.importantCharacter = null;
    }
    renderImportantCharacterSelect(true);
    await chrome.runtime.sendMessage({
      type: 'SET_IMPORTANT_CHARACTER',
      tabId: activeTabId,
      character: null
    });
  });

  els.recordToggleBtn.addEventListener('click', async () => {
    showFeedback(els.recordFeedback, '');
    if (!appState?.activeRecording) {
      const rawImp = els.importantCharSelect.value;
      const importantCharacter = rawImp ? JSON.parse(rawImp) : null;
      const res = await chrome.runtime.sendMessage({
        type: 'START_RECORDING',
        tabId: activeTabId,
        historyId: els.recordHistorySelect.value || appState.activeHistoryId,
        importantCharacter
      });
      if (!res?.ok) {
        showFeedback(els.recordFeedback, res?.error || 'Could not start recording.', true);
        return;
      }
      appState.activeRecording = res.activeRecording;
      appState.histories = res.histories;
      appState.activeHistoryId = res.activeHistoryId;
      selectedHistoryId = res.activeHistoryId;
      renderAll();
    } else {
      els.recordToggleBtn.disabled = true;
      els.recordToggleBtn.textContent = 'Stopping...';
      const res = await chrome.runtime.sendMessage({ type: 'STOP_RECORDING' });
      if (!res?.ok) {
        showFeedback(els.recordFeedback, res?.error || 'Could not stop recording.', true);
        els.recordToggleBtn.disabled = false;
        return;
      }
      appState.activeRecording = null;
      appState.histories = res.histories;
      selectedHistoryId = res.historyId;
      selectedSessionId = res.session?.id || null;
      renderAll();
      switchTab('histories');
    }
  });

  els.snapSceneBtn.addEventListener('click', async () => {
    const res = await chrome.runtime.sendMessage({ type: 'CAPTURE_SCENE_NOW', tabId: activeTabId });
    if (res?.ok) {
      showFeedback(els.recordFeedback, `Captured fog-locked scene (${res.sceneSnapshot.stats?.coveragePercent ?? 0}% seen).`);
      await refreshState();
    } else {
      showFeedback(els.recordFeedback, res?.error || 'Scene capture failed.', true);
    }
  });

  els.generateLoreBtn.addEventListener('click', async () => {
    if (!selectedHistoryId || !selectedSessionId) return;
    els.generateLoreBtn.disabled = true;
    els.cancelLoreBtn.classList.remove('hidden');
    els.detailProgressBox.classList.remove('hidden');
    els.detailProgressStage.textContent = 'Starting generation...';
    showFeedback(els.detailFeedback, '');
    const res = await chrome.runtime.sendMessage({
      type: 'GENERATE_SESSION_LORE',
      historyId: selectedHistoryId,
      sessionId: selectedSessionId
    });
    await refreshState();
    if (res && !res.ok && !res.cancelled) {
      showFeedback(els.detailFeedback, res.error || 'Generation failed.', true);
    }
  });

  let detailDeleteConfirmTimer = null;
  let detailDeleteArmed = false;

  els.deleteSessionBtn.addEventListener('click', async () => {
    if (!selectedHistoryId || !selectedSessionId) return;
    if (!detailDeleteArmed) {
      detailDeleteArmed = true;
      els.deleteSessionBtn.textContent = 'Confirm Delete?';
      if (detailDeleteConfirmTimer) clearTimeout(detailDeleteConfirmTimer);
      detailDeleteConfirmTimer = setTimeout(() => {
        detailDeleteArmed = false;
        els.deleteSessionBtn.textContent = 'Delete Session';
      }, 4000);
      return;
    }

    detailDeleteArmed = false;
    els.deleteSessionBtn.textContent = 'Delete Session';
    const res = await chrome.runtime.sendMessage({
      type: 'DELETE_SESSION',
      historyId: selectedHistoryId,
      sessionId: selectedSessionId
    });
    if (res?.ok) {
      appState.histories = res.histories;
      selectedSessionId = null;
      renderHistorySelectors();
      renderHistoriesTab();
    }
  });

  els.cancelLoreBtn.addEventListener('click', async () => {
    if (!selectedHistoryId || !selectedSessionId) return;
    els.cancelLoreBtn.disabled = true;
    els.cancelLoreBtn.textContent = 'Cancelling...';
    els.detailProgressStage.textContent = 'Cancelling...';
    await chrome.runtime.sendMessage({
      type: 'CANCEL_SESSION_LORE',
      historyId: selectedHistoryId,
      sessionId: selectedSessionId
    });
    await refreshState();
  });

  els.openReaderBtn.addEventListener('click', () => {
    if (!selectedHistoryId || !selectedSessionId) return;
    const url = chrome.runtime.getURL(
      `src/storybook.html?historyId=${encodeURIComponent(selectedHistoryId)}&sessionId=${encodeURIComponent(selectedSessionId)}`
    );
    chrome.tabs.create({ url });
  });

  els.downloadPdfBtn.addEventListener('click', async () => {
    if (!selectedHistoryId || !selectedSessionId) return;
    const hist = (appState?.histories || []).find((h) => h.id === selectedHistoryId);
    const sess = hist?.sessions?.find((s) => s.id === selectedSessionId);
    if (!sess) return;

    els.downloadPdfBtn.disabled = true;
    els.downloadPdfBtn.textContent = 'Exporting...';
    showFeedback(els.detailFeedback, '');
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'EXPORT_SESSION_PDF',
        session: sess
      });
      if (!res?.ok || !res?.pdfDataUrl) {
        throw new Error(res?.error || 'PDF bridge offline');
      }
      const a = document.createElement('a');
      a.href = res.pdfDataUrl;
      a.download = res.filename || 'foundry_chronicle.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
      showFeedback(els.detailFeedback, `Downloaded ${res.filename} (${res.pages} page${res.pages === 1 ? '' : 's'}).`);
    } catch (err) {
      showFeedback(els.detailFeedback, `${err?.message || 'PDF export failed'} — opening Reader View to Print/Save PDF.`, true);
      const url = chrome.runtime.getURL(
        `src/storybook.html?historyId=${encodeURIComponent(selectedHistoryId)}&sessionId=${encodeURIComponent(selectedSessionId)}`
      );
      chrome.tabs.create({ url });
    } finally {
      els.downloadPdfBtn.disabled = false;
      els.downloadPdfBtn.textContent = 'Download PDF';
    }
  });

  els.setProvider.addEventListener('change', () => {
    const p = els.setProvider.value;
    updateProviderHints();
    if (p === 'codex-cli') {
      if (!els.setCustomUrl.value || els.setCustomUrl.value === 'https://api.openai.com/v1') {
        els.setCustomUrl.value = 'https://agentrouter.org/v1';
      }
      if (!els.setTextModel.value || els.setTextModel.value === 'gpt-4o-mini' || els.setTextModel.value === 'gemini-3.8-flash') {
        els.setTextModel.value = 'gpt-6.2-astra';
      }
    } else if (p === 'agy-cli') {
      if (els.setTextModel.value === 'gpt-4o-mini' || els.setTextModel.value === 'gemini-3.8-flash' || els.setTextModel.value === 'gpt-6.2-astra') {
        els.setTextModel.value = '';
      }
    } else if (p === 'claude-cli') {
      if (!els.setCustomUrl.value || els.setCustomUrl.value === 'https://api.openai.com/v1') {
        els.setCustomUrl.value = 'https://agentrouter.org';
      }
      if (els.setTextModel.value === 'gpt-4o-mini' || els.setTextModel.value === 'gemini-3.8-flash') {
        els.setTextModel.value = '';
      }
    } else if (p === 'gemini') {
      if (!els.setTextModel.value || els.setTextModel.value.startsWith('gpt-') || els.setTextModel.value === 'gemini-2.5-flash') {
        els.setTextModel.value = 'gemini-3.8-flash';
      }
      if (!els.setImageModel.value || els.setImageModel.value === 'dall-e-3' || els.setImageModel.value === 'gpt-image-1') {
        els.setImageModel.value = 'imagen-3.0-generate-002';
      }
    } else if (p === 'openai') {
      if (!els.setTextModel.value || els.setTextModel.value.startsWith('gemini-')) {
        els.setTextModel.value = 'gpt-4o-mini';
      }
      if (!els.setImageModel.value || els.setImageModel.value.startsWith('imagen-') || els.setImageModel.value.startsWith('gemini-')) {
        els.setImageModel.value = 'dall-e-3';
      }
    }
  });

  els.setImageProvider.addEventListener('change', updateImageProviderVisibility);

  els.toggleBridgeBtn.addEventListener('click', async () => {
    const isRunning = els.toggleBridgeBtn.dataset.running === 'true';
    const bridgeUrl = els.setNotegptUrl.value.trim();
    els.toggleBridgeBtn.disabled = true;
    els.checkBridgeBtn.disabled = true;
    try {
      if (isRunning) {
        els.bridgeStatus.textContent = 'Stopping local bridge...';
        const res = await chrome.runtime.sendMessage({
          type: 'STOP_NOTEGPT_BRIDGE',
          url: bridgeUrl
        });
        if (!res?.ok) {
          updateBridgeUiState(null, `Stop error: ${res?.error || 'Could not stop local bridge.'}`);
          return;
        }
        await refreshBridgeStatus();
      } else {
        els.bridgeStatus.textContent = 'Starting local bridge...';
        const res = await chrome.runtime.sendMessage({
          type: 'START_NOTEGPT_BRIDGE',
          url: bridgeUrl
        });
        if (res?.ok) {
          updateBridgeUiState({
            ...(res.health || {}),
            ok: true,
            managed: Boolean(res.managed),
            pid: res.pid || res.health?.pid || null,
            extensionId: res.extensionId
          });
        } else {
          updateBridgeUiState(null, `Start error: ${res?.error || 'Could not start local bridge.'}`);
        }
      }
    } catch (err) {
      updateBridgeUiState(null, `Bridge error: ${err?.message || 'Unexpected error'}`);
    } finally {
      els.toggleBridgeBtn.disabled = false;
      els.checkBridgeBtn.disabled = false;
    }
  });

  els.checkBridgeBtn.addEventListener('click', async () => {
    els.bridgeStatus.textContent = 'Checking local bridge...';
    const res = await refreshBridgeStatus();
    if (!res?.ok && !res?.error) {
      updateBridgeUiState(null, 'Offline (click Turn On Bridge or run: python -B notegpt_bridge.py)');
    }
  });

  els.copyExtIdBtn.addEventListener('click', async () => {
    const extId = els.extIdDisplay.value || chrome.runtime?.id || '';
    if (!extId) return;
    try {
      await navigator.clipboard.writeText(extId);
      els.copyExtIdBtn.textContent = 'Copied!';
      setTimeout(() => {
        els.copyExtIdBtn.textContent = 'Copy ID';
      }, 1500);
    } catch {
      els.extIdDisplay.select();
    }
  });

  els.toggleKeyBtn.addEventListener('click', () => {
    const isPass = els.setApiKey.type === 'password';
    els.setApiKey.type = isPass ? 'text' : 'password';
    els.toggleKeyBtn.textContent = isPass ? 'Hide' : 'Show';
  });

  els.saveSettingsBtn.addEventListener('click', async () => {
    const nextSettings = {
      provider: els.setProvider.value,
      customBaseUrl: els.setCustomUrl.value.trim(),
      apiKey: els.setApiKey.value.trim(),
      textModel: els.setTextModel.value.trim(),
      imageProvider: els.setImageProvider.value,
      imageModel: els.setImageModel.value.trim(),
      notegptUrl: els.setNotegptUrl.value.trim() || 'http://127.0.0.1:38421',
      notegptModel: els.setNotegptModel.value,
      notegptAspectRatio: els.setNotegptAspect.value,
      notegptPromptMode: els.setNotegptMode.value,
      notegptPrefix: els.setNotegptPrefix.value,
      notegptSuffix: els.setNotegptSuffix.value,
      notegptUseSceneRef: els.setNotegptUseRef.checked,
      notegptEnhance: els.setNotegptEnhance.checked,
      tone: els.setTone.value,
      minFogDwellSeconds: Math.max(0, Number(els.setFogDwell.value) || 0),
      useRagTruth: els.setUseRagTruth.checked,
      autoGenerateOnStop: els.setAutoGenerate.checked,
      generateImages: els.setGenerateImages.checked
    };
    const res = await chrome.runtime.sendMessage({
      type: 'SAVE_AI_SETTINGS',
      settings: nextSettings
    });
    if (res?.ok) {
      appState.aiSettings = res.aiSettings;
      showFeedback(els.settingsFeedback, 'Settings saved.');
    }
  });

  els.clearLogsBtn.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'CLEAR_LOGS' });
    appState.logs = [];
    renderSettingsTab();
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !appState) return;
    if (changes[shared.STORAGE_KEYS.ACTIVE_RECORDING]) {
      appState.activeRecording = changes[shared.STORAGE_KEYS.ACTIVE_RECORDING].newValue || null;
      renderFoundryStatus();
      renderImportantCharacterSelect(false);
      renderRecordingBox();
    }
    if (changes[shared.STORAGE_KEYS.SELECTED_IMPORTANT_CHARS] && activeTabId !== null) {
      const map = changes[shared.STORAGE_KEYS.SELECTED_IMPORTANT_CHARS].newValue || {};
      appState.selectedImportantCharacter = map[String(activeTabId)] || null;
      renderImportantCharacterSelect(false);
    }
    if (changes[shared.STORAGE_KEYS.HISTORIES]) {
      appState.histories = changes[shared.STORAGE_KEYS.HISTORIES].newValue || [];
      renderHistorySelectors();
      renderHistoriesTab();
    }
    if (changes[shared.STORAGE_KEYS.ACCESS_LOGS]) {
      appState.logs = changes[shared.STORAGE_KEYS.ACCESS_LOGS].newValue || [];
      renderSettingsTab();
    }
  });

  refreshState().catch((err) => {
    els.statusTitle.textContent = 'Extension Error';
    els.statusSubtitle.textContent = err?.message || 'Could not load extension state.';
  });
})();

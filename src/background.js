'use strict';

importScripts('shared.js', 'llm-client.js');

const shared = globalThis.FoundryLoreShared;
const llmClient = globalThis.FoundryLoreLLM;

const activeGenerations = new Map(); // sessionId -> { controller, cancelled, notegptUrl }
const NATIVE_BRIDGE_HOST = 'com.foundry_lore.bridge';
const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:38421';
let bridgeActiveUsers = 0;
let bridgeStartedByUs = false;
let updateQueue = Promise.resolve();

function enqueueStorageTask(taskFn) {
  updateQueue = updateQueue.then(taskFn).catch((err) => {
    console.warn('[Foundry Lore] Storage task error:', err);
  });
  return updateQueue;
}

async function readStorage() {
  const data = await chrome.storage.local.get([
    shared.STORAGE_KEYS.TAB_STATES,
    shared.STORAGE_KEYS.ACCESS_LOGS,
    shared.STORAGE_KEYS.HISTORIES,
    shared.STORAGE_KEYS.ACTIVE_HISTORY_ID,
    shared.STORAGE_KEYS.ACTIVE_RECORDING,
    shared.STORAGE_KEYS.SELECTED_IMPORTANT_CHARS,
    shared.STORAGE_KEYS.AI_SETTINGS
  ]);

  const histories = Array.isArray(data[shared.STORAGE_KEYS.HISTORIES])
    ? data[shared.STORAGE_KEYS.HISTORIES]
    : [];

  let activeHistoryId = data[shared.STORAGE_KEYS.ACTIVE_HISTORY_ID] || null;
  if (activeHistoryId && !histories.some((h) => h.id === activeHistoryId)) {
    activeHistoryId = histories[0]?.id || null;
  }

  return {
    tabStates: data[shared.STORAGE_KEYS.TAB_STATES] || {},
    accessLogs: Array.isArray(data[shared.STORAGE_KEYS.ACCESS_LOGS])
      ? data[shared.STORAGE_KEYS.ACCESS_LOGS]
      : [],
    histories,
    activeHistoryId,
    activeRecording: data[shared.STORAGE_KEYS.ACTIVE_RECORDING] || null,
    selectedImportantChars: data[shared.STORAGE_KEYS.SELECTED_IMPORTANT_CHARS] || {},
    aiSettings: {
      ...shared.DEFAULT_AI_SETTINGS,
      ...(data[shared.STORAGE_KEYS.AI_SETTINGS] || {})
    }
  };
}

async function writeStorage(patch) {
  if (Array.isArray(patch[shared.STORAGE_KEYS.ACCESS_LOGS])) {
    patch[shared.STORAGE_KEYS.ACCESS_LOGS] = patch[shared.STORAGE_KEYS.ACCESS_LOGS].slice(0, shared.MAX_LOGS);
  }
  await chrome.storage.local.set(patch);
}

async function updateTabBadge(tabId, state, activeRecording) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  const isRecordingThisTab = Boolean(
    activeRecording &&
    activeRecording.tabId === tabId
  );
  const badge = shared.getBadgeForState(state, isRecordingThisTab);
  try {
    await chrome.action.setBadgeText({ tabId, text: badge.text });
    if (badge.text) {
      await chrome.action.setBadgeBackgroundColor({ tabId, color: badge.color });
    }
  } catch {
    // Tab closed
  }
}

function isScriptableUrl(url) {
  return typeof url === 'string' && (url.startsWith('http://') || url.startsWith('https://'));
}

async function sendToTab(tabId, payload) {
  if (typeof tabId !== 'number' || tabId < 0) return null;
  try {
    return await chrome.tabs.sendMessage(tabId, payload);
  } catch {
    return null;
  }
}

async function ensureInjectedAndPing(tab) {
  if (!tab || typeof tab.id !== 'number' || !isScriptableUrl(tab.url)) {
    return null;
  }
  const direct = await sendToTab(tab.id, { type: 'PING_FOUNDRY_STATUS' });
  if (direct?.state) {
    return direct.state;
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['src/fog-tracker.js', 'src/content-main.js'],
      world: 'MAIN'
    });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['src/shared.js', 'src/content-isolated.js'],
      world: 'ISOLATED'
    });
    await new Promise((resolve) => setTimeout(resolve, 140));
    const retried = await sendToTab(tab.id, { type: 'PING_FOUNDRY_STATUS' });
    return retried?.state || null;
  } catch {
    return null;
  }
}

async function handleTabStatus(tabId, nextState) {
  return enqueueStorageTask(async () => {
    const data = await readStorage();
    const key = String(tabId);
    const prevState = data.tabStates[key] || null;

    const logEntry = shared.createAccessLogEntry(prevState, nextState, Date.now());
    if (logEntry) {
      data.accessLogs.unshift(logEntry);
      console.info(`[Foundry Lore] ${logEntry.message}`);
    }

    if (nextState && nextState.isFoundry) {
      data.tabStates[key] = nextState;
    } else {
      delete data.tabStates[key];
    }

    await writeStorage({
      [shared.STORAGE_KEYS.TAB_STATES]: data.tabStates,
      [shared.STORAGE_KEYS.ACCESS_LOGS]: data.accessLogs
    });
    await updateTabBadge(tabId, nextState, data.activeRecording);

    // If a recording is active for this tab (e.g. page reloaded), re-sync content script state
    if (nextState?.isFoundry && nextState.phase === 'game-ready' && data.activeRecording?.tabId === tabId) {
      sendToTab(tabId, {
        type: 'SYNC_RECORDING_CONFIG',
        recording: {
          id: data.activeRecording.id,
          importantCharacter: data.activeRecording.importantCharacter,
          minFogDwellMs: Math.round((data.aiSettings.minFogDwellSeconds ?? 2) * 1000)
        }
      });
    }

    return nextState;
  });
}

async function handleTabLeft(tabId, fallbackUrl) {
  return enqueueStorageTask(async () => {
    const data = await readStorage();
    const key = String(tabId);
    const prevState = data.tabStates[key] || null;

    if (prevState && prevState.isFoundry) {
      const leftState = {
        isFoundry: false,
        phase: 'none',
        url: fallbackUrl || prevState.url
      };
      const logEntry = shared.createAccessLogEntry(prevState, leftState, Date.now());
      if (logEntry) {
        data.accessLogs.unshift(logEntry);
        console.info(`[Foundry Lore] ${logEntry.message}`);
      }
      delete data.tabStates[key];
      await writeStorage({
        [shared.STORAGE_KEYS.TAB_STATES]: data.tabStates,
        [shared.STORAGE_KEYS.ACCESS_LOGS]: data.accessLogs
      });
    }

    await updateTabBadge(tabId, null, data.activeRecording);
  });
}

function createId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

async function updateSessionFields(historyId, sessionId, patch) {
  return enqueueStorageTask(async () => {
    const data = await readStorage();
    const h = data.histories.find((item) => item.id === historyId);
    const s = h?.sessions?.find((item) => item.id === sessionId);
    if (s) {
      Object.assign(s, patch);
      h.updatedAt = Date.now();
      await writeStorage({ [shared.STORAGE_KEYS.HISTORIES]: data.histories });
    }
  });
}

function parseBridgeUrlAndPort(notegptUrl) {
  const raw = String(notegptUrl || DEFAULT_BRIDGE_URL).trim() || DEFAULT_BRIDGE_URL;
  const base = raw.replace(/\/+$/, '');
  try {
    const parsed = new URL(base);
    const port = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 38421);
    const isLocal =
      !parsed.hostname ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '::1';
    return { base, port, isLocal };
  } catch {
    return { base: DEFAULT_BRIDGE_URL, port: 38421, isLocal: true };
  }
}

function formatNativeHostError(rawMsg) {
  const msg = String(rawMsg || 'Native messaging host error.');
  const extId = chrome.runtime?.id || '<extension-id>';
  if (
    msg.includes('not found') ||
    msg.includes('forbidden') ||
    msg.includes('specified native messaging host')
  ) {
    return `${msg} Run install_native_host.bat (Extension ID: ${extId}) or run "python -B notegpt_bridge.py".`;
  }
  return msg;
}

function sendNativeBridgeCommand(payload) {
  return new Promise((resolve, reject) => {
    if (!chrome.runtime?.sendNativeMessage) {
      reject(new Error('Native Messaging API unavailable in this browser context.'));
      return;
    }
    try {
      chrome.runtime.sendNativeMessage(NATIVE_BRIDGE_HOST, payload, (response) => {
        const lastErr = chrome.runtime.lastError;
        if (lastErr) {
          reject(new Error(formatNativeHostError(lastErr.message)));
          return;
        }
        resolve(response || { ok: false, error: 'Empty response from native host.' });
      });
    } catch (err) {
      reject(new Error(formatNativeHostError(err?.message || String(err))));
    }
  });
}

async function ensureBridgeStarted(notegptUrl, onStatus) {
  const { base, port, isLocal } = parseBridgeUrlAndPort(notegptUrl);
  const current = await llmClient.checkNotegptBridge(base);
  if (current?.ok) {
    return {
      ok: true,
      alreadyRunning: true,
      started: false,
      managed: bridgeStartedByUs,
      health: current
    };
  }
  if (!isLocal) {
    return {
      ok: false,
      error: `Remote bridge ${base} is unreachable (${current?.error || 'offline'}).`
    };
  }

  if (typeof onStatus === 'function') {
    await onStatus('Starting local bridge...');
  }
  const res = await sendNativeBridgeCommand({
    action: 'start_server',
    port,
    idleTimeoutSec: 300
  });
  if (!res?.ok) {
    return {
      ok: false,
      error: res?.error || 'Local bridge failed to start.'
    };
  }

  if (res.started) {
    bridgeStartedByUs = true;
  }
  const health = await llmClient.checkNotegptBridge(base);
  if (!health?.ok) {
    bridgeStartedByUs = false;
    return {
      ok: false,
      error: health?.error || 'Bridge started but /health check failed.'
    };
  }
  return {
    ok: true,
    alreadyRunning: Boolean(res.alreadyRunning),
    started: Boolean(res.started),
    managed: bridgeStartedByUs,
    pid: res.pid || health.pid || null,
    health
  };
}

async function stopManagedBridge(notegptUrl, force = false) {
  if (!force && !bridgeStartedByUs) {
    return { ok: true, skipped: true };
  }
  const { base, port, isLocal } = parseBridgeUrlAndPort(notegptUrl);
  let httpStopped = false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`${base}/shutdown`, {
      method: 'POST',
      signal: controller.signal
    });
    clearTimeout(timer);
    if (res.ok) {
      httpStopped = true;
    }
  } catch {
    // Fallback to native stop_server below if needed
  }

  let nativeRes = null;
  if (!httpStopped && isLocal) {
    try {
      nativeRes = await sendNativeBridgeCommand({ action: 'stop_server', port });
    } catch (err) {
      if (force) {
        return { ok: false, error: err?.message || 'Failed to stop local bridge.' };
      }
    }
  }

  bridgeStartedByUs = false;
  if (!httpStopped && nativeRes && !nativeRes.ok && force) {
    return { ok: false, error: nativeRes.error || 'Failed to stop local bridge.' };
  }
  return { ok: true, stopped: true };
}

async function withAutoBridge(notegptUrl, options, taskFn) {
  const { required = true, onStatus = null } = options || {};
  let acquired = false;
  try {
    const startRes = await ensureBridgeStarted(notegptUrl, onStatus);
    if (startRes.ok) {
      bridgeActiveUsers += 1;
      acquired = true;
    } else if (required) {
      throw new Error(startRes.error || 'Local bridge could not be started.');
    }
  } catch (err) {
    if (required) {
      throw err;
    }
  }

  try {
    return await taskFn({ bridgeAvailable: acquired });
  } finally {
    if (acquired) {
      bridgeActiveUsers = Math.max(0, bridgeActiveUsers - 1);
      if (bridgeActiveUsers === 0 && bridgeStartedByUs) {
        await stopManagedBridge(notegptUrl, false);
      }
    }
  }
}

async function cancelLoreForSession(historyId, sessionId) {
  const active = activeGenerations.get(sessionId);
  if (active) {
    active.cancelled = true;
    try {
      active.controller.abort();
    } catch {
      // Ignore abort error
    }
    if (active.notegptUrl) {
      await llmClient.cancelNotegptJob(active.notegptUrl, sessionId);
    }
  } else {
    const data = await readStorage();
    if (data.aiSettings?.imageProvider === 'notegpt') {
      await llmClient.cancelNotegptJob(data.aiSettings.notegptUrl, sessionId);
    }
  }

  await updateSessionFields(historyId, sessionId, {
    generationStatus: 'idle',
    generationStage: null,
    generationStartedAt: null,
    generationError: 'Generation cancelled.'
  });

  return { ok: true };
}

async function generateLoreForSession(historyId, sessionId) {
  const initial = await readStorage();
  const settings = initial.aiSettings;

  const history = initial.histories.find((h) => h.id === historyId);
  const session = history?.sessions?.find((s) => s.id === sessionId);
  if (!session) {
    throw new Error('Session not found.');
  }

  const controller = new AbortController();
  const isRagProvider = settings.provider === 'rag';
  const isClaudeCli = settings.provider === 'claude-cli';
  const isCodexCli = settings.provider === 'codex-cli';
  const isAgyCli = settings.provider === 'agy-cli';
  const hasTextKey = Boolean(settings.apiKey && settings.apiKey.trim());
  const canGenerateText = isRagProvider || isClaudeCli || isCodexCli || isAgyCli || hasTextKey;
  const useNotegpt = settings.imageProvider === 'notegpt';
  const usesTextBridge = isRagProvider || isClaudeCli || isCodexCli || isAgyCli;
  const usesImageBridge = Boolean(settings.generateImages && useNotegpt);
  const usesLocalBridge = usesTextBridge || usesImageBridge;
  const wantsOptionalRag = !usesTextBridge && canGenerateText && settings.useRagTruth !== false;

  const genEntry = {
    controller,
    cancelled: false,
    notegptUrl: usesLocalBridge ? settings.notegptUrl : null
  };
  activeGenerations.set(sessionId, genEntry);

  const startedAt = Date.now();
  await updateSessionFields(historyId, sessionId, {
    generationStatus: 'generating',
    generationStage: 'Preparing session data...',
    generationStartedAt: startedAt,
    generationError: null
  });

  let statusPollTimer = null;

  try {
    const runPipeline = async ({ bridgeAvailable }) => {
      const scenesList = Object.values(session.scenes || {});
      const sceneImages = scenesList.map((sc) => sc.imageDataUrl).filter(Boolean);
      const primarySceneImage = sceneImages[0] || null;
      const baseSessionPrompt = shared.buildNarrativePrompt(session, settings);
      const ragQuery = shared.buildRagQueryFromSession(session);

      let ragTruthContext = session.ragTruthContext || '';
      let tale = session.tale || null;
      let textError = null;

      if (canGenerateText) {
        if (isRagProvider) {
          await updateSessionFields(historyId, sessionId, {
            generationStage: 'Step 1/2: Formulating chat via PHB + Homebrew RAG...'
          });
          const ragRes = await llmClient.queryRagFormulate({
            notegptUrl: settings.notegptUrl,
            query: ragQuery,
            sessionContext: baseSessionPrompt,
            homebrewItems: session.homebrewItems,
            cohereApiKey: settings.apiKey || '',
            topK: 6,
            signal: controller.signal
          });
          ragTruthContext = ragRes.truthContext || '';
          tale = ragRes.answer;
          await updateSessionFields(historyId, sessionId, { tale, ragTruthContext });
        } else {
          if (settings.useRagTruth !== false && bridgeAvailable) {
            await updateSessionFields(historyId, sessionId, {
              generationStage: 'Step 1/2: Consulting PHB + Homebrew RAG...'
            });
            try {
              const ragRes = await llmClient.queryRagFormulate({
                notegptUrl: settings.notegptUrl,
                query: ragQuery,
                sessionContext: '',
                homebrewItems: session.homebrewItems,
                cohereApiKey: '',
                topK: 6,
                signal: controller.signal
              });
              ragTruthContext = ragRes.truthContext || '';
            } catch {
              // Optional bridge lookup failed; continue with standard narrative prompt
            }
          }

          const providerLabel = isCodexCli
            ? `Codex CLI (${settings.textModel || 'gpt-6.2-astra'})`
            : isAgyCli
              ? `Agy CLI${settings.textModel ? ` (${settings.textModel})` : ''}`
              : isClaudeCli
                ? 'Claude Code CLI'
                : (settings.textModel || settings.provider);
          await updateSessionFields(historyId, sessionId, {
            generationStage: `Step 1/2: Writing tale (${providerLabel})...`
          });
          const narrativePrompt = shared.buildNarrativePrompt(session, settings, ragTruthContext);
          tale = await llmClient.generateText({
            settings,
            prompt: narrativePrompt,
            sceneImageDataUrl: primarySceneImage,
            referenceImages: sceneImages,
            jobId: sessionId,
            signal: controller.signal
          });
          if (genEntry.cancelled) {
            throw new Error('Cancelled by user.');
          }
          await updateSessionFields(historyId, sessionId, { tale, ragTruthContext });
        }
      } else if (!useNotegpt) {
        throw new Error('Missing API key in Settings (or switch Provider to Local RAG).');
      }

      let generatedImage = null;
      let imageError = null;
      if (settings.generateImages && (useNotegpt || settings.imageModel)) {
        const imgLabel = useNotegpt
          ? `NoteGPT (${settings.notegptModel || 'gpt2'})`
          : settings.imageModel;
        await updateSessionFields(historyId, sessionId, {
          generationStage: `${canGenerateText ? 'Step 2/2: ' : ''}Generating image via ${imgLabel}...`
        });

        if (useNotegpt) {
          statusPollTimer = setInterval(async () => {
            if (genEntry.cancelled) return;
            const st = await llmClient.getNotegptStatus(settings.notegptUrl, sessionId);
            if (st?.running && st.stage && !genEntry.cancelled) {
              await updateSessionFields(historyId, sessionId, {
                generationStage: `${canGenerateText ? 'Step 2/2: ' : ''}NoteGPT — ${st.stage}`
              });
            }
          }, 1500);
        }

        try {
          const imagePrompt = shared.buildIllustrationPrompt(session, tale || '');
          generatedImage = await llmClient.generateImage({
            settings,
            prompt: imagePrompt,
            referenceImages: sceneImages,
            jobId: sessionId,
            signal: controller.signal
          });
        } catch (imgErr) {
          if (genEntry.cancelled) {
            throw new Error('Cancelled by user.');
          }
          imageError = imgErr?.message || 'Image generation failed';
        } finally {
          if (statusPollTimer) {
            clearInterval(statusPollTimer);
            statusPollTimer = null;
          }
        }
      } else if (!canGenerateText) {
        textError = 'No text API key set (only NoteGPT image generation ran).';
      }

      if (genEntry.cancelled) {
        throw new Error('Cancelled by user.');
      }

      await updateSessionFields(historyId, sessionId, {
        ...(tale ? { tale } : {}),
        ...(generatedImage ? { generatedImage } : {}),
        generationStatus: 'done',
        generationStage: null,
        generationStartedAt: null,
        generationError: imageError || textError,
        generatedAt: Date.now()
      });

      return { ok: true, tale, generatedImage, imageError: imageError || textError };
    };

    if (usesLocalBridge || wantsOptionalRag) {
      return await withAutoBridge(
        settings.notegptUrl,
        {
          required: usesLocalBridge,
          onStatus: (stage) => updateSessionFields(historyId, sessionId, { generationStage: stage })
        },
        runPipeline
      );
    }
    return await runPipeline({ bridgeAvailable: false });
  } catch (err) {
    if (statusPollTimer) {
      clearInterval(statusPollTimer);
      statusPollTimer = null;
    }
    if (genEntry.cancelled) {
      await updateSessionFields(historyId, sessionId, {
        generationStatus: 'idle',
        generationStage: null,
        generationStartedAt: null,
        generationError: 'Generation cancelled.'
      });
      return { ok: false, cancelled: true, error: 'Generation cancelled.' };
    }

    await updateSessionFields(historyId, sessionId, {
      generationStatus: 'error',
      generationStage: null,
      generationStartedAt: null,
      generationError: err?.message || 'Generation failed'
    });
    throw err;
  } finally {
    activeGenerations.delete(sessionId);
  }
}

async function handleRecordEvent(tabId, payload) {
  return enqueueStorageTask(async () => {
    const data = await readStorage();
    const rec = data.activeRecording;
    if (!rec || rec.tabId !== tabId) {
      return;
    }

    if (payload.kind === 'chat') {
      const entry = shared.summarizeChatMessage(payload.chat);
      const existingIdx = rec.chatMessages.findIndex((c) => c.id === entry.id);
      if (existingIdx >= 0) {
        rec.chatMessages[existingIdx] = entry;
      } else {
        rec.chatMessages.push(entry);
      }
    } else if (payload.kind === 'combat') {
      rec.combatEvents.push({
        id: createId('cmb'),
        timestamp: payload.timestamp || Date.now(),
        type: payload.eventType || 'combat',
        summary: payload.summary || 'Combat event'
      });
    } else if (payload.kind === 'interaction') {
      rec.interactions.push({
        id: createId('int'),
        timestamp: payload.timestamp || Date.now(),
        sourceName: payload.sourceName || 'Unknown',
        targetName: payload.targetName || 'Unknown',
        actionType: payload.actionType || 'interaction',
        damage: typeof payload.damage === 'number' ? payload.damage : 0,
        healing: typeof payload.healing === 'number' ? payload.healing : 0,
        defeated: Boolean(payload.defeated),
        summary: payload.summary || ''
      });
    } else if (payload.kind === 'homebrew') {
      const item = shared.summarizeHomebrewItem(payload.item);
      rec.homebrewItems[item.id] = item;
    } else if (payload.kind === 'player-joined') {
      if (!rec.firstJoinedPlayer && payload.player) {
        rec.firstJoinedPlayer = payload.player;
        rec.combatEvents.push({
          id: createId('join'),
          timestamp: Date.now(),
          type: 'player-joined',
          summary: `Player joined: ${payload.player.userName}${payload.player.characterName ? ` as ${payload.player.characterName}` : ''}`
        });
      }
    } else if (payload.kind === 'fallback-player') {
      if (!rec.fallbackPlayer && payload.player) {
        rec.fallbackPlayer = payload.player;
      }
    } else if (payload.kind === 'scene-snapshot' && payload.scene) {
      const sc = payload.scene;
      rec.scenes[sc.sceneId] = {
        sceneId: sc.sceneId,
        sceneName: sc.sceneName || 'Scene',
        capturedAt: sc.capturedAt || Date.now(),
        stats: sc.stats || null,
        imageDataUrl: sc.imageDataUrl || null
      };
    }

    await writeStorage({ [shared.STORAGE_KEYS.ACTIVE_RECORDING]: rec });
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'FOUNDRY_TAB_STATUS' && sender.tab?.id !== undefined) {
    handleTabStatus(sender.tab.id, message.state).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'FOUNDRY_TAB_LEFT' && sender.tab?.id !== undefined) {
    handleTabLeft(sender.tab.id, message.url).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'FOUNDRY_RECORD_EVENT' && sender.tab?.id !== undefined) {
    handleRecordEvent(sender.tab.id, message.payload).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'GET_APP_STATE') {
    (async () => {
      const tabId = message.tabId;
      let data = await readStorage();
      let tabState = typeof tabId === 'number' ? (data.tabStates[String(tabId)] || null) : null;

      if (typeof tabId === 'number') {
        try {
          const tab = await chrome.tabs.get(tabId);
          const probed = await ensureInjectedAndPing(tab);
          if (probed) {
            await handleTabStatus(tabId, probed);
            data = await readStorage();
            tabState = data.tabStates[String(tabId)] || probed;
          }
        } catch {
          // Ignore tab lookup issues
        }
      }

      // Fetch live scene tokens if on an active Foundry game
      let sceneTokens = [];
      if (typeof tabId === 'number' && tabState?.isFoundry && tabState.phase === 'game-ready') {
        const tokenRes = await sendToTab(tabId, { type: 'GET_SCENE_TOKENS' });
        if (Array.isArray(tokenRes?.tokens)) {
          sceneTokens = tokenRes.tokens;
        }
      }

      const selectedImportantCharacter = typeof tabId === 'number'
        ? (data.selectedImportantChars[String(tabId)] || null)
        : null;

      sendResponse({
        state: tabState || { isFoundry: false, phase: 'none' },
        logs: data.accessLogs,
        histories: data.histories,
        activeHistoryId: data.activeHistoryId,
        activeRecording: data.activeRecording,
        selectedImportantCharacter,
        aiSettings: data.aiSettings,
        sceneTokens
      });
    })();
    return true;
  }

  if (message.type === 'CREATE_HISTORY') {
    enqueueStorageTask(async () => {
      const data = await readStorage();
      const name = (message.name || '').trim() || `Campaign ${data.histories.length + 1}`;
      const history = {
        id: createId('hist'),
        name,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        sessions: []
      };
      data.histories.unshift(history);
      await writeStorage({
        [shared.STORAGE_KEYS.HISTORIES]: data.histories,
        [shared.STORAGE_KEYS.ACTIVE_HISTORY_ID]: history.id
      });
      return { histories: data.histories, activeHistoryId: history.id, created: history };
    }).then((res) => sendResponse({ ok: true, ...res }));
    return true;
  }

  if (message.type === 'SELECT_HISTORY') {
    enqueueStorageTask(async () => {
      const data = await readStorage();
      const exists = data.histories.some((h) => h.id === message.historyId);
      const nextId = exists ? message.historyId : data.activeHistoryId;
      await writeStorage({ [shared.STORAGE_KEYS.ACTIVE_HISTORY_ID]: nextId });
      return { activeHistoryId: nextId };
    }).then((res) => sendResponse({ ok: true, ...res }));
    return true;
  }

  if (message.type === 'DELETE_HISTORY') {
    enqueueStorageTask(async () => {
      const data = await readStorage();
      const filtered = data.histories.filter((h) => h.id !== message.historyId);
      const nextActive = data.activeHistoryId === message.historyId
        ? (filtered[0]?.id || null)
        : data.activeHistoryId;

      await writeStorage({
        [shared.STORAGE_KEYS.HISTORIES]: filtered,
        [shared.STORAGE_KEYS.ACTIVE_HISTORY_ID]: nextActive
      });
      return { histories: filtered, activeHistoryId: nextActive };
    }).then((res) => sendResponse({ ok: true, ...res }));
    return true;
  }

  if (message.type === 'DELETE_SESSION') {
    enqueueStorageTask(async () => {
      const data = await readStorage();
      const hist = data.histories.find((h) => h.id === message.historyId);
      if (hist && Array.isArray(hist.sessions)) {
        hist.sessions = hist.sessions.filter((s) => s.id !== message.sessionId);
        hist.updatedAt = Date.now();
        await writeStorage({ [shared.STORAGE_KEYS.HISTORIES]: data.histories });
      }
      return { histories: data.histories };
    }).then((res) => sendResponse({ ok: true, ...res }));
    return true;
  }

  if (message.type === 'SAVE_AI_SETTINGS') {
    enqueueStorageTask(async () => {
      const data = await readStorage();
      const nextSettings = {
        ...data.aiSettings,
        ...(message.settings || {})
      };
      await writeStorage({ [shared.STORAGE_KEYS.AI_SETTINGS]: nextSettings });

      if (data.activeRecording?.tabId) {
        sendToTab(data.activeRecording.tabId, {
          type: 'SYNC_RECORDING_CONFIG',
          recording: {
            id: data.activeRecording.id,
            importantCharacter: data.activeRecording.importantCharacter,
            minFogDwellMs: Math.round((nextSettings.minFogDwellSeconds ?? 2) * 1000)
          }
        });
      }

      return { aiSettings: nextSettings };
    }).then((res) => sendResponse({ ok: true, ...res }));
    return true;
  }

  if (message.type === 'START_RECORDING') {
    (async () => {
      const tabId = message.tabId;
      const data = await readStorage();
      if (data.activeRecording) {
        sendResponse({ ok: false, error: 'A recording is already in progress.' });
        return;
      }

      const tabState = data.tabStates[String(tabId)];
      if (!tabState || !tabState.isFoundry || tabState.phase !== 'game-ready') {
        sendResponse({ ok: false, error: 'Open an active Foundry VTT game tab before recording.' });
        return;
      }

      let historyId = message.historyId || data.activeHistoryId;
      let histories = data.histories;
      if (!historyId || !histories.some((h) => h.id === historyId)) {
        const autoName = tabState.worldTitle || 'Foundry Chronicle';
        const created = {
          id: createId('hist'),
          name: autoName,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          sessions: []
        };
        histories = [created, ...histories];
        historyId = created.id;
      }

      const recording = {
        id: createId('rec'),
        historyId,
        tabId,
        worldTitle: tabState.worldTitle || 'Foundry Game',
        systemId: tabState.systemId || null,
        systemTitle: tabState.systemTitle || null,
        host: tabState.host || null,
        startedAt: Date.now(),
        importantCharacter: message.importantCharacter || data.selectedImportantChars[String(tabId)] || null,
        firstJoinedPlayer: null,
        fallbackPlayer: null,
        chatMessages: [],
        combatEvents: [],
        interactions: [],
        homebrewItems: {},
        scenes: {}
      };

      await enqueueStorageTask(async () => {
        await writeStorage({
          [shared.STORAGE_KEYS.HISTORIES]: histories,
          [shared.STORAGE_KEYS.ACTIVE_HISTORY_ID]: historyId,
          [shared.STORAGE_KEYS.ACTIVE_RECORDING]: recording
        });
      });

      await updateTabBadge(tabId, tabState, recording);

      const startAck = await sendToTab(tabId, {
        type: 'START_FOUNDRY_RECORDING',
        config: {
          id: recording.id,
          importantCharacter: recording.importantCharacter,
          minFogDwellMs: Math.round((data.aiSettings.minFogDwellSeconds ?? 2) * 1000)
        }
      });

      // Seed initial items / fallback player returned immediately on start
      if (startAck?.initialHomebrewItems?.length) {
        for (const item of startAck.initialHomebrewItems) {
          await handleRecordEvent(tabId, { kind: 'homebrew', item });
        }
      }
      if (startAck?.fallbackPlayer) {
        await handleRecordEvent(tabId, { kind: 'fallback-player', player: startAck.fallbackPlayer });
      }

      const fresh = await readStorage();
      sendResponse({
        ok: true,
        activeRecording: fresh.activeRecording,
        histories: fresh.histories,
        activeHistoryId: fresh.activeHistoryId
      });
    })();
    return true;
  }

  if (message.type === 'STOP_RECORDING') {
    (async () => {
      const data = await readStorage();
      const rec = data.activeRecording;
      if (!rec) {
        sendResponse({ ok: false, error: 'No active recording to stop.' });
        return;
      }

      // Ask the game tab to finalize and return the current scene's fog-locked screenshot
      const stopRes = await sendToTab(rec.tabId, { type: 'STOP_FOUNDRY_RECORDING' });
      if (stopRes?.sceneSnapshot) {
        await handleRecordEvent(rec.tabId, {
          kind: 'scene-snapshot',
          scene: stopRes.sceneSnapshot
        });
      }
      if (Array.isArray(stopRes?.homebrewItems)) {
        for (const item of stopRes.homebrewItems) {
          await handleRecordEvent(rec.tabId, { kind: 'homebrew', item });
        }
      }

      let savedSession = null;
      let targetHistoryId = rec.historyId;

      await enqueueStorageTask(async () => {
        const latest = await readStorage();
        const latestRec = latest.activeRecording;
        if (!latestRec) return;

        const endedAt = Date.now();
        const narrator = shared.resolveNarratorPerspective(latestRec);
        const interactionSummary = shared.buildInteractionSummary(latestRec);
        const { keyMoments, filteredFillerCount } = shared.scoreAndExtractKeyMoments(latestRec, 18);

        savedSession = {
          id: latestRec.id,
          startedAt: latestRec.startedAt,
          endedAt,
          durationMs: endedAt - latestRec.startedAt,
          worldTitle: latestRec.worldTitle,
          systemId: latestRec.systemId,
          systemTitle: latestRec.systemTitle,
          host: latestRec.host,
          importantCharacter: latestRec.importantCharacter,
          firstJoinedPlayer: latestRec.firstJoinedPlayer,
          fallbackPlayer: latestRec.fallbackPlayer,
          narrator,
          chatMessages: latestRec.chatMessages,
          combatEvents: latestRec.combatEvents,
          interactions: latestRec.interactions,
          interactionSummary,
          keyMoments,
          filteredFillerCount,
          homebrewItems: latestRec.homebrewItems,
          scenes: latestRec.scenes,
          tale: null,
          generatedImage: null,
          generationStatus: 'idle',
          generationError: null
        };

        let history = latest.histories.find((h) => h.id === latestRec.historyId);
        if (!history) {
          history = {
            id: latestRec.historyId || createId('hist'),
            name: latestRec.worldTitle || 'Foundry Chronicle',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            sessions: []
          };
          latest.histories.unshift(history);
        }

        targetHistoryId = history.id;
        history.sessions.unshift(savedSession);
        history.updatedAt = endedAt;

        await writeStorage({
          [shared.STORAGE_KEYS.HISTORIES]: latest.histories,
          [shared.STORAGE_KEYS.ACTIVE_HISTORY_ID]: history.id,
          [shared.STORAGE_KEYS.ACTIVE_RECORDING]: null
        });

        const tabState = latest.tabStates[String(latestRec.tabId)] || null;
        await updateTabBadge(latestRec.tabId, tabState, null);
      });

      const after = await readStorage();
      sendResponse({
        ok: true,
        session: savedSession,
        historyId: targetHistoryId,
        histories: after.histories,
        activeRecording: null
      });

      // Optionally kick off AI generation in background if API key is configured
      if (
        savedSession &&
        after.aiSettings.autoGenerateOnStop &&
        (
          after.aiSettings.provider === 'rag' ||
          after.aiSettings.provider === 'claude-cli' ||
          after.aiSettings.provider === 'codex-cli' ||
          after.aiSettings.provider === 'agy-cli' ||
          (after.aiSettings.apiKey && after.aiSettings.apiKey.trim()) ||
          (after.aiSettings.generateImages && after.aiSettings.imageProvider === 'notegpt')
        )
      ) {
        generateLoreForSession(targetHistoryId, savedSession.id).catch((err) => {
          console.warn('[Foundry Lore] Auto generation failed:', err);
        });
      }
    })();
    return true;
  }

  if (message.type === 'SET_IMPORTANT_CHARACTER') {
    (async () => {
      const tabId = message.tabId;
      let character = message.character || null;

      if (message.fromSelected && typeof tabId === 'number') {
        const sel = await sendToTab(tabId, { type: 'GET_SELECTED_TOKEN' });
        if (!sel?.token) {
          sendResponse({ ok: false, error: 'Select a token on the Foundry battlemap first.' });
          return;
        }
        character = sel.token;
      }

      await enqueueStorageTask(async () => {
        const data = await readStorage();
        const patch = {};
        if (typeof tabId === 'number') {
          if (character) {
            data.selectedImportantChars[String(tabId)] = character;
          } else {
            delete data.selectedImportantChars[String(tabId)];
          }
          patch[shared.STORAGE_KEYS.SELECTED_IMPORTANT_CHARS] = data.selectedImportantChars;
        }
        if (data.activeRecording) {
          data.activeRecording.importantCharacter = character;
          patch[shared.STORAGE_KEYS.ACTIVE_RECORDING] = data.activeRecording;
        }
        if (Object.keys(patch).length > 0) {
          await writeStorage(patch);
        }
      });

      if (typeof tabId === 'number') {
        await sendToTab(tabId, {
          type: 'HIGHLIGHT_IMPORTANT_CHARACTER',
          character
        });
      }

      sendResponse({ ok: true, character });
    })();
    return true;
  }

  if (message.type === 'CAPTURE_SCENE_NOW') {
    (async () => {
      const tabId = message.tabId;
      const res = await sendToTab(tabId, { type: 'CAPTURE_SCENE_SNAPSHOT' });
      if (res?.sceneSnapshot) {
        await handleRecordEvent(tabId, {
          kind: 'scene-snapshot',
          scene: res.sceneSnapshot
        });
        sendResponse({ ok: true, sceneSnapshot: res.sceneSnapshot });
      } else {
        sendResponse({ ok: false, error: 'Could not capture scene image.' });
      }
    })();
    return true;
  }

  if (message.type === 'GENERATE_SESSION_LORE') {
    generateLoreForSession(message.historyId, message.sessionId)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Generation failed' }));
    return true;
  }

  if (message.type === 'CANCEL_SESSION_LORE') {
    cancelLoreForSession(message.historyId, message.sessionId)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Cancel failed' }));
    return true;
  }

  if (message.type === 'CHECK_NOTEGPT_BRIDGE') {
    llmClient.checkNotegptBridge(message.url)
      .then((res) => sendResponse({ ...res, managed: bridgeStartedByUs, extensionId: chrome.runtime.id }))
      .catch((err) => sendResponse({ ok: false, managed: bridgeStartedByUs, extensionId: chrome.runtime.id, error: err?.message || 'Check failed' }));
    return true;
  }

  if (message.type === 'START_NOTEGPT_BRIDGE') {
    ensureBridgeStarted(message.url)
      .then((res) => sendResponse({ ...res, extensionId: chrome.runtime.id }))
      .catch((err) => sendResponse({ ok: false, extensionId: chrome.runtime.id, error: err?.message || 'Bridge start failed' }));
    return true;
  }

  if (message.type === 'STOP_NOTEGPT_BRIDGE') {
    stopManagedBridge(message.url, true)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Bridge stop failed' }));
    return true;
  }

  if (message.type === 'EXPORT_SESSION_PDF') {
    (async () => {
      const data = await readStorage();
      const notegptUrl = data.aiSettings?.notegptUrl || DEFAULT_BRIDGE_URL;
      const base = parseBridgeUrlAndPort(notegptUrl).base;
      const parsed = await withAutoBridge(notegptUrl, { required: true }, async () => {
        const res = await fetch(`${base}/export/pdf`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session: message.session })
        });
        const text = await res.text();
        let body;
        try {
          body = JSON.parse(text);
        } catch {
          body = { ok: false, error: text };
        }
        if (!res.ok || !body?.ok) {
          throw new Error(body?.error || `Export failed (${res.status})`);
        }
        return body;
      });
      sendResponse(parsed);
    })().catch((err) => {
      sendResponse({
        ok: false,
        error: err?.message || 'PDF bridge unreachable. Run install_native_host.bat or use Reader View.'
      });
    });
    return true;
  }

  if (message.type === 'CLEAR_LOGS') {
    enqueueStorageTask(async () => {
      await writeStorage({ [shared.STORAGE_KEYS.ACCESS_LOGS]: [] });
    }).then(() => sendResponse({ ok: true }));
    return true;
  }

  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  handleTabLeft(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url && !isScriptableUrl(changeInfo.url)) {
    handleTabLeft(tabId, changeInfo.url);
  }
});

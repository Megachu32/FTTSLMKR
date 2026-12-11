(() => {
  'use strict';

  if (window.__FOUNDRY_LORE_ISOLATED_INIT__) {
    return;
  }
  window.__FOUNDRY_LORE_ISOLATED_INIT__ = true;

  const shared = globalThis.FoundryLoreShared;
  if (!shared) {
    return;
  }

  const ISOLATED_SOURCE = 'foundry-lore-isolated';
  let latestMain = null;
  let lastReportedKey = null;
  let lastWasFoundry = false;
  let rpcCounter = 0;
  const pendingRpc = new Map();

  function collectDomSignals() {
    const body = document.body;
    const bodyClasses = body ? Array.from(body.classList) : [];
    return {
      hasVttBody: bodyClasses.includes('vtt'),
      bodyClasses,
      hasBoardCanvas: Boolean(document.querySelector('canvas#board')),
      hasUiLayout: Boolean(document.querySelector('#ui-top, #ui-left, #ui-right, #ui-bottom, #sidebar')),
      hasChatLog: Boolean(document.querySelector('#chat-log, ol#chat-log')),
      hasJoinForm: Boolean(document.querySelector('#join-game, form[name="join"], #join-form, section#join')),
      hasSetupForm: Boolean(document.querySelector('#setup-configuration, #setup, #admin-auth')),
      hasFoundryScript: Boolean(
        document.querySelector('script[src*="/scripts/foundry"], script[src*="foundry.js"], script[src*="foundry.mjs"]')
      )
    };
  }

  function callMainRpc(type, payload = {}, timeoutMs = 4000) {
    const requestId = `rpc_${++rpcCounter}_${Date.now()}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingRpc.delete(requestId);
        resolve(null);
      }, timeoutMs);

      pendingRpc.set(requestId, (data) => {
        clearTimeout(timer);
        resolve(data);
      });

      window.postMessage(
        {
          source: ISOLATED_SOURCE,
          type,
          requestId,
          ...payload
        },
        window.location.origin
      );
    });
  }

  function evaluateAndReport(forceReport = false) {
    const snapshot = {
      url: window.location.href,
      title: document.title,
      dom: collectDomSignals(),
      main: latestMain,
      timestamp: Date.now()
    };

    const state = shared.classifyFoundrySnapshot(snapshot);
    const stateKey = JSON.stringify([
      state.isFoundry,
      state.phase,
      state.worldId,
      state.worldTitle,
      state.userName,
      state.isGM,
      state.sceneId,
      state.url
    ]);

    if (!forceReport && stateKey === lastReportedKey) {
      return state;
    }

    lastReportedKey = stateKey;
    lastWasFoundry = state.isFoundry;

    if (state.isFoundry) {
      const label = state.worldTitle ? `"${state.worldTitle}"` : state.phase;
      console.info(`[Foundry Lore] Accessed Foundry VTT (${label})`);
    }

    try {
      chrome.runtime.sendMessage({
        type: 'FOUNDRY_TAB_STATUS',
        state
      });
    } catch {
      // Worker unavailable
    }

    return state;
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (!event.data || event.data.source !== shared.MESSAGE_SOURCE) return;

    const { type, requestId } = event.data;

    if (type === 'FOUNDRY_MAIN_SNAPSHOT') {
      latestMain = event.data.main || null;
      evaluateAndReport(false);
      return;
    }

    if (type === 'FOUNDRY_RECORD_EVENT') {
      try {
        chrome.runtime.sendMessage({
          type: 'FOUNDRY_RECORD_EVENT',
          payload: event.data.payload
        });
      } catch {
        // Ignore
      }
      return;
    }

    if (type === 'FOUNDRY_RPC_RESPONSE' && requestId && pendingRpc.has(requestId)) {
      const resolver = pendingRpc.get(requestId);
      pendingRpc.delete(requestId);
      resolver(event.data);
    }
  });

  window.addEventListener('pagehide', () => {
    if (!lastWasFoundry) return;
    try {
      chrome.runtime.sendMessage({
        type: 'FOUNDRY_TAB_LEFT',
        url: window.location.href
      });
    } catch {
      // Ignore
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;

    if (message.type === 'PING_FOUNDRY_STATUS') {
      window.postMessage(
        { source: ISOLATED_SOURCE, type: 'FOUNDRY_MAIN_PING' },
        window.location.origin
      );
      const state = evaluateAndReport(false);
      sendResponse({ ok: true, state });
      return false;
    }

    const rpcPassthrough = [
      'GET_SCENE_TOKENS',
      'GET_SELECTED_TOKEN',
      'HIGHLIGHT_IMPORTANT_CHARACTER',
      'START_FOUNDRY_RECORDING',
      'SYNC_RECORDING_CONFIG',
      'STOP_FOUNDRY_RECORDING',
      'CAPTURE_SCENE_SNAPSHOT'
    ];

    if (rpcPassthrough.includes(message.type)) {
      callMainRpc(message.type, message, message.type === 'STOP_FOUNDRY_RECORDING' ? 6000 : 4000)
        .then((res) => sendResponse(res || { ok: false }));
      return true;
    }

    return false;
  });

  evaluateAndReport(true);
  window.postMessage(
    { source: ISOLATED_SOURCE, type: 'FOUNDRY_MAIN_PING' },
    window.location.origin
  );
})();

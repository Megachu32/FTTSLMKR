const test = require('node:test');
const assert = require('node:assert/strict');

const { DwellFogTracker } = require('../src/fog-tracker.js');
const shared = require('../src/shared.js');
const llmClient = require('../src/llm-client.js');

test('DwellFogTracker only reveals spaces after player spends >= minDwellMs there', () => {
  const tracker = new DwellFogTracker({
    sceneId: 'scene-1',
    sceneName: 'Goblin Cave',
    width: 1000,
    height: 1000,
    gridSize: 100,
    minDwellMs: 2000
  });

  // Token briefly passes through (150, 150) for 500ms -> should NOT reveal
  tracker.sample([
    { id: 't1', name: 'Hero', x: 100, y: 100, w: 100, h: 100, visionRadiusPx: 250 }
  ], 500);

  assert.equal(tracker.isPointSeen(150, 150), false);
  assert.equal(tracker.getStats().verifiedVantages, 0);

  // Token moves and lingers at (550, 550) for 2000ms -> SHOULD reveal
  for (let i = 0; i < 4; i += 1) {
    tracker.sample([
      { id: 't1', name: 'Hero', x: 500, y: 500, w: 100, h: 100, visionRadiusPx: 200 }
    ], 500);
  }

  assert.equal(tracker.isPointSeen(550, 550), true);
  assert.equal(tracker.isPointSeen(150, 150), false); // Still unseen!
  assert.equal(tracker.getStats().verifiedVantages, 1);

  const bounds = tracker.getSeenBounds(50);
  assert.equal(bounds.hasSeen, true);
  assert.ok(bounds.x >= 300 && bounds.y >= 300);
});

test('DwellFogTracker respects LOS polygons (walls block sight)', () => {
  const tracker = new DwellFogTracker({
    sceneId: 'scene-2',
    width: 1000,
    height: 1000,
    gridSize: 100,
    minDwellMs: 1000
  });

  // Square LOS polygon covering x:[100..300], y:[100..300]
  const losPoints = [100, 100, 300, 100, 300, 300, 100, 300];
  tracker.sample([
    { id: 't1', name: 'Hero', x: 150, y: 150, w: 100, h: 100, losPoints }
  ], 1200);

  assert.equal(tracker.isPointSeen(200, 200), true);
  assert.equal(tracker.isPointSeen(360, 200), false); // Behind wall outside LOS polygon
});

test('narrator perspective prioritizes Important Character then First Joined Player', () => {
  const recWithBoth = {
    importantCharacter: { actorName: 'Lyra', tokenId: 'tok1' },
    firstJoinedPlayer: { userName: 'Alex', characterName: 'Thorin' },
    fallbackPlayer: { userName: 'Sam', characterName: 'Borin' }
  };
  assert.equal(shared.resolveNarratorPerspective(recWithBoth).name, 'Lyra');
  assert.equal(shared.resolveNarratorPerspective(recWithBoth).source, 'important-character');

  const recNoImportant = {
    importantCharacter: null,
    firstJoinedPlayer: { userName: 'Alex', characterName: 'Thorin' },
    fallbackPlayer: { userName: 'Sam', characterName: 'Borin' }
  };
  assert.equal(shared.resolveNarratorPerspective(recNoImportant).name, 'Thorin');
  assert.equal(shared.resolveNarratorPerspective(recNoImportant).source, 'first-joined-player');

  const recFallback = {
    importantCharacter: null,
    firstJoinedPlayer: null,
    fallbackPlayer: { userName: 'Sam', characterName: 'Borin' }
  };
  assert.equal(shared.resolveNarratorPerspective(recFallback).name, 'Borin');
  assert.equal(shared.resolveNarratorPerspective(recFallback).source, 'active-player-fallback');
});

test('summarizes chat, homebrew items, interactions, and builds narrative prompt', () => {
  const chat = shared.summarizeChatMessage({
    id: 'm1',
    speakerName: 'Lyra',
    flavor: '<b>Moonblade Slash</b>',
    content: '<p>I strike the goblin scout!</p>',
    rolls: [{ formula: '1d20 + 6', total: 22 }],
    targets: ['Goblin Scout']
  });
  assert.match(chat.summary, /Lyra -> Goblin Scout/);
  assert.match(chat.summary, /1d20 \+ 6 = 22/);

  const item = shared.summarizeHomebrewItem({
    id: 'hb1',
    name: 'Ashfire Lantern',
    type: 'equipment',
    rarity: 'rare',
    ownerName: 'Lyra',
    damage: '2d6 fire',
    uses: '3/3 per dawn',
    description: '<p>Casts amber light that reveals invisible foes.</p>'
  });
  assert.match(item.shortLine, /Ashfire Lantern/);
  assert.match(item.shortLine, /2d6 fire/);

  const prompt = shared.buildNarrativePrompt({
    worldTitle: 'A green land',
    systemTitle: 'D&D 5e',
    importantCharacter: { actorName: 'Lyra' },
    chatMessages: [chat],
    combatEvents: [{ timestamp: 1700000000000, summary: 'Lyra dealt 14 dmg to Goblin Scout -14 HP [DOWN]' }],
    interactions: [
      { sourceName: 'Lyra', targetName: 'Goblin Scout', damage: 14, defeated: true, summary: 'Ashfire Lantern: -14 HP (downed)' }
    ],
    homebrewItems: { hb1: item },
    scenes: {
      s1: { sceneName: 'Mossy Ambush', stats: { coveragePercent: 38 } }
    }
  }, { tone: 'humane-novel' });

  assert.match(prompt, /Narrator POV: Tell the story from the perspective of "Lyra"/);
  assert.match(prompt, /Ashfire Lantern/);
  assert.match(prompt, /Lyra -> Goblin Scout \[14 dmg, defeated target\]/);
  assert.match(prompt, /Mossy Ambush/);
});

test('llmClient formats OpenAI and Gemini requests properly', async () => {
  const originalFetch = global.fetch;
  const calls = [];

  global.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (url.includes('generativelanguage.googleapis.com')) {
      return {
        ok: true,
        text: async () => JSON.stringify({
          candidates: [{ content: { parts: [{ text: '# Foggy Ambush\nLyra raised the lantern.' }] } }]
        })
      };
    }
    if (url.includes('/images/generations')) {
      return {
        ok: true,
        text: async () => JSON.stringify({
          data: [{ b64_json: 'AAAA' }]
        })
      };
    }
    return {
      ok: true,
      text: async () => JSON.stringify({
        choices: [{ message: { content: '# OpenAI Tale\nThey survived.' } }]
      })
    };
  };

  try {
    const geminiText = await llmClient.generateText({
      settings: { provider: 'gemini', apiKey: 'AIza-test', textModel: 'models/gemini-3.8-flash' },
      prompt: 'Write tale',
      sceneImageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ'
    });
    assert.match(geminiText, /Foggy Ambush/);
    assert.match(calls[0].url, /\/models\/gemini-3\.8-flash:generateContent/);
    assert.equal(calls[0].body.contents[0].parts.length, 2);

    const openAiImg = await llmClient.generateImage({
      settings: { provider: 'openai', imageProvider: 'same', apiKey: 'sk-test', imageModel: 'dall-e-3' },
      prompt: 'Fantasy battle'
    });
    assert.equal(openAiImg, 'data:image/png;base64,AAAA');
  } finally {
    global.fetch = originalFetch;
  }
});

test('llmClient routes image generation to local notegpt_bridge when imageProvider is notegpt', async () => {
  const originalFetch = global.fetch;
  const calls = [];

  global.fetch = async (url, init) => {
    calls.push({ url, method: init?.method, body: init?.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/health')) {
      return {
        ok: true,
        text: async () => JSON.stringify({ ok: true, scriptExists: true, scriptPath: 'notegpt.py' })
      };
    }
    return {
      ok: true,
      text: async () => JSON.stringify({ ok: true, imageDataUrl: 'data:image/png;base64,NOTEGPT' })
    };
  };

  try {
    const health = await llmClient.checkNotegptBridge('http://127.0.0.1:38421');
    assert.equal(health.ok, true);
    assert.equal(health.scriptExists, true);

    const img = await llmClient.generateImage({
      settings: {
        imageProvider: 'notegpt',
        notegptUrl: 'http://127.0.0.1:38421',
        notegptModel: 'nanopro',
        notegptAspectRatio: '16:9',
        notegptPromptMode: 'file',
        notegptPrefix: 'masterpiece, ',
        notegptSuffix: ', 8k',
        notegptUseSceneRef: true
      },
      prompt: 'Hero faces the ambush',
      referenceImages: ['data:image/jpeg;base64,SCENE1']
    });

    assert.equal(img, 'data:image/png;base64,NOTEGPT');
    assert.equal(calls[1].url, 'http://127.0.0.1:38421/generate');
    assert.equal(calls[1].body.model, 'nanopro');
    assert.equal(calls[1].body.mode, 'file');
    assert.equal(calls[1].body.prefix, 'masterpiece, ');
    assert.equal(calls[1].body.suffix, ', 8k');
    assert.deepEqual(calls[1].body.referenceImages, ['data:image/jpeg;base64,SCENE1']);

    const status = await llmClient.getNotegptStatus('http://127.0.0.1:38421', 'job1');
    assert.equal(status.imageDataUrl, 'data:image/png;base64,NOTEGPT');

    const cancelled = await llmClient.cancelNotegptJob('http://127.0.0.1:38421', 'job1');
    assert.equal(cancelled.ok, true);
  } finally {
    global.fetch = originalFetch;
  }
});

test('llmClient formulates text via local RAG endpoint when provider is rag', async () => {
  const originalFetch = global.fetch;
  const calls = [];

  global.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return {
      ok: true,
      text: async () => JSON.stringify({
        ok: true,
        mode: 'local-faiss',
        truthContext: '### Homebrew Source of Truth\nSunforged Glaive',
        answer: '# Grounded D&D 5e + Homebrew Formulation\nAlexindrania struck with the Sunforged Glaive.'
      })
    };
  };

  try {
    const answer = await llmClient.generateText({
      settings: { provider: 'rag', apiKey: '', notegptUrl: 'http://127.0.0.1:38421' },
      prompt: 'Session summary',
      ragQuery: 'Sunforged Glaive opportunity attack',
      homebrewItems: { hb1: { name: 'Sunforged Glaive' } }
    });
    assert.match(answer, /Sunforged Glaive/);
    assert.equal(calls[0].url, 'http://127.0.0.1:38421/rag/formulate');
    assert.equal(calls[0].body.query, 'Sunforged Glaive opportunity attack');
  } finally {
    global.fetch = originalFetch;
  }
});

test('llmClient routes text generation to local Claude Code CLI bridge when provider is claude-cli', async () => {
  const originalFetch = global.fetch;
  const calls = [];

  global.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return {
      ok: true,
      text: async () => JSON.stringify({
        ok: true,
        text: '# Ambush in the Pines\nAlexindrania raised the Sunforged Glaive.',
        model: 'default'
      })
    };
  };

  try {
    const answer = await llmClient.generateText({
      settings: {
        provider: 'claude-cli',
        customBaseUrl: 'https://agentrouter.org',
        apiKey: 'sk-ar-test',
        textModel: '',
        notegptUrl: 'http://127.0.0.1:38421'
      },
      prompt: 'Narrate session',
      jobId: 'sess_1'
    });
    assert.match(answer, /Ambush in the Pines/);
    assert.equal(calls[0].url, 'http://127.0.0.1:38421/claude/generate');
    assert.equal(calls[0].body.baseUrl, 'https://agentrouter.org');
    assert.equal(calls[0].body.jobId, 'sess_1');
  } finally {
    global.fetch = originalFetch;
  }
});

test('llmClient routes text generation to local Codex CLI bridge when provider is codex-cli', async () => {
  const originalFetch = global.fetch;
  const calls = [];

  global.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return {
      ok: true,
      text: async () => JSON.stringify({
        ok: true,
        text: '# A Green Land\nAlexindrania raised the glaive.',
        model: 'gpt-6.2-astra'
      })
    };
  };

  try {
    const answer = await llmClient.generateText({
      settings: {
        provider: 'codex-cli',
        customBaseUrl: 'https://agentrouter.org/v1',
        apiKey: 'sk-ar-test',
        textModel: 'gpt-6.2-astra',
        notegptUrl: 'http://127.0.0.1:38421'
      },
      prompt: 'Narrate session',
      referenceImages: ['data:image/jpeg;base64,SCENE1'],
      jobId: 'sess_2'
    });
    assert.match(answer, /A Green Land/);
    assert.equal(calls[0].url, 'http://127.0.0.1:38421/codex/generate');
    assert.equal(calls[0].body.model, 'gpt-6.2-astra');
    assert.equal(calls[0].body.baseUrl, 'https://agentrouter.org/v1');
    assert.deepEqual(calls[0].body.referenceImages, ['data:image/jpeg;base64,SCENE1']);
  } finally {
    global.fetch = originalFetch;
  }
});

test('scoreAndExtractKeyMoments prioritizes crits, downs, homebrew, and filters routine filler', () => {
  const critChat = shared.summarizeChatMessage({
    id: 'c1',
    timestamp: 1000,
    speakerName: 'Lyra',
    flavor: 'Sunforged Glaive Attack',
    content: 'For the watch!',
    rolls: [{ formula: '1d20 + 6', total: 26, isCrit: true }],
    targets: ['Goblin Boss'],
    itemName: 'Sunforged Glaive'
  });

  const rec = {
    importantCharacter: { actorName: 'Lyra' },
    homebrewItems: {
      hb1: { name: 'Sunforged Glaive' }
    },
    chatMessages: [critChat],
    combatEvents: [
      { timestamp: 900, type: 'move', summary: 'Goblin 1 moved near Lyra' },
      { timestamp: 950, type: 'turn', summary: "Round 1: Goblin 2's turn" },
      { timestamp: 1100, type: 'damage', summary: 'Lyra dealt 19 dmg to Goblin Boss -19 HP (0/19 HP) [DOWN]' }
    ],
    scenes: {
      s1: { sceneName: 'Pine Ambush', capturedAt: 1200, stats: { coveragePercent: 45 } }
    }
  };

  const { keyMoments, filteredFillerCount } = shared.scoreAndExtractKeyMoments(rec, 10);
  assert.equal(filteredFillerCount, 2);
  assert.equal(keyMoments.length, 3);
  assert.equal(keyMoments[0].timestamp, 1000);
  assert.ok(keyMoments[0].reasons.includes('Critical hit'));
  assert.ok(keyMoments[0].reasons.includes('Homebrew item'));
  assert.ok(keyMoments[1].reasons.includes('Character downed'));

  const prompt = shared.buildNarrativePrompt(rec, { tone: 'humane-novel' });
  assert.match(prompt, /Most Important Story Beats \(3 selected, 2 routine turn\/movement filler events filtered\)/);
});

test('llmClient routes text generation to local Agy CLI bridge when provider is agy-cli', async () => {
  const originalFetch = global.fetch;
  const calls = [];

  global.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return {
      ok: true,
      text: async () => JSON.stringify({
        ok: true,
        text: '# Chronicle by Agy\nLyra struck true.',
        model: 'agy-default'
      })
    };
  };

  try {
    const answer = await llmClient.generateText({
      settings: {
        provider: 'agy-cli',
        textModel: '',
        notegptUrl: 'http://127.0.0.1:38421'
      },
      prompt: 'Narrate key moments',
      jobId: 'sess_agy'
    });
    assert.match(answer, /Chronicle by Agy/);
    assert.equal(calls[0].url, 'http://127.0.0.1:38421/agy/generate');
    assert.equal(calls[0].body.openCmd, false);
    assert.equal(calls[0].body.jobId, 'sess_agy');
  } finally {
    global.fetch = originalFetch;
  }
});

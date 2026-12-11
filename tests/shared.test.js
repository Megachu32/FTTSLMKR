const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const shared = require('../src/shared.js');

test('recognizes an active ready Foundry VTT game from main-world globals', () => {
  const state = shared.classifyFoundrySnapshot({
    url: 'http://localhost:30000/game',
    dom: {
      hasVttBody: true,
      bodyClasses: ['vtt', 'game', 'system-dnd5e'],
      hasBoardCanvas: true,
      hasUiLayout: true,
      hasChatLog: true,
      hasJoinForm: false,
      hasSetupForm: false,
      hasFoundryScript: true
    },
    main: {
      hasFoundryGlobal: true,
      hasGameGlobal: true,
      hasHooksGlobal: true,
      hasFoundryConfig: true,
      gameReady: true,
      worldTitle: 'Curse of Strahd',
      worldId: 'curse-of-strahd',
      systemId: 'dnd5e',
      systemTitle: 'D&D 5e',
      userName: 'Vince',
      isGM: true,
      foundryVersion: '12.331'
    },
    timestamp: 1700000000000
  });

  assert.equal(state.isFoundry, true);
  assert.equal(state.phase, 'game-ready');
  assert.equal(state.worldTitle, 'Curse of Strahd');
  assert.equal(state.systemId, 'dnd5e');
  assert.equal(state.userName, 'Vince');
  assert.equal(state.isGM, true);
  assert.equal(state.host, 'localhost:30000');
});

test('recognizes loading Foundry game before Hooks.ready fires', () => {
  const state = shared.classifyFoundrySnapshot({
    url: 'https://my-table.forge-vtt.com/game',
    dom: {
      hasVttBody: true,
      bodyClasses: ['vtt', 'game'],
      hasBoardCanvas: true,
      hasUiLayout: true,
      hasChatLog: false,
      hasJoinForm: false,
      hasSetupForm: false,
      hasFoundryScript: true
    },
    main: {
      hasFoundryGlobal: true,
      hasGameGlobal: true,
      hasHooksGlobal: true,
      hasFoundryConfig: true,
      gameReady: false
    }
  });

  assert.equal(state.isFoundry, true);
  assert.equal(state.phase, 'game-loading');
  assert.equal(state.host, 'my-table.forge-vtt.com');
});

test('recognizes Foundry join and setup screens from DOM signals', () => {
  const joinState = shared.classifyFoundrySnapshot({
    url: 'http://192.168.1.50:30000/join',
    dom: {
      hasVttBody: true,
      bodyClasses: ['vtt', 'join'],
      hasBoardCanvas: false,
      hasUiLayout: false,
      hasChatLog: false,
      hasJoinForm: true,
      hasSetupForm: false,
      hasFoundryScript: true
    },
    main: null
  });

  assert.equal(joinState.isFoundry, true);
  assert.equal(joinState.phase, 'join');

  const setupState = shared.classifyFoundrySnapshot({
    url: 'http://localhost:30000/setup',
    dom: {
      hasVttBody: true,
      bodyClasses: ['vtt', 'setup'],
      hasBoardCanvas: false,
      hasUiLayout: false,
      hasChatLog: false,
      hasJoinForm: false,
      hasSetupForm: true,
      hasFoundryScript: true
    },
    main: null
  });

  assert.equal(setupState.isFoundry, true);
  assert.equal(setupState.phase, 'setup');
});

test('does not falsely flag regular websites or weak class collisions', () => {
  const normalSite = shared.classifyFoundrySnapshot({
    url: 'https://example.com/',
    dom: {
      hasVttBody: false,
      bodyClasses: ['home'],
      hasBoardCanvas: false,
      hasUiLayout: false,
      hasChatLog: false,
      hasJoinForm: false,
      hasSetupForm: false,
      hasFoundryScript: false
    },
    main: {
      hasFoundryGlobal: false,
      hasGameGlobal: false,
      hasHooksGlobal: false,
      hasFoundryConfig: false
    }
  });

  assert.equal(normalSite.isFoundry, false);
  assert.equal(normalSite.phase, 'none');

  const weakVttClassOnly = shared.classifyFoundrySnapshot({
    url: 'https://video-subtitles-demo.example/vtt',
    dom: {
      hasVttBody: true,
      bodyClasses: ['vtt'],
      hasBoardCanvas: false,
      hasUiLayout: false,
      hasChatLog: false,
      hasJoinForm: false,
      hasSetupForm: false,
      hasFoundryScript: false
    },
    main: null
  });

  assert.equal(weakVttClassOnly.isFoundry, false);
});

test('creates short comprehendable access logs and suppresses duplicates', () => {
  const nonFoundry = { isFoundry: false, phase: 'none', url: 'https://example.com' };
  assert.equal(shared.createAccessLogEntry(null, nonFoundry, 1000), null);

  const loadingState = {
    isFoundry: true,
    phase: 'game-loading',
    host: 'localhost:30000',
    url: 'http://localhost:30000/game'
  };
  const loadingLog = shared.createAccessLogEntry(null, loadingState, 2000);
  assert.equal(loadingLog.kind, 'accessed');
  assert.equal(loadingLog.message, 'Foundry game loading (localhost:30000)');

  const readyState = {
    isFoundry: true,
    phase: 'game-ready',
    worldTitle: 'Curse of Strahd',
    worldId: 'curse-of-strahd',
    systemId: 'dnd5e',
    userName: 'Vince',
    isGM: true,
    host: 'localhost:30000',
    url: 'http://localhost:30000/game'
  };
  const readyLog = shared.createAccessLogEntry(loadingState, readyState, 3000);
  assert.equal(readyLog.kind, 'updated');
  assert.equal(readyLog.message, 'Game ready: "Curse of Strahd" (dnd5e • GM: Vince)');

  // Duplicate report should be ignored
  assert.equal(shared.createAccessLogEntry(readyState, { ...readyState }, 4000), null);

  // Leaving Foundry page should be logged concisely
  const leftLog = shared.createAccessLogEntry(readyState, nonFoundry, 5000);
  assert.equal(leftLog.kind, 'left');
  assert.equal(leftLog.message, 'Left Foundry page (localhost:30000)');
});

test('returns expected badge styles and verifies manifest asset paths exist', () => {
  assert.deepEqual(shared.getBadgeForState(null), { text: '', color: '#64748b' });
  assert.deepEqual(shared.getBadgeForState({ isFoundry: true, phase: 'game-ready' }), {
    text: 'ON',
    color: '#16a34a'
  });

  const rootDir = path.resolve(__dirname, '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'));

  assert.equal(manifest.manifest_version, 3);
  assert.ok(fs.existsSync(path.join(rootDir, manifest.background.service_worker)));

  for (const cs of manifest.content_scripts) {
    for (const jsFile of cs.js) {
      assert.ok(fs.existsSync(path.join(rootDir, jsFile)), `Missing content script: ${jsFile}`);
    }
  }

  for (const iconPath of Object.values(manifest.icons)) {
    assert.ok(fs.existsSync(path.join(rootDir, iconPath)), `Missing icon: ${iconPath}`);
  }
});

test('findMatchingToken matches exact tokenId without colliding on null or shared actorId', () => {
  const tokens = [
    { tokenId: 'tok_1', actorId: null, actorName: 'Marker A', tokenName: 'Marker A' },
    { tokenId: 'tok_2', actorId: null, actorName: 'Marker B', tokenName: 'Marker B' },
    { tokenId: 'tok_3', actorId: 'act_goblin', actorName: 'Goblin', tokenName: 'Goblin 1' },
    { tokenId: 'tok_4', actorId: 'act_goblin', actorName: 'Goblin', tokenName: 'Goblin 2' }
  ];

  // Selecting tok_1 must not match tok_2 even though both have actorId: null
  const m1 = shared.findMatchingToken(tokens, { tokenId: 'tok_1', actorId: null });
  assert.equal(m1.tokenId, 'tok_1');

  // Selecting tok_3 must not jump to tok_4 even though both share act_goblin
  const m3 = shared.findMatchingToken(tokens, { tokenId: 'tok_3', actorId: 'act_goblin' });
  assert.equal(m3.tokenId, 'tok_3');

  // Fallback to actorId only when tokenId is absent and actorId is non-null
  const mFallback = shared.findMatchingToken(tokens, { actorId: 'act_goblin' });
  assert.equal(mFallback.tokenId, 'tok_3');
});

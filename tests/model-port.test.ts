import assert from 'node:assert/strict';
import { it } from 'node:test';

it('a cold background reconnect does not replace known model and voice states with defaults', async () => {
  let connect, receive;
  const unused = { addListener() {} };
  globalThis.chrome = {
    runtime: {
      onInstalled: unused,
      onStartup: unused,
      onConnect: { addListener(fn) { connect = fn; } },
      onMessage: { addListener(fn) { receive = fn; } },
    },
    action: { onClicked: unused },
    contextMenus: { onClicked: unused },
    commands: { onCommand: unused },
  };

  try {
    await import('../src/background/index.js');
    const events = [];
    connect({
      name: 'inktrans-stream',
      onDisconnect: unused,
      onMessage: unused,
      postMessage: (event) => events.push(event),
    });
    assert.deepEqual(events.map((event) => event.type), []);

    const status = { localModelId: 'hy-mt-1.8b', state: 'ready', cached: true };
    const models = {
      type: 'MODEL_STATUS_EVENT',
      status,
      allModels: { models: { 'hy-mt-1.8b': status }, loadedModelIds: ['hy-mt-1.8b'] },
    };
    const voice = { type: 'KOKORO_STATUS_EVENT', status: { state: 'idle', cached: true } };
    receive(models);
    receive(voice);
    const deleted = { ...voice, status: { state: 'idle', cached: false } };
    receive(deleted);
    assert.deepEqual(events, [models, voice, deleted]);
  } finally {
    delete globalThis.chrome;
  }
});

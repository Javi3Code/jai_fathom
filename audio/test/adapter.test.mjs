// Tests for the agnostic audio adapter module (fathom-audio-adapter T3).
// Run with: node --test audio/test/
// No real audio, no real network, no real processes: spawn/fetch are injected.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { checkSttAdapter, checkTtsAdapter } from '../ports.mjs';
import { createAudio } from '../index.mjs';
import { createSayAdapter } from '../adapters/say.mjs';
import { createLocalSttAdapter } from '../adapters/local-stt.mjs';

// --- test doubles -----------------------------------------------------------

function fakeChild({ stdout = '', stderr = '', exitCode = 0, error = null } = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = {
    chunks: [],
    write(data) { this.chunks.push(data); },
    end() {},
  };
  process.nextTick(() => {
    if (error) {
      child.emit('error', error);
      return;
    }
    if (stdout) child.stdout.emit('data', Buffer.from(stdout));
    if (stderr) child.stderr.emit('data', Buffer.from(stderr));
    child.emit('close', exitCode);
  });
  return child;
}

// --- ports contract ---------------------------------------------------------

test('a fake adapter object satisfies the STT and TTS ports', () => {
  const stt = {
    transcribe: async () => 'texto',
    probe: () => ({ kind: 'stt', ready: true }),
  };
  const tts = {
    speak: async () => ({ audio: null }),
    probe: () => ({ kind: 'tts', ready: true }),
  };
  checkSttAdapter(stt);
  checkTtsAdapter(tts);
});

test('port checks reject adapters missing the required methods', () => {
  assert.throws(() => checkSttAdapter({ probe: () => ({}) }), /transcribe/);
  assert.throws(() => checkSttAdapter({ transcribe: async () => '' }), /probe/);
  assert.throws(() => checkTtsAdapter({ probe: () => ({}) }), /speak/);
  assert.throws(() => checkTtsAdapter({ speak: async () => ({}) }), /probe/);
  assert.throws(() => checkSttAdapter(null), /object/i);
  assert.throws(() => checkTtsAdapter(undefined), /object/i);
});

// --- registry ---------------------------------------------------------------

test('registry resolves STT and TTS adapters from config', () => {
  const audio = createAudio({
    stt: { kind: 'local-stt', url: 'http://127.0.0.1:8123/transcribe' },
    tts: { kind: 'say' },
  });
  checkSttAdapter(audio.stt);
  checkTtsAdapter(audio.tts);
  assert.equal(typeof audio.stt.transcribe, 'function');
  assert.equal(typeof audio.tts.speak, 'function');
});

test('registry throws on unknown adapter kinds', () => {
  assert.throws(
    () => createAudio({ stt: { kind: 'nope' }, tts: { kind: 'say' } }),
    /unknown stt adapter kind/i,
  );
  assert.throws(
    () => createAudio({ stt: { kind: 'local-stt', url: 'http://127.0.0.1:8123/x' }, tts: { kind: 'nope' } }),
    /unknown tts adapter kind/i,
  );
});

test('registry throws when stt or tts config is missing', () => {
  assert.throws(() => createAudio({}), /stt/i);
  assert.throws(
    () => createAudio({ stt: { kind: 'local-stt', url: 'http://127.0.0.1:8123/x' } }),
    /tts/i,
  );
});

// --- say TTS adapter ----------------------------------------------------------

test('say adapter builds the correct say command without producing audio', async () => {
  const calls = [];
  const adapter = createSayAdapter({
    spawn: (cmd, args) => {
      calls.push({ cmd, args });
      return fakeChild({ exitCode: 0 });
    },
  });
  const result = await adapter.speak('hola mundo');
  assert.deepEqual(calls, [{ cmd: 'say', args: ['hola mundo'] }]);
  assert.deepEqual(result.command, ['say', 'hola mundo']);
  assert.equal(result.exitCode, 0);
  assert.equal(result.audio, null); // speaks directly; no file produced
});

test('say adapter reports non-zero exit and stderr', async () => {
  const adapter = createSayAdapter({
    spawn: () => fakeChild({ exitCode: 1, stderr: 'Say: voice not found' }),
  });
  const result = await adapter.speak('hola');
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /voice not found/);
});

test('say adapter probe reports the tts capability', () => {
  const adapter = createSayAdapter({ spawn: () => fakeChild() });
  assert.deepEqual(adapter.probe(), { kind: 'tts', ready: true, detail: 'say' });
});

// --- local-stt adapter ---------------------------------------------------------

test('local-stt command mode runs the configured command and returns stdout text', async () => {
  const spawned = [];
  const adapter = createLocalSttAdapter({
    command: 'stt-cli',
    spawn: (cmd, args) => {
      spawned.push({ cmd, args });
      return fakeChild({ stdout: '  texto listo \n' });
    },
  });
  const text = await adapter.transcribe('/tmp/fathom-audio.wav');
  assert.equal(text, 'texto listo');
  assert.deepEqual(spawned, [{ cmd: 'stt-cli', args: ['/tmp/fathom-audio.wav'] }]);
});

test('local-stt command mode feeds Buffer input through stdin', async () => {
  let child;
  const adapter = createLocalSttAdapter({
    command: 'stt-cli',
    args: ['--stdin'],
    spawn: (cmd, args) => {
      child = fakeChild({ stdout: 'ok' });
      assert.deepEqual(args, ['--stdin']);
      return child;
    },
  });
  const text = await adapter.transcribe(Buffer.from('raw-audio-bytes'));
  assert.equal(text, 'ok');
  assert.deepEqual(Buffer.concat(child.stdin.chunks), Buffer.from('raw-audio-bytes'));
});

test('local-stt endpoint mode calls the configured loopback endpoint', async () => {
  const seen = [];
  const adapter = createLocalSttAdapter({
    url: 'http://127.0.0.1:8123/transcribe',
    fetch: async (url, opts) => {
      seen.push({ url, opts });
      return { ok: true, status: 200, text: async () => 'hola endpoint' };
    },
  });
  const text = await adapter.transcribe(Buffer.from('fake-audio'));
  assert.equal(text, 'hola endpoint');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'http://127.0.0.1:8123/transcribe');
  assert.equal(seen[0].opts.method, 'POST');
  assert.deepEqual(seen[0].opts.body, Buffer.from('fake-audio'));
});

test('local-stt endpoint mode rejects non-ok responses', async () => {
  const adapter = createLocalSttAdapter({
    url: 'http://127.0.0.1:8123/transcribe',
    fetch: async () => ({ ok: false, status: 500, text: async () => 'boom' }),
  });
  await assert.rejects(() => adapter.transcribe(Buffer.from('x')), /HTTP 500/);
});

test('local-stt requires exactly one of command or url', () => {
  assert.throws(() => createLocalSttAdapter({}), /command.*url|url.*command/i);
  assert.throws(
    () => createLocalSttAdapter({ command: 'stt-cli', url: 'http://127.0.0.1:8123/x' }),
    /only one/i,
  );
});

test('local-stt probe reports the stt capability with its mode', () => {
  const byCommand = createLocalSttAdapter({ command: 'stt-cli' });
  assert.deepEqual(byCommand.probe(), { kind: 'stt', ready: true, detail: 'command' });
  const byUrl = createLocalSttAdapter({ url: 'http://127.0.0.1:8123/x' });
  assert.deepEqual(byUrl.probe(), { kind: 'stt', ready: true, detail: 'endpoint' });
});
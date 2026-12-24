/**
 * Audio adapter registry — fathom-audio-adapter T1.
 *
 * `createAudio(config)` resolves STT and TTS adapters from a config object.
 * The ports contract (ports.mjs) never names an engine; this registry maps
 * config entries to adapter factories:
 *
 *   createAudio({
 *     stt: { kind: 'local-stt', command: 'stt-cli' }        // or { kind: 'local-stt', url: 'http://127.0.0.1:<port>/...' }
 *     tts: { kind: 'say', voice?: '...' },
 *   })
 *
 * Extra factories can be supplied per call via the second argument, so new
 * engines can be bound without touching the contract:
 *   createAudio(config, { 'tts:my-engine': createMyEngineAdapter })
 */
import { checkSttAdapter, checkTtsAdapter } from './ports.mjs';
import { createSayAdapter } from './adapters/say.mjs';
import { createLocalSttAdapter } from './adapters/local-stt.mjs';

/** Built-in factories, keyed by "<port>:<kind>". */
const BUILT_IN_ADAPTERS = {
  'tts:say': createSayAdapter,
  'stt:local-stt': createLocalSttAdapter,
};

function resolveAdapter(port, entry, registry) {
  if (!entry || typeof entry !== 'object') {
    throw new Error(`createAudio: config.${port} must be an object with a "kind" field`);
  }
  const { kind, ...options } = entry;
  if (!kind) {
    throw new Error(`createAudio: config.${port} is missing a "kind" field`);
  }
  const factory = registry[`${port}:${kind}`];
  if (!factory) {
    throw new Error(`createAudio: unknown ${port} adapter kind "${kind}"`);
  }
  const adapter = factory(options);
  return port === 'stt' ? checkSttAdapter(adapter) : checkTtsAdapter(adapter);
}

/**
 * Resolve STT and TTS adapters from config.
 * @param {{ stt?: object, tts?: object }} config
 * @param {Record<string, Function>} [extraAdapters] additional "<port>:<kind>" factories.
 * @returns {{ stt: object, tts: object }} adapters satisfying the ports.
 */
export function createAudio(config = {}, extraAdapters = {}) {
  const registry = { ...BUILT_IN_ADAPTERS, ...extraAdapters };
  if (!config || !config.stt) {
    throw new Error('createAudio: config.stt is required');
  }
  if (!config.tts) {
    throw new Error('createAudio: config.tts is required');
  }
  return {
    stt: resolveAdapter('stt', config.stt, registry),
    tts: resolveAdapter('tts', config.tts, registry),
  };
}
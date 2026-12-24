/**
 * Audio adapter contract (ports) — fathom-audio-adapter T1.
 *
 * The repo does NOT know which concrete STT/TTS engine is used. Engines are
 * bound by configuration only (see the registry in index.mjs); nothing in this
 * file names any engine.
 *
 * STT port (speech-to-text):
 *   transcribe(input) -> Promise<string>
 *     input: Buffer (raw audio bytes) or string (path to an audio file).
 *     resolves to the transcribed text.
 *   probe() -> { kind: 'stt', ready: boolean, detail?: string }
 *     offline capability check; must not perform I/O.
 *
 * TTS port (text-to-speech):
 *   speak(text) -> Promise<AudioResult>
 *     text: string.
 *     AudioResult: { audio: Buffer | string | null, ...engineMeta }
 *       `audio` is a Buffer (raw audio), a string path to an audio file, or
 *       null when the engine speaks directly without producing a file.
 *   probe() -> { kind: 'tts', ready: boolean, detail?: string }
 *     offline capability check; must not perform I/O.
 *
 * Adapters are plain objects; factories receive their options from config.
 */

/**
 * Validate that `adapter` satisfies the STT port.
 * @throws {TypeError} when the adapter does not implement the port.
 */
export function checkSttAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') {
    throw new TypeError('STT adapter must be an object');
  }
  if (typeof adapter.transcribe !== 'function') {
    throw new TypeError('STT adapter must implement transcribe(input) -> text');
  }
  if (typeof adapter.probe !== 'function') {
    throw new TypeError('STT adapter must implement probe()');
  }
  return adapter;
}

/**
 * Validate that `adapter` satisfies the TTS port.
 * @throws {TypeError} when the adapter does not implement the port.
 */
export function checkTtsAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') {
    throw new TypeError('TTS adapter must be an object');
  }
  if (typeof adapter.speak !== 'function') {
    throw new TypeError('TTS adapter must implement speak(text) -> audio');
  }
  if (typeof adapter.probe !== 'function') {
    throw new TypeError('TTS adapter must implement probe()');
  }
  return adapter;
}
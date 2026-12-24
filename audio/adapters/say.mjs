/**
 * macOS `say` TTS adapter — fathom-audio-adapter T2.
 *
 * Implements the TTS port (see ../ports.mjs) by spawning the system `say`
 * command. The contract never references this adapter by name; it is bound
 * through the registry in ../index.mjs via config: { tts: { kind: 'say' } }.
 *
 * Options:
 *   voice  optional voice name passed to `say -v <voice>`.
 *   spawn  injectable spawn implementation (tests); defaults to
 *          node:child_process spawn. Signature: (command, args) -> child.
 */
import { spawn as nodeSpawn } from 'node:child_process';

export function createSayAdapter(options = {}) {
  const spawnImpl = options.spawn || nodeSpawn;
  const voice = options.voice || null;

  /** Build the full `say` command line for the given text. */
  function buildCommand(text) {
    const args = [];
    if (voice) args.push('-v', voice);
    args.push(text);
    return ['say', ...args];
  }

  return {
    /**
     * Speak `text` with the system `say` command.
     * @param {string} text
     * @returns {Promise<{ audio: null, command: string[], exitCode: number, stderr: string }>}
     *   `say` speaks directly and produces no audio file, so `audio` is null.
     */
    async speak(text) {
      if (typeof text !== 'string' || text.length === 0) {
        throw new TypeError('say adapter: speak(text) requires a non-empty string');
      }
      const command = buildCommand(text);
      const { code, stderr } = await new Promise((resolve, reject) => {
        const child = spawnImpl(command[0], command.slice(1));
        let stderrData = '';
        if (child.stderr && typeof child.stderr.on === 'function') {
          child.stderr.on('data', (chunk) => { stderrData += chunk; });
        }
        child.on('error', reject);
        child.on('close', (exitCode) => resolve({ code: exitCode, stderr: stderrData }));
      });
      return { audio: null, command, exitCode: code, stderr };
    },

    probe() {
      return { kind: 'tts', ready: true, detail: voice ? `say (${voice})` : 'say' };
    },
  };
}
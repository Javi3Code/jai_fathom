/**
 * Configurable local STT adapter — fathom-audio-adapter T2.
 *
 * Implements the STT port (see ../ports.mjs). The binding mode is chosen by
 * config, never by the contract:
 *   - command mode:  { command: '<bin>', args?: [...] }  runs a configured
 *     command; a Buffer input is fed through stdin, a string path is passed
 *     as the final argument; stdout (trimmed) is the transcription.
 *   - endpoint mode: { url: 'http://127.0.0.1:<port>/...' }  POSTs the audio
 *     bytes to a configured local (loopback) HTTP endpoint; the response text
 *     is the transcription.
 *
 * Options:
 *   command, args, url  as above (exactly one of command/url is required).
 *   spawn  injectable spawn implementation (tests); defaults to
 *          node:child_process spawn. Signature: (command, args) -> child.
 *   fetch  injectable fetch implementation (tests); defaults to global fetch.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';

export function createLocalSttAdapter(options = {}) {
  const { command = null, args: extraArgs = [], url = null, fetch: fetchImpl = null } = options;

  const mode = command ? 'command' : url ? 'endpoint' : null;
  if (!mode) {
    throw new Error('local-stt adapter: configure either `command` or `url`');
  }
  if (command && url) {
    throw new Error('local-stt adapter: configure only one of `command` or `url`');
  }

  const spawnImpl = options.spawn || nodeSpawn;

  function assertAudioInput(input) {
    if (!Buffer.isBuffer(input) && typeof input !== 'string') {
      throw new TypeError('local-stt adapter: transcribe(input) requires a Buffer or a path string');
    }
  }

  async function runCommand(input) {
    const useStdin = Buffer.isBuffer(input);
    const cmdArgs = [...extraArgs];
    if (!useStdin) cmdArgs.push(input); // pass the audio path to the command
    return new Promise((resolve, reject) => {
      const child = spawnImpl(command, cmdArgs);
      let stdout = '';
      let stderr = '';
      if (child.stdout && typeof child.stdout.on === 'function') {
        child.stdout.on('data', (chunk) => { stdout += chunk; });
      }
      if (child.stderr && typeof child.stderr.on === 'function') {
        child.stderr.on('data', (chunk) => { stderr += chunk; });
      }
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) {
          reject(new Error(`local-stt command failed (exit ${code}): ${stderr.trim()}`));
        } else {
          resolve(stdout.trim());
        }
      });
      if (useStdin && child.stdin) {
        child.stdin.write(input);
        child.stdin.end();
      }
    });
  }

  async function runEndpoint(input) {
    const fetchFn = fetchImpl || globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      throw new Error('local-stt endpoint mode: no fetch implementation available');
    }
    const body = Buffer.isBuffer(input) ? input : await readFile(input);
    const response = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body,
    });
    if (!response.ok) {
      throw new Error(`local-stt endpoint failed (HTTP ${response.status})`);
    }
    return (await response.text()).trim();
  }

  return {
    /**
     * Transcribe audio to text.
     * @param {Buffer|string} input raw audio bytes or a path to an audio file.
     * @returns {Promise<string>} the transcribed text.
     */
    async transcribe(input) {
      assertAudioInput(input);
      return mode === 'command' ? runCommand(input) : runEndpoint(input);
    },

    probe() {
      return { kind: 'stt', ready: true, detail: mode };
    },
  };
}
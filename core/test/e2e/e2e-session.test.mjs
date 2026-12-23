/**
 * node:test wrapper for the agent-os e2e evidence run (ticket
 * odd/tasks/agent-os-fathom-e2e-evidence.md, signal 3; spec T3 of
 * odd/tasks/fathom-backlog-sweep.md).
 *
 * Runs `mcp-e2e.mjs` (the deterministic stdio e2e against the BUILT server
 * `core/dist/mcp/server.js`) as a child process and asserts:
 *   - exit code 0 and the `E2E PASS` marker on stdout,
 *   - the durable run record at odd/evidence/agent-os-e2e/run-record.json
 *     exists, parses, reports exit_code 0 and a passing assertion for every
 *     recorded step, and its tool-call sequence covers the full agentic
 *     session flow.
 *
 * Run (from the repo root, after `pnpm build` in core):
 *   node --test core/test/e2e/e2e-session.test.mjs
 *
 * The wrapper itself writes nothing; the child script owns the only
 * in-repository write (the run record).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const coreDir = path.resolve(here, "..", "..");
const scriptPath = path.join(here, "mcp-e2e.mjs");
const recordPath = path.resolve(coreDir, "..", "odd", "evidence", "agent-os-e2e", "run-record.json");

/** The tools the full agentic session must touch, in flow order. */
const EXPECTED_TOOLS = [
  "_adapter_add",
  "_session_open",
  "_session_update",
  "_session_question",
  "_session_answer",
  "_session_steer",
  "_session_variants",
  "_scene_get",
  "_scene_propose",
  "_scene_get",
  "_proposal_decide",
  "_scene_get",
  "_session_update",
  "_result_record",
  "_result_decide",
  "_board_pulse",
];

test("agent-os e2e: the stdio agentic-session run exits 0 with deterministic assertions", () => {
  assert.ok(existsSync(scriptPath), `e2e script missing: ${scriptPath}`);
  const res = spawnSync(process.execPath, [scriptPath], {
    cwd: coreDir,
    encoding: "utf8",
    timeout: 180_000,
  });
  assert.equal(
    res.status,
    0,
    `expected exit 0, got ${res.status}\n--- stdout ---\n${res.stdout}\n--- stderr ---\n${res.stderr}`,
  );
  assert.match(res.stdout, /E2E PASS/);

  // The durable run record: the evidence artifact of signal 3.
  assert.ok(existsSync(recordPath), `run record missing: ${recordPath}`);
  const record = JSON.parse(readFileSync(recordPath, "utf8"));
  assert.equal(record.exit_code, 0, "run record must report exit_code 0");
  assert.ok(Array.isArray(record.assertions) && record.assertions.length > 0, "record needs assertions");
  for (const a of record.assertions) {
    assert.equal(a.pass, true, `assertion failed in record: ${a.label}`);
  }
  const tools = record.tool_calls.map((c) => c.tool);
  assert.deepEqual(tools, EXPECTED_TOOLS, "tool-call sequence must cover the full session flow");
});
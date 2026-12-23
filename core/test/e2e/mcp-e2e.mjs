/**
 * Deterministic end-to-end agent-session run over the FATHOM MCP stdio
 * surface — the durable evidence for signal 3 of
 * `odd/tasks/agent-os-fathom-e2e-evidence.md` (task T3 of
 * `odd/tasks/fathom-backlog-sweep.md`, spec S2 B2 / S3 / S4).
 *
 * What it does:
 *   1. Seeds a temp scenes dir (system temp only — never inside the repo)
 *      with one scene (`page:e2e-agent-session`, one keyed node A1) and a
 *      board listing it, using the BUILT library (`core/dist/src/index.js`).
 *   2. Spawns the BUILT server (`core/dist/mcp/server.js`) over stdio with
 *      `FATHOM_SCENES_DIR` pointed at the temp dir and drives ONE complete
 *      agentic session through the frozen 41-tool MCP surface (41 since the
 *      additive `_version_restore` of backlog sweep T1):
 *      adapter → session open → running → question/answer → steer →
 *      variant request → proposal (pending, scene untouched) → human
 *      decision (accepted, scene mutated) → session completed → result
 *      record + human decision → board pulse.
 *   3. Asserts deterministically (exact observed values; the scene JSON is
 *      byte-compared before vs after the decision) and exits 0 only when
 *      every assertion passes.
 *   4. On success, writes the durable run record to
 *      `odd/evidence/agent-os-e2e/run-record.json` (the ONE allowed
 *      in-repository write): timestamp, exact assertions with observed
 *      values, exit code, tool-call sequence. No secrets are recorded
 *      (credential refs stay indirect `env:` references).
 *
 * Constraints honored: no network, no new dependencies (the MCP SDK client
 * is an existing core dependency), no writes inside the repo except the run
 * record; the temp scenes dir is removed in teardown.
 *
 * Run (from the repo root, after `pnpm build` in core):
 *   node core/test/e2e/mcp-e2e.mjs            # run + write the run record
 *   node core/test/e2e/mcp-e2e.mjs --no-record # run only, no record write
 *
 * Exit codes: 0 = all assertions passed (record written unless --no-record);
 * 1 = any assertion failed, the server failed to start, or the build is
 * missing (the record is written ONLY on a fully passing run — a failed run
 * is not evidence).
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  createScene,
  addElement,
  saveScene,
  createBoard,
  saveBoard,
} from "../../dist/src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const coreDir = path.resolve(here, "..", "..");
const repoRoot = path.resolve(coreDir, "..");
const serverPath = path.join(coreDir, "dist", "mcp", "server.js");
const recordPath = path.join(repoRoot, "odd", "evidence", "agent-os-e2e", "run-record.json");

const SPACE_ID = "page:e2e-agent-session";
const ADAPTER_ID = "adp:e2e-runner";
const HUMAN = { kind: "human", origin: "operator" };
const AGENT_ORIGIN = "agent:e2e-runner";
const EXPECTED_TOOL_COUNT = 41; // the frozen MCP surface pin (ADR 0012 discipline):
// 41 tools since the additive `_version_restore` (backlog sweep T1, FR-26 /
// INV-17 version restore); the historical per-version counts (35..40) are history.

// --- Assertion ledger --------------------------------------------------------

const assertions = [];
let failures = 0;

/** Record a passing assertion; on failure print it and count the failure. */
function check(label, observed, pass) {
  assertions.push({ label, observed, pass: Boolean(pass) });
  if (pass) {
    console.log(`ASSERT OK [${assertions.length}]: ${label} — observed ${JSON.stringify(observed)}`);
  } else {
    failures += 1;
    console.error(`ASSERT FAIL [${assertions.length}]: ${label} — observed ${JSON.stringify(observed)}`);
  }
}

function eq(label, actual, expected) {
  check(label, { actual, expected }, actual === expected);
}

function match(label, value, pattern) {
  check(label, { value, pattern: String(pattern) }, pattern.test(value));
}

// --- Run record --------------------------------------------------------------

const toolCalls = [];

// --- Fixture (library, temp scenes dir) --------------------------------------

function seedFixture(scenesDir) {
  let scene = createScene(SPACE_ID);
  scene = addElement(scene, "nodes", {
    semantic_type: "concept",
    title: "Captura de contexto",
    provenance: HUMAN,
    key: "A1",
  });
  saveScene(scenesDir, scene);
  const board = createBoard();
  board.spaces.push({
    space_id: SPACE_ID,
    kind: "primary",
    title: "E2E agent-session workspace",
    status: "open",
  });
  saveBoard(scenesDir, board);
  return scene;
}

// --- Main ---------------------------------------------------------------------

async function main() {
  const noRecord = process.argv.includes("--no-record");
  const startedAt = new Date().toISOString();

  if (!existsSync(serverPath)) {
    console.error(
      `E2E ERROR: built server missing at ${serverPath} — run \`pnpm build\` in core first.`,
    );
    process.exit(1);
  }

  const scenesDir = mkdtempSync(path.join(tmpdir(), "fathom-e2e-"));
  let client;
  try {
    seedFixture(scenesDir);

    // Spawn the BUILT server over stdio; the scenes dir is the temp fixture.
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverPath],
      env: { ...process.env, FATHOM_SCENES_DIR: scenesDir },
      stderr: "inherit",
    });
    client = new Client({ name: "fathom-e2e-agent-session", version: "0.0.0" });
    await client.connect(transport);

    /** Call a tool; tool errors (isError) abort the run with their text. */
    async function call(tool, args) {
      const result = await client.callTool({ name: tool, arguments: args });
      const block = result.content.find((c) => c.type === "text");
      const text = block ? block.text : "";
      if (result.isError) {
        throw new Error(`${tool} returned a tool error: ${text}`);
      }
      const parsed = JSON.parse(text);
      toolCalls.push({ seq: toolCalls.length + 1, tool, arguments: args, observed: parsed });
      return parsed;
    }

    // 0. The frozen tool surface is intact (the promotion contract pin):
    // exactly 41 tools, including the additive `_version_restore` (T1).
    const { tools } = await client.listTools();
    eq("frozen MCP surface is exactly 41 tools", tools.length, EXPECTED_TOOL_COUNT);
    check(
      "the additive _version_restore tool is present in the surface",
      { present: tools.some((t) => t.name === "_version_restore") },
      tools.some((t) => t.name === "_version_restore"),
    );

    // 1. Register the harness adapter (INV-08: indirect credential_ref only).
    const adapter = await call("_adapter_add", {
      adapter_id: ADAPTER_ID,
      kind: "mcp",
      endpoint: "stdio://fathom-e2e",
      capabilities: ["propose", "question"],
      owner: "e2e",
      credential_ref: "env:FATHOM_E2E_TOKEN",
    });
    eq("_adapter_add returns the registered adapter id", adapter.adapter_id, ADAPTER_ID);
    eq("_adapter_add returns the adapter kind", adapter.kind, "mcp");

    // 2. Open the work session over scope A1 (semantic context built from the scene).
    const opened = await call("_session_open", {
      adapter_id: ADAPTER_ID,
      originating_space_id: SPACE_ID,
      scope_keys: ["A1"],
      goal: "Drive a complete agentic session end to end over the MCP surface",
    });
    match("_session_open returns a ses: session id", opened.session.session_id, /^ses:/);
    eq("_session_open opens the session in state requested", opened.session.state, "requested");
    eq(
      "_session_open snapshots the adapter on the session",
      opened.session.adapter_snapshot.adapter_id,
      ADAPTER_ID,
    );
    eq(
      "_session_open returns the semantic context for the session",
      opened.context.context_id,
      opened.session.context_id,
    );
    const sessionId = opened.session.session_id;

    // 3. Lifecycle: requested -> running.
    const running = await call("_session_update", { session_id: sessionId, state: "running" });
    eq("_session_update moves the session to running", running.state, "running");

    // 4. Question channel (ADR 0014): ask, then answer.
    const asked = await call("_session_question", {
      session_id: sessionId,
      prompt: "Which candidate count should the session spin?",
      options: ["two", "three"],
    });
    eq("_session_question moves the session to awaiting_input", asked.state, "awaiting_input");
    eq(
      "_session_question attaches the open question",
      asked.question.prompt,
      "Which candidate count should the session spin?",
    );
    const answered = await call("_session_answer", { session_id: sessionId, answer: "three" });
    eq("_session_answer returns the session to running", answered.state, "running");
    eq("_session_answer appends exactly one answer", answered.answers.length, 1);
    eq("_session_answer records the answer text", answered.answers[0].answer, "three");
    check(
      "_session_answer clears the open question",
      { question: answered.question ?? null },
      answered.question === undefined,
    );

    // 5. Mid-run steering (v0.6 T2) — the session keeps running.
    const steered = await call("_session_steer", {
      session_id: sessionId,
      instruction: "Prefer deterministic outputs in every variation",
    });
    eq("_session_steer keeps the session running", steered.state, "running");
    eq("_session_steer queues exactly one instruction", steered.steer_queue.length, 1);
    eq(
      "_session_steer records the instruction verbatim",
      steered.steer_queue[0].instruction,
      "Prefer deterministic outputs in every variation",
    );

    // 6. Candidate-variant request (v0.6 T3 crazy 8s) — a record, not a design write.
    const variantRequested = await call("_session_variants", {
      session_id: sessionId,
      scope_keys: ["A1"],
      count: 3,
    });
    eq("_session_variants keeps the session running", variantRequested.state, "running");
    eq("_session_variants records the requested count", variantRequested.variant_request.count, 3);
    eq(
      "_session_variants records the resolved scope keys",
      JSON.stringify(variantRequested.variant_request.scope_keys),
      JSON.stringify(["A1"]),
    );

    // 7. Snapshot the scene through the read surface BEFORE any proposal.
    const sceneBefore = await call("_scene_get", { space_id: SPACE_ID });
    eq("scene before proposal holds exactly one node", sceneBefore.semantic_layer.nodes.length, 1);
    eq("scene before proposal holds no agent actions", sceneBefore.semantic_layer.agent_actions.length, 0);

    // 8. Agent proposal (ADR 0005): pending, never mutating content.
    const proposed = await call("_scene_propose", {
      space_id: SPACE_ID,
      change_kind: "create",
      target: "B1",
      preview: "Add task node B1 produced by the e2e session",
      origin: AGENT_ORIGIN,
      payload: {
        category: "nodes",
        input: {
          semantic_type: "task",
          title: "E2E follow-up task",
          provenance: { kind: "agent", origin: AGENT_ORIGIN },
          key: "B1",
        },
      },
    });
    match("_scene_propose returns a prp: proposal id", proposed.proposal_id, /^prp:/);
    eq("_scene_propose leaves the proposal pending", proposed.state, "pending");
    eq("_scene_propose echoes the change kind", proposed.change_kind, "create");

    // 9. The pending proposal MUST NOT have touched the scene CONTENT. The
    // proposal record itself lives in the scene's agent_actions ledger (the
    // proposal mechanism), so the unchanged-content assertion strips that
    // ledger and compares everything else, then pins the ledger delta: exactly
    // one NEW pending action carrying the proposed id.
    const sceneAfterPropose = await call("_scene_get", { space_id: SPACE_ID });
    check(
      "scene design content is identical before vs after the pending proposal",
      {
        before_bytes: contentDigest(sceneBefore).length,
        after_bytes: contentDigest(sceneAfterPropose).length,
      },
      contentDigest(sceneAfterPropose) === contentDigest(sceneBefore),
    );
    eq(
      "pending proposal appends exactly one agent action",
      sceneAfterPropose.semantic_layer.agent_actions.length,
      1,
    );
    eq(
      "the appended agent action is the pending proposal itself",
      sceneAfterPropose.semantic_layer.agent_actions[0].proposal_id,
      proposed.proposal_id,
    );
    eq(
      "the appended agent action is pending",
      sceneAfterPropose.semantic_layer.agent_actions[0].state,
      "pending",
    );

    // 10. Human decision (ADR 0005): accepted applies the change.
    const decided = await call("_proposal_decide", {
      space_id: SPACE_ID,
      proposal_id: proposed.proposal_id,
      outcome: "accepted",
      actor: "operator:e2e",
      rationale: "Accept the session proposal in the e2e run",
    });
    eq("_proposal_decide terminalizes the proposal as accepted", decided.state, "accepted");
    eq("_proposal_decide records the decision outcome", decided.decision.outcome, "accepted");
    eq("_proposal_decide records the human actor", decided.decision.actor, "operator:e2e");

    // 11. The scene HAS now changed: node B1 applied, two nodes total.
    const sceneAfterDecision = await call("_scene_get", { space_id: SPACE_ID });
    eq("scene after decision holds exactly two nodes", sceneAfterDecision.semantic_layer.nodes.length, 2);
    const createdNode = sceneAfterDecision.semantic_layer.nodes.find((n) => n.key === "B1");
    check("scene after decision holds the created node B1", { found: createdNode !== undefined }, createdNode !== undefined);
    eq("created node B1 carries the proposed title", createdNode.title, "E2E follow-up task");
    check(
      "scene design content changed after the accepted decision",
      { changed: contentDigest(sceneAfterDecision) !== contentDigest(sceneBefore) },
      contentDigest(sceneAfterDecision) !== contentDigest(sceneBefore),
    );

    // 12. Session completes (terminal state).
    const completed = await call("_session_update", { session_id: sessionId, state: "completed" });
    eq("_session_update completes the session", completed.state, "completed");

    // 13. Result record + human decision (INV-06/INV-07: acceptance records only).
    const recorded = await call("_result_record", {
      session_id: sessionId,
      kind: "document",
      summary: "Session produced the B1 task proposal and its accepted decision trace",
    });
    match("_result_record returns a res: result id", recorded.result_id, /^res:/);
    eq("_result_record leaves the result returned", recorded.state, "returned");
    eq("_result_record ties the result to the session", recorded.session_id, sessionId);
    const resultDecided = await call("_result_decide", {
      result_id: recorded.result_id,
      outcome: "accepted",
      actor: "operator:e2e",
      rationale: "Accept the session result in the e2e run",
    });
    eq("_result_decide terminalizes the result as accepted", resultDecided.state, "accepted");

    // 14. Board pulse: the control surface shows the full draft-vs-applied split.
    const pulse = await call("_board_pulse", {});
    eq("_board_pulse sees exactly one space", pulse.totals.spaces, 1);
    eq("_board_pulse reports no pending proposals", pulse.totals.pending_proposals, 0);
    eq("_board_pulse reports no open questions", pulse.totals.open_questions, 0);
    eq("_board_pulse reports no returned results", pulse.totals.returned_results, 0);
    eq("_board_pulse reports no pending decisions", pulse.totals.pending_decisions, 0);
    eq("_board_pulse reports no active sessions", pulse.totals.active_sessions, 0);
    const row = pulse.spaces[0];
    eq("_board_pulse row carries the e2e space", row.space_id, SPACE_ID);
    eq("_board_pulse row shows an empty draft side", row.draft.pending_proposals, 0);
    eq("_board_pulse row shows no active sessions in the draft", row.draft.active_sessions.length, 0);
    eq("_board_pulse row shows one decided proposal (applied)", row.applied.decided_proposals, 1);
    eq("_board_pulse row shows one terminal session (applied)", row.applied.terminal_sessions, 1);
    eq("_board_pulse row shows one decided result (applied)", row.applied.decided_results, 1);
    eq("_board_pulse org chart sees two members", pulse.org_chart.totals.members, 2);
    eq("_board_pulse org chart sees one adapter", pulse.org_chart.totals.adapters, 1);
    eq("_board_pulse org chart sees one session", pulse.org_chart.totals.sessions, 1);

    // --- Verdict + durable run record -----------------------------------------
    const finishedAt = new Date().toISOString();
    if (failures > 0) {
      console.error(`E2E FAIL: ${failures} of ${assertions.length} assertions failed`);
      process.exit(1);
    }
    console.log(
      `E2E PASS: ${assertions.length} assertions, ${toolCalls.length} tool calls, exit 0`,
    );

    if (!noRecord) {
      const record = {
        ticket: "odd/tasks/agent-os-fathom-e2e-evidence.md",
        signal: "3 — real agentic-session e2e evidence",
        spec_refs: ["fathom-backlog-sweep.md T3", "S2 B2", "S3", "S4"],
        run_at: startedAt,
        finished_at: finishedAt,
        node_version: process.version,
        platform: process.platform,
        transport: "stdio (StdioClientTransport -> node core/dist/mcp/server.js)",
        server: "core/dist/mcp/server.js",
        scenes_dir: `<system temp>/fathom-e2e-* (removed in teardown; basename of the run: ${path.basename(scenesDir)})`,
        fixture: {
          space_id: SPACE_ID,
          seeded_nodes: [{ key: "A1", semantic_type: "concept" }],
          board_spaces: 1,
        },
        tool_surface_count: tools.length,
        exit_code: 0,
        assertions,
        tool_calls: toolCalls.map((c) => ({
          seq: c.seq,
          tool: c.tool,
          arguments: c.arguments,
          observed_digest: digestOf(c.tool, c.observed),
        })),
        note:
          "Recorded only on a fully passing run (exit 0). Each run replaces this record with the latest timestamped run. Credential refs stay indirect (env:); no secret values appear anywhere in this record.",
      };
      mkdirSync(path.dirname(recordPath), { recursive: true });
      writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
      console.log(`run record written: ${path.relative(repoRoot, recordPath)}`);
    }
  } finally {
    if (client) {
      await client.close().catch(() => {});
    }
    rmSync(scenesDir, { recursive: true, force: true });
  }
}

/** Scene JSON with the agent_actions ledger stripped: the design content. */
function contentDigest(scene) {
  const copy = JSON.parse(JSON.stringify(scene));
  copy.semantic_layer.agent_actions = [];
  return JSON.stringify(copy);
}

/** Compact per-tool digest for the run record (never the full payloads). */
function digestOf(tool, observed) {
  switch (tool) {
    case "_scene_get":
      return {
        nodes: observed.semantic_layer.nodes.length,
        agent_actions: observed.semantic_layer.agent_actions.length,
        bytes: JSON.stringify(observed).length,
      };
    case "_session_open":
      return { session_id: observed.session.session_id, state: observed.session.state, context_id: observed.context.context_id };
    case "_session_update":
      return { state: observed.state };
    case "_session_question":
      return { state: observed.state, question_prompt: observed.question?.prompt ?? null };
    case "_session_answer":
      return { state: observed.state, answers: observed.answers?.length ?? 0 };
    case "_session_steer":
      return { state: observed.state, steer_queue_depth: observed.steer_queue?.length ?? 0 };
    case "_session_variants":
      return { state: observed.state, variant_count: observed.variant_request?.count ?? null };
    case "_scene_propose":
      return { proposal_id: observed.proposal_id, state: observed.state, change_kind: observed.change_kind };
    case "_proposal_decide":
      return { proposal_id: observed.proposal_id, state: observed.state, decision_outcome: observed.decision?.outcome ?? null };
    case "_result_record":
      return { result_id: observed.result_id, state: observed.state };
    case "_result_decide":
      return { result_id: observed.result_id, state: observed.state };
    case "_board_pulse":
      return {
        totals: observed.totals,
        row_applied: observed.spaces[0]?.applied ?? null,
        org_chart_totals: observed.org_chart?.totals ?? null,
      };
    case "_adapter_add":
      return { adapter_id: observed.adapter_id, kind: observed.kind };
    default:
      return observed;
  }
}

main().catch((error) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  console.error(`E2E ERROR: ${message}`);
  process.exit(1);
});
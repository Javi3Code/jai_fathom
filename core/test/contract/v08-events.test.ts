/**
 * v0.8 contract: the tiered event channel (odd/tasks/fathom-core-v0.8.md T4,
 * S1-S4) — adapters publish events with severity; the board routes them by
 * tier (the absorbed ambient-agents pattern, keeping the human-decision
 * discipline).
 *
 * Covers the pure domain module `core/src/events.ts` and the additive
 * contract pieces it rides on:
 *
 * - the EVENT RECORD: an additive optional board field `board.events[]` —
 *   `{ event_id: "evt:<uuid>", adapter_id, severity: low|medium|high,
 *   kind: "evk:<slug>", summary (bounded, code points), space_id?,
 *   published_at, state: open|batched|expired|actioned, proposal_id? }`.
 *   The tiered routing is decided at BIRTH by severity: `high` events are
 *   born `open` (they interrupt the `_inbox_list` decision queue until
 *   actioned — the inbox discipline, like pending proposals); `low`/`medium`
 *   events are born `batched` (they batch into the `_board_pulse` events
 *   dimension and expire after a bounded lifetime).
 * - EXPIRY is a state transition (`batched` -> `expired`), cheap, no model
 *   calls: the sweep runs inside every event mutation (publish/action) —
 *   lazy by design, no read-time writes (the inbox/pulse stay read-only).
 * - ACTION becomes proposal: an event that requires a change becomes a
 *   proposal through the existing `_scene_propose` discipline — the event
 *   records `actioned` with a `proposal_id` reference; never a silent write.
 * - S3: board.json gains ADDITIVE OPTIONAL fields only; the scene schema
 *   stays 0.4.0 (no scene changes) and stored boards without the field stay
 *   valid.
 * - S4: cheap state — records and counts only, no model calls, no new gates
 *   beyond the existing proposal→decision discipline.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  COMMAND_KIND_PATTERN,
  EVENT_BATCH_SUMMARY_MAX,
  EVENT_ID_PATTERN,
  EVENT_KIND_PATTERN,
  EVENT_SEVERITIES,
  EVENT_STATES,
  EVENT_SUMMARY_MAX,
  EVENT_TTL_BATCHED_MS,
  FathomIntegrityError,
  FathomValidationError,
  actionEvent,
  addAdapter,
  boardPulse,
  buildEventBatch,
  createBoard,
  getBoard,
  listInbox,
  publishEvent,
  saveBoard,
  validateBoard,
  type Board,
  type BoardEvent,
} from "../../src/index.js";
import { deepFreeze } from "./helpers.js";

let scenesDir: string;

beforeEach(() => {
  scenesDir = mkdtempSync(join(tmpdir(), "fathom-contract-v08-events-"));
});

afterEach(() => {
  rmSync(scenesDir, { recursive: true, force: true });
});

/** Assert the typed error code of an already-caught error (callers pin the class). */
function expectCode(error: unknown, code: string, label: string): void {
  expect((error as { code: string }).code, `${label} must carry ${code}`).toBe(code);
}

/** Catch the thrown error of an action (callers pin the class + code). */
function catchOf(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  return undefined;
}

/** A board with one adapter (adp:alpha) and one primary space. */
function eventBoard(): Board {
  let board = createBoard();
  board.spaces.push({ space_id: "page:events", kind: "primary", title: "Events", status: "open" });
  board = addAdapter(board, {
    adapter_id: "adp:alpha",
    kind: "mcp",
    endpoint: "http://127.0.0.1:1",
    capabilities: [],
    owner: "operator",
    permissions: [],
  });
  return board;
}

/** Publish one event with the given severity (defaults: low, valid kind/summary). */
function publish(
  board: Board,
  severity: "low" | "medium" | "high",
  overrides: { summary?: string; kind?: string; space_id?: string; adapter_id?: string } = {},
  nowMs?: number,
): Board {
  return publishEvent(
    board,
    {
      adapter_id: overrides.adapter_id ?? "adp:alpha",
      severity,
      kind: overrides.kind ?? "evk:build-failed",
      summary: overrides.summary ?? "the build failed",
      ...(overrides.space_id !== undefined ? { space_id: overrides.space_id } : {}),
    },
    nowMs,
  );
}

describe("the event grammars and constants (single source, batch_id/command convention)", () => {
  it("event ids and kinds follow the prefixed-slug convention", () => {
    expect(EVENT_ID_PATTERN.source).toBe("^evt:[a-z0-9][a-z0-9_-]*$");
    expect(EVENT_KIND_PATTERN.source).toBe("^evk:[a-z0-9][a-z0-9-]{0,63}$");
    // A generated evt:<uuid> matches the id grammar (uuid body: hex + dashes).
    expect(EVENT_ID_PATTERN.test("evt:550e8400-e29b-41d4-a716-446655440000")).toBe(true);
    expect(EVENT_ID_PATTERN.test("evt:")).toBe(false);
    expect(EVENT_ID_PATTERN.test("hnd:abc")).toBe(false);
    expect(EVENT_KIND_PATTERN.test("evk:build-failed")).toBe(true);
    expect(EVENT_KIND_PATTERN.test("evk:review-requested-2")).toBe(true);
    expect(EVENT_KIND_PATTERN.test("evk:")).toBe(false);
    expect(EVENT_KIND_PATTERN.test("evt:build")).toBe(false);
    // The grammar bound: 64 chars after the prefix pass (1 + 63, the
    // RELATION_TYPE_PATTERN convention); 65 fail.
    expect(EVENT_KIND_PATTERN.test(`evk:${"a".repeat(64)}`)).toBe(true);
    expect(EVENT_KIND_PATTERN.test(`evk:${"a".repeat(65)}`)).toBe(false);
  });

  it("severities and states are the frozen sets; the TTL and bounds are documented constants", () => {
    expect([...EVENT_SEVERITIES]).toEqual(["low", "medium", "high"]);
    expect([...EVENT_STATES]).toEqual(["open", "batched", "expired", "actioned"]);
    // The bounded lifetime of a batched (low/medium) event: 24 hours.
    expect(EVENT_TTL_BATCHED_MS).toBe(24 * 60 * 60 * 1000);
    // The event summary bound (code points) and the pulse batched-summary cap.
    expect(EVENT_SUMMARY_MAX).toBe(500);
    expect(EVENT_BATCH_SUMMARY_MAX).toBe(5);
  });

  it("the event lifecycle command kinds follow the frozen T1 cmd: grammar", () => {
    expect(COMMAND_KIND_PATTERN.test("cmd:event-published")).toBe(true);
    expect(COMMAND_KIND_PATTERN.test("cmd:event-actioned")).toBe(true);
    expect(COMMAND_KIND_PATTERN.test("cmd:event-expired")).toBe(true);
  });
});

describe("S3: additive optional board field — stored boards stay valid", () => {
  it("a board without the events field validates (stored 0.3.0 shape)", () => {
    const board = createBoard();
    expect(board.events).toBeUndefined();
    expect(validateBoard(board).valid).toBe(true);
  });

  it("a board carrying well-formed events validates and round-trips through the store", () => {
    let board = publish(eventBoard(), "high", { space_id: "page:events" });
    board = publish(board, "low");
    expect(validateBoard(board).valid).toBe(true);
    saveBoard(scenesDir, board);
    const stored = getBoard(scenesDir);
    expect(stored.events).toHaveLength(2);
    expect(stored.events![0].state).toBe("open"); // high -> open (interrupts)
    expect(stored.events![1].state).toBe("batched"); // low -> batched (batches)
  });

  it("the schema rejects malformed event records and unknown fields", () => {
    const base = publish(eventBoard(), "low");

    // Bad event_id grammar.
    const badId = structuredClone(base);
    badId.events![0].event_id = "event:abc";
    expect(validateBoard(badId).valid).toBe(false);

    // Bad severity enum.
    const badSeverity = structuredClone(base);
    badSeverity.events![0].severity = "critical";
    expect(validateBoard(badSeverity).valid).toBe(false);

    // Bad state enum.
    const badState = structuredClone(base);
    badState.events![0].state = "pending";
    expect(validateBoard(badState).valid).toBe(false);

    // Bad kind grammar.
    const badKind = structuredClone(base);
    badKind.events![0].kind = "build-failed";
    expect(validateBoard(badKind).valid).toBe(false);

    // Unknown field on an event record (additionalProperties: false).
    const extraField = structuredClone(base);
    (extraField.events![0] as Record<string, unknown>).weight = 3;
    expect(validateBoard(extraField).valid).toBe(false);

    // An actioned event without proposal_id is malformed (if/then).
    const actioned = actionEvent(base, {
      event_id: base.events![0].event_id,
      proposal_id: "prp:x",
    });
    const missingProposal = structuredClone(actioned);
    delete missingProposal.events![0].proposal_id;
    expect(validateBoard(missingProposal).valid).toBe(false);
  });
});

describe("publishEvent: tiered routing decided at birth (pure)", () => {
  it("a high event is born open (it interrupts the inbox); low/medium are born batched", () => {
    const board = eventBoard();
    const before = structuredClone(board);

    const high = publishEvent(board, {
      adapter_id: "adp:alpha",
      severity: "high",
      kind: "evk:review-requested",
      summary: "a review is requested",
    });
    expect(high.events).toHaveLength(1);
    const highEvent = high.events![0];
    // The exact frozen record shape.
    expect(Object.keys(highEvent).sort()).toEqual([
      "adapter_id",
      "event_id",
      "kind",
      "published_at",
      "severity",
      "state",
      "summary",
    ]);
    expect(highEvent.event_id).toMatch(EVENT_ID_PATTERN);
    expect(highEvent.adapter_id).toBe("adp:alpha");
    expect(highEvent.severity).toBe("high");
    expect(highEvent.kind).toBe("evk:review-requested");
    expect(highEvent.summary).toBe("a review is requested");
    expect(highEvent.state).toBe("open");
    expect(Number.isNaN(Date.parse(highEvent.published_at))).toBe(false);

    const low = publishEvent(high, {
      adapter_id: "adp:alpha",
      severity: "low",
      kind: "evk:note",
      summary: "a note",
    });
    expect(low.events![1].state).toBe("batched");
    const medium = publishEvent(low, {
      adapter_id: "adp:alpha",
      severity: "medium",
      kind: "evk:note",
      summary: "a note",
    });
    expect(medium.events![2].state).toBe("batched");

    // Purity: the input board is never mutated; the result is a new board.
    expect(board).toEqual(before);
    expect(high).not.toBe(board);
    expect(validateBoard(high).valid).toBe(true);
  });

  it("trims the summary and stores an optional space_id", () => {
    const board = publish(
      eventBoard(),
      "low",
      { summary: "  spaced  ", space_id: "page:events" },
    );
    expect(board.events![0].summary).toBe("spaced");
    expect(board.events![0].space_id).toBe("page:events");
    // Without space_id the field is absent (not null).
    const bare = publish(eventBoard(), "low");
    expect(bare.events![0].space_id).toBeUndefined();
    expect(Object.keys(bare.events![0]).sort()).not.toContain("space_id");
  });

  it("rejects a bad adapter grammar with invalid_input and an unknown adapter with unknown_adapter", () => {
    const board = eventBoard();
    for (const bad of ["el:ghost", "adp:", "ses:abc", "ADP:x", "operator", "", 42, null]) {
      const caught = catchOf(() =>
        publishEvent(board, {
          adapter_id: bad as string,
          severity: "low",
          kind: "evk:note",
          summary: "s",
        }),
      );
      expect(caught, `adapter_id ${String(bad)} must be rejected`).toBeInstanceOf(FathomValidationError);
      expectCode(caught, "invalid_input", `adapter_id ${String(bad)}`);
    }
    const unknown = catchOf(() =>
      publishEvent(board, {
        adapter_id: "adp:ghost",
        severity: "low",
        kind: "evk:note",
        summary: "s",
      }),
    );
    expect(unknown).toBeInstanceOf(FathomIntegrityError);
    expectCode(unknown, "unknown_adapter", "unknown adapter");
    expect(board.events).toBeUndefined();
  });

  it("rejects a bad severity, kind, summary and space_id with invalid_input, writing nothing", () => {
    const board = eventBoard();
    const base = { adapter_id: "adp:alpha", kind: "evk:note", summary: "s" };
    for (const badSeverity of ["critical", "LOW", "", "low ", 42, null]) {
      const caught = catchOf(() =>
        publishEvent(board, { ...base, severity: badSeverity as never }),
      );
      expect(caught, `severity ${String(badSeverity)} must be rejected`).toBeInstanceOf(FathomValidationError);
      expectCode(caught, "invalid_input", `severity ${String(badSeverity)}`);
    }
    for (const badKind of ["note", "evk:", "EVK:x", "evk:Note", `evk:${"a".repeat(65)}`, 42]) {
      const caught = catchOf(() =>
        publishEvent(board, { ...base, severity: "low", kind: badKind as never }),
      );
      expect(caught, `kind ${String(badKind)} must be rejected`).toBeInstanceOf(FathomValidationError);
      expectCode(caught, "invalid_input", `kind ${String(badKind)}`);
    }
    for (const badSummary of ["", "   ", "x".repeat(EVENT_SUMMARY_MAX + 1), 42, null]) {
      const caught = catchOf(() =>
        publishEvent(board, { ...base, severity: "low", summary: badSummary as never }),
      );
      expect(caught, `summary ${String(badSummary).slice(0, 10)} must be rejected`).toBeInstanceOf(
        FathomValidationError,
      );
      expectCode(caught, "invalid_input", `summary ${String(badSummary).slice(0, 10)}`);
    }
    // The summary bound itself passes (500 code points).
    const atBound = publishEvent(board, {
      ...base,
      severity: "low",
      summary: "x".repeat(EVENT_SUMMARY_MAX),
    });
    expect(atBound.events).toHaveLength(1);

    for (const badSpaceId of ["not-a-space", "page:", "xspace:"]) {
      const caught = catchOf(() =>
        publishEvent(board, { ...base, severity: "low", space_id: badSpaceId }),
      );
      expect(caught, `space_id ${badSpaceId} must be rejected`).toBeInstanceOf(FathomValidationError);
      expectCode(caught, "invalid_input", `space_id ${badSpaceId}`);
    }
    // Nothing was written by any rejected call.
    expect(board.events).toBeUndefined();
  });

  it("the sweep expires batched events past the bounded lifetime; high events never auto-expire", () => {
    const board = eventBoard();
    const t0 = Date.parse("2026-06-01T00:00:00.000Z");
    // A low event published at t0 (born batched).
    const withLow = publish(board, "low", {}, t0);
    // A high event published at t0 (born open).
    const withHigh = publish(withLow, "high", {}, t0);

    // One hour later: nothing expires (within the 24h lifetime).
    const later = publish(withHigh, "low", {}, t0 + 60 * 60 * 1000);
    expect(later.events!.map((e) => e.state)).toEqual(["batched", "open", "batched"]);

    // Past the bounded lifetime (t0 + 24h + 1ms): the batched low events
    // expire; the high event (open) never auto-expire — it interrupts until
    // actioned (the inbox discipline, like pending proposals).
    const expired = publish(later, "low", {}, t0 + EVENT_TTL_BATCHED_MS + 1);
    expect(expired.events!.map((e) => e.state)).toEqual(["expired", "open", "batched", "batched"]);
    // The expiry is a state transition on the record: the event stays, its
    // state changes (cheap, no model calls, no deletion).
    expect(expired.events![0].event_id).toBe(withLow.events![0].event_id);
    expect(validateBoard(expired).valid).toBe(true);
  });

  it("never mutates a deep-frozen input board (purity by construction)", () => {
    const board = deepFreeze(eventBoard());
    expect(() => publish(board, "low")).not.toThrow();
  });
});

describe("actionEvent: action becomes proposal (never a silent write)", () => {
  it("an open high event becomes actioned with the proposal_id reference", () => {
    const board = publish(eventBoard(), "high");
    const eventId = board.events![0].event_id;
    const before = structuredClone(board);

    const next = actionEvent(board, { event_id: eventId, proposal_id: "prp:abc" });
    const actioned = next.events![0];
    expect(actioned.state).toBe("actioned");
    expect(actioned.proposal_id).toBe("prp:abc");
    expect(Object.keys(actioned).sort()).toEqual([
      "adapter_id",
      "event_id",
      "kind",
      "proposal_id",
      "published_at",
      "severity",
      "state",
      "summary",
    ]);
    // Purity.
    expect(board).toEqual(before);
    expect(next).not.toBe(board);
    expect(validateBoard(next).valid).toBe(true);
  });

  it("a batched low/medium event can be actioned too (any severity may require a change)", () => {
    const board = publish(publish(eventBoard(), "medium"), "low");
    const next = actionEvent(board, { event_id: board.events![1].event_id, proposal_id: "prp:x" });
    expect(next.events![1].state).toBe("actioned");
    expect(next.events![1].proposal_id).toBe("prp:x");
    // The other event is untouched.
    expect(next.events![0].state).toBe("batched");
  });

  it("rejects an unknown event with unknown_event and a bad id grammar with invalid_input", () => {
    const board = publish(eventBoard(), "high");
    const unknown = catchOf(() => actionEvent(board, { event_id: "evt:ghost", proposal_id: "prp:x" }));
    expect(unknown).toBeInstanceOf(FathomIntegrityError);
    expectCode(unknown, "unknown_event", "unknown event id");
    for (const bad of ["", "  ", "event:abc", "evt:", 42, null]) {
      const caught = catchOf(() => actionEvent(board, { event_id: bad as never, proposal_id: "prp:x" }));
      expect(caught, `event_id ${String(bad)} must be rejected`).toBeInstanceOf(FathomValidationError);
      expectCode(caught, "invalid_input", `event_id ${String(bad)}`);
    }
  });

  it("an already-actioned event is refused with already_actioned", () => {
    const board = publish(eventBoard(), "high");
    const actioned = actionEvent(board, { event_id: board.events![0].event_id, proposal_id: "prp:x" });
    const caught = catchOf(() =>
      actionEvent(actioned, { event_id: board.events![0].event_id, proposal_id: "prp:y" }),
    );
    expect(caught).toBeInstanceOf(FathomIntegrityError);
    expectCode(caught, "already_actioned", "re-actioning an actioned event");
  });

  it("an expired event cannot be actioned (invalid_event_state — expiry wins)", () => {
    const board = eventBoard();
    const t0 = Date.parse("2026-06-01T00:00:00.000Z");
    const withLow = publish(board, "low", {}, t0);
    // Past the bounded lifetime: the sweep (inside the next mutation) expires it.
    const swept = publish(withLow, "low", {}, t0 + EVENT_TTL_BATCHED_MS + 1);
    expect(swept.events![0].state).toBe("expired");
    const caught = catchOf(() =>
      actionEvent(swept, { event_id: swept.events![0].event_id, proposal_id: "prp:x" }),
    );
    expect(caught).toBeInstanceOf(FathomIntegrityError);
    expectCode(caught, "invalid_event_state", "actioning an expired event");
  });

  it("the sweep runs before the action: a batched event past its lifetime expires instead of actioning", () => {
    const board = eventBoard();
    const t0 = Date.parse("2026-06-01T00:00:00.000Z");
    const withLow = publish(board, "low", {}, t0);
    // Action it one millisecond past the lifetime: the sweep inside actionEvent
    // expires it first, so the action fails with invalid_event_state.
    const caught = catchOf(() =>
      actionEvent(withLow, { event_id: withLow.events![0].event_id, proposal_id: "prp:x" }, t0 + EVENT_TTL_BATCHED_MS + 1),
    );
    expect(caught).toBeInstanceOf(FathomIntegrityError);
    expectCode(caught, "invalid_event_state", "actioning a just-expired event");
  });
});

describe("buildEventBatch: the _board_pulse events dimension (pure read, cheap telemetry)", () => {
  it("counts per state and severity with the batched summary newest-first, capped", () => {
    let board = eventBoard();
    board = publish(board, "high"); // open
    board = publish(board, "low", { summary: "low one" }); // batched
    board = publish(board, "medium", { summary: "medium one" }); // batched
    board = publish(board, "low", { summary: "low two" }); // batched

    const batch = buildEventBatch(board);
    expect(batch).toEqual({
      open_high: 1,
      batched_low: 2,
      batched_medium: 1,
      expired: 0,
      actioned: 0,
      total: 4,
      // Newest first (append order), capped at EVENT_BATCH_SUMMARY_MAX.
      batched_summaries: ["low two", "medium one", "low one"],
    });
  });

  it("the batched summary is capped at EVENT_BATCH_SUMMARY_MAX (newest first)", () => {
    let board = eventBoard();
    for (let i = 0; i < EVENT_BATCH_SUMMARY_MAX + 3; i += 1) {
      board = publish(board, "low", { summary: `note ${i}` });
    }
    const batch = buildEventBatch(board);
    expect(batch.batched_summaries).toHaveLength(EVENT_BATCH_SUMMARY_MAX);
    expect(batch.batched_summaries[0]).toBe(`note ${EVENT_BATCH_SUMMARY_MAX + 2}`);
    expect(batch.batched_summaries[EVENT_BATCH_SUMMARY_MAX - 1]).toBe(`note 3`);
    expect(batch.total).toBe(EVENT_BATCH_SUMMARY_MAX + 3);
  });

  it("counts expired and actioned events out of the batched summary", () => {
    let board = eventBoard();
    board = publish(board, "low", { summary: "gone" });
    board = publish(board, "low", { summary: "kept" });
    // Action the SECOND event ("kept"): the batched summary keeps "gone".
    const actioned = actionEvent(board, { event_id: board.events![1].event_id, proposal_id: "prp:x" });
    const batch = buildEventBatch(actioned);
    expect(batch.actioned).toBe(1);
    expect(batch.batched_low).toBe(1);
    expect(batch.batched_summaries).toEqual(["gone"]);
  });

  it("renders zeros and an empty summary for a board without events", () => {
    const batch = buildEventBatch(createBoard());
    expect(batch).toEqual({
      open_high: 0,
      batched_low: 0,
      batched_medium: 0,
      expired: 0,
      actioned: 0,
      total: 0,
      batched_summaries: [],
    });
  });

  it("is a pure read: the board is never mutated", () => {
    const board = publish(eventBoard(), "high");
    const before = structuredClone(board);
    buildEventBatch(board);
    expect(board).toEqual(before);
  });
});

describe("listInbox integration: high open events join the decision queue (additive)", () => {
  /** Save a board with events and return the inbox result. */
  function inboxOf(board: Board, input?: { space_id?: string }): ReturnType<typeof listInbox> {
    saveBoard(scenesDir, board);
    return listInbox(scenesDir, input ?? {});
  }

  it("an open high event surfaces with its age; batched/expired/actioned never do", () => {
    let board = eventBoard();
    board = publish(board, "high", { summary: "the review is blocked" });
    board = publish(board, "low", { summary: "a note" });
    const result = inboxOf(board);

    const eventItem = result.items.find((item) => item.kind === "event");
    expect(eventItem).toBeDefined();
    expect(eventItem!.id).toBe(board.events![0].event_id);
    expect(eventItem!.preview).toBe("the review is blocked");
    expect(eventItem!.origin).toBe("adp:alpha");
    expect(eventItem!.queued_at).toBe(board.events![0].published_at);
    expect(typeof eventItem!.queued_age_ms).toBe("number");
    expect(eventItem!.queued_age_ms!).toBeGreaterThanOrEqual(0);
    // The low event (batched) never surfaces in the inbox.
    expect(result.items.filter((item) => item.kind === "event")).toHaveLength(1);
    // Additive totals: events counted per kind; total includes them.
    expect(result.totals.events).toBe(1);
    expect(result.totals.total).toBe(1);
    expect(result.totals.proposals).toBe(0);
    expect(result.totals.questions).toBe(0);
    expect(result.totals.results).toBe(0);
  });

  it("the space filter narrows events by their optional space_id (unscoped events excluded under a filter)", () => {
    let board = eventBoard();
    board = publish(board, "high", { summary: "scoped", space_id: "page:events" });
    board = publish(board, "high", { summary: "unscoped" });
    const filtered = inboxOf(board, { space_id: "page:events" });
    expect(filtered.totals.events).toBe(1);
    expect(filtered.items.find((item) => item.kind === "event")!.preview).toBe("scoped");
    const unfiltered = inboxOf(board);
    expect(unfiltered.totals.events).toBe(2);
  });

  it("PRESERVE: the proposal/question/result aggregation keeps its exact shape", () => {
    // A board without events: the inbox is exactly the v0.6 queue.
    const result = inboxOf(eventBoard());
    expect(result.items).toEqual([]);
    expect(result.totals).toEqual({ proposals: 0, questions: 0, results: 0, events: 0, total: 0 });
  });
});

describe("boardPulse integration: the additive events dimension", () => {
  it("counts the events dimension and aligns totals.open_events with the inbox", () => {
    let board = eventBoard();
    board = publish(board, "high");
    board = publish(board, "low");
    board = publish(board, "medium");
    saveBoard(scenesDir, board);

    const pulse = boardPulse(scenesDir);
    expect(pulse.events).toEqual({
      open_high: 1,
      batched_low: 1,
      batched_medium: 1,
      expired: 0,
      actioned: 0,
      total: 3,
      batched_summaries: ["the build failed", "the build failed"],
    });
    // Additive totals: open_events aligns with the inbox events total;
    // pending_decisions includes the open high events.
    expect(pulse.totals.open_events).toBe(1);
    expect(pulse.totals.pending_decisions).toBe(1);
    const inbox = listInbox(scenesDir);
    expect(pulse.totals.open_events).toBe(inbox.totals.events);
    expect(pulse.totals.pending_decisions).toBe(inbox.totals.total);
  });

  it("PRESERVE: the spaces rows and the v0.6 totals keys keep their exact shape", () => {
    saveBoard(scenesDir, eventBoard());
    const pulse = boardPulse(scenesDir);
    // v0.9 T2: the additive scheduling dimension joins the pulse output
    // (the scheduler with priority classes); the spaces rows and the v0.6
    // totals keys keep their exact v0.6 shape.
    expect(Object.keys(pulse).sort()).toEqual([
      "events",
      "org_chart",
      "scheduling",
      "spaces",
      "totals",
    ]);
    expect(Object.keys(pulse.totals).sort()).toEqual([
      "active_sessions",
      "open_events",
      "open_questions",
      "pending_decisions",
      "pending_proposals",
      "returned_results",
      "spaces",
    ]);
    // The board's one space still renders its row (the v0.6 shape).
    expect(pulse.spaces.map((row) => row.space_id)).toEqual(["page:events"]);
    expect(Object.keys(pulse.spaces[0]).sort()).toEqual(["applied", "draft", "space_id"]);
  });

  it("is read-only: the board is never written by a pulse read", () => {
    let board = eventBoard();
    board = publish(board, "low");
    saveBoard(scenesDir, board);
    const before = JSON.stringify(getBoard(scenesDir));
    boardPulse(scenesDir);
    expect(JSON.stringify(getBoard(scenesDir))).toBe(before);
  });
});

/** Type-level pin: the event record shape is the documented one. */
const _eventShapePin: BoardEvent = {
  event_id: "evt:550e8400-e29b-41d4-a716-446655440000",
  adapter_id: "adp:alpha",
  severity: "high",
  kind: "evk:review-requested",
  summary: "a review is requested",
  space_id: "page:events",
  published_at: "2026-06-01T00:00:00.000Z",
  state: "open",
};
void _eventShapePin;
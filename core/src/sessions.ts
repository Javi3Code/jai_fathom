/**
 * Agent harness sessions (ADR 0011) for contract v0.3.
 *
 * Pure board mutators return a NEW board and never mutate their input. The
 * agent context built by `buildAgentContext` travels semantic identity,
 * relations, containers, referenced Documents/Media and anchored comments of
 * the selected scope — never geometry, coordinates, styles, pixels, viewport,
 * unselected elements or scene history (INV-14), and never secrets (INV-08):
 * every string copied into the context is scrubbed for secret-shaped
 * material (policy `no_secrets_inv_08`, see SECRET_PATTERNS below). Sessions
 * and results never mutate the design (INV-06).
 *
 * v0.3 (ADR 0014) adds the notify/question/review channel: `questionSession`
 * moves a `running` session to `awaiting_input` with the question attached;
 * `answerSessionQuestion` answers it, appends to `session.answers[]` and
 * returns the session to `running`.
 *
 * v0.6 (odd/tasks/fathom-core-v0.6.md T2) adds mid-run steering:
 * `steerSession` queues an instruction on a `running` session in the
 * additive `session.steer_queue[]` field (S3: stored 0.3.0 documents stay
 * valid), following the question channel's existence/state/bounds precedence.
 */
import { randomUUID } from "node:crypto";

import { FathomIntegrityError, FathomProposalError, FathomValidationError } from "./errors.js";
import { KEY_PATTERN, assertKeyGrammar, normalizeKey, normalizeScopeKeys, resolveKey } from "./keys.js";
import { allElements } from "./elements.js";
import {
  ADAPTER_KINDS,
  RESULT_KINDS,
  type AdapterKind,
  type AgentContext,
  type Board,
  type ContextComment,
  type ContextIncludedElement,
  type ContextRef,
  type ContextRelation,
  type HarnessAdapter,
  type Provenance,
  type ResultKind,
  type Scene,
  type SessionState,
  type WorkResult,
  type WorkSession,
} from "./types.js";
import { CREDENTIAL_REF_PATTERN, assertBoardIntegrity } from "./board.js";
import { removeAdapterOrgChartTraces } from "./org-chart.js";

/** Redaction policy name carried by every built context (INV-08). */
export const REDACTION_POLICY_NO_SECRETS = "no_secrets_inv_08";

/**
 * Bounds of the question/answer channel (v0.4 advisory of 9f38201): a
 * question prompt carries at most 2000 characters, at most 20 options of at
 * most 200 characters each, and an answer at most 4000 characters. Violations
 * throw FathomValidationError code `invalid_input`.
 *
 * v0.5 advisory: the bounds count CODE POINTS, not UTF-16 units — an emoji
 * or any astral character counts as 1 (v0.7b: the count is a bounded scan,
 * see codePointLength).
 */
const QUESTION_PROMPT_MAX = 2000;
const QUESTION_OPTIONS_MAX = 20;
const QUESTION_OPTION_MAX = 200;
const ANSWER_MAX = 4000;

/**
 * Bound of the mid-run steering channel (v0.6 T2): a steering instruction
 * carries at most 2000 code points, counted the v0.5 way (code points, not
 * UTF-16 units; v0.7b: a bounded scan, see codePointLength). A violation
 * throws FathomValidationError code `invalid_input` and leaves the board
 * untouched.
 */
const STEER_INSTRUCTION_MAX = 2000;

/**
 * Bound of the mid-run steering queue (v0.7 hardening, odd/tasks/
 * fathom-core-v0.6.md L7 follow-up): at most 100 queued entries per session.
 * The queue is a live directive channel, not history; an unbounded queue
 * would grow the board document without limit. A violation throws
 * FathomValidationError code `invalid_input` (the bound convention of the
 * question/steering channels) and leaves the board untouched. The stored
 * shape is unchanged (the cap is validation, not a schema change).
 */
const STEER_QUEUE_MAX = 100;

/**
 * Bound of the recorded agent contexts (memory hygiene, odd/tasks/
 * fathom-memory-context-refinements.md T1): `board.agent_contexts` keeps at
 * most AGENT_CONTEXTS_MAX contexts — the most recent ones — so board writes
 * and `_board_get` never bloat unboundedly. Contexts referenced by a work
 * session are NEVER dropped (board integrity: a session's `context_id` must
 * resolve), so a board with many sessions may hold slightly more than the
 * cap. The just-recorded context is always the newest entry and always
 * survives. Internal board behavior: the cap trims, it never rejects — no
 * schema, surface or error-code change.
 */
export const AGENT_CONTEXTS_MAX = 200;

/**
 * Bound of a comment body copied into a built agent context (memory hygiene,
 * odd/tasks/fathom-memory-context-refinements.md T2): a body longer than
 * CONTEXT_COMMENT_BODY_MAX code points is truncated to the cap and suffixed
 * with the explicit marker `…[truncated]`, so one huge comment can never blow
 * up the context. Counted in code points (the v0.5 convention; the scan is
 * bounded, see truncateCodePoints) and applied AFTER secret redaction (the
 * scrubbed form is what travels). Internal to the context builder: no schema,
 * surface or error-code change — the full body stays in the scene file.
 */
export const CONTEXT_COMMENT_BODY_MAX = 2000;

/** The explicit marker appended to a truncated comment body (T2). */
const COMMENT_TRUNCATION_MARKER = "…[truncated]";

/**
 * Bounds of the crazy-8s candidate-variant request (v0.6 T3,
 * odd/tasks/fathom-core-v0.6.md): `count` is an integer 2..8 (default 4) —
 * the `_scene_search`/`_session_question` limit convention. A violation
 * throws FathomValidationError code `invalid_input` and leaves the board
 * untouched.
 *
 * The frozen `_scene_propose` candidate-set cap stays 2..5 (S3): a request of
 * 6..8 variations must be curated down to at most 5 candidates before it can
 * be proposed as one frozen candidate set (open question recorded in
 * core/README.md).
 */
export const VARIANTS_COUNT_MIN = 2;
export const VARIANTS_COUNT_MAX = 8;
export const VARIANTS_COUNT_DEFAULT = 4;

/**
 * Count code points, not UTF-16 units: emoji/astral characters count 1 (v0.5).
 *
 * v0.7b hardening (odd/tasks/fathom-core-v0.5.md L5, R1-codepoint-bound):
 * the scan is BOUNDED — it iterates UTF-16 code units, counts a surrogate
 * pair as one code point, and stops as soon as the count exceeds `limit`
 * (returning `limit + 1`). It never materializes an array of the whole
 * string (the pre-v0.7b `Array.from(text).length` allocated one element per
 * code point before the bound was applied). Accept/reject semantics are
 * unchanged; consequence: for an over-limit string the count reported in the
 * bound error message is capped at `limit + 1` ("got at least limit + 1").
 */
function codePointLength(text: string, limit: number): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1; // surrogate pair: one code point (a lone surrogate counts 1)
      }
    }
    count += 1;
    if (count > limit) return count; // bounded: stop at limit + 1
  }
  return count;
}

/**
 * Secret-shaped material scrubbed from every string copied into an agent
 * context (advisory fix; policy `no_secrets_inv_08`, INV-08): API-key style
 * tokens (`sk-…`), GitHub personal access tokens (`ghp_…`), AWS access key
 * ids (`AKIA…`) and PEM blocks (`-----BEGIN … -----`). Every match is
 * replaced with `[redacted]`. The lookbehind guards keep ordinary words that
 * merely contain a fragment (e.g. `task-management` containing `sk-`) intact.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{8,}/g,
  /(?<![A-Za-z0-9])ghp_[A-Za-z0-9]{20,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /-----BEGIN [A-Z0-9 ]*-----[\s\S]*?(?:-----[A-Z0-9 ]*-----|$)/g,
];

/** Scrub secret-shaped material from one string (titles, comment bodies, provenance origin). */
function redactSecrets(text: string): string {
  let redacted = text;
  for (const pattern of SECRET_PATTERNS) {
    redacted = redacted.replace(pattern, "[redacted]");
  }
  return redacted;
}

/**
 * Truncate `text` to at most `limit` code points — a BOUNDED scan (the v0.7b
 * convention of codePointLength): it iterates UTF-16 code units, counts a
 * surrogate pair as one code point and stops as soon as the count exceeds
 * `limit`, never materializing the whole string and never splitting a
 * surrogate pair. Reports whether truncation happened.
 */
function truncateCodePoints(text: string, limit: number): { text: string; truncated: boolean } {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1; // surrogate pair: one code point (a lone surrogate counts 1)
      }
    }
    count += 1;
    if (count > limit) return { text: text.slice(0, i), truncated: true };
  }
  return { text, truncated: false };
}

/**
 * Cap one comment body for travel in a built context (T2): the scrubbed body
 * is truncated to CONTEXT_COMMENT_BODY_MAX code points with the explicit
 * `…[truncated]` marker when over the cap; a body at or below the cap travels
 * untouched.
 */
function capCommentBody(scrubbed: string): string {
  const { text, truncated } = truncateCodePoints(scrubbed, CONTEXT_COMMENT_BODY_MAX);
  return truncated ? `${text}${COMMENT_TRUNCATION_MARKER}` : text;
}

/** What deliberately does NOT travel in an agent context (user-flows «Qué viaja y qué no»). */
const CONTEXT_EXCLUDED_TOKENS = [
  "visual_layer",
  "geometry",
  "coordinates",
  "styles",
  "pixels",
  "viewport",
  "unselected_elements",
  "scene_history",
  "credentials_and_secrets",
] as const;

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new FathomValidationError(`${field} must be a non-empty string`, "invalid_input");
  }
  return value;
}

function requireStringArray(value: unknown, field: string, allowEmpty = false): string[] {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) {
    throw new FathomValidationError(
      `${field} must be ${allowEmpty ? "an array" : "a non-empty array"}`,
      "invalid_input",
    );
  }
  for (const item of value) {
    if (typeof item !== "string" || item.trim() === "") {
      throw new FathomValidationError(`${field} must contain non-empty strings`, "invalid_input");
    }
  }
  return [...value];
}

function findAdapter(board: Board, adapterId: string): HarnessAdapter {
  const adapter = board.harness_adapters.find((a) => a.adapter_id === adapterId);
  if (!adapter) {
    throw new FathomIntegrityError(`harness_adapter '${adapterId}' does not exist`, "unknown_adapter");
  }
  return adapter;
}

function findSpace(board: Board, spaceId: string) {
  const space = board.spaces.find((s) => s.space_id === spaceId);
  if (!space) {
    throw new FathomIntegrityError(`space '${spaceId}' does not exist in the board`, "unknown_space");
  }
  return space;
}

export interface AddAdapterInput {
  adapter_id: string;
  kind: AdapterKind;
  endpoint: string;
  capabilities?: string[];
  owner?: string;
  permissions?: string[];
  /** Indirect credential reference (env:|keychain:|vault:|file:<name>); never the secret (INV-08). */
  credential_ref?: string;
}

/**
 * Register a harness adapter. Pure: returns a new board.
 *
 * Validates the kind enum (mcp|acp|a2a|http|cli|sdk), the adapter_id grammar
 * and — the INV-08 gate — that `credential_ref` is an indirect reference and
 * never raw secret material (values that look like tokens/keys are rejected).
 */
export function addAdapter(board: Board, input: AddAdapterInput): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("addAdapter input must be an object", "invalid_input");
  }
  const adapterId = requireNonEmptyString(input.adapter_id, "adapter_id");
  if (!/^adp:[a-z0-9][a-z0-9_-]*$/.test(adapterId)) {
    throw new FathomValidationError(
      `invalid adapter_id '${adapterId}' (expected adp:<slug>)`,
      "invalid_adapter_id",
    );
  }
  if (board.harness_adapters.some((a) => a.adapter_id === adapterId)) {
    throw new FathomValidationError(`harness_adapter '${adapterId}' already exists`, "duplicate_adapter");
  }
  if (!ADAPTER_KINDS.includes(input.kind)) {
    throw new FathomValidationError(
      `invalid adapter kind '${String(input.kind)}' (expected one of ${ADAPTER_KINDS.join(", ")})`,
      "invalid_adapter_kind",
    );
  }
  const endpoint = requireNonEmptyString(input.endpoint, "endpoint");
  const capabilities = input.capabilities !== undefined ? requireStringArray(input.capabilities, "capabilities", true) : [];
  const permissions = input.permissions !== undefined ? requireStringArray(input.permissions, "permissions", true) : [];
  const owner = input.owner !== undefined ? requireNonEmptyString(input.owner, "owner") : "unassigned";
  let credentialRef: string | undefined;
  if (input.credential_ref !== undefined) {
    // Advisory fix: store the normalized validated reference — the INV-08 gate
    // tests (and the stored value is) the trimmed form, never the raw input.
    const ref = requireNonEmptyString(input.credential_ref, "credential_ref").trim();
    if (!CREDENTIAL_REF_PATTERN.test(ref)) {
      throw new FathomValidationError(
        `credential_ref must be an indirect reference (env:|keychain:|vault:|file:<name>), never a secret value (INV-08)`,
        "invalid_credential_ref",
      );
    }
    credentialRef = ref;
  }
  const next = structuredClone(board);
  next.harness_adapters.push({
    adapter_id: adapterId,
    kind: input.kind,
    endpoint,
    capabilities,
    owner,
    permissions,
    ...(credentialRef !== undefined ? { credential_ref: credentialRef } : {}),
  });
  return next;
}

/**
 * Remove a harness adapter. Past sessions are never orphaned: they keep their
 * `adapter_snapshot` (INV-09). v0.8 T3 (agent org chart): the removal also
 * cascades through the org chart — delegation links touching the adapter are
 * removed with it (topology is meaningless without its endpoint) and pending
 * handoffs proposing from or addressed to it are removed too (a live directive
 * that can never resolve); decided handoffs stay as historical records and the
 * command log keeps the audit trail (see `removeAdapterOrgChartTraces`).
 * Pure: returns a new board.
 */
export function removeAdapter(board: Board, adapterId: string): Board {
  findAdapter(board, adapterId);
  const next = structuredClone(board);
  next.harness_adapters = next.harness_adapters.filter((a) => a.adapter_id !== adapterId);
  return removeAdapterOrgChartTraces(next, adapterId);
}

/** Derivation lineage of an exploration space: the parent elements it derives from. */
export interface AgentContextDerivation {
  parent_space_id: string;
  parent_scene: Scene;
  /** Keys of the parent elements the space derives from (ontology §2.13). */
  parent_element_keys: string[];
}

export interface BuildAgentContextInput {
  /** Selected element keys (resolved in `scene`; living and keyed). */
  scope_keys: string[];
  /** Provenance origin of the built context (agent, session, harness adapter). */
  origin?: string;
  /** Exploration-space lineage: parent elements also travel with the context. */
  derivation?: AgentContextDerivation;
}

function identityOf(element: {
  id: string;
  key?: string;
  category: ContextIncludedElement["category"];
  semantic_type: string;
  title: string;
}): ContextIncludedElement {
  return {
    element_id: element.id,
    ...(element.key !== undefined ? { key: element.key } : {}),
    category: element.category,
    semantic_type: element.semantic_type,
    // Advisory fix (INV-08): titles travel scrubbed of secret-shaped material.
    title: redactSecrets(element.title),
  };
}

/**
 * Build the bounded semantic agent context of a scene (ontology §2.13,
 * ADR 0011): semantic identity, relations, containers, referenced
 * Documents/Media and anchored comments of the selected scope_keys, plus the
 * parent lineage elements when the space is an exploration child.
 *
 * Guarantees: zero visual_layer data (no geometry, coordinates, styles,
 * pixels or viewport — INV-14), no unselected elements as entries, no scene
 * history and no secrets (INV-08). Comment bodies travel scrubbed AND capped
 * (CONTEXT_COMMENT_BODY_MAX code points, `…[truncated]` marker — T2 memory
 * hygiene). The returned context is a plain object; nothing is written.
 */
export function buildAgentContext(scene: Scene, input: BuildAgentContextInput): AgentContext {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("buildAgentContext input must be an object", "invalid_input");
  }
  // Shared scope-key normalization (advisory fix): trim + uppercase + dedupe.
  const scopeKeys = normalizeScopeKeys(input.scope_keys);

  // Advisory fix: hoist the element scan out of every loop — one scan per
  // scene (plus one per derivation scene), never per edge, container or
  // comment, and id lookups go through a map instead of repeated rebuilds.
  const elements = allElements(scene);
  const byId = new Map(elements.map((el) => [el.id, el]));

  const included: ContextIncludedElement[] = [];
  for (const key of scopeKeys) {
    const resolution = resolveKey(scene, key);
    if (!resolution.found) {
      throw new FathomIntegrityError(
        `scope key '${key}' does not resolve to a living element in space '${scene.space_id}'`,
        "unknown_scope_key",
      );
    }
    if (resolution.retired) {
      throw new FathomIntegrityError(
        `scope key '${key}' is retired in space '${scene.space_id}'`,
        "retired_scope_key",
      );
    }
    const element = byId.get(resolution.element_id as string)!;
    const entry = identityOf(element);

    // relations: edges touching the selected element (targets may be
    // unselected; only their identity travels, never their content)
    const relations: ContextRelation[] = [];
    const references: ContextRef[] = [];
    for (const el of elements) {
      if (el.category !== "edges") continue;
      const edge = el as import("./types.js").EdgeElement;
      const touchesSource = edge.source === element.id;
      const touchesTarget = edge.target === element.id;
      if (!touchesSource && !touchesTarget) continue;
      const otherId = touchesSource ? edge.target : edge.source;
      const other = byId.get(otherId);
      relations.push({
        target_element_id: otherId,
        ...(other?.key !== undefined ? { target_key: other.key } : {}),
        ...(edge.relation !== undefined ? { relation: edge.relation } : {}),
      });
      // referenced Documents/Media travel as immediate context
      if (other && (other.category === "documents" || other.category === "media")) {
        references.push({
          element_id: other.id,
          ...(other.key !== undefined ? { key: other.key } : {}),
          title: redactSecrets(other.title),
        });
      }
    }
    if (relations.length > 0) entry.relations = relations;
    if (references.length > 0) entry.references = references;

    // containers holding the selected element
    const containers: ContextRef[] = [];
    for (const el of elements) {
      if (el.category !== "containers") continue;
      const container = el as import("./types.js").ContainerElement;
      if ((container.contains ?? []).includes(element.id)) {
        containers.push({
          element_id: container.id,
          ...(container.key !== undefined ? { key: container.key } : {}),
          title: redactSecrets(container.title),
        });
      }
    }
    if (containers.length > 0) entry.containers = containers;

    // anchored comments
    const comments: ContextComment[] = [];
    for (const el of elements) {
      if (el.category !== "comments") continue;
      const comment = el as import("./types.js").CommentElement;
      if (comment.anchor === element.id) {
        comments.push({
          element_id: comment.id,
          ...(comment.key !== undefined ? { key: comment.key } : {}),
          // Advisory fix (INV-08): comment bodies travel scrubbed; T2 memory
          // hygiene: over-long bodies are truncated with an explicit marker so
          // one huge comment cannot blow up the context.
          ...(comment.body !== undefined ? { body: capCommentBody(redactSecrets(comment.body)) } : {}),
        });
      }
    }
    if (comments.length > 0) entry.comments = comments;

    included.push(entry);
  }

  // exploration-space lineage: the parent elements the space derives from
  if (input.derivation !== undefined) {
    // Advisory fix: guard a non-object/null derivation with a typed error
    // instead of crashing in the destructuring below.
    const derivation = input.derivation as unknown;
    if (derivation === null || typeof derivation !== "object") {
      throw new FathomValidationError(
        "derivation must be an object { parent_space_id, parent_scene, parent_element_keys }",
        "invalid_derivation",
      );
    }
    const { parent_space_id, parent_scene, parent_element_keys } = derivation as AgentContextDerivation;
    if (!parent_scene || typeof parent_scene !== "object" || parent_scene.space_id !== parent_space_id) {
      throw new FathomValidationError(
        "derivation.parent_scene must be the scene of derivation.parent_space_id",
        "invalid_derivation",
      );
    }
    const parentElements = allElements(parent_scene);
    for (const raw of requireStringArray(parent_element_keys, "derivation.parent_element_keys")) {
      const key = normalizeKey(raw);
      const resolution = resolveKey(parent_scene, key);
      if (!resolution.found || resolution.retired) {
        throw new FathomIntegrityError(
          `derivation parent key '${key}' does not resolve to a living element in '${parent_space_id}'`,
          "unknown_parent_key",
        );
      }
      const parentElement = parentElements.find((el) => el.id === resolution.element_id)!;
      included.push({ ...identityOf(parentElement), derivation_origin: true });
    }
  }

  const origin = input.origin !== undefined ? requireNonEmptyString(input.origin, "origin") : "fathom-core";
  const provenance: Provenance = {
    kind: "agent",
    // Advisory fix (INV-08): provenance origin travels scrubbed.
    origin: redactSecrets(origin),
  };

  return {
    context_id: `ctx:${randomUUID()}`,
    space_id: scene.space_id,
    scope_keys: scopeKeys,
    included,
    excluded: [...CONTEXT_EXCLUDED_TOKENS],
    redaction_policy: REDACTION_POLICY_NO_SECRETS,
    provenance,
  };
}

/**
 * v0.7b hardening (odd/tasks/fathom-core-v0.5.md L5, R1/R3-cloneable-guard):
 * the cloneable guard is BOUNDED — at most CONTEXT_CLONE_DEPTH_MAX levels of
 * nested objects/arrays below the context root, and no object may appear
 * twice along the current recursion path (cycle detection via a WeakSet of
 * the objects on the path). Cyclic or over-deep input throws the same typed
 * FathomValidationError code `invalid_input` instead of overflowing the
 * stack with a raw RangeError.
 */
const CONTEXT_CLONE_DEPTH_MAX = 64;

/**
 * v0.5 advisory: the context shape is validated BEFORE any clone/append —
 * every member is checked as plain, cloneable data, so structuredClone never
 * sees a function, symbol or class instance and a raw DOMException
 * DataCloneError cannot leak from recordContext. v0.7b: the recursion is
 * bounded by depth (CONTEXT_CLONE_DEPTH_MAX) and cycle detection (pathSeen),
 * so cyclic/over-deep data throws the typed `invalid_input` too.
 */
function assertCloneableData(
  value: unknown,
  path: string,
  depth: number = 0,
  pathSeen: WeakSet<object> = new WeakSet(),
): void {
  if (value === null) return;
  const type = typeof value;
  if (type === "string" || type === "boolean" || type === "number" || type === "bigint") return;
  if (Array.isArray(value)) {
    if (depth > CONTEXT_CLONE_DEPTH_MAX) {
      throw new FathomValidationError(
        `${path} nests deeper than ${CONTEXT_CLONE_DEPTH_MAX} levels (context data must be bounded)`,
        "invalid_input",
      );
    }
    if (pathSeen.has(value)) {
      throw new FathomValidationError(`${path} is cyclic (context data must be acyclic)`, "invalid_input");
    }
    pathSeen.add(value);
    for (let i = 0; i < value.length; i += 1) {
      assertCloneableData(value[i], `${path}[${i}]`, depth + 1, pathSeen);
    }
    pathSeen.delete(value);
    return;
  }
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new FathomValidationError(
        `${path} must be plain JSON data (no class instances or exotic objects)`,
        "invalid_input",
      );
    }
    if (depth > CONTEXT_CLONE_DEPTH_MAX) {
      throw new FathomValidationError(
        `${path} nests deeper than ${CONTEXT_CLONE_DEPTH_MAX} levels (context data must be bounded)`,
        "invalid_input",
      );
    }
    if (pathSeen.has(value)) {
      throw new FathomValidationError(`${path} is cyclic (context data must be acyclic)`, "invalid_input");
    }
    pathSeen.add(value);
    for (const [key, member] of Object.entries(value as Record<string, unknown>)) {
      assertCloneableData(member, `${path}.${key}`, depth + 1, pathSeen);
    }
    pathSeen.delete(value);
    return;
  }
  throw new FathomValidationError(`${path} must be plain JSON data (found ${type})`, "invalid_input");
}

/** Validate one `included` entry: a plain object with the required string fields. */
function requireContextIncludedEntry(entry: unknown, index: number): void {
  const path = `context.included[${index}]`;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    throw new FathomValidationError(`${path} must be an object`, "invalid_input");
  }
  const item = entry as Record<string, unknown>;
  requireNonEmptyString(item.element_id, `${path}.element_id`);
  requireNonEmptyString(item.category, `${path}.category`);
  requireNonEmptyString(item.semantic_type, `${path}.semantic_type`);
  requireNonEmptyString(item.title, `${path}.title`);
}

/**
 * Trim `board.agent_contexts` to the most recent AGENT_CONTEXTS_MAX entries
 * (T1 memory hygiene), never dropping a context referenced by a work session
 * (board integrity requires every session's `context_id` to resolve). Mutates
 * the given board in place — callers pass their own fresh clone (recordContext
 * and openSession clone before pushing). The just-pushed context is the newest
 * entry and always survives.
 */
function trimAgentContexts(board: Board): void {
  if (board.agent_contexts.length <= AGENT_CONTEXTS_MAX) return;
  const referenced = new Set(board.work_sessions.map((s) => s.context_id));
  const retained: AgentContext[] = [];
  let kept = 0;
  // Walk newest-first: keep the most recent AGENT_CONTEXTS_MAX, plus every
  // session-referenced context regardless of age (integrity).
  for (let i = board.agent_contexts.length - 1; i >= 0; i -= 1) {
    const context = board.agent_contexts[i];
    if (kept < AGENT_CONTEXTS_MAX || referenced.has(context.context_id)) {
      retained.push(context);
      if (kept < AGENT_CONTEXTS_MAX) kept += 1;
    }
  }
  board.agent_contexts = retained.reverse();
}

/**
 * Record a built agent context on the board (v0.4): validated append of an
 * agent_context to `board.agent_contexts`. Pure: returns a new board; the
 * context is cloned and the resulting board passes the board integrity check
 * (unique context id, the context's space exists on the board) before
 * returning. Used by the MCP `_context_build` instead of a manual push.
 *
 * T1 memory hygiene: after the append the board is trimmed to the most recent
 * AGENT_CONTEXTS_MAX contexts (session-referenced contexts are never dropped),
 * so the board document never bloats unboundedly; the just-recorded context is
 * always kept.
 *
 * v0.5 advisory: the FULL shape is validated before any clone/append —
 * `context_id`/`space_id` non-empty strings, `scope_keys`/`included`/
 * `excluded` arrays with non-empty-string members (each `included` entry an
 * object with non-empty `element_id`/`category`/`semantic_type`/`title`),
 * `provenance` an object with non-empty `kind`/`origin` strings and
 * `redaction_policy` a non-empty string — plus a cloneable-data guard, so a
 * malformed context throws FathomValidationError code `invalid_input` and
 * never a raw DOMException DataCloneError.
 *
 * Throws FathomValidationError code `invalid_input` on a malformed context
 * and FathomIntegrityError (`dangling_reference` / `duplicate_id`) when the
 * context does not fit the board.
 */
export function recordContext(board: Board, context: AgentContext): Board {
  if (!context || typeof context !== "object" || Array.isArray(context)) {
    throw new FathomValidationError("recordContext context must be an object", "invalid_input");
  }
  requireNonEmptyString(context.context_id, "context.context_id");
  requireNonEmptyString(context.space_id, "context.space_id");
  requireStringArray(context.scope_keys, "context.scope_keys");
  if (!Array.isArray(context.included)) {
    throw new FathomValidationError("context.included must be an array", "invalid_input");
  }
  for (let i = 0; i < context.included.length; i += 1) {
    requireContextIncludedEntry(context.included[i], i);
  }
  requireStringArray(context.excluded, "context.excluded", true);
  requireNonEmptyString(context.redaction_policy, "context.redaction_policy");
  if (!context.provenance || typeof context.provenance !== "object" || Array.isArray(context.provenance)) {
    throw new FathomValidationError("context.provenance must be an object", "invalid_input");
  }
  requireNonEmptyString(context.provenance.kind, "context.provenance.kind");
  requireNonEmptyString(context.provenance.origin, "context.provenance.origin");
  // Only cloneable data reaches structuredClone (v0.5 advisory).
  assertCloneableData(context, "context");
  const next = structuredClone(board);
  next.agent_contexts.push(structuredClone(context));
  trimAgentContexts(next);
  assertBoardIntegrity(next);
  return next;
}

export interface OpenSessionInput {
  adapter_id: string;
  originating_space_id: string;
  scope_keys: string[];
  goal: string;
  /**
   * The scene of the originating space; when provided, its semantic agent
   * context is built and attached (the caller loads it with getScene). When
   * absent, a skeleton context is attached so the session keeps its trace.
   */
  scene?: Scene;
  /** Exploration-space lineage for the built context (optional). */
  derivation?: AgentContextDerivation;
}

export interface OpenSessionResult {
  board: Board;
  session: WorkSession;
}

/**
 * Open a work session (state `requested`): snapshots the adapter, validates
 * the originating space and scope, builds and attaches its agent context and
 * records the session on the board. Pure: returns { board, session }.
 *
 * Execution is never design (INV-05/INV-06): opening a session writes only
 * the board, never a scene.
 */
export function openSession(board: Board, input: OpenSessionInput): OpenSessionResult {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("openSession input must be an object", "invalid_input");
  }
  const adapter = findAdapter(board, requireNonEmptyString(input.adapter_id, "adapter_id"));
  const space = findSpace(board, requireNonEmptyString(input.originating_space_id, "originating_space_id"));
  // Shared scope-key normalization (advisory fix): trim + uppercase + dedupe.
  const scopeKeys = normalizeScopeKeys(input.scope_keys);
  // Grammar gate on every scope key: buildAgentContext validates through
  // resolveKey -> assertKeyGrammar; the skeleton path (no scene) must throw
  // the same coded FathomKeyError (invalid_key) instead of letting a
  // malformed key reach the board and fail later as invalid_board.
  for (const key of scopeKeys) {
    assertKeyGrammar(key);
  }
  const goal = requireNonEmptyString(input.goal, "goal");

  let context: AgentContext;
  if (input.scene !== undefined) {
    if (input.scene.space_id !== space.space_id) {
      throw new FathomValidationError(
        `scene belongs to space '${input.scene.space_id}', not the originating space '${space.space_id}'`,
        "invalid_scene",
      );
    }
    context = buildAgentContext(input.scene, {
      scope_keys: scopeKeys,
      origin: `session:${space.space_id}`,
      ...(input.derivation !== undefined ? { derivation: input.derivation } : {}),
    });
  } else {
    // no scene provided: skeleton context so the session keeps its trace (INV-09)
    context = {
      context_id: `ctx:${randomUUID()}`,
      space_id: space.space_id,
      scope_keys: scopeKeys,
      included: [],
      excluded: [...CONTEXT_EXCLUDED_TOKENS, "scene_not_provided"],
      redaction_policy: REDACTION_POLICY_NO_SECRETS,
      provenance: { kind: "agent", origin: `session:${space.space_id}` },
    };
  }

  const now = new Date().toISOString();
  const session: WorkSession = {
    session_id: `ses:${randomUUID()}`,
    harness_adapter_id: adapter.adapter_id,
    adapter_snapshot: structuredClone(adapter),
    originating_space_id: space.space_id,
    scope_keys: [...scopeKeys],
    goal,
    state: "requested",
    context_id: context.context_id,
    created_at: now,
    updated_at: now,
  };
  const next = structuredClone(board);
  next.agent_contexts.push(context);
  // Advisory fix: the returned session is an independent copy — it never
  // aliases the board's session object, so mutating either cannot corrupt the
  // other.
  next.work_sessions.push(structuredClone(session));
  // T1 memory hygiene: the same cap as recordContext (the new context is
  // referenced by the new session and always survives; older unreferenced
  // contexts are trimmed).
  trimAgentContexts(next);
  return { board: next, session };
}

const SESSION_TRANSITIONS: Record<SessionState, readonly SessionState[]> = {
  requested: ["running"],
  running: ["completed", "failed", "cancelled", "awaiting_input"],
  // ADR 0014 channel: awaiting_input returns to running when the question is
  // answered. questionSession/answerSessionQuestion are the canonical path;
  // the raw transition keeps the machine consistent with the state's existence.
  awaiting_input: ["running"],
  completed: [],
  failed: [],
  cancelled: [],
};

/**
 * Transition a session: requested -> running -> completed | failed | cancelled.
 * Terminal states are final. Pure: returns a new board.
 */
export function transitionSession(board: Board, sessionId: string, state: SessionState): Board {
  const session = board.work_sessions.find((s) => s.session_id === sessionId);
  if (!session) {
    throw new FathomIntegrityError(`work_session '${sessionId}' does not exist`, "unknown_session");
  }
  if (!SESSION_TRANSITIONS[session.state]?.includes(state)) {
    throw new FathomProposalError(
      `invalid session transition '${session.state}' -> '${state}'`,
      "invalid_session_transition",
    );
  }
  const next = structuredClone(board);
  const target = next.work_sessions.find((s) => s.session_id === sessionId)!;
  target.state = state;
  target.updated_at = new Date().toISOString();
  return next;
}

export interface QuestionSessionInput {
  session_id: string;
  /** At most 2000 code points (v0.4 bounds, v0.5: counted in code points). */
  prompt: string;
  /** Optional answer options shown with the question: at most 20 entries of at most 200 code points each (v0.4 bounds). */
  options?: string[];
}

/**
 * Ask the session a question (ADR 0014 notify/question/review channel): the
 * session must be `running`; it moves to `awaiting_input` and carries the
 * question (`session.question = { prompt, options?, asked_at }`). Pure:
 * returns a new board.
 *
 * v0.4 bounds (advisory of 9f38201): `prompt` at most 2000 characters,
 * `options` at most 20 entries of at most 200 characters each — a violation
 * throws FathomValidationError code `invalid_input` and leaves the board
 * untouched. v0.5 advisory: the bounds count code points, not UTF-16 units
 * (v0.7b: a bounded scan, see codePointLength).
 *
 * Throws FathomValidationError code `invalid_session_state` when the session
 * is not running, FathomIntegrityError `unknown_session` when it does not
 * exist.
 */
export function questionSession(board: Board, input: QuestionSessionInput): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("questionSession input must be an object", "invalid_input");
  }
  const sessionId = requireNonEmptyString(input.session_id, "session_id");
  const session = board.work_sessions.find((s) => s.session_id === sessionId);
  if (!session) {
    throw new FathomIntegrityError(`work_session '${sessionId}' does not exist`, "unknown_session");
  }
  if (session.state !== "running") {
    throw new FathomValidationError(
      `questionSession requires session state 'running' (session '${sessionId}' is '${session.state}')`,
      "invalid_session_state",
    );
  }
  const prompt = requireNonEmptyString(input.prompt, "prompt");
  const promptLength = codePointLength(prompt, QUESTION_PROMPT_MAX);
  if (promptLength > QUESTION_PROMPT_MAX) {
    throw new FathomValidationError(
      `question prompt must be at most ${QUESTION_PROMPT_MAX} characters (got ${promptLength})`,
      "invalid_input",
    );
  }
  const options = input.options !== undefined ? requireStringArray(input.options, "options", true) : undefined;
  if (options !== undefined) {
    if (options.length > QUESTION_OPTIONS_MAX) {
      throw new FathomValidationError(
        `question options must be at most ${QUESTION_OPTIONS_MAX} entries (got ${options.length})`,
        "invalid_input",
      );
    }
    for (const option of options) {
      const optionLength = codePointLength(option, QUESTION_OPTION_MAX);
      if (optionLength > QUESTION_OPTION_MAX) {
        throw new FathomValidationError(
          `question option must be at most ${QUESTION_OPTION_MAX} characters (got ${optionLength})`,
          "invalid_input",
        );
      }
    }
  }
  const now = new Date().toISOString();
  const next = structuredClone(board);
  const target = next.work_sessions.find((s) => s.session_id === sessionId)!;
  target.state = "awaiting_input";
  target.question = {
    prompt,
    ...(options !== undefined ? { options } : {}),
    asked_at: now,
  };
  target.updated_at = now;
  return next;
}

export interface AnswerSessionQuestionInput {
  session_id: string;
  /** At most 4000 code points (v0.4 bounds, v0.5: counted in code points). */
  answer: string;
}

export interface SteerSessionInput {
  session_id: string;
  /**
   * The steering instruction: non-empty after trim, at most 2000 code points
   * (v0.6 T2 bound, counted the v0.5 way). Stored trimmed.
   */
  instruction: string;
}

export interface RequestSessionVariantsInput {
  session_id: string;
  /**
   * Element keys the variations spin from: a non-empty array of non-empty
   * strings, normalized (trim + uppercase + dedupe, the shared
   * `normalizeScopeKeys` helper) before storing. The MCP surface resolves
   * them against the session's originating scene BEFORE calling this mutator
   * (the board store holds no scene data — the `_space_derive` convention
   * assigns resolution to the caller); the domain re-validates the shape.
   */
  scope_keys: string[];
  /** Integer 2..8 (default 4); invalid -> `invalid_input`. */
  count?: number;
}

/**
 * Answer the session's open question (ADR 0014): requires state
 * `awaiting_input` with a question attached. The session returns to `running`,
 * `{ prompt, answer, answered_at }` is appended to `session.answers[]` and
 * `question` is cleared. Pure: returns a new board.
 *
 * v0.4 bounds (advisory of 9f38201): `answer` at most 4000 characters — a
 * violation throws FathomValidationError code `invalid_input` and leaves the
 * open question in place. v0.5 advisory: the bound counts code points, not
 * UTF-16 units (v0.7b: a bounded scan, see codePointLength).
 *
 * Throws FathomValidationError code `invalid_session_state` when the session
 * is not awaiting a question, FathomIntegrityError `unknown_session` when it
 * does not exist.
 */
export function answerSessionQuestion(board: Board, input: AnswerSessionQuestionInput): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("answerSessionQuestion input must be an object", "invalid_input");
  }
  const sessionId = requireNonEmptyString(input.session_id, "session_id");
  const session = board.work_sessions.find((s) => s.session_id === sessionId);
  if (!session) {
    throw new FathomIntegrityError(`work_session '${sessionId}' does not exist`, "unknown_session");
  }
  if (session.state !== "awaiting_input" || session.question === undefined) {
    throw new FathomValidationError(
      `answerSessionQuestion requires session state 'awaiting_input' with an open question (session '${sessionId}' is '${session.state}')`,
      "invalid_session_state",
    );
  }
  const answer = requireNonEmptyString(input.answer, "answer");
  const answerLength = codePointLength(answer, ANSWER_MAX);
  if (answerLength > ANSWER_MAX) {
    throw new FathomValidationError(
      `answer must be at most ${ANSWER_MAX} characters (got ${answerLength})`,
      "invalid_input",
    );
  }
  const now = new Date().toISOString();
  const next = structuredClone(board);
  const target = next.work_sessions.find((s) => s.session_id === sessionId)!;
  const question = target.question!;
  target.state = "running";
  const answers = target.answers ?? [];
  answers.push({ prompt: question.prompt, answer, answered_at: now });
  target.answers = answers;
  delete target.question;
  target.updated_at = now;
  return next;
}

/**
 * Queue a mid-run steering instruction on a session (v0.6 T2,
 * odd/tasks/fathom-core-v0.6.md): the session must be `running`; the
 * instruction is appended to the additive `session.steer_queue[]` as
 * `{ instruction, queued_at }` (ISO timestamp). Pure: returns a new board.
 *
 * Follows the question channel's precedence exactly (the convention of
 * `questionSession`): existence first (`unknown_session`), then the state
 * check (`invalid_session_state` when the session is not `running`), then the
 * instruction bounds — a non-empty string after trim, at most 2000 code
 * points (the v0.5 convention; v0.7b: a bounded scan, see codePointLength)
 * — then the queue
 * capacity (v0.7 hardening: at most `STEER_QUEUE_MAX` (100) entries per
 * session, `invalid_input` beyond the cap). A bound violation throws
 * FathomValidationError code `invalid_input` and leaves the board
 * untouched. The stored instruction is the trimmed form.
 *
 * Sessions without the `steer_queue` field start empty (S3: additive board
 * field; stored 0.3.0 documents stay valid). The session state is never
 * changed by steering — the session keeps running while it reads the queue.
 */
export function steerSession(board: Board, input: SteerSessionInput): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("steerSession input must be an object", "invalid_input");
  }
  const sessionId = requireNonEmptyString(input.session_id, "session_id");
  const session = board.work_sessions.find((s) => s.session_id === sessionId);
  if (!session) {
    throw new FathomIntegrityError(`work_session '${sessionId}' does not exist`, "unknown_session");
  }
  if (session.state !== "running") {
    throw new FathomValidationError(
      `steerSession requires session state 'running' (session '${sessionId}' is '${session.state}')`,
      "invalid_session_state",
    );
  }
  const instruction = requireNonEmptyString(input.instruction, "instruction").trim();
  const instructionLength = codePointLength(instruction, STEER_INSTRUCTION_MAX);
  if (instructionLength > STEER_INSTRUCTION_MAX) {
    throw new FathomValidationError(
      `steering instruction must be at most ${STEER_INSTRUCTION_MAX} characters (got ${instructionLength})`,
      "invalid_input",
    );
  }
  // v0.7 hardening: the queue is bounded — at most STEER_QUEUE_MAX entries
  // per session (the bound convention of the channels: invalid_input, board
  // untouched). Checked after the instruction bounds: input validity first,
  // then capacity.
  const queueDepth = session.steer_queue?.length ?? 0;
  if (queueDepth >= STEER_QUEUE_MAX) {
    throw new FathomValidationError(
      `steer_queue is full: at most ${STEER_QUEUE_MAX} entries per session (session '${sessionId}' already has ${queueDepth})`,
      "invalid_input",
    );
  }
  const now = new Date().toISOString();
  const next = structuredClone(board);
  const target = next.work_sessions.find((s) => s.session_id === sessionId)!;
  const queue = target.steer_queue ?? [];
  queue.push({ instruction, queued_at: now });
  target.steer_queue = queue;
  target.updated_at = now;
  return next;
}

/**
 * Register a candidate-variant set request on a session (v0.6 T3 crazy 8s,
 * odd/tasks/fathom-core-v0.6.md — sketch one direction, spin N variations,
 * curate): the session must be `running`; the additive
 * `session.variant_request` field records `{ scope_keys, count, requested_at }`
 * (ISO timestamp). Pure: returns a new board.
 *
 * Follows the question channel's precedence exactly (the convention of
 * `questionSession`/`steerSession`): existence first (`unknown_session`),
 * then the state check (`invalid_session_state` when the session is not
 * `running`), then the count bounds — an integer 2..8 (default 4), the
 * `_scene_search`/`_session_question` limit convention — then the scope_keys
 * shape (non-empty array of non-empty strings, normalized through the shared
 * `normalizeScopeKeys` helper) and the element-key grammar (v0.7 hardening:
 * every normalized key must match `KEY_PATTERN`, `invalid_input` otherwise —
 * a grammar-malformed key stored here would make the board schema-invalid,
 * since board.schema.json constrains `variant_request.scope_keys` items to
 * the element_key pattern). A bound violation throws FathomValidationError
 * code `invalid_input` and leaves the board untouched.
 *
 * A re-request REPLACES the previous request: the request is a live directive
 * for the session, not history (documented design decision, v0.6 T3).
 *
 * The request is a record, never a design write (S4, ADR 0005/0014): the
 * generated variations reach scene content only through a proposal and a
 * human decision. The scope-key RESOLUTION against the originating scene is
 * the caller's responsibility (the MCP surface loads the scene with `getScene`
 * and resolves before calling this mutator — the board store holds no scene
 * data, the `_space_derive` convention); unresolvable or retired keys are
 * rejected there with `invalid_input` (documented choice: the scope keys are
 * tool input, and `invalid_derivation` stays reserved for the derivation
 * lineage shape of `buildAgentContext`).
 *
 * Sessions without the `variant_request` field have no request (S3: additive
 * board field; stored 0.3.0 documents stay valid). The session state is never
 * changed by a request — the session keeps running while it spins the
 * variations.
 */
export function requestSessionVariants(board: Board, input: RequestSessionVariantsInput): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("requestSessionVariants input must be an object", "invalid_input");
  }
  const sessionId = requireNonEmptyString(input.session_id, "session_id");
  const session = board.work_sessions.find((s) => s.session_id === sessionId);
  if (!session) {
    throw new FathomIntegrityError(`work_session '${sessionId}' does not exist`, "unknown_session");
  }
  if (session.state !== "running") {
    throw new FathomValidationError(
      `requestSessionVariants requires session state 'running' (session '${sessionId}' is '${session.state}')`,
      "invalid_session_state",
    );
  }
  // Explicit undefined check (the codebase convention for optional fields —
  // an explicit null is an invalid count, never the default).
  const count = input.count !== undefined ? input.count : VARIANTS_COUNT_DEFAULT;
  if (!Number.isInteger(count) || count < VARIANTS_COUNT_MIN || count > VARIANTS_COUNT_MAX) {
    throw new FathomValidationError(
      `invalid count '${String(input.count)}' (expected an integer between ${VARIANTS_COUNT_MIN} and ${VARIANTS_COUNT_MAX})`,
      "invalid_input",
    );
  }
  // Shared scope-key normalization (the same helper openSession and
  // buildAgentContext use): trim + uppercase + dedupe.
  const scopeKeys = normalizeScopeKeys(input.scope_keys);
  // v0.7 hardening: the element-key grammar gate closes the domain boundary —
  // the mutator can never store a grammar-malformed key that would make the
  // board schema-invalid. Error-code choice: `invalid_input` (input
  // validation at the mutator boundary, the same code as the shape checks
  // above); the MCP surface reports malformed grammar as `invalid_key`
  // through resolveKey BEFORE this mutator runs, so its frozen behavior is
  // unchanged.
  for (const key of scopeKeys) {
    if (!KEY_PATTERN.test(key)) {
      throw new FathomValidationError(
        `invalid scope key '${key}' (expected ${KEY_PATTERN.source})`,
        "invalid_input",
      );
    }
  }
  const now = new Date().toISOString();
  const next = structuredClone(board);
  const target = next.work_sessions.find((s) => s.session_id === sessionId)!;
  // A re-request replaces the previous request (latest wins): the request is
  // a live directive for the session, not history.
  target.variant_request = { scope_keys: scopeKeys, count, requested_at: now };
  target.updated_at = now;
  return next;
}

/**
 * Lluvia delivery (Gap 1, odd/tasks/fathom-lluvia-delivery.md T2): record
 * that a session's variant_request DELIVERED the given proposals — appends
 * the `prp:` ids to the additive `session.variant_request.proposal_ids`
 * ledger (deduped, bounded at VARIANTS_COUNT_MAX (8) entries,
 * most-recent-wins at the cap — the trimAgentContexts convention). Pure:
 * returns a NEW board and never mutates its input.
 *
 * Best-effort semantics (the v0.9 T4 routine-ledger precedent): the ledger
 * is a delivery record, never a gate — this mutator NEVER throws:
 * - a missing session is a no-op (the board is returned unchanged);
 * - a session without a variant_request is a no-op (nothing to link);
 * - ids that are not non-empty strings are ignored, and ids already recorded
 *   are never appended again (an all-duplicate delivery is a no-op too).
 * The caller (`_scene_propose` via updateBoard) isolates ANY failure: the
 * proposal commit is never failed or undone by the linkage.
 *
 * The session state is never changed by the linkage — the session keeps
 * running while its deliveries are recorded.
 */
export function markVariantRequestDelivered(
  board: Board,
  sessionId: string,
  proposalIds: string[],
): Board {
  const session = board.work_sessions.find((s) => s.session_id === sessionId);
  if (!session || session.variant_request === undefined) {
    // Best-effort no-op: missing session or no request — nothing to link.
    return board;
  }
  const existing = session.variant_request.proposal_ids ?? [];
  const seen = new Set(existing);
  const additions: string[] = [];
  for (const id of Array.isArray(proposalIds) ? proposalIds : []) {
    // Defensive: the mutator never throws and never stores a malformed
    // ledger entry (blank/non-string ids are ignored).
    if (typeof id !== "string" || id.trim() === "") continue;
    if (seen.has(id)) continue;
    seen.add(id);
    additions.push(id);
  }
  if (additions.length === 0) {
    // Nothing new to record — the board is unchanged (no-op, no clone).
    return board;
  }
  const next = structuredClone(board);
  const target = next.work_sessions.find((s) => s.session_id === sessionId)!;
  const request = target.variant_request!;
  const merged = [...(request.proposal_ids ?? []), ...additions];
  // Bounded ledger: at most VARIANTS_COUNT_MAX (8) ids, most-recent-wins at
  // the cap (the trimAgentContexts convention — the oldest deliveries fall
  // off first).
  request.proposal_ids =
    merged.length > VARIANTS_COUNT_MAX ? merged.slice(-VARIANTS_COUNT_MAX) : merged;
  target.updated_at = new Date().toISOString();
  return next;
}

export interface RecordResultInput {
  session_id: string;
  kind: ResultKind;
  summary: string;
  artifact_refs?: string[];
}

/**
 * Record what a session returned (state `returned`). Pure: returns a new
 * board. NEVER mutates the design (INV-06): results live on the board until a
 * human decision integrates them through a proposal.
 */
export function recordResult(board: Board, input: RecordResultInput): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("recordResult input must be an object", "invalid_input");
  }
  const session = board.work_sessions.find((s) => s.session_id === input.session_id);
  if (!session) {
    throw new FathomIntegrityError(
      `work_session '${String(input.session_id)}' does not exist`,
      "unknown_session",
    );
  }
  // Advisory fix: a result only arrives from a session that ran (or finished).
  // A `requested`/`awaiting_input`/`failed`/`cancelled` session has executed
  // nothing, so recording its result is a typed state violation.
  if (session.state !== "running" && session.state !== "completed") {
    throw new FathomValidationError(
      `recordResult requires session state 'running' or 'completed' (session '${session.session_id}' is '${session.state}')`,
      "invalid_session_state",
    );
  }
  if (!RESULT_KINDS.includes(input.kind)) {
    throw new FathomValidationError(
      `invalid result kind '${String(input.kind)}' (expected one of ${RESULT_KINDS.join(", ")})`,
      "invalid_result_kind",
    );
  }
  const summary = requireNonEmptyString(input.summary, "summary");
  const artifactRefs =
    input.artifact_refs !== undefined ? requireStringArray(input.artifact_refs, "artifact_refs", true) : [];
  const next = structuredClone(board);
  const result: WorkResult = {
    result_id: `res:${randomUUID()}`,
    session_id: session.session_id,
    kind: input.kind,
    summary,
    artifact_refs: artifactRefs,
    state: "returned",
  };
  // v0.6 (odd/tasks/fathom-core-v0.6.md T1, S3 additive field): stamp the
  // recording timestamp the Agent Inbox (_inbox_list) reads for result queue
  // age. The field is optional in the board schema (board.schema.json
  // result.recorded_at), so stored 0.3.0 documents stay valid; the field is
  // declared on the WorkResult contract type in types.ts (v0.6 T2 follow-up
  // authorized in Log L3), replacing the provisional typed extension.
  result.recorded_at = new Date().toISOString();
  next.results.push(result);
  return next;
}

export interface DecideResultInput {
  result_id: string;
  outcome: "accepted" | "changes_requested" | "discarded";
  /** Human actor; only a human decides (INV-07). */
  actor: string;
  rationale?: string;
}

/**
 * Human decision on a returned result: accepted | changes_requested |
 * discarded. Acceptance records the decision only — design integration still
 * goes through an accepted proposal (INV-06/INV-07). Pure: returns a new board.
 */
export function decideResult(board: Board, input: DecideResultInput): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("decideResult input must be an object", "invalid_input");
  }
  // Advisory fix: validate the input before the state check — an invalid
  // outcome or actor is reported as such even on an already-decided result.
  if (!["accepted", "changes_requested", "discarded"].includes(input.outcome)) {
    throw new FathomProposalError(
      `invalid outcome '${String(input.outcome)}' (expected accepted, changes_requested or discarded)`,
      "invalid_outcome",
    );
  }
  if (typeof input.actor !== "string" || input.actor.trim() === "") {
    throw new FathomProposalError("actor must be a non-empty string (only a human decides)", "invalid_actor");
  }
  const result = board.results.find((r) => r.result_id === input.result_id);
  if (!result) {
    throw new FathomProposalError(`unknown result_id: '${String(input.result_id)}'`, "unknown_result");
  }
  if (result.state !== "returned") {
    throw new FathomProposalError(
      `result '${result.result_id}' is already '${result.state}' (only returned results can be decided)`,
      "already_decided",
    );
  }
  const next = structuredClone(board);
  const target = next.results.find((r) => r.result_id === input.result_id)!;
  target.state = input.outcome;
  target.decision = {
    actor: input.actor,
    timestamp: new Date().toISOString(),
    ...(input.rationale !== undefined ? { rationale: input.rationale } : {}),
  };
  return next;
}
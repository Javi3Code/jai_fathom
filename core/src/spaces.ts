/**
 * Hierarchical exploration spaces (ADR 0009), primary space registration
 * (v0.4) and consolidation (v0.2).
 *
 * Pure board mutators (`createPrimarySpace`, `deriveSpace`, `addBranch`,
 * `setBranchVerdict`) return a NEW board and never mutate their input.
 * `consolidate` is the file-level applier: it consolidates the chosen
 * elements of an exploration space into its parent scene through an accepted
 * HUMAN decision on a pending `integrate` proposal (INV-04/07/12).
 * Everything is validated before any file is written, so a pre-validation
 * failure leaves all files byte-identical.
 */
import { randomUUID } from "node:crypto";

import { FathomIntegrityError, FathomKeyError, FathomProposalError, FathomValidationError } from "./errors.js";
import { addElement } from "./scene.js";
import { KEY_PATTERN, normalizeKey, resolveKey } from "./keys.js";
import { assertBoardIntegrity, getBoard, saveBoard } from "./board.js";
import { getScene, updateScene } from "./store.js";
import { SPACE_ID_PATTERN } from "./scene.js";
import { formatValidationErrors, validateScene } from "./schema.js";
import type {
  AgentActionElement,
  Board,
  BranchVerdict,
  DecisionRecord,
  SemanticCategory,
  Scene,
} from "./types.js";
import { BATCH_ID_PATTERN, PAGE_ID_PATTERN, XSPACE_PATTERN } from "./types.js";

/**
 * v0.5 advisory: the page/xspace slug grammar is no longer duplicated here —
 * both patterns come from the shared prefix-pattern factory in types.ts.
 */

/** The grammar text of the batch id, derived from the frozen pattern. */
const BATCH_ID_GRAMMAR = BATCH_ID_PATTERN.source;

/** Categories consolidate can copy: self-contained semantic elements (v0.2 scope). */
const CONSOLIDABLE_CATEGORIES: readonly SemanticCategory[] = ["nodes", "documents", "media"];

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new FathomValidationError(`${field} must be a non-empty string`, "invalid_input");
  }
  return value;
}

function requireStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new FathomValidationError(`${field} must be a non-empty array`, "invalid_input");
  }
  for (const item of value) {
    if (typeof item !== "string" || item.trim() === "") {
      throw new FathomValidationError(`${field} must contain non-empty strings`, "invalid_input");
    }
  }
  return [...value];
}

function assertElementKeys(keys: string[]): void {
  for (const raw of keys) {
    const key = normalizeKey(raw);
    if (!KEY_PATTERN.test(key)) {
      throw new FathomKeyError(`invalid element key '${raw}' (expected ^[A-Z]{1,2}[0-9]{1,4}$)`, "invalid_key");
    }
  }
}

function findSpace(board: Board, spaceId: string) {
  const space = board.spaces.find((s) => s.space_id === spaceId);
  if (!space) {
    throw new FathomIntegrityError(`space '${spaceId}' does not exist in the board`, "unknown_space");
  }
  return space;
}

/** The parent chain of a space, nearest first; throws on a cycle (INV-11). */
function assertChainAcyclic(board: Board, startSpaceId: string): void {
  const seen = new Set<string>();
  let cursor: string | undefined = startSpaceId;
  while (cursor !== undefined) {
    if (seen.has(cursor)) {
      throw new FathomIntegrityError(
        `cycle in the parent chain involving space '${cursor}' (INV-11)`,
        "parent_cycle",
      );
    }
    seen.add(cursor);
    cursor = board.spaces.find((s) => s.space_id === cursor)?.parent_space_id;
  }
}

export interface CreatePrimarySpaceInput {
  /** New primary space id; must be a free `page:<slug>`. */
  space_id: string;
  title: string;
}

/**
 * Register a primary space (v0.4, odd/tasks/fathom-core-v0.4.md): appends a
 * `{ space_id, kind: "primary", title, status: "open" }` entry to the board.
 * Pure: returns a new board and validates the result (assertBoardIntegrity).
 *
 * `space_id` must be a free `page:<slug>`: an `xspace:<slug>` id is rejected
 * with a typed error pointing at deriveSpace (exploration spaces derive from
 * a parent and need a derivation_link, INV-10), a duplicate id throws
 * FathomIntegrityError `duplicate_space` and an id outside the grammar throws
 * FathomValidationError `invalid_space_id`.
 */
export function createPrimarySpace(board: Board, input: CreatePrimarySpaceInput): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("createPrimarySpace input must be an object", "invalid_input");
  }
  const { space_id } = input;
  if (typeof space_id !== "string") {
    throw new FathomValidationError(
      `invalid space_id '${String(space_id)}' (a primary space must be a free page:<slug>)`,
      "invalid_space_id",
    );
  }
  if (space_id.startsWith("xspace:")) {
    throw new FathomValidationError(
      `space_id '${space_id}' is an exploration space id (xspace:<slug>); use deriveSpace to create exploration spaces, createPrimarySpace registers free page:<slug> primaries`,
      "invalid_space_id",
    );
  }
  if (!PAGE_ID_PATTERN.test(space_id)) {
    throw new FathomValidationError(
      `invalid space_id '${space_id}' (a primary space must be a free page:<slug>)`,
      "invalid_space_id",
    );
  }
  if (board.spaces.some((s) => s.space_id === space_id)) {
    throw new FathomIntegrityError(`space '${space_id}' already exists in the board`, "duplicate_space");
  }
  const title = requireNonEmptyString(input.title, "title");
  const next = structuredClone(board);
  next.spaces.push({ space_id, kind: "primary", title, status: "open" });
  assertBoardIntegrity(next);
  return next;
}

export interface DeriveSpaceInput {
  /** Parent space the exploration derives from (must exist in the board). */
  from_space_id: string;
  /** New exploration space id; must be a free `xspace:<slug>`. */
  space_id: string;
  title: string;
  /** Keys of the parent elements the exploration derives from (>=1). */
  element_keys: string[];
  label: string;
}

/**
 * Derive an exploration space: creates the `xspace:<slug>` space entry and
 * its derivation_link to the parent (INV-10). Pure: returns a new board.
 *
 * Rejects invalid ids (the new space must be a free `xspace:<slug>`), a
 * non-existent parent, self/cyclic parent chains and missing/invalid element
 * keys. Resolving the parent element keys against the parent scene is the
 * caller's job (the board store holds no scene data); the MCP surface does it.
 */
export function deriveSpace(board: Board, input: DeriveSpaceInput): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("deriveSpace input must be an object", "invalid_input");
  }
  const { from_space_id, space_id } = input;
  if (typeof space_id !== "string" || !XSPACE_PATTERN.test(space_id)) {
    throw new FathomValidationError(
      `invalid space_id '${String(space_id)}' (a derived space must be a free xspace:<slug>)`,
      "invalid_space_id",
    );
  }
  if (typeof from_space_id !== "string" || !SPACE_ID_PATTERN.test(from_space_id)) {
    throw new FathomValidationError(
      `invalid from_space_id '${String(from_space_id)}'`,
      "invalid_space_id",
    );
  }
  if (from_space_id === space_id) {
    throw new FathomIntegrityError(
      `a space cannot derive from itself ('${space_id}')`,
      "self_derivation",
    );
  }
  if (board.spaces.some((s) => s.space_id === space_id)) {
    throw new FathomIntegrityError(`space '${space_id}' already exists in the board`, "duplicate_space");
  }
  findSpace(board, from_space_id);
  const title = requireNonEmptyString(input.title, "title");
  const label = requireNonEmptyString(input.label, "label");
  const elementKeys = requireStringArray(input.element_keys, "element_keys");
  assertElementKeys(elementKeys);
  // Normalize and dedupe: board.schema.json requires uniqueItems on
  // to_element_keys, and the policy matches the scope-key dedupe in
  // sessions.ts (normalize, first occurrence wins, input order preserved).
  const normalizedKeys: string[] = [];
  for (const raw of elementKeys) {
    const key = normalizeKey(raw);
    if (!normalizedKeys.includes(key)) normalizedKeys.push(key);
  }
  // the new space's parent chain must stay acyclic (the new id is free, so a
  // cycle can only come from the parent chain itself)
  assertChainAcyclic(board, from_space_id);

  const next = structuredClone(board);
  next.spaces.push({
    space_id,
    kind: "exploration",
    parent_space_id: from_space_id,
    title,
    status: "open",
  });
  next.derivation_links.push({
    derivation_id: `drv:${randomUUID()}`,
    from_space_id: space_id,
    to_space_id: from_space_id,
    to_element_keys: normalizedKeys,
    label,
  });
  return next;
}

export interface AddBranchInput {
  space_id: string;
  label: string;
  base_version_id?: string;
  /** Compared alternative/branch or version id (ontology §2.9). */
  alternative_of?: string;
}

export interface RecordBatchVersionInput {
  /** Space the version snapshots (must exist in the board). */
  space_id: string;
  /** Proposal batch the version is anchored to (ADR 0013). */
  batch_id: string;
  /**
   * Branch the version lives on. When absent, the space's first active branch
   * is used; a space without any branch needs an explicit branch_id.
   */
  branch_id?: string;
  /** Human actor recorded as the version author. */
  actor: string;
  /** Optional explicit version id; must be free in the board. */
  version_id?: string;
}

/**
 * Versions anchored to batches (ADR 0013): append a `versions[]` entry of
 * `space_id` carrying `batch_id`, recorded under the human `actor`. Pure:
 * returns a new board.
 *
 * Branch resolution: an explicit `branch_id` must exist and belong to the
 * same space; otherwise the space's first active branch anchors the version —
 * a space without any branch throws FathomIntegrityError `missing_branch`
 * (create one with addBranch or pass branch_id). Invalid batch grammar throws
 * FathomValidationError `invalid_batch_id`; a duplicate version_id throws
 * `duplicate_version_id`.
 *
 * v0.4 hardening (advisories of 15d1c74/9f38201): the resulting board is
 * validated (assertBoardIntegrity) before returning. Whether the batch
 * itself exists is the CALLER's responsibility — check `listBatch(scene,
 * batch_id)` is non-empty before recording (the MCP `_proposal_decide`
 * helper does).
 */
export function recordBatchVersion(board: Board, input: RecordBatchVersionInput): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("recordBatchVersion input must be an object", "invalid_input");
  }
  const space = findSpace(board, requireNonEmptyString(input.space_id, "space_id"));
  const batchId = requireNonEmptyString(input.batch_id, "batch_id");
  if (!BATCH_ID_PATTERN.test(batchId)) {
    throw new FathomValidationError(
      `invalid batch_id '${batchId}' (expected ${BATCH_ID_GRAMMAR})`,
      "invalid_batch_id",
    );
  }
  if (typeof input.actor !== "string" || input.actor.trim() === "") {
    throw new FathomValidationError("actor must be a non-empty string", "invalid_actor");
  }
  let branchId: string;
  if (input.branch_id !== undefined) {
    const branch = board.branches.find((b) => b.branch_id === input.branch_id);
    if (!branch) {
      throw new FathomIntegrityError(
        `branch '${String(input.branch_id)}' does not exist`,
        "dangling_reference",
      );
    }
    if (branch.space_id !== space.space_id) {
      throw new FathomIntegrityError(
        `branch '${branch.branch_id}' belongs to another space`,
        "dangling_reference",
      );
    }
    branchId = branch.branch_id;
  } else {
    const active = board.branches.find((b) => b.space_id === space.space_id && b.status === "active");
    if (!active) {
      throw new FathomIntegrityError(
        `space '${space.space_id}' has no active branch to anchor the version; pass branch_id or create one with addBranch`,
        "missing_branch",
      );
    }
    branchId = active.branch_id;
  }
  const versionId =
    input.version_id !== undefined ? requireNonEmptyString(input.version_id, "version_id") : `ver:${randomUUID()}`;
  if (board.versions.some((v) => v.version_id === versionId)) {
    throw new FathomValidationError(`version '${versionId}' already exists`, "duplicate_version_id");
  }
  const next = structuredClone(board);
  next.versions.push({
    version_id: versionId,
    space_id: space.space_id,
    branch_id: branchId,
    author: input.actor,
    timestamp: new Date().toISOString(),
    batch_id: batchId,
  });
  assertBoardIntegrity(next);
  return next;
}

/** Create an active branch for a space. Pure: returns a new board. */
export function addBranch(board: Board, input: AddBranchInput): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("addBranch input must be an object", "invalid_input");
  }
  const space = findSpace(board, requireNonEmptyString(input.space_id, "space_id"));
  const label = requireNonEmptyString(input.label, "label");
  if (input.base_version_id !== undefined) {
    const version = board.versions.find((v) => v.version_id === input.base_version_id);
    if (!version) {
      throw new FathomIntegrityError(
        `base_version_id '${input.base_version_id}' does not exist`,
        "dangling_reference",
      );
    }
    if (version.space_id !== space.space_id) {
      throw new FathomIntegrityError(
        `base version '${version.version_id}' belongs to another space`,
        "dangling_reference",
      );
    }
  }
  if (input.alternative_of !== undefined) {
    const isBranch = board.branches.some((b) => b.branch_id === input.alternative_of);
    const isVersion = board.versions.some((v) => v.version_id === input.alternative_of);
    if (!isBranch && !isVersion) {
      throw new FathomIntegrityError(
        `alternative_of '${input.alternative_of}' does not resolve to a branch or version`,
        "dangling_reference",
      );
    }
  }
  const next = structuredClone(board);
  next.branches.push({
    branch_id: `brn:${randomUUID()}`,
    space_id: space.space_id,
    ...(input.base_version_id !== undefined ? { base_version_id: input.base_version_id } : {}),
    status: "active",
    label,
    ...(input.alternative_of !== undefined ? { alternative_of: input.alternative_of } : {}),
  });
  return next;
}

export interface SetBranchVerdictInput {
  branch_id: string;
  verdict: BranchVerdict;
  /** Human actor; only a human drives verdicts (INV-07). */
  actor: string;
  rationale?: string;
}

/**
 * Record a human verdict (kept | discarded | promoted) on a branch. The
 * decision is recorded on the branch (INV-07/INV-12) and is one-shot.
 * `discarded` isolates the branch (status `discarded`, INV-15); `promoted`
 * archives it; `kept` leaves it active. Pure: returns a new board.
 */
export function setBranchVerdict(board: Board, input: SetBranchVerdictInput): Board {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("setBranchVerdict input must be an object", "invalid_input");
  }
  const branch = board.branches.find((b) => b.branch_id === input.branch_id);
  if (!branch) {
    throw new FathomProposalError(`unknown branch_id: '${String(input.branch_id)}'`, "unknown_branch");
  }
  if (!["kept", "discarded", "promoted"].includes(input.verdict)) {
    throw new FathomProposalError(
      `invalid verdict '${String(input.verdict)}' (expected kept, discarded or promoted)`,
      "invalid_verdict",
    );
  }
  if (typeof input.actor !== "string" || input.actor.trim() === "") {
    throw new FathomProposalError("actor must be a non-empty string (only a human decides)", "invalid_actor");
  }
  if (branch.verdict !== undefined) {
    throw new FathomProposalError(
      `branch '${branch.branch_id}' already has verdict '${branch.verdict}' (verdicts are one-shot)`,
      "verdict_already_set",
    );
  }
  const next = structuredClone(board);
  const target = next.branches.find((b) => b.branch_id === input.branch_id)!;
  target.verdict = input.verdict;
  if (input.verdict === "discarded") target.status = "discarded";
  if (input.verdict === "promoted") target.status = "archived";
  target.decision = {
    actor: input.actor,
    timestamp: new Date().toISOString(),
    ...(input.rationale !== undefined ? { rationale: input.rationale } : {}),
  };
  return next;
}

export interface ConsolidateInput {
  /** Parent (target) space whose scene holds the pending `integrate` proposal. */
  space_id: string;
  /** The pending `integrate` proposal in the parent scene. */
  proposal_id: string;
  /** Human actor; only a human drives the consolidation decision (INV-07). */
  actor: string;
  outcome: "accepted" | "rejected";
  rationale?: string;
}

export interface ConsolidateResult {
  board: Board;
  parentScene: Scene;
  decision: DecisionRecord;
}

interface ConsolidationSpec {
  category: SemanticCategory;
  semantic_type: string;
  title: string;
  key: string;
  /** Qualified cross-space lineage ref `<source_space_id>/<KEY>`. */
  lineage: string;
  origin: string;
}

function findPendingIntegrate(scene: Scene, proposalId: string): AgentActionElement {
  const proposal = scene.semantic_layer.agent_actions.find((a) => a.proposal_id === proposalId);
  if (!proposal) {
    throw new FathomProposalError(`unknown proposal_id: '${proposalId}'`, "unknown_proposal");
  }
  if (proposal.state !== "pending") {
    throw new FathomProposalError(
      `proposal '${proposalId}' is already '${proposal.state}'`,
      "already_decided",
    );
  }
  if (proposal.change_kind !== "integrate") {
    throw new FathomProposalError(
      `proposal '${proposalId}' is '${proposal.change_kind}', not 'integrate'`,
      "invalid_change_kind",
    );
  }
  return proposal;
}

function integratePayload(proposal: AgentActionElement): { source_space_id: string; element_keys: string[] } {
  const payload = proposal.payload as { source_space_id?: unknown; element_keys?: unknown } | undefined;
  if (!payload || typeof payload !== "object") {
    throw new FathomProposalError(
      `proposal '${proposal.proposal_id}' has no integrate payload`,
      "missing_payload",
    );
  }
  const sourceSpaceId = requireNonEmptyString(payload.source_space_id, "payload.source_space_id");
  const elementKeys = requireStringArray(payload.element_keys, "payload.element_keys");
  assertElementKeys(elementKeys);
  return { source_space_id: sourceSpaceId, element_keys: elementKeys };
}

function decisionRecord(
  proposalId: string,
  outcome: DecisionRecord["outcome"],
  actor: string,
  rationale?: string,
): DecisionRecord {
  return {
    decision_id: `dec:${randomUUID()}`,
    proposal_id: proposalId,
    outcome,
    actor,
    timestamp: new Date().toISOString(),
    ...(rationale !== undefined ? { rationale } : {}),
  };
}

function recordDecision(scene: Scene, proposalId: string, record: DecisionRecord): void {
  const proposal = scene.semantic_layer.agent_actions.find((a) => a.proposal_id === proposalId);
  if (!proposal) {
    throw new FathomProposalError(`proposal '${proposalId}' disappeared`, "unknown_proposal");
  }
  proposal.state = record.outcome;
  proposal.decision = record;
}

/**
 * Consolidate the chosen elements of an exploration space into its parent
 * scene through an accepted HUMAN decision on a pending `integrate` proposal
 * (INV-04/07/12).
 *
 * - accepted: copies the chosen keyed elements (nodes/documents/media) into
 *   the parent scene with `derives_from` qualified lineage refs pointing at
 *   the origin keys, new keys allocated in the parent, marks the exploration
 *   space `incorporated` (active branches on it archived) and records the
 *   human decision on the proposal.
 * - rejected: records only the decision on the proposal; no design change,
 *   no board change, the child scene is untouched.
 *
 * Everything is validated before any file is written: a pre-validation
 * failure leaves all files byte-identical. Writes are atomic per file under
 * the scene/board locks (INV-13); the parent scene is written first, then the
 * board (a failure between the two writes is reported, not hidden).
 */
export async function consolidate(
  scenesDir: string,
  input: ConsolidateInput,
): Promise<ConsolidateResult> {
  if (!input || typeof input !== "object") {
    throw new FathomValidationError("consolidate input must be an object", "invalid_input");
  }
  const parentSpaceId = requireNonEmptyString(input.space_id, "space_id");
  const proposalId = requireNonEmptyString(input.proposal_id, "proposal_id");
  if (typeof input.actor !== "string" || input.actor.trim() === "") {
    throw new FathomProposalError("actor must be a non-empty string (only a human decides)", "invalid_actor");
  }
  if (input.outcome !== "accepted" && input.outcome !== "rejected") {
    throw new FathomProposalError(
      `invalid outcome '${String(input.outcome)}' (expected accepted or rejected)`,
      "invalid_outcome",
    );
  }

  // --- pre-validation: load and validate everything before writing anything ---
  const parentScene = getScene(scenesDir, parentSpaceId);
  const proposal = findPendingIntegrate(parentScene, proposalId);
  const record = decisionRecord(proposalId, input.outcome, input.actor, input.rationale);

  if (input.outcome === "rejected") {
    // record only the decision: no design change, no board change.
    const updated = await updateScene(scenesDir, parentSpaceId, (scene) => {
      const fresh = findPendingIntegrate(scene, proposalId);
      recordDecision(scene, fresh.proposal_id, record);
      const result = validateScene(scene);
      if (!result.valid) {
        throw new FathomValidationError(
          `scene is invalid after decision: ${formatValidationErrors(result.errors)}`,
          "invalid_scene",
        );
      }
      return scene;
    });
    return { board: getBoard(scenesDir), parentScene: updated, decision: record };
  }

  // accepted: full validation before any write
  const { source_space_id, element_keys } = integratePayload(proposal);
  const board = getBoard(scenesDir);
  const childSpace = board.spaces.find((s) => s.space_id === source_space_id);
  if (!childSpace || childSpace.kind !== "exploration" || childSpace.parent_space_id !== parentSpaceId) {
    throw new FathomIntegrityError(
      `integrate source '${source_space_id}' is not an exploration child of '${parentSpaceId}' (INV-04)`,
      "invalid_source_space",
    );
  }
  const childScene = getScene(scenesDir, source_space_id);
  const specs: ConsolidationSpec[] = [];
  for (const raw of element_keys) {
    const key = normalizeKey(raw);
    const resolution = resolveKey(childScene, key);
    if (!resolution.found || resolution.retired) {
      throw new FathomIntegrityError(
        `element key '${key}' does not resolve to a living element in '${source_space_id}'`,
        "unknown_source_element",
      );
    }
    const origin = childScene.semantic_layer.nodes.find((n) => n.id === resolution.element_id)
      ?? childScene.semantic_layer.documents.find((d) => d.id === resolution.element_id)
      ?? childScene.semantic_layer.media.find((m) => m.id === resolution.element_id);
    if (!origin || !CONSOLIDABLE_CATEGORIES.includes(origin.category)) {
      throw new FathomIntegrityError(
        `element '${key}' in '${source_space_id}' is not consolidatable in v0.2 (nodes/documents/media with a key only)`,
        "invalid_source_category",
      );
    }
    if (!origin.key) {
      throw new FathomIntegrityError(
        `element '${key}' in '${source_space_id}' has no key; consolidation lineage is key-based`,
        "invalid_source_element",
      );
    }
    specs.push({
      category: origin.category,
      semantic_type: origin.semantic_type,
      title: origin.title,
      key: origin.key,
      lineage: `${source_space_id}/${origin.key}`,
      origin: proposal.origin,
    });
  }

  // --- writes: parent scene first (elements + decision), then the board ---
  const parentSceneUpdated = await updateScene(scenesDir, parentSpaceId, (scene) => {
    const fresh = findPendingIntegrate(scene, proposalId);
    let working = scene;
    for (const spec of specs) {
      working = addElement(working, spec.category, {
        semantic_type: spec.semantic_type,
        title: spec.title,
        provenance: { kind: "agent", origin: spec.origin },
        key: spec.key,
        derives_from: [spec.lineage],
      });
    }
    recordDecision(working, fresh.proposal_id, record);
    const result = validateScene(working);
    if (!result.valid) {
      throw new FathomValidationError(
        `scene is invalid after consolidation: ${formatValidationErrors(result.errors)}`,
        "invalid_scene",
      );
    }
    return working;
  });

  const nextBoard = structuredClone(board);
  const space = nextBoard.spaces.find((s) => s.space_id === source_space_id)!;
  space.status = "incorporated";
  for (const branch of nextBoard.branches) {
    if (branch.space_id === source_space_id && branch.status === "active") {
      branch.status = "archived";
    }
  }
  saveBoard(scenesDir, nextBoard);

  return { board: nextBoard, parentScene: parentSceneUpdated, decision: record };
}
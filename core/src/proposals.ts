/**
 * Agent actions as proposals (ADR 0005).
 *
 * `proposeAction` appends a `pending` agent_action and NEVER mutates scene
 * content. Only a human decision (`actor`) moves a proposal to a terminal
 * state (accepted | modified | rejected); the decision is recorded and the
 * proposed change is applied on accepted/modified, never on rejected.
 *
 * v0.2 adds the board-level change kinds `derive_space`, `integrate` and
 * `discard_branch` (odd/tasks/fathom-core-v0.2.md). Their payloads are
 * validated at propose time; their application mutates board/space state, so
 * an accepted/modified decision routes to the board-level appliers
 * (`consolidate`, `deriveSpace`, `setBranchVerdict`) with a typed
 * `board_level_apply_required` error instead of a silent no-op. `split` and
 * `merge` stay record-only, as in v0.1.
 *
 * v0.3 (odd/tasks/fathom-core-v0.3.md, ADR 0013/0014) adds:
 * - `batch_id` on proposals and `listBatch` (proposal batches);
 * - `variants` candidate sets: an accepted/modified decision must carry
 *   `selected_variant`, applies that variant's payload and discards the
 *   rest; without variants the behavior is unchanged;
 * - `proposalFromComment`: a pending proposal originating from a comment,
 *   carrying `source_comment_id` and a target derived from the comment anchor.
 *
 * v0.8 T2 (odd/tasks/fathom-core-v0.8.md) adds the typed relation change
 * kinds `relate`/`unrelate`: relation edits reach scene content ONLY through
 * this proposal→human-decision flow (ADR 0005). Their payloads are validated
 * at propose time (rel_type grammar, living endpoints, known relation_id) and
 * applied scene-pure on accepted/modified through the relation builders
 * (core/src/relations.ts); the MCP layer records the mutation in the
 * append-only command log (`cmd:relation-added`/`cmd:relation-removed`).
 */
import { randomUUID } from "node:crypto";

import { FathomIntegrityError, FathomProposalError, FathomValidationError } from "./errors.js";
import { allElements, findElement } from "./elements.js";
import { proposalProvenanceTrace } from "./provenance.js";
import { addRelation, removeRelation } from "./relations.js";
import {
  addElement,
  assertUiSurfaceTree,
  finalize,
  pruneOrphanUiBoxes,
  removeElement,
  updateElement,
} from "./scene.js";
import { formatValidationErrors, isIsoDateTime, validateScene } from "./schema.js";
import type {
  AgentActionElement,
  AgentActionVariant,
  ChangeKind,
  DecisionRecord,
  ElementPatch,
  ProposalOutcome,
  ProposalPayload,
  ProposalPayloadConnect,
  ProposalPayloadCreate,
  ProposalPayloadDeriveSpace,
  ProposalPayloadDiscard,
  ProposalPayloadDiscardBranch,
  ProposalPayloadIntegrate,
  ProposalPayloadModify,
  ProposalPayloadRelate,
  ProposalPayloadUiStyleSet,
  ProposalPayloadUiSurfaceAdd,
  ProposalPayloadUiSurfaceDiscard,
  ProposalPayloadUiSurfaceReplace,
  ProposalPayloadUnrelate,
  Scene,
  SemanticCategory,
  UiBox,
  UiSurface,
} from "./types.js";
import {
  BATCH_ID_PATTERN,
  CHANGE_KINDS,
  RELATION_TYPE_PATTERN,
  SEMANTIC_CATEGORIES,
  UI_BOX_ID_PATTERN,
  UI_SURFACE_ID_PATTERN,
} from "./types.js";

/** Comment element ids follow the scene element grammar (ADR 0014). */
const ELEMENT_ID_PATTERN = /^el:[a-z0-9][a-z0-9_-]*$/;

export interface ProposeActionInput {
  change_kind: ChangeKind;
  /** What the proposal affects (element key, element id or free description). */
  target: string;
  /** Human-readable preview shown before the decision. */
  preview: string;
  /** Agent, session or harness adapter that originated the proposal. */
  origin: string;
  /** Shape depends on change_kind; validated at propose time. */
  payload?: ProposalPayload;
  /** Proposal batch (ADR 0013): groups proposals decided as one unit. */
  batch_id?: string;
  /** Candidate set (ADR 0014): 2..5 alternative payloads for the change. */
  variants?: AgentActionVariant[];
  /** Comment the proposal originates from (ADR 0014); an element id. */
  source_comment_id?: string;
}

export interface DecideProposalInput {
  proposal_id: string;
  outcome: ProposalOutcome;
  /** Human actor; only a human drives terminal states. */
  actor: string;
  rationale?: string;
  /** For outcome "modified": patch merged over the proposal payload patch. */
  patch?: ElementPatch;
  /**
   * ADR 0014: REQUIRED for accepted/modified outcomes on proposals that carry
   * `variants` — the variant_id whose payload is applied; the other variants
   * are discarded. Ignored (behavior unchanged) when the proposal has no
   * variants.
   */
  selected_variant?: string;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new FathomProposalError(`${field} must be a non-empty string`, "invalid_input");
  }
  return value;
}

function requireObject(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new FathomProposalError(`${field} must be an object`, "invalid_payload");
  }
  return value as Record<string, unknown>;
}

function createPayload(payload: ProposalPayload): ProposalPayloadCreate {
  const record = requireObject(payload, "payload");
  if (!SEMANTIC_CATEGORIES.includes(record.category as SemanticCategory)) {
    throw new FathomProposalError("create payload requires a valid 'category'", "invalid_payload");
  }
  requireObject(record.input, "payload.input");
  return payload as ProposalPayloadCreate;
}

function modifyPayload(payload: ProposalPayload): ProposalPayloadModify {
  const record = requireObject(payload, "payload");
  requireString(record.element_id, "payload.element_id");
  requireObject(record.patch, "payload.patch");
  return payload as ProposalPayloadModify;
}

function connectPayload(payload: ProposalPayload): ProposalPayloadConnect {
  const record = requireObject(payload, "payload");
  requireString(record.source, "payload.source");
  requireString(record.target, "payload.target");
  return payload as ProposalPayloadConnect;
}

function discardPayload(payload: ProposalPayload): ProposalPayloadDiscard {
  const record = requireObject(payload, "payload");
  requireString(record.element_id, "payload.element_id");
  return payload as ProposalPayloadDiscard;
}

function requireKeyArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new FathomProposalError(`${field} must be a non-empty array`, "invalid_payload");
  }
  for (const item of value) {
    if (typeof item !== "string" || !/^[A-Z]{1,2}[0-9]{1,4}$/i.test(item.trim())) {
      throw new FathomProposalError(`${field} must contain valid element keys`, "invalid_payload");
    }
  }
  return [...(value as string[])];
}

function integratePayload(payload: ProposalPayload): ProposalPayloadIntegrate {
  const record = requireObject(payload, "payload");
  requireString(record.source_space_id, "payload.source_space_id");
  requireKeyArray(record.element_keys, "payload.element_keys");
  return payload as ProposalPayloadIntegrate;
}

function deriveSpacePayload(payload: ProposalPayload): ProposalPayloadDeriveSpace {
  const record = requireObject(payload, "payload");
  requireString(record.from_space_id, "payload.from_space_id");
  requireString(record.space_id, "payload.space_id");
  requireString(record.title, "payload.title");
  requireString(record.label, "payload.label");
  requireKeyArray(record.element_keys, "payload.element_keys");
  return payload as ProposalPayloadDeriveSpace;
}

function discardBranchPayload(payload: ProposalPayload): ProposalPayloadDiscardBranch {
  const record = requireObject(payload, "payload");
  requireString(record.branch_id, "payload.branch_id");
  return payload as ProposalPayloadDiscardBranch;
}

/**
 * v0.8 T2: the relate payload carries a typed edge between two living
 * elements. The rel_type grammar is validated here (the domain owns it, like
 * the batch_id grammar); endpoint existence is checked by the caller against
 * the scene (unknown_target, the connect convention).
 */
function relatePayload(payload: ProposalPayload): ProposalPayloadRelate {
  const record = requireObject(payload, "payload");
  requireString(record.source, "payload.source");
  requireString(record.target, "payload.target");
  if (typeof record.rel_type !== "string" || !RELATION_TYPE_PATTERN.test(record.rel_type)) {
    throw new FathomProposalError(
      // v0.5 advisory: the grammar text derives from the frozen pattern source.
      `invalid rel_type '${String(record.rel_type)}' (expected the relation type grammar ${RELATION_TYPE_PATTERN.source})`,
      "invalid_relation_type",
    );
  }
  if (record.label !== undefined) {
    requireString(record.label, "payload.label");
  }
  return payload as ProposalPayloadRelate;
}

/** v0.8 T2: the unrelate payload carries the `relrec:` id of the relation to remove. */
function unrelatePayload(payload: ProposalPayload): ProposalPayloadUnrelate {
  const record = requireObject(payload, "payload");
  requireString(record.relation_id, "payload.relation_id");
  return payload as ProposalPayloadUnrelate;
}

/**
 * 0.7.0 (ADR 0016 / spec §6.1, §6.3): UI surface/box/style payload guards.
 * The domain is the authority for shape, grammar, plain-object style values,
 * scene existence and tree integrity; the zod mirror at the MCP boundary is
 * never stricter than this code.
 */
const UI_SURFACE_FIELDS = new Set([
  "surface_id",
  "title",
  "boxes",
  "provenance",
  "provenance_trace",
  "created_at",
  "updated_at",
]);
const UI_BOX_FIELDS = new Set(["box_id", "parent", "role", "label"]);
const UI_PROVENANCE_FIELDS = new Set(["kind", "origin"]);

function invalidUiPayload(message: string): FathomProposalError {
  return new FathomProposalError(message, "invalid_payload");
}

function requirePlainObject(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw invalidUiPayload(`${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function rejectUnknownFields(record: Record<string, unknown>, allowed: Set<string>, field: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw invalidUiPayload(`${field} has unknown field '${key}'`);
    }
  }
}

function validateUiBoxPayload(value: unknown, field: string): UiBox {
  const record = requirePlainObject(value, field);
  rejectUnknownFields(record, UI_BOX_FIELDS, field);
  const boxId = requireString(record.box_id, `${field}.box_id`);
  if (!UI_BOX_ID_PATTERN.test(boxId)) {
    throw invalidUiPayload(
      `invalid ${field}.box_id '${boxId}' (expected the ui_box_id grammar ${UI_BOX_ID_PATTERN.source})`,
    );
  }
  let parent: string | null = null;
  if (record.parent !== null) {
    if (typeof record.parent !== "string") {
      throw invalidUiPayload(`${field}.parent must be a ui_box_id or null`);
    }
    if (!UI_BOX_ID_PATTERN.test(record.parent)) {
      throw invalidUiPayload(
        `invalid ${field}.parent '${record.parent}' (expected the ui_box_id grammar ${UI_BOX_ID_PATTERN.source})`,
      );
    }
    parent = record.parent;
  }
  const role = requireString(record.role, `${field}.role`);
  if (record.label !== undefined) {
    requireString(record.label, `${field}.label`);
  }
  return {
    box_id: boxId,
    parent,
    role,
    ...(record.label !== undefined ? { label: record.label as string } : {}),
  };
}

function validateUiSurfacePayload(value: unknown, field: string): UiSurface {
  const record = requirePlainObject(value, field);
  rejectUnknownFields(record, UI_SURFACE_FIELDS, field);
  const surfaceId = requireString(record.surface_id, `${field}.surface_id`);
  if (!UI_SURFACE_ID_PATTERN.test(surfaceId)) {
    throw invalidUiPayload(
      `invalid ${field}.surface_id '${surfaceId}' (expected the ui_surface_id grammar ${UI_SURFACE_ID_PATTERN.source})`,
    );
  }
  const title = requireString(record.title, `${field}.title`);
  if (!Array.isArray(record.boxes) || record.boxes.length === 0) {
    throw invalidUiPayload(`${field}.boxes must be a non-empty array of ui_box records`);
  }
  const boxes = record.boxes.map((box, index) => validateUiBoxPayload(box, `${field}.boxes[${index}]`));
  const provenanceRecord = requirePlainObject(record.provenance, `${field}.provenance`);
  rejectUnknownFields(provenanceRecord, UI_PROVENANCE_FIELDS, `${field}.provenance`);
  if (provenanceRecord.kind !== "human" && provenanceRecord.kind !== "agent") {
    throw invalidUiPayload(`${field}.provenance.kind must be 'human' or 'agent'`);
  }
  const origin = requireString(provenanceRecord.origin, `${field}.provenance.origin`);
  const createdAt = requireString(record.created_at, `${field}.created_at`);
  if (!isIsoDateTime(createdAt)) {
    throw invalidUiPayload(`${field}.created_at must be an ISO date-time`);
  }
  if (record.updated_at !== undefined) {
    const updatedAt = requireString(record.updated_at, `${field}.updated_at`);
    if (!isIsoDateTime(updatedAt)) {
      throw invalidUiPayload(`${field}.updated_at must be an ISO date-time`);
    }
  }
  return {
    surface_id: surfaceId,
    title,
    boxes,
    provenance: { kind: provenanceRecord.kind, origin },
    ...(record.provenance_trace !== undefined
      ? { provenance_trace: record.provenance_trace as UiSurface["provenance_trace"] }
      : {}),
    created_at: createdAt,
    ...(record.updated_at !== undefined ? { updated_at: record.updated_at as string } : {}),
  };
}

function uiSurfaceAddPayload(payload: ProposalPayload): ProposalPayloadUiSurfaceAdd {
  const record = requireObject(payload, "payload");
  rejectUnknownFields(record, new Set(["surface"]), "payload");
  validateUiSurfacePayload(record.surface, "payload.surface");
  return payload as ProposalPayloadUiSurfaceAdd;
}

function uiSurfaceReplacePayload(payload: ProposalPayload): ProposalPayloadUiSurfaceReplace {
  const record = requireObject(payload, "payload");
  rejectUnknownFields(record, new Set(["surface_id", "surface"]), "payload");
  const surfaceId = requireString(record.surface_id, "payload.surface_id");
  if (!UI_SURFACE_ID_PATTERN.test(surfaceId)) {
    throw invalidUiPayload(
      `invalid payload.surface_id '${surfaceId}' (expected the ui_surface_id grammar ${UI_SURFACE_ID_PATTERN.source})`,
    );
  }
  validateUiSurfacePayload(record.surface, "payload.surface");
  return payload as ProposalPayloadUiSurfaceReplace;
}

function uiSurfaceDiscardPayload(payload: ProposalPayload): ProposalPayloadUiSurfaceDiscard {
  const record = requireObject(payload, "payload");
  rejectUnknownFields(record, new Set(["surface_id"]), "payload");
  const surfaceId = requireString(record.surface_id, "payload.surface_id");
  if (!UI_SURFACE_ID_PATTERN.test(surfaceId)) {
    throw invalidUiPayload(
      `invalid payload.surface_id '${surfaceId}' (expected the ui_surface_id grammar ${UI_SURFACE_ID_PATTERN.source})`,
    );
  }
  return payload as ProposalPayloadUiSurfaceDiscard;
}

function uiStyleSetPayload(payload: ProposalPayload): ProposalPayloadUiStyleSet {
  const record = requireObject(payload, "payload");
  rejectUnknownFields(record, new Set(["surface_id", "style"]), "payload");
  const surfaceId = requireString(record.surface_id, "payload.surface_id");
  if (!UI_SURFACE_ID_PATTERN.test(surfaceId)) {
    throw invalidUiPayload(
      `invalid payload.surface_id '${surfaceId}' (expected the ui_surface_id grammar ${UI_SURFACE_ID_PATTERN.source})`,
    );
  }
  const style = requirePlainObject(record.style, "payload.style");
  for (const [boxId, value] of Object.entries(style)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw invalidUiPayload(`payload.style['${boxId}'] must be a plain JSON object`);
    }
  }
  return payload as ProposalPayloadUiStyleSet;
}

/** Validate the batch_id grammar (ADR 0013): `btc:<slug>`, frozen pattern. */
function validateBatchId(batchId: unknown): string | undefined {
  if (batchId === undefined) return undefined;
  if (typeof batchId !== "string" || !BATCH_ID_PATTERN.test(batchId)) {
    throw new FathomProposalError(
      // v0.5 advisory: the grammar text derives from the frozen pattern source.
      `invalid batch_id '${String(batchId)}' (expected ${BATCH_ID_PATTERN.source})`,
      "invalid_batch_id",
    );
  }
  return batchId;
}

/**
 * Validate a candidate set (ADR 0014): 2..5 entries, each an object
 * `{ variant_id, label, payload }` with non-empty strings and an object
 * payload; variant_id unique within the action. Structural/count failures
 * throw code `invalid_input`; entry failures throw code `invalid_variant`.
 */
function validateVariants(variants: unknown): AgentActionVariant[] {
  if (!Array.isArray(variants)) {
    throw new FathomProposalError("variants must be an array of 2..5 candidate entries", "invalid_input");
  }
  if (variants.length < 2 || variants.length > 5) {
    throw new FathomProposalError(
      `variants must have between 2 and 5 entries (got ${variants.length})`,
      "invalid_input",
    );
  }
  const seen = new Set<string>();
  const checked: AgentActionVariant[] = [];
  for (const entry of variants) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new FathomProposalError("each variant must be an object { variant_id, label, payload }", "invalid_variant");
    }
    const record = entry as Record<string, unknown>;
    if (typeof record.variant_id !== "string" || record.variant_id.trim() === "") {
      throw new FathomProposalError("variant.variant_id must be a non-empty string", "invalid_variant");
    }
    if (seen.has(record.variant_id)) {
      throw new FathomProposalError(
        `duplicate variant_id '${record.variant_id}' (variant_id must be unique in the action)`,
        "invalid_variant",
      );
    }
    if (typeof record.label !== "string" || record.label.trim() === "") {
      throw new FathomProposalError("variant.label must be a non-empty string", "invalid_variant");
    }
    if (!record.payload || typeof record.payload !== "object" || Array.isArray(record.payload)) {
      throw new FathomProposalError("variant.payload must be an object", "invalid_variant");
    }
    seen.add(record.variant_id);
    checked.push(record as unknown as AgentActionVariant);
  }
  return checked;
}

/**
 * 0.7.0 (ADR 0016 / spec §2.1, §2.4, §4.3): scene-wide box_id ownership at
 * propose time — a payload box_id already owned by a DIFFERENT surface of the
 * stored scene is `duplicate_id` (the same code and class the write gate /
 * decision-time integrity enforces), so no pending proposal is accepted for a
 * surface that would be unappliable. `ownSurfaceId` is the surface being
 * replaced (reusing its OWN box ids is allowed). Called AFTER the payload
 * shape, existence/target checks and the tree checks (precedence preserved).
 * The owner map is first-wins in `semantic_layer.ui_surfaces` order so an
 * integrity-invalid stored scene repeating a box_id attributes the earliest
 * surface deterministically.
 */
function assertSceneWideBoxOwnership(
  clone: Scene,
  surface: UiSurface,
  ownSurfaceId?: string,
): void {
  const ownedByOthers = new Map<string, string>();
  for (const other of clone.semantic_layer.ui_surfaces) {
    if (other.surface_id === ownSurfaceId) continue;
    for (const box of other.boxes) {
      // First-wins in ui_surfaces order (S4 advisory): later duplicates never
      // overwrite the first owner's attribution.
      if (!ownedByOthers.has(box.box_id)) ownedByOthers.set(box.box_id, other.surface_id);
    }
  }
  for (const box of surface.boxes) {
    const owner = ownedByOthers.get(box.box_id);
    if (owner !== undefined) {
      throw new FathomIntegrityError(
        `duplicate box_id '${box.box_id}' in scene: already owned by UI surface '${owner}'`,
        "duplicate_id",
      );
    }
  }
}

/**
 * Validate the payload shape and its targets at propose time, per
 * change_kind. Shared by the top-level payload and every candidate payload of
 * a variant set (one implementation for all).
 */
function validatePayloadForKind(
  clone: Scene,
  changeKind: ChangeKind,
  payload: ProposalPayload,
  target: string,
): void {
  switch (changeKind) {
    case "create":
      createPayload(payload);
      break;
    case "modify": {
      const modify = modifyPayload(payload);
      if (!findElement(clone, modify.element_id)) {
        throw new FathomProposalError(
          `unknown target element '${modify.element_id}'`,
          "unknown_target",
        );
      }
      break;
    }
    case "connect": {
      const connect = connectPayload(payload);
      if (!findElement(clone, connect.source) || !findElement(clone, connect.target)) {
        throw new FathomProposalError("connect payload references an unknown element", "unknown_target");
      }
      break;
    }
    case "discard": {
      const discard = discardPayload(payload);
      if (!findElement(clone, discard.element_id)) {
        throw new FathomProposalError(
          `unknown target element '${discard.element_id}'`,
          "unknown_target",
        );
      }
      break;
    }
    case "integrate":
      // Board-level: application happens through consolidate(), which
      // validates the payload against the source scene at decision time.
      integratePayload(payload);
      break;
    case "derive_space":
      // Board-level: application happens through deriveSpace().
      deriveSpacePayload(payload);
      break;
    case "discard_branch":
      // Board-level: application happens through setBranchVerdict().
      discardBranchPayload(payload);
      break;
    case "relate": {
      // v0.8 T2: scene-level — applied through addRelation() on acceptance.
      const relate = relatePayload(payload);
      if (!findElement(clone, relate.source) || !findElement(clone, relate.target)) {
        throw new FathomProposalError("relate payload references an unknown element", "unknown_target");
      }
      break;
    }
    case "unrelate": {
      // v0.8 T2: scene-level — applied through removeRelation() on acceptance.
      const unrelate = unrelatePayload(payload);
      if (!clone.semantic_layer.relations.some((r) => r.relation_id === unrelate.relation_id)) {
        throw new FathomProposalError(
          `unknown relation '${unrelate.relation_id}'`,
          "unknown_target",
        );
      }
      break;
    }
    case "ui_surface_add": {
      // 0.7.0 (ADR 0016 / spec §6.1): shape first, then target coherence,
      // duplicate surface_id, and the full tree validation (one implementation
      // shared with assertSceneIntegrity).
      const add = uiSurfaceAddPayload(payload);
      if (target !== add.surface.surface_id) {
        throw new FathomProposalError(
          `surface_id '${add.surface.surface_id}' does not match the proposal target '${target}'`,
          "target_mismatch",
        );
      }
      if (clone.semantic_layer.ui_surfaces.some((s) => s.surface_id === add.surface.surface_id)) {
        throw new FathomIntegrityError(
          `UI surface '${add.surface.surface_id}' already exists`,
          "duplicate_id",
        );
      }
      assertUiSurfaceTree(add.surface);
      // Scene-wide box ownership runs after the tree checks (R3 advisory).
      assertSceneWideBoxOwnership(clone, add.surface);
      break;
    }
    case "ui_surface_replace": {
      const replace = uiSurfaceReplacePayload(payload);
      if (!clone.semantic_layer.ui_surfaces.some((s) => s.surface_id === replace.surface_id)) {
        throw new FathomProposalError(
          `unknown UI surface '${replace.surface_id}'`,
          "unknown_target",
        );
      }
      if (target !== replace.surface_id) {
        throw new FathomProposalError(
          `surface_id '${replace.surface_id}' does not match the proposal target '${target}'`,
          "target_mismatch",
        );
      }
      if (replace.surface.surface_id !== replace.surface_id) {
        throw new FathomProposalError(
          `payload.surface.surface_id '${replace.surface.surface_id}' does not match payload.surface_id '${replace.surface_id}'`,
          "target_mismatch",
        );
      }
      assertUiSurfaceTree(replace.surface);
      // Scene-wide box ownership runs after the tree checks; reusing the
      // replaced surface's own box ids is allowed (R3 advisory).
      assertSceneWideBoxOwnership(clone, replace.surface, replace.surface_id);
      break;
    }
    case "ui_surface_discard": {
      const discard = uiSurfaceDiscardPayload(payload);
      if (!clone.semantic_layer.ui_surfaces.some((s) => s.surface_id === discard.surface_id)) {
        throw new FathomProposalError(
          `unknown UI surface '${discard.surface_id}'`,
          "unknown_target",
        );
      }
      if (target !== discard.surface_id) {
        throw new FathomProposalError(
          `surface_id '${discard.surface_id}' does not match the proposal target '${target}'`,
          "target_mismatch",
        );
      }
      break;
    }
    case "ui_style_set": {
      const styleSet = uiStyleSetPayload(payload);
      const surface = clone.semantic_layer.ui_surfaces.find(
        (s) => s.surface_id === styleSet.surface_id,
      );
      if (!surface) {
        throw new FathomProposalError(
          `unknown UI surface '${styleSet.surface_id}'`,
          "unknown_target",
        );
      }
      if (target !== styleSet.surface_id) {
        throw new FathomProposalError(
          `surface_id '${styleSet.surface_id}' does not match the proposal target '${target}'`,
          "target_mismatch",
        );
      }
      const surfaceBoxIds = new Set(surface.boxes.map((box) => box.box_id));
      for (const boxId of Object.keys(styleSet.style)) {
        if (!surfaceBoxIds.has(boxId)) {
          throw new FathomProposalError(
            `unknown UI box '${boxId}' in surface '${styleSet.surface_id}'`,
            "unknown_target",
          );
        }
      }
      break;
    }
    case "split":
    case "merge":
      // Recorded in v0.1; applying them on decision is out of scope.
      requireObject(payload, "payload");
      break;
  }
}

/** Append a pending proposal. Pure: the input scene is never mutated. */
export function proposeAction(scene: Scene, input: ProposeActionInput): Scene {
  if (!input || typeof input !== "object") {
    throw new FathomProposalError("proposeAction input must be an object", "invalid_input");
  }
  if (!CHANGE_KINDS.includes(input.change_kind)) {
    throw new FathomProposalError(
      `invalid change_kind '${input.change_kind}' (expected one of ${CHANGE_KINDS.join(", ")})`,
      "invalid_change_kind",
    );
  }
  requireString(input.target, "target");
  requireString(input.preview, "preview");
  requireString(input.origin, "origin");

  const clone = structuredClone(scene);

  // v0.3 (ADR 0013/0014): batch grouping, candidate sets and comment origin.
  const batchId = validateBatchId(input.batch_id);
  const variants = input.variants !== undefined ? validateVariants(input.variants) : undefined;
  if (input.source_comment_id !== undefined) {
    if (typeof input.source_comment_id !== "string" || !ELEMENT_ID_PATTERN.test(input.source_comment_id)) {
      throw new FathomProposalError("source_comment_id must be an element id (el:<slug>)", "invalid_input");
    }
  }

  // Validate the payload shape and its targets at propose time: the
  // top-level payload and every candidate payload share one implementation.
  if (input.payload !== undefined) {
    validatePayloadForKind(clone, input.change_kind, input.payload, input.target);
  }
  if (variants !== undefined) {
    for (const variant of variants) {
      validatePayloadForKind(clone, input.change_kind, variant.payload, input.target);
    }
  }

  const proposal: AgentActionElement = {
    id: `el:${randomUUID()}`,
    category: "agent_actions",
    semantic_type: "proposal",
    title: input.preview,
    provenance: { kind: "agent", origin: input.origin },
    created_at: new Date().toISOString(),
    proposal_id: `prp:${randomUUID()}`,
    state: "pending",
    change_kind: input.change_kind,
    target: input.target,
    preview: input.preview,
    origin: input.origin,
    ...(input.payload !== undefined ? { payload: input.payload } : {}),
    ...(batchId !== undefined ? { batch_id: batchId } : {}),
    ...(variants !== undefined ? { variants } : {}),
    ...(input.source_comment_id !== undefined ? { source_comment_id: input.source_comment_id } : {}),
  };
  clone.semantic_layer.agent_actions.push(proposal);

  const result = validateScene(clone);
  if (!result.valid) {
    throw new FathomValidationError(
      `scene is invalid after proposing: ${formatValidationErrors(result.errors)}`,
      "invalid_scene",
    );
  }
  return clone;
}

/** Apply the proposed change for accepted/modified outcomes. */
function applyProposal(working: Scene, proposal: AgentActionElement, decisionPatch?: ElementPatch): Scene {
  const payload = proposal.payload;
  if (payload === undefined) {
    throw new FathomProposalError(
      `proposal '${proposal.proposal_id}' has no payload to apply`,
      "missing_payload",
    );
  }
  switch (proposal.change_kind) {
    case "create": {
      const { category, input } = createPayload(payload);
      return addElement(working, category, input);
    }
    case "modify": {
      const modify = modifyPayload(payload);
      const patch: ElementPatch =
        decisionPatch !== undefined ? { ...modify.patch, ...decisionPatch } : modify.patch;
      return updateElement(working, modify.element_id, patch);
    }
    case "connect": {
      const connect = connectPayload(payload);
      return addElement(working, "edges", {
        semantic_type: connect.relation ?? "relation",
        title: `${connect.source} -> ${connect.target}`,
        provenance: { kind: "agent", origin: proposal.origin },
        source: connect.source,
        target: connect.target,
        ...(connect.relation !== undefined ? { relation: connect.relation } : {}),
      });
    }
    case "discard": {
      const discard = discardPayload(payload);
      return removeElement(working, discard.element_id);
    }
    case "relate": {
      // v0.8 T2: the accepted decision adds the typed relation; the proposal's
      // origin travels as the relation's agent provenance.
      const relate = relatePayload(payload);
      return addRelation(working, {
        rel_type: relate.rel_type,
        source: relate.source,
        target: relate.target,
        ...(relate.label !== undefined ? { label: relate.label } : {}),
        provenance: { kind: "agent", origin: proposal.origin },
      });
    }
    case "unrelate": {
      // v0.8 T2: the accepted decision removes the typed relation.
      const unrelate = unrelatePayload(payload);
      return removeRelation(working, unrelate.relation_id);
    }
    case "ui_surface_add": {
      // 0.7.0 (ADR 0016 / spec §6.1): scene-pure append on accepted/modified;
      // the applier stamps the proposal provenance trace.
      const add = uiSurfaceAddPayload(payload);
      const next = structuredClone(working);
      const surface = structuredClone(add.surface);
      surface.provenance_trace = proposalProvenanceTrace(proposal.proposal_id);
      next.semantic_layer.ui_surfaces.push(surface);
      return finalize(next);
    }
    case "ui_surface_replace": {
      const replace = uiSurfaceReplacePayload(payload);
      const next = structuredClone(working);
      const index = next.semantic_layer.ui_surfaces.findIndex(
        (s) => s.surface_id === replace.surface_id,
      );
      if (index === -1) {
        throw new FathomProposalError(
          `unknown UI surface '${replace.surface_id}'`,
          "unknown_target",
        );
      }
      const surface = structuredClone(replace.surface);
      surface.provenance_trace = proposalProvenanceTrace(proposal.proposal_id);
      next.semantic_layer.ui_surfaces[index] = surface;
      // Cascade prune: drop style entries of boxes that no longer exist.
      pruneOrphanUiBoxes(next);
      return finalize(next);
    }
    case "ui_surface_discard": {
      const discard = uiSurfaceDiscardPayload(payload);
      const next = structuredClone(working);
      const index = next.semantic_layer.ui_surfaces.findIndex(
        (s) => s.surface_id === discard.surface_id,
      );
      if (index === -1) {
        throw new FathomProposalError(
          `unknown UI surface '${discard.surface_id}'`,
          "unknown_target",
        );
      }
      next.semantic_layer.ui_surfaces.splice(index, 1);
      // Cascade prune: drop style entries of the discarded surface's boxes.
      pruneOrphanUiBoxes(next);
      return finalize(next);
    }
    case "ui_style_set": {
      const styleSet = uiStyleSetPayload(payload);
      const next = structuredClone(working);
      const surface = next.semantic_layer.ui_surfaces.find(
        (s) => s.surface_id === styleSet.surface_id,
      );
      if (!surface) {
        throw new FathomProposalError(
          `unknown UI surface '${styleSet.surface_id}'`,
          "unknown_target",
        );
      }
      const surfaceBoxIds = new Set(surface.boxes.map((box) => box.box_id));
      for (const boxId of Object.keys(styleSet.style)) {
        if (!surfaceBoxIds.has(boxId)) {
          throw new FathomProposalError(
            `unknown UI box '${boxId}' in surface '${styleSet.surface_id}'`,
            "unknown_target",
          );
        }
      }
      const uiBoxes = next.visual_layer.ui_boxes ?? {};
      // Replace the set of entries belonging to this surface; boxes that
      // survive keep nothing from the previous set (absent entries removed).
      for (const boxId of surfaceBoxIds) delete uiBoxes[boxId];
      for (const [boxId, value] of Object.entries(styleSet.style)) {
        uiBoxes[boxId] = structuredClone(value);
      }
      if (Object.keys(uiBoxes).length === 0) {
        delete next.visual_layer.ui_boxes;
      } else {
        next.visual_layer.ui_boxes = uiBoxes;
      }
      return finalize(next);
    }
    case "integrate":
      // The scene-pure decision cannot copy elements across scenes: the
      // board-level applier consolidate() performs the accepted human
      // decision, the copy and the recorded decision together (INV-04/07/12).
      throw new FathomProposalError(
        `change_kind 'integrate' is applied through consolidate(scenesDir, input); decide the pending integrate proposal there, not through decideProposal`,
        "board_level_apply_required",
      );
    case "derive_space":
      throw new FathomProposalError(
        `change_kind 'derive_space' is applied through deriveSpace(board, input) after the human decision; the board mutation is board-level, not scene-level`,
        "board_level_apply_required",
      );
    case "discard_branch":
      throw new FathomProposalError(
        `change_kind 'discard_branch' is applied through setBranchVerdict(board, input) with a human actor; the board mutation is board-level, not scene-level`,
        "board_level_apply_required",
      );
    default:
      throw new FathomProposalError(
        `change_kind '${proposal.change_kind}' cannot be applied (record-only)`,
        "unsupported_change_kind",
      );
  }
}

/**
 * Human decision on a pending proposal. Pure: returns a new scene.
 *
 * Throws FathomProposalError on unknown proposal_id, on deciding an
 * already-terminal proposal, on a missing actor or an invalid outcome.
 * Rejected proposals leave content untouched but the decision is recorded.
 */
export function decideProposal(scene: Scene, decision: DecideProposalInput): Scene {
  if (!decision || typeof decision !== "object") {
    throw new FathomProposalError("decideProposal input must be an object", "invalid_input");
  }
  const clone = structuredClone(scene);
  const proposal = clone.semantic_layer.agent_actions.find(
    (action) => action.proposal_id === decision.proposal_id,
  );
  if (!proposal) {
    throw new FathomProposalError(`unknown proposal_id: '${decision.proposal_id}'`, "unknown_proposal");
  }
  if (proposal.state !== "pending") {
    throw new FathomProposalError(
      `proposal '${decision.proposal_id}' is already '${proposal.state}'`,
      "already_decided",
    );
  }
  const outcomes: readonly ProposalOutcome[] = ["accepted", "modified", "rejected"];
  if (!outcomes.includes(decision.outcome)) {
    throw new FathomProposalError(
      `invalid outcome '${decision.outcome}' (expected accepted, modified or rejected)`,
      "invalid_outcome",
    );
  }
  const actor = requireString(decision.actor, "actor");

  // ADR 0014 candidate-sets: an accepted/modified decision on a proposal with
  // variants must select exactly one candidate; its payload is applied and the
  // remaining candidates are discarded with the decision. Without variants the
  // behavior is unchanged and `selected_variant` is ignored.
  let selectedVariant: AgentActionVariant | undefined;
  if (proposal.variants !== undefined && decision.outcome !== "rejected") {
    if (typeof decision.selected_variant !== "string" || decision.selected_variant.trim() === "") {
      throw new FathomProposalError(
        `outcome '${decision.outcome}' on a proposal with variants requires 'selected_variant'`,
        "invalid_input",
      );
    }
    selectedVariant = proposal.variants.find((variant) => variant.variant_id === decision.selected_variant);
    if (!selectedVariant) {
      throw new FathomProposalError(
        `unknown selected_variant '${decision.selected_variant}' (expected one of ${proposal.variants
          .map((variant) => variant.variant_id)
          .join(", ")})`,
        "invalid_variant",
      );
    }
  }

  let working = clone;
  if (decision.outcome !== "rejected") {
    const applySource =
      selectedVariant !== undefined ? { ...proposal, payload: selectedVariant.payload } : proposal;
    working = applyProposal(clone, applySource, decision.patch);
  }

  const decided = working.semantic_layer.agent_actions.find(
    (action) => action.proposal_id === decision.proposal_id,
  );
  if (!decided) {
    throw new FathomProposalError(
      `proposal '${decision.proposal_id}' disappeared while applying the decision`,
      "unknown_proposal",
    );
  }
  // Lluvia delivery (Gap 2, additive within scene schema 0.6.0): record the
  // considered-but-rejected candidates as ids+labels only BEFORE the candidate
  // set is discarded with the decision below — the applied payload already
  // travels on the action, and full candidate payloads would bloat every
  // decided scene.
  const rejectedVariants =
    selectedVariant !== undefined && proposal.variants !== undefined
      ? proposal.variants
          .filter((variant) => variant.variant_id !== selectedVariant.variant_id)
          .map(({ variant_id, label }) => ({ variant_id, label }))
      : undefined;
  const record: DecisionRecord = {
    decision_id: `dec:${randomUUID()}`,
    proposal_id: decision.proposal_id,
    outcome: decision.outcome,
    actor,
    timestamp: new Date().toISOString(),
    ...(decision.rationale !== undefined ? { rationale: decision.rationale } : {}),
    ...(selectedVariant !== undefined ? { selected_variant: selectedVariant.variant_id } : {}),
    ...(rejectedVariants !== undefined ? { rejected_variants: rejectedVariants } : {}),
  };
  decided.state = decision.outcome;
  decided.decision = record;
  if (selectedVariant !== undefined) {
    // The applied payload replaces the candidate set; the remaining variants
    // are discarded with the decision (ADR 0014).
    decided.payload = selectedVariant.payload;
    delete decided.variants;
  }

  const result = validateScene(working);
  if (!result.valid) {
    throw new FathomValidationError(
      `scene is invalid after decision: ${formatValidationErrors(result.errors)}`,
      "invalid_scene",
    );
  }
  return working;
}

/**
 * List the agent actions of one proposal batch (ADR 0013), across states:
 * pending, accepted, modified and rejected actions all stay listed. Pure
 * query: returns clones; the scene is never mutated.
 *
 * Throws FathomValidationError code `invalid_batch_id` when the batch id is
 * outside the frozen grammar `^btc:[a-z0-9][a-z0-9-]{0,63}$`; an unknown batch
 * simply yields an empty list.
 */
export function listBatch(scene: Scene, batch_id: string): AgentActionElement[] {
  if (typeof batch_id !== "string" || !BATCH_ID_PATTERN.test(batch_id)) {
    throw new FathomValidationError(
      // v0.5 advisory: the grammar text derives from the frozen pattern source.
      `invalid batch_id '${String(batch_id)}' (expected ${BATCH_ID_PATTERN.source})`,
      "invalid_batch_id",
    );
  }
  return scene.semantic_layer.agent_actions
    .filter((action) => action.batch_id === batch_id)
    .map((action) => structuredClone(action));
}

export interface ProposalFromCommentInput {
  /** The comment the proposal originates from (must exist in the scene). */
  comment_id: string;
  change_kind: ChangeKind;
  /** Shape depends on change_kind; validated at propose time. */
  payload?: ProposalPayload;
  /** Proposal batch (ADR 0013). */
  batch_id?: string;
  /** Preview shown before the decision; derived from the comment when absent. */
  preview?: string;
  /** Origin of the proposal; defaults to `comment:<comment_id>`. */
  origin?: string;
}

/**
 * v0.4 hardening (advisory of 15d1c74): a payload that references concrete
 * elements of the comment's scene must target the comment anchor. Checked
 * per the payload shapes: modify/discard carry `element_id`, connect and
 * relate (v0.8 T2) carry `source` and `target` — a connection or a relation
 * must touch the anchored element, so at least one endpoint must match the
 * anchor. Payloads that reference spaces, branches, relations or other-scene
 * keys (create, split, merge, integrate, derive_space, discard_branch,
 * unrelate) carry no concrete element reference of this scene and are not
 * checked here. Non-string references are left to proposeAction's payload
 * shape validation.
 */
function assertPayloadTargetsAnchor(
  changeKind: ChangeKind,
  payload: ProposalPayload | undefined,
  anchorId: string,
): void {
  if (payload === undefined) return;
  const record = payload as unknown as Record<string, unknown>;
  if (changeKind === "modify" || changeKind === "discard") {
    const elementId = record.element_id;
    if (typeof elementId === "string" && elementId !== anchorId) {
      throw new FathomProposalError(
        `payload.element_id '${elementId}' does not match the comment anchor '${anchorId}'`,
        "target_mismatch",
      );
    }
    return;
  }
  if (changeKind === "connect") {
    const source = record.source;
    const target = record.target;
    const sourceOk = typeof source === "string" && source === anchorId;
    const targetOk = typeof target === "string" && target === anchorId;
    if (!sourceOk && !targetOk && (typeof source === "string" || typeof target === "string")) {
      throw new FathomProposalError(
        `connect payload '${String(source)}' -> '${String(target)}' does not touch the comment anchor '${anchorId}'`,
        "target_mismatch",
      );
    }
    return;
  }
  // v0.8 T2: a relate payload references concrete elements like connect — a
  // relation proposed from a comment must touch the anchored element.
  if (changeKind === "relate") {
    const source = record.source;
    const target = record.target;
    const sourceOk = typeof source === "string" && source === anchorId;
    const targetOk = typeof target === "string" && target === anchorId;
    if (!sourceOk && !targetOk && (typeof source === "string" || typeof target === "string")) {
      throw new FathomProposalError(
        `relate payload '${String(source)}' -> '${String(target)}' does not touch the comment anchor '${anchorId}'`,
        "target_mismatch",
      );
    }
    return;
  }
}

/**
 * Comment -> proposal (ADR 0014): appends a `pending` agent_action whose
 * target derives from the comment anchor — the anchored element's key when it
 * has one, otherwise its element id — and carries `source_comment_id`.
 *
 * v0.4 hardening (advisory of 15d1c74): `source_comment_id` travels through
 * proposeAction's input, so its element-id grammar validation applies — the
 * appended action is never mutated after proposeAction returns. A payload
 * that references a concrete element other than the comment anchor throws
 * FathomProposalError `target_mismatch`.
 *
 * Pure: never mutates content; `pending` proposals mutate nothing and the
 * decision is human as always. Throws FathomProposalError code
 * `unknown_comment` for an unknown comment and FathomIntegrityError
 * `dangling_reference` when the comment anchor does not resolve.
 */
export function proposalFromComment(scene: Scene, input: ProposalFromCommentInput): Scene {
  if (!input || typeof input !== "object") {
    throw new FathomProposalError("proposalFromComment input must be an object", "invalid_input");
  }
  const commentId = requireString(input.comment_id, "comment_id");
  const comment = scene.semantic_layer.comments.find((entry) => entry.id === commentId);
  if (!comment) {
    throw new FathomProposalError(`unknown comment '${commentId}'`, "unknown_comment");
  }
  const anchor = allElements(scene).find((element) => element.id === comment.anchor);
  if (!anchor) {
    throw new FathomIntegrityError(
      `comment '${commentId}' anchor '${comment.anchor}' does not exist in the scene`,
      "dangling_reference",
    );
  }
  // v0.4: the payload must target the comment anchor (advisory of 15d1c74).
  assertPayloadTargetsAnchor(input.change_kind, input.payload, anchor.id);
  const target = anchor.key ?? anchor.id;
  const preview =
    input.preview !== undefined
      ? requireString(input.preview, "preview")
      : `Propose '${input.change_kind}' from comment '${commentId}' on ${target}`;
  const origin = input.origin !== undefined ? requireString(input.origin, "origin") : `comment:${commentId}`;

  return proposeAction(scene, {
    change_kind: input.change_kind,
    target,
    preview,
    origin,
    ...(input.payload !== undefined ? { payload: input.payload } : {}),
    ...(input.batch_id !== undefined ? { batch_id: input.batch_id } : {}),
    // v0.4: through proposeAction's input, so its element-id grammar
    // validation applies — no post-mutation of the appended action.
    source_comment_id: commentId,
  });
}
/**
 * Scene and board contract upgrade (ADR 0016 / odd/tasks/fathom-ui-skeleton.md
 * T3 / S5: the v0.7 lift; v0.9 T3, odd/tasks/fathom-core-v0.9.md: the v0.6
 * lift; the v0.5 lift was odd/tasks/fathom-core-v0.9.md T1 / S2; the v0.4
 * lift was odd/tasks/fathom-core-v0.8.md T2 / S3; the v0.3 freeze was
 * odd/tasks/fathom-core-v0.3.md «Contrato 0.3.0 congelado»): lifts a stored
 * 0.1.0, 0.2.0, 0.3.0, 0.4.0, 0.5.0 or 0.6.0 scene to 0.7.0 without losing
 * anything, passes 0.7.0 through and rejects any other version with a typed
 * error. The 0.6.0 -> 0.7.0 lift is the version bump plus
 * `semantic_layer.ui_surfaces: []` and leaves `visual_layer` untouched (no
 * `ui_boxes` fabricated); older versions chain through the same lift.
 * `upgradeBoard` does the same for stored board documents (0.2.0 -> 0.3.0;
 * boards were introduced in v0.2, so 0.1.0 is not a board version), keeping
 * previously valid stored state readable after the v0.3 schema bump (native
 * review of commit 70c0091, findings R3-board-020-rejection and
 * R2-BOARD-NO-MIGRATION).
 *
 * v0.6 adds the crystallization layer (odd/tasks/fathom-core-v0.9.md T3): the
 * additive optional `crystallization` record on typed relations. The lift is
 * the version bump ALONE — the documented choice is NOT to backfill: a stored
 * relation predates the crystallization era, and absence of the record IS the
 * uncrystallized draft state (the honest anchor; the T1 no-backfill
 * discipline). The v0.5 lift still adds the provenance layer without
 * backfilling traces, and the v0.4 lift still adds the relation structure as
 * EMPTY (`semantic_layer.relations: []`) to 0.1.0–0.3.0 scenes. No other
 * required scene field changes, so a stored 0.1.0, 0.2.0, 0.3.0, 0.4.0 or
 * 0.5.0 scene remains readable forever; writes always store 0.6.0. The same
 * holds for boards: v0.3.0 adds no required board field, so a stored 0.2.0
 * board lifts by the version bump alone and stays readable forever; board
 * writes store 0.3.0.
 *
 * v0.10 (odd/tasks/fathom-probabilistic-workflows.md T1 / S3) adds the
 * embedded prompt layer: the additive optional `prompt` (string) on semantic
 * elements. The lift is UNAFFECTED and needs no new step — the field is
 * optional within 0.6.0 (no version bump): stored scenes never carried it and
 * the lift does NOT backfill it (absence IS the no-prompt state), while a
 * 0.6.0 scene that carries prompts passes through the lift unchanged
 * (structuredClone preserves the field; the schema accepts it). Old scenes
 * load exactly as before and new scenes carry their prompts through the
 * store round-trip and the proposal flow.
 *
 * 0.7.0 (ADR 0016 / odd/tasks/fathom-ui-skeleton.md S5) adds the UI skeleton
 * model: the governed semantic_layer.ui_surfaces[] collection (required on
 * 0.7.0) and the additive optional opaque visual_layer.ui_boxes map. The lift
 * adds ui_surfaces: [] to every pre-0.7.0 scene and never invents surfaces or
 * touches visual_layer (absence of ui_boxes = skeleton-only). Writes always
 * store 0.7.0.
 */
import { FathomValidationError } from "./errors.js";
import { formatValidationErrors, validateBoard, validateScene } from "./schema.js";
import type {
  Board,
  LegacyScene010,
  LegacyScene020,
  LegacyScene030,
  LegacyScene040,
  LegacyScene050,
  LegacyScene060,
  Relation,
  Scene,
} from "./types.js";

/**
 * Upgrade a scene to contract v0.7.0.
 *
 * - `schema_version` `"0.1.0"` … `"0.6.0"` -> returned as 0.7.0 (validated;
 *   nothing lost — the lift adds the empty relations collection to pre-0.4.0
 *   scenes and `ui_surfaces: []` to every pre-0.7.0 scene, leaves
 *   `visual_layer` untouched, and does NOT backfill provenance traces,
 *   crystallization records or ui_boxes: absence is the documented honest
 *   anchor / skeleton-only state).
 * - `schema_version: "0.7.0"` -> passed through (validated; returned clone).
 * - anything else -> FathomValidationError code `unsupported_schema_version`.
 */
export function upgradeScene(
  scene:
    | LegacyScene010
    | LegacyScene020
    | LegacyScene030
    | LegacyScene040
    | LegacyScene050
    | LegacyScene060
    | Scene,
): Scene {
  if (!scene || typeof scene !== "object" || Array.isArray(scene)) {
    throw new FathomValidationError("scene must be an object", "invalid_scene");
  }
  const version = (scene as { schema_version?: unknown }).schema_version;
  if (
    version !== "0.1.0" &&
    version !== "0.2.0" &&
    version !== "0.3.0" &&
    version !== "0.4.0" &&
    version !== "0.5.0" &&
    version !== "0.6.0" &&
    version !== "0.7.0"
  ) {
    throw new FathomValidationError(
      `unsupported schema_version '${String(version)}' (expected 0.1.0, 0.2.0, 0.3.0, 0.4.0, 0.5.0, 0.6.0 or 0.7.0)`,
      "unsupported_schema_version",
    );
  }
  let upgraded: Scene;
  if (version === "0.7.0") {
    upgraded = structuredClone(scene) as Scene;
  } else {
    upgraded = {
      ...(
        structuredClone(scene) as
          | LegacyScene010
          | LegacyScene020
          | LegacyScene030
          | LegacyScene040
          | LegacyScene050
          | LegacyScene060
      ),
      schema_version: "0.7.0",
    } as unknown as Scene;
    // v0.4 (odd/tasks/fathom-core-v0.8.md T2 / S3): the lift adds the new
    // relation structure as empty — stored scenes never carried the field.
    // v0.5 (odd/tasks/fathom-core-v0.9.md T1 / S2): the 0.4.0 -> 0.5.0 lift
    // is the version bump alone; the additive optional provenance_trace is
    // NOT backfilled (documented choice: absence is the honest anchor for a
    // record that predates the provenance era).
    // v0.9 T3 (odd/tasks/fathom-core-v0.9.md T3 / S2): the 0.5.0 -> 0.6.0
    // lift is the version bump alone; the additive optional crystallization
    // record is NOT backfilled (documented choice: absence IS the
    // uncrystallized draft state for a relation that predates the
    // crystallization era).
    // v0.10 (odd/tasks/fathom-probabilistic-workflows.md T1 / S3): the
    // embedded prompt is an additive optional element field WITHIN 0.6.0 —
    // no lift step touches it: stored scenes never carried it (no backfill,
    // absence IS the no-prompt state) and a 0.6.0 scene carrying prompts
    // passes through the structuredClone above unchanged.
    // v0.10 T2 (B3): shape guard — a stored scene without a well-formed
    // semantic_layer must not crash the lift with a raw TypeError: the
    // dereference is guarded, and the v0.7 schema gate below rejects the
    // malformed scene with the typed invalid_scene error (the existing
    // convention for legacy-shaped scenes that fail the schema). The lift
    // never fabricates missing structure beyond the documented empty
    // collections: absence stays absence (the no-backfill discipline).
    const layer = upgraded.semantic_layer as
      | { relations?: Relation[]; ui_surfaces?: unknown }
      | undefined;
    if (layer !== undefined && layer !== null && typeof layer === "object" && !Array.isArray(layer)) {
      if (
        (version === "0.1.0" || version === "0.2.0" || version === "0.3.0") &&
        layer.relations === undefined
      ) {
        layer.relations = [];
      }
      // 0.7.0 (ADR 0016): every pre-0.7.0 scene gains the empty ui_surfaces
      // collection; visual_layer is never touched (no ui_boxes fabricated).
      if (layer.ui_surfaces === undefined) {
        layer.ui_surfaces = [];
      }
    }
  }
  const result = validateScene(upgraded);
  if (!result.valid) {
    throw new FathomValidationError(
      `scene is invalid under contract v0.7: ${formatValidationErrors(result.errors)}`,
      "invalid_scene",
    );
  }
  return upgraded;
}

/**
 * Upgrade a board document to contract v0.3.
 *
 * - `schema_version: "0.2.0"` -> returned as 0.3.0 (validated; nothing lost —
 *   v0.3 adds no required board field, so the lift is the version bump).
 * - `schema_version: "0.3.0"` -> passed through (validated; returned clone).
 * - anything else (including "0.1.0", which is not a board version) ->
 *   FathomValidationError code `unsupported_schema_version`.
 */
export function upgradeBoard(board: Board | { schema_version: "0.2.0" }): Board {
  if (!board || typeof board !== "object" || Array.isArray(board)) {
    throw new FathomValidationError("board must be an object", "invalid_board");
  }
  const version = (board as { schema_version?: unknown }).schema_version;
  if (version !== "0.2.0" && version !== "0.3.0") {
    throw new FathomValidationError(
      `unsupported schema_version '${String(version)}' (expected 0.2.0 or 0.3.0)`,
      "unsupported_schema_version",
    );
  }
  const upgraded: Board =
    version === "0.3.0"
      ? (structuredClone(board) as Board)
      : ({ ...(structuredClone(board) as Omit<Board, "schema_version">), schema_version: "0.3.0" } as Board);
  const result = validateBoard(upgraded);
  if (!result.valid) {
    throw new FathomValidationError(
      `board is invalid under contract v0.3: ${formatValidationErrors(result.errors)}`,
      "invalid_board",
    );
  }
  return upgraded;
}
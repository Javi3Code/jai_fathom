/**
 * Scene and board schema validation (contract v0.7).
 *
 * Compiles core/schema/scene.schema.json and core/schema/board.schema.json
 * (draft 2020-12) with Ajv and exposes `validateScene` / `validateBoard`.
 * Errors carry a JSON instance path. Any other or unknown `schema_version`
 * is rejected by the schemas' `const "0.7.0"`; stored 0.1.0, 0.2.0, 0.3.0,
 * 0.4.0, 0.5.0 and 0.6.0 scenes are lifted by `upgradeScene` before validation
 * (see upgrade.ts).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020Package from "ajv/dist/2020.js";
import type { AnySchema, ErrorObject, ValidateFunction } from "ajv";
import addFormatsPackage from "ajv-formats";

import { FathomValidationError } from "./errors.js";

// Node ESM <-> CJS interop: these CJS packages expose their real export on
// `.default` of the imported namespace (verified at runtime; the .d.ts files
// declare `export default`). TypeScript models the default import of a CJS
// module under NodeNext as the module namespace, hence the `.default` access.
const Ajv2020 = Ajv2020Package.default;
const addFormats = addFormatsPackage.default;

/** Frozen for v0.7.0 (ADR 0016 / odd/tasks/fathom-ui-skeleton.md T3; the v0.6 freeze was odd/tasks/fathom-core-v0.9.md T3). */
export const SCHEMA_VERSION = "0.7.0";

export interface SceneValidationError {
  /** JSON instance path of the offending value, e.g. `/semantic_layer/nodes/0/key`. */
  path: string;
  message: string;
}

export interface SceneValidationResult {
  valid: boolean;
  errors: SceneValidationError[];
}

/** Validation result shape for the board document (same error format). */
export interface BoardValidationResult {
  valid: boolean;
  errors: SceneValidationError[];
}

let cachedSceneValidator: ValidateFunction | null = null;
let cachedBoardValidator: ValidateFunction | null = null;

/**
 * Locate core/schema/<file> relative to this module. Works from
 * src/ (tests, tsx) and from dist/src/ (built package) because both sit under
 * the package root, which also contains schema/.
 */
function locateSchemaFile(fileName: string): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(dir, "schema", fileName);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new FathomValidationError(
    `${fileName} not found (expected <package-root>/schema/${fileName})`,
    "schema_missing",
  );
}

function compileSchemaFile(fileName: string): ValidateFunction {
  const schema = JSON.parse(readFileSync(locateSchemaFile(fileName), "utf8")) as AnySchema;
  const ajv = new Ajv2020({ allErrors: true });
  addFormats(ajv);
  return ajv.compile(schema);
}

function getSceneValidator(): ValidateFunction {
  if (!cachedSceneValidator) cachedSceneValidator = compileSchemaFile("scene.schema.json");
  return cachedSceneValidator;
}

function getBoardValidator(): ValidateFunction {
  if (!cachedBoardValidator) cachedBoardValidator = compileSchemaFile("board.schema.json");
  return cachedBoardValidator;
}

/**
 * Validate a scene against the frozen v0.7 contract. Accepts `unknown` so the
 * MCP surface can validate arbitrary agent input; callers holding a `Scene`
 * keep their own type safety.
 */
export function validateScene(scene: unknown): SceneValidationResult {
  const validate = getSceneValidator();
  const valid = validate(scene);
  if (valid) {
    return { valid: true, errors: [] };
  }
  const errors: SceneValidationError[] = (validate.errors ?? []).map((error: ErrorObject) => ({
    path: error.instancePath === "" ? "/" : error.instancePath,
    message: error.message ?? "unknown validation error",
  }));
  return { valid: false, errors };
}

/**
 * Validate a board document against the frozen v0.3 board contract
 * (board.json). Same error format as scene validation.
 */
export function validateBoard(board: unknown): BoardValidationResult {
  const validate = getBoardValidator();
  const valid = validate(board);
  if (valid) {
    return { valid: true, errors: [] };
  }
  const errors: SceneValidationError[] = (validate.errors ?? []).map((error: ErrorObject) => ({
    path: error.instancePath === "" ? "/" : error.instancePath,
    message: error.message ?? "unknown validation error",
  }));
  return { valid: false, errors };
}

/** Human-readable rendering of validation errors for thrown messages. */
export function formatValidationErrors(errors: SceneValidationError[]): string {
  return errors.map((error) => `${error.path}: ${error.message}`).join("; ");
}

/**
 * Domain mirror of the schema `date_time` binding (v0.10 T3 C6/C7): the
 * RFC3339 date-time grammar the schema's `format: date-time` enforces
 * (ajv-formats full format — a calendar date, a `T`/`t` separator, a time
 * with a MANDATORY timezone offset). The domain guards
 * (`validateProvenanceTrace`, `validateCrystallizationEvidenceEntry`)
 * reject with their TYPED codes what the schema would reject with the
 * later `invalid_scene` — one verdict, at the domain layer, before the
 * write (the C6/C7 fix: the guard no longer accepts any non-empty string
 * where the schema binds a date-time). Practical mirror: the shape regex
 * plus a `Date.parse` sanity check for calendar validity; the compiled
 * schema stays the final authority at `finalize` (a value the mirror
 * accepts but the schema rejects can never be stored — the write gate is
 * unchanged).
 */
const ISO_DATE_TIME_PATTERN =
  /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])[Tt](2[0-3]|[01]\d):[0-5]\d:(60|[0-5]\d)(\.\d+)?([Zz]|[+-](2[0-3]|[01]\d):?[0-5]\d)$/;

/** True when `value` satisfies the schema `date_time` binding (domain mirror). */
export function isIsoDateTime(value: unknown): boolean {
  if (typeof value !== "string") return false;
  if (!ISO_DATE_TIME_PATTERN.test(value)) return false;
  return !Number.isNaN(Date.parse(value));
}
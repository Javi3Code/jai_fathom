/**
 * Stable element keys (ADR 0010) for scene contract v0.1.
 *
 * Grammar `^[A-Z]{1,2}[0-9]{1,4}$`; seed prefixes A (activity/component/agent
 * node), H (human intervention), P (process phase). The prefix registry is
 * extensible (OQ-02) — adding a prefix is a vocabulary decision, not code.
 *
 * v0.1 rules implemented here:
 * - keys are allocated at creation and immutable while the element lives (INV-01);
 * - monotonic per-prefix counters, never reused (INV-03);
 * - deleting leaves a tombstone and an append-only alias entry;
 * - a duplicate request allocates a new key (the caller records derives_from);
 * - resolution is case-insensitive and deterministic; ambiguity never guesses.
 *
 * Uniqueness scope v0.1 = within the scene (lineage scope across spaces is a
 * follow-up, OQ-03).
 */
import { FathomKeyError, FathomValidationError } from "./errors.js";
import { allElements } from "./elements.js";
import type { Scene } from "./types.js";

export const KEY_PATTERN = /^[A-Z]{1,2}[0-9]{1,4}$/;

/** Seed prefixes proposed in the brief; the registry stays extensible. */
export const SEED_PREFIXES = ["A", "H", "P"] as const;

export interface KeyResolution {
  /** The normalized (uppercased) key that was requested. */
  key: string;
  found: boolean;
  /** Living element owning the key, or the last element recorded for a retired key. */
  element_id?: string;
  /** True when the key is retired (tombstone / alias history). */
  retired?: boolean;
  reason?: string;
}

/** Normalize a requested key: trim + uppercase (display is uppercase, resolution accepts lowercase). */
export function normalizeKey(raw: string): string {
  return raw.trim().toUpperCase();
}

/**
 * Normalize and dedupe a scope key list (advisory fix, shared by openSession
 * and buildAgentContext): every entry must be a non-empty string, is trimmed
 * and uppercased through normalizeKey, duplicates collapse to their first
 * occurrence and the input order is preserved.
 *
 * Throws FathomValidationError code `invalid_input` on a non-array, an empty
 * array or a non-string/empty entry — the same typed error both callers had
 * before the helper was shared.
 */
export function normalizeScopeKeys(rawKeys: unknown): string[] {
  if (!Array.isArray(rawKeys) || rawKeys.length === 0) {
    throw new FathomValidationError("scope_keys must be a non-empty array", "invalid_input");
  }
  const keys: string[] = [];
  for (const raw of rawKeys) {
    if (typeof raw !== "string" || raw.trim() === "") {
      throw new FathomValidationError("scope_keys must contain non-empty strings", "invalid_input");
    }
    const key = normalizeKey(raw);
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

export function assertKeyGrammar(key: string): void {
  if (!KEY_PATTERN.test(key)) {
    throw new FathomKeyError(`invalid key grammar: '${key}' (expected ^[A-Z]{1,2}[0-9]{1,4}$)`, "invalid_key");
  }
}

function prefixOf(key: string): string {
  const match = key.match(/^([A-Z]{1,2})/);
  if (!match) {
    throw new FathomKeyError(`invalid key: '${key}'`, "invalid_key");
  }
  return match[1];
}

/**
 * Next free key for a prefix: one past the maximum of (counter, living keys,
 * tombstones, alias history). Counters are monotonic and never reused.
 *
 * Mutates the registry of the caller-owned scene copy.
 */
export function nextFreeKey(scene: Scene, prefix: string): string {
  const registry = scene.semantic_layer.keys;
  let max = registry.counters[prefix] ?? 0;
  const consider = (key: string): void => {
    if (key.startsWith(prefix)) {
      const num = Number.parseInt(key.slice(prefix.length), 10);
      if (Number.isFinite(num) && num > max) max = num;
    }
  };
  for (const el of allElements(scene)) {
    if (el.key) consider(el.key);
  }
  for (const retired of Object.keys(registry.tombstones)) consider(retired);
  for (const alias of registry.aliases) consider(alias.key);

  const next = max + 1;
  if (next > 9999) {
    throw new FathomKeyError(`key prefix '${prefix}' exhausted (max 4 digits)`, "counter_exhausted");
  }
  registry.counters[prefix] = next;
  return `${prefix}${next}`;
}

/**
 * Allocate the key for a new element.
 *
 * - `requested` undefined -> no key allocated (only legal outside "nodes").
 * - free requested key -> accepted; the prefix counter advances past it.
 * - collision with a living element or a retired key -> a new key is allocated
 *   and `collision_id` names the origin element (the caller records it in
 *   `derives_from`; a retired key is never reallocated, INV-03).
 *
 * Mutates the registry of the caller-owned scene copy.
 */
export function allocateKey(
  scene: Scene,
  requested: string | undefined,
): { key?: string; collision_id?: string } {
  if (requested === undefined || requested === null) return {};
  if (typeof requested !== "string" || requested.trim() === "") {
    throw new FathomKeyError("requested key must be a non-empty string", "invalid_key");
  }
  const normalized = normalizeKey(requested);
  assertKeyGrammar(normalized);
  const prefix = prefixOf(normalized);
  const registry = scene.semantic_layer.keys;

  // Living collision: two live elements may not share a key (INV-02).
  for (const el of allElements(scene)) {
    if (el.key === normalized) {
      return { key: nextFreeKey(scene, prefix), collision_id: el.id };
    }
  }
  // Retired key: tombstone first, alias history as fallback.
  const tombstoned = registry.tombstones[normalized];
  if (tombstoned !== undefined) {
    return { key: nextFreeKey(scene, prefix), collision_id: tombstoned };
  }
  for (const alias of registry.aliases) {
    if (alias.key === normalized) {
      return { key: nextFreeKey(scene, prefix), collision_id: alias.element_id };
    }
  }
  // Free: accept and keep the counter monotonic.
  const num = Number.parseInt(normalized.slice(prefix.length), 10);
  registry.counters[prefix] = Math.max(registry.counters[prefix] ?? 0, num);
  return { key: normalized };
}

/**
 * Retire a key: tombstone + append-only alias entry, so old versions,
 * past instructions and work sessions can still resolve it (INV-03).
 *
 * Mutates the registry of the caller-owned scene copy.
 */
export function retireKey(scene: Scene, elementId: string, key: string, reason: string): void {
  const registry = scene.semantic_layer.keys;
  if (registry.tombstones[key] === undefined) {
    registry.tombstones[key] = elementId;
  }
  const now = new Date().toISOString();
  registry.aliases.push({
    key,
    element_id: elementId,
    valid_from: now,
    valid_to: now,
    reason,
  });
}

/**
 * Deterministic key resolution (ontology §3.5): living element first, then
 * tombstone, then alias history. Never guesses: two living elements sharing a
 * key is ambiguous and throws.
 */
export function resolveKey(scene: Scene, raw: string): KeyResolution {
  const key = normalizeKey(raw);
  assertKeyGrammar(key);

  const living = allElements(scene).filter((el) => el.key === key);
  if (living.length > 1) {
    throw new FathomKeyError(
      `ambiguous key '${key}': ${living.map((el) => el.id).join(", ")}`,
      "ambiguous_key",
    );
  }
  if (living.length === 1) {
    return { key, found: true, element_id: living[0].id, retired: false };
  }

  const registry = scene.semantic_layer.keys;
  const tombstoned = registry.tombstones[key];
  if (tombstoned !== undefined) {
    return { key, found: true, element_id: tombstoned, retired: true, reason: "retired (tombstone)" };
  }
  for (let i = registry.aliases.length - 1; i >= 0; i -= 1) {
    const alias = registry.aliases[i];
    if (alias.key === key) {
      return { key, found: true, element_id: alias.element_id, retired: true, reason: alias.reason };
    }
  }
  return { key, found: false, reason: "unknown key" };
}

/** Append-only alias history for a key (case-insensitive), oldest first. */
export function aliasesFor(scene: Scene, raw: string): Scene["semantic_layer"]["keys"]["aliases"] {
  const key = normalizeKey(raw);
  return scene.semantic_layer.keys.aliases
    .filter((alias) => alias.key === key)
    .map((alias) => ({ ...alias }));
}
/**
 * The FATHOM record mapping of the memory-provider layer
 * (odd/tasks/fathom-rhizoma-adapter.md, T1 — S4 «Por elemento con procedencia»):
 * every living scene element becomes ONE provider record whose id is the
 * deterministic provenance carrier `fathom:<space_id>:<element_id>`.
 *
 * Why the id carries the provenance: Rhizoma's search hits project the frozen
 * ten-key contract (id, title, content, scores, provider, tier) — record
 * metadata is NOT part of a hit — so the id is the only field guaranteed to
 * travel back on a search. The deterministic id also makes re-indexing
 * idempotent (the same element updates the same record, never duplicates).
 * The full provenance object (space_id, element_id, key, title,
 * semantic_type, text) is still passed to `index` for providers that persist
 * metadata, and the CLI adapter additionally passes it as `--provenance`
 * (auditable in the record metadata).
 *
 * Grammar safety: space ids are `page:<slug>` / `xspace:<slug>`
 * (SPACE_ID_PATTERN, no `:el:` inside) and element ids are `el:<slug>`
 * (no further colons), so the first `:el:` after the prefix is unambiguous.
 */
import type { SemanticElement } from "../types.js";

/** The record-id prefix every FATHOM provider record carries. */
export const FATHOM_RECORD_PREFIX = "fathom:";

/** The separator between the space id and the element id inside a record id. */
const ELEMENT_SEPARATOR = ":el:";

/** The deterministic provider record id of one FATHOM element. */
export function fathomRecordId(spaceId: string, elementId: string): string {
  return `${FATHOM_RECORD_PREFIX}${spaceId}:${elementId}`;
}

/**
 * Parse a FATHOM record id back into its FATHOM coordinates. Returns `null`
 * for foreign ids (provider-generated records, non-FATHOM providers).
 */
export function parseFathomRecordId(
  id: string,
): { spaceId: string; elementId: string } | null {
  if (typeof id !== "string" || !id.startsWith(FATHOM_RECORD_PREFIX)) {
    return null;
  }
  const rest = id.slice(FATHOM_RECORD_PREFIX.length);
  const separatorIndex = rest.indexOf(ELEMENT_SEPARATOR);
  if (separatorIndex <= 0) {
    return null;
  }
  const spaceId = rest.slice(0, separatorIndex);
  const elementId = rest.slice(separatorIndex + 1);
  if (!elementId.startsWith("el:")) {
    return null;
  }
  return { spaceId, elementId };
}

/**
 * The element's searchable text: title, key, semantic role and category,
 * plus the category-specific content fields (edge endpoints, container
 * membership, comment body) and the embedded prompt when present.
 */
export function elementText(element: SemanticElement): string {
  const parts: string[] = [element.title];
  if (element.key !== undefined) {
    parts.push(`(${element.key})`);
  }
  parts.push(`${element.semantic_type} [${element.category}]`);
  switch (element.category) {
    case "edges":
      parts.push(
        `${element.source} -> ${element.target}${
          element.relation !== undefined ? ` (${element.relation})` : ""
        }`,
      );
      break;
    case "containers":
      parts.push(`contains ${element.contains.length} element(s)`);
      break;
    case "comments":
      if (element.body !== undefined) {
        parts.push(element.body);
      }
      break;
    default:
      break;
  }
  if (element.prompt !== undefined) {
    parts.push(element.prompt);
  }
  return parts.join(" ");
}

/**
 * The full FATHOM provenance of one element (S4 «Por elemento con
 * procedencia»): the coordinates plus the indexed text, so a provider that
 * persists metadata carries the complete trace.
 */
export function fathomProvenance(
  spaceId: string,
  element: SemanticElement,
): Record<string, unknown> {
  const provenance: Record<string, unknown> = {
    space_id: spaceId,
    element_id: element.id,
    title: element.title,
    semantic_type: element.semantic_type,
    text: elementText(element),
  };
  if (element.key !== undefined) {
    provenance.key = element.key;
  }
  return provenance;
}
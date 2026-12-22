/**
 * v0.13 contract: the renderer-decoupling boundary, enforced at the source
 * level (AGENTS.md non-negotiable: "Canvas engine and agent engine stay
 * decoupled (renderer swappable behind the JSON contract)").
 *
 * Two assertions pin the invariant:
 *
 * 1. **Source scan** — every `.ts` file under `core/src` is parsed with the
 *    TypeScript compiler API and checked for renderer/DOM usage: forbidden
 *    global identifiers (`document`, `window`, `HTMLElement`, `canvas`,
 *    `requestAnimationFrame`, `SVG`, `CSS`, `getComputedStyle`, ...) and
 *    forbidden module specifiers (canvas/jsdom/svg/d3/three/pixi/konva/...).
 *    The check matches on AST identifiers and import specifiers ONLY —
 *    comments and string literals are invisible to it, so prose like
 *    "the primary canvas" or "renders the board document" (both present in
 *    the current sources) can never trip it, and near-miss names like
 *    `windowStart`, `documentFile` or `parentElement` are not flagged
 *    (exact identifier match, not substring).
 *
 * 2. **Schema opacity** — the scene schema's `visual_element.style` field
 *    stays an opaque object: `type: "object"` with no `required` subfields,
 *    no `properties`, no `enum`/`const`. Any subfield structure would make
 *    the core interpret renderer state; the TypeScript mirror
 *    (`VisualElement.style: Record<string, unknown>`) matches.
 *
 * Together these prove the semantic core is renderer-agnostic: the JSON
 * scene contract is the only coupling point and a renderer is swappable by
 * consuming the same contract (documented in core/README.md
 * «Renderer decoupling»).
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import * as ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SRC_DIR = join(REPO_ROOT, "src");
const SCENE_SCHEMA_PATH = join(REPO_ROOT, "schema", "scene.schema.json");

/**
 * Forbidden renderer/DOM identifiers, matched EXACTLY (case-sensitive)
 * against AST identifier nodes — never against prose or substrings.
 * Deliberately excludes generic words with plausible domain uses in a pure
 * core (`parent`, `top`, `self`, `location`, `history`, `Element`, `Node`,
 * `prompt`, `action`, ...) and near-miss contract names (`style`,
 * `windowStart`, `documentFile`, `parentElement`).
 */
const FORBIDDEN_IDENTIFIERS = new Set<string>([
  // Browser/DOM globals.
  "document",
  "window",
  "navigator",
  "screen",
  // HTML element types.
  "HTMLElement",
  "HTMLCanvasElement",
  "HTMLImageElement",
  "HTMLDivElement",
  "HTMLInputElement",
  "HTMLAnchorElement",
  "HTMLVideoElement",
  "HTMLAudioElement",
  "HTMLScriptElement",
  "HTMLStyleElement",
  "HTMLLinkElement",
  "HTMLMetaElement",
  "HTMLFormElement",
  "HTMLTableElement",
  // SVG element types.
  "SVGElement",
  "SVGSVGElement",
  "SVGPathElement",
  "SVGGraphicsElement",
  // Canvas / 2D / WebGL drawing contexts.
  "CanvasRenderingContext2D",
  "OffscreenCanvas",
  "OffscreenCanvasRenderingContext2D",
  "WebGLRenderingContext",
  "WebGL2RenderingContext",
  // Canvas-adjacent DOM types.
  "Image",
  "ImageData",
  "ImageBitmap",
  "Path2D",
  "FontFace",
  "FontFaceSet",
  "DOMPoint",
  "DOMRect",
  "DOMRectReadOnly",
  "DOMMatrix",
  "DOMMatrixReadOnly",
  // CSS.
  "CSSStyleSheet",
  "CSSStyleDeclaration",
  "CSSRule",
  "CSS",
  // Renderer APIs.
  "getComputedStyle",
  "matchMedia",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "requestIdleCallback",
  "cancelIdleCallback",
  "ResizeObserver",
  "IntersectionObserver",
  "MutationObserver",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "PointerEvent",
  "MouseEvent",
  "KeyboardEvent",
  "WheelEvent",
  "TouchEvent",
  "FocusEvent",
  "UIEvent",
  // Bare renderer-domain words as identifiers (lowercase).
  "canvas",
  "svg",
  "css",
  "dom",
]);

/**
 * Forbidden module specifiers: renderer libraries and DOM typings. Matched
 * against import/export module specifiers and dynamic `import()`/`require()`
 * arguments — never against arbitrary strings.
 */
const FORBIDDEN_MODULE_PATTERN =
  /canvas|jsdom|(^|\/)svg|(^|\/)d3($|\/)|(^|\/)three($|\/)|pixi|konva|fabric|(^|\/)gl($|\/)|headless-gl|renderer|(^|\/)dom($|\/)|@types\/(web|dom)/i;

interface ScanViolation {
  file: string;
  line: number;
  kind: "identifier" | "import";
  token: string;
}

/**
 * Scan one TypeScript source text for renderer/DOM usage. Returns one
 * violation per forbidden identifier node and per forbidden module
 * specifier. Comments and string literals are invisible (AST identifiers
 * and import specifiers only), so prose can never trip the check.
 */
function scanSource(fileName: string, text: string): ScanViolation[] {
  const sourceFile = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const violations: ScanViolation[] = [];
  const lineOf = (node: ts.Node): number =>
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

  const checkSpecifier = (node: ts.Node, specifier: ts.StringLiteral): void => {
    if (FORBIDDEN_MODULE_PATTERN.test(specifier.text)) {
      violations.push({ file: fileName, line: lineOf(node), kind: "import", token: specifier.text });
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && FORBIDDEN_IDENTIFIERS.has(node.text)) {
      violations.push({ file: fileName, line: lineOf(node), kind: "identifier", token: node.text });
    }
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      checkSpecifier(node, node.moduleSpecifier);
    }
    if (ts.isCallExpression(node)) {
      // Dynamic import("...") and require("...").
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const [arg] = node.arguments;
        if (arg && ts.isStringLiteral(arg)) checkSpecifier(node, arg);
      } else if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require" &&
        node.arguments[0] &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        checkSpecifier(node, node.arguments[0]);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return violations;
}

describe("renderer decoupling boundary (v0.13)", () => {
  it("the scanner flags renderer usage in violating source and stays silent on clean source with prose", () => {
    // Detection: every forbidden token class is flagged (the check is not vacuous).
    const violating = scanSource(
      "violating.ts",
      [
        'import { createCanvas } from "canvas";',
        "const el = document.createElement('div');",
        "window.requestAnimationFrame(() => {});",
        "const node: HTMLElement = el;",
        "const ctx = canvas.getContext('2d');",
        "getComputedStyle(el).color;",
        "const s: CSS = {};",
        'const svg = await import("svg.js");',
      ].join("\n"),
    );
    expect(violating.map((v) => v.token)).toEqual(
      expect.arrayContaining([
        "canvas",
        "document",
        "window",
        "requestAnimationFrame",
        "HTMLElement",
        "getComputedStyle",
        "CSS",
        "svg",
      ]),
    );
    expect(violating.every((v) => v.kind === "identifier" || v.kind === "import")).toBe(true);

    // Immunity: prose (comments) and near-miss identifiers never trip the check.
    const clean = scanSource(
      "clean.ts",
      [
        "// renders the board document on the primary canvas — the domain layer",
        "// the DOM-free core never touches window or SVG here",
        "const windowStart = 0;",
        "const documentFile = 'board.json';",
        "const parentElement = { id: 'el:parent' };",
        "const style: Record<string, unknown> = {};",
        'import { randomUUID } from "node:crypto";',
      ].join("\n"),
    );
    expect(clean).toEqual([]);
  });

  it("no .ts file under core/src references a browser/DOM/canvas/renderer API", () => {
    const files = readdirSync(SRC_DIR).filter((f) => f.endsWith(".ts"));
    // Sanity: the scan actually saw the semantic core (guards a vacuous pass).
    expect(files.length).toBeGreaterThan(0);

    const violations = files.flatMap((f) =>
      scanSource(f, readFileSync(join(SRC_DIR, f), "utf8")),
    );
    expect(violations).toEqual([]);
  });

  it("the scene schema keeps visual_element.style an opaque object (no renderer state the core could interpret)", () => {
    const schema = JSON.parse(readFileSync(SCENE_SCHEMA_PATH, "utf8")) as {
      $defs: Record<string, Record<string, unknown>>;
    };
    const visualElement = schema.$defs.visual_element as {
      properties: Record<string, Record<string, unknown>>;
    };
    // The field exists and is a declared property of the visual element.
    expect(visualElement.properties).toHaveProperty("style");

    const style = visualElement.properties.style;
    // Opaque object: a bare `type: "object"` with NO subfield structure —
    // no required subfields, no declared properties, no fixed vocabulary.
    expect(style.type).toBe("object");
    expect(style).not.toHaveProperty("required");
    expect(style).not.toHaveProperty("properties");
    expect(style).not.toHaveProperty("enum");
    expect(style).not.toHaveProperty("const");
  });
});
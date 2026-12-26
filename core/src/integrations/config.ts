/**
 * The `FATHOM_RHIZOMA_*` configuration wiring (odd/tasks/fathom-rhizoma-adapter.md,
 * T3 — S2 «en nuestra preinstalación pues pues ya lo podemos vincular»):
 * env resolution + provider detection, DENY-BY-DEFAULT (S1) — nothing
 * configured means no provider, and the discovery tools answer the typed
 * `integration_unavailable`; everything else works unchanged.
 *
 * Env family:
 * - `FATHOM_RHIZOMA_ENABLED`  — enable flag; truthy set `1|true|yes|on`
 *   (the same convention the Rhizoma CLI uses for its local-only guard);
 *   absent or any other value keeps the integration disabled.
 * - `FATHOM_RHIZOMA_PROVIDER` — `mcp` (default, the product-facing primary
 *   path) or `cli` (the alternative plug / search fallback).
 * - `FATHOM_RHIZOMA_MCP_BIN`  — the `rhizoma-mcp` binary path (default `rhizoma-mcp`).
 * - `FATHOM_RHIZOMA_CLI_BIN`  — the `rhiz` binary path (default `rhiz`).
 * - `FATHOM_RHIZOMA_STORE`    — the canonical store path for the CLI adapter.
 *
 * Detection checks binary presence (absolute path, or a bare name resolved
 * through the given PATH) WITHOUT crashing — every failure is a typed
 * `available: false` with a reason.
 */
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

import type { MemoryProvider } from "./provider.js";
import { RhizomaCliAdapter } from "./rhizoma-cli-adapter.js";
import { RhizomaMcpAdapter } from "./rhizoma-mcp-adapter.js";

export const RHIZOMA_ENABLED_ENV = "FATHOM_RHIZOMA_ENABLED";
export const RHIZOMA_PROVIDER_ENV = "FATHOM_RHIZOMA_PROVIDER";
export const RHIZOMA_MCP_BIN_ENV = "FATHOM_RHIZOMA_MCP_BIN";
export const RHIZOMA_CLI_BIN_ENV = "FATHOM_RHIZOMA_CLI_BIN";
export const RHIZOMA_STORE_ENV = "FATHOM_RHIZOMA_STORE";

/** The default binary names (resolved via PATH when no explicit path is set). */
export const DEFAULT_RHIZOMA_MCP_BINARY = "rhizoma-mcp";
export const DEFAULT_RHIZOMA_CLI_BINARY = "rhiz";

/** The audited truthy set for the enable flag (the Rhizoma CLI convention). */
const TRUTHY_VALUES = new Set(["1", "true", "yes", "on"]);

export type RhizomaProviderKind = "mcp" | "cli";

export interface RhizomaConfig {
  /** Whether the integration is enabled (deny-by-default: false unless opted in). */
  enabled: boolean;
  /** The configured provider kind. */
  provider: RhizomaProviderKind;
  /** The resolved `rhizoma-mcp` binary path. */
  mcpBinaryPath: string;
  /** The resolved `rhiz` binary path. */
  cliBinaryPath: string;
  /** The canonical store path for the CLI adapter (when set). */
  storePath?: string;
  /** The diagnostic reason when `enabled` is false. */
  reason?: string;
}

export interface RhizomaProviderDetection {
  /** Whether the configured provider binary is present. */
  available: boolean;
  /** The diagnostic reason when `available` is false. */
  reason?: string;
  /**
   * The RESOLVED binary path (absolute when a bare name was resolved through
   * PATH) when detection succeeded. `createMemoryProvider` builds the adapter
   * from this resolved path, so the PATH resolution is not discarded
   * (R2-RESOLVED-BINARY-PATH-IGNORED).
   */
  resolvedBinaryPath?: string;
}

export interface RhizomaProviderResolution {
  /** The configured provider, or `null` when disabled or undetected. */
  provider: MemoryProvider | null;
  /** The diagnostic reason when `provider` is null. */
  reason?: string;
}

function nonblank(env: Record<string, string | undefined>, key: string): string | undefined {
  const value = env[key]?.trim();
  return value !== undefined && value !== "" ? value : undefined;
}

/** Resolve the `FATHOM_RHIZOMA_*` family; deny-by-default (S1). */
export function resolveRhizomaConfig(
  env: Record<string, string | undefined> = process.env,
): RhizomaConfig {
  const base = {
    enabled: false,
    provider: "mcp" as RhizomaProviderKind,
    mcpBinaryPath: nonblank(env, RHIZOMA_MCP_BIN_ENV) ?? DEFAULT_RHIZOMA_MCP_BINARY,
    cliBinaryPath: nonblank(env, RHIZOMA_CLI_BIN_ENV) ?? DEFAULT_RHIZOMA_CLI_BINARY,
    storePath: nonblank(env, RHIZOMA_STORE_ENV),
  };
  const enabledRaw = nonblank(env, RHIZOMA_ENABLED_ENV);
  if (enabledRaw === undefined || !TRUTHY_VALUES.has(enabledRaw.toLowerCase())) {
    return {
      ...base,
      reason: `${RHIZOMA_ENABLED_ENV} is not set to a truthy value (1/true/yes/on) — the memory integration is disabled (deny-by-default)`,
    };
  }
  const providerRaw = (nonblank(env, RHIZOMA_PROVIDER_ENV) ?? "mcp").toLowerCase();
  if (providerRaw !== "mcp" && providerRaw !== "cli") {
    return {
      ...base,
      reason: `${RHIZOMA_PROVIDER_ENV}='${providerRaw}' is not a known provider kind (mcp|cli)`,
    };
  }
  return { ...base, enabled: true, provider: providerRaw };
}

/**
 * Resolve a binary path: a path with a separator is checked directly; a bare
 * name is resolved through the given PATH. Never throws — every failure is
 * `null` (the caller turns it into a typed `available: false`).
 */
function resolveBinary(
  binaryPath: string,
  env: Record<string, string | undefined>,
): string | null {
  try {
    if (binaryPath.includes("/")) {
      return existsSync(binaryPath) ? binaryPath : null;
    }
    const pathValue = env.PATH ?? "";
    for (const dir of pathValue.split(delimiter)) {
      if (dir === "") {
        continue;
      }
      const candidate = join(dir, binaryPath);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** Detect the configured provider's binary presence (S2), without crashing. */
export function detectRhizomaProvider(
  config: RhizomaConfig,
  env: Record<string, string | undefined> = process.env,
): RhizomaProviderDetection {
  const binaryPath =
    config.provider === "cli" ? config.cliBinaryPath : config.mcpBinaryPath;
  const resolved = resolveBinary(binaryPath, env);
  if (resolved === null) {
    return {
      available: false,
      reason: `the ${config.provider} provider binary '${binaryPath}' was not found`,
    };
  }
  return { available: true, resolvedBinaryPath: resolved };
}

/**
 * Build the configured provider when enabled AND detected; `null` otherwise
 * (the deny-by-default seam — consumers answer `integration_unavailable`).
 */
export function createMemoryProvider(
  config: RhizomaConfig,
  detection: RhizomaProviderDetection,
): MemoryProvider | null {
  if (!config.enabled || !detection.available) {
    return null;
  }
  // The RESOLVED path wins over the raw configured path when detection
  // resolved it (R2-RESOLVED-BINARY-PATH-IGNORED); a direct caller without a
  // detection resolution falls back to the configured path.
  if (config.provider === "cli") {
    return new RhizomaCliAdapter({
      binaryPath: detection.resolvedBinaryPath ?? config.cliBinaryPath,
      storePath: config.storePath,
    });
  }
  return new RhizomaMcpAdapter({
    binaryPath: detection.resolvedBinaryPath ?? config.mcpBinaryPath,
  });
}

/** Resolve + detect + build in one call (the discovery server's entry point). */
export function resolveRhizomaProviderFromEnv(
  env: Record<string, string | undefined> = process.env,
): RhizomaProviderResolution {
  const config = resolveRhizomaConfig(env);
  if (!config.enabled) {
    return { provider: null, reason: config.reason };
  }
  const detection = detectRhizomaProvider(config, env);
  if (!detection.available) {
    return { provider: null, reason: detection.reason };
  }
  return { provider: createMemoryProvider(config, detection) };
}
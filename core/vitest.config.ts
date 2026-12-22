/**
 * Vitest configuration for @fathom/core (T3).
 *
 * Includes both the contract test suite under `test/` (T1 smoke, T2 contract)
 * and the MCP server tests under `mcp/`.
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "mcp/**/*.test.ts"],
  },
});
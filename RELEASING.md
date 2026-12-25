# Releasing `@fathom/core`

The release procedure for the `@fathom/core` package. Factual, no marketing
language. **The version bump, the tag/dispatch and the publish are HUMAN
decisions.** This document only prepares them; nothing here runs or publishes
automatically.

## What exists

- **Release workflow** — [`.github/workflows/release.yml`](.github/workflows/release.yml):
  manual-dispatch-only (`on: workflow_dispatch`, no `push`/`tag`/`schedule`/
  `workflow_call` trigger). It checks out, sets up Node 22 + pnpm (mirroring
  [`.github/workflows/ci.yml`](.github/workflows/ci.yml)), runs
  `pnpm --dir core install --frozen-lockfile`, `typecheck`, `test`, `build`,
  then publishes from `core/` with `npm publish --provenance --access public`.
  It requires the `NPM_TOKEN` repository secret; if the secret is absent the
  publish step is refused and the run fails loudly (it never half-publishes).
  Third-party actions are pinned to immutable commit SHAs; the job is gated on an
  `npm-publish` environment (which must be created in the repository settings) and
  its release-ref guard refuses to publish from a ref that is neither the default
  branch nor a tag.
- **CI workflow** — [`.github/workflows/ci.yml`](.github/workflows/ci.yml):
  install/typecheck/build/test on `ubuntu-latest` + `macos-latest`. Unaffected
  by releases.

## Procedure

### 1. Bump the version

Edit `core/package.json` → `"version"` to the new SemVer version. This is a
human decision; do not bump it as part of unrelated work.

### 2. Cut the CHANGELOG

Cut the `[Unreleased]` section of [`CHANGELOG.md`](CHANGELOG.md) into a dated
release section, following the repo's CHANGELOG design rules (Keep a
Changelog + Semantic Versioning):

- Section header: `## [x.y.z] - YYYY-MM-DD` (plain-text date, ISO format).
- A human one-line summary of what the release was, plus a highlighted
  blockquote `> **Highlight** —` with the most important change.
- Plain-text Keep a Changelog group names: `### Added`, `### Changed`,
  `### Fixed`, `### Docs`, `### Tests`, `### Benchmarks` (omit empty ones).
- Each bullet: **feature name in bold** — what it does and why it matters, in
  plain language, maximum 2 lines, consistent em-dash separator.
- Horizontal rule (`---`) between version sections, nothing else.
- Add the version's link reference at the bottom of the file.
- Forbidden: any emoji, marketing hype (revolutionary, game-changing,
  powerful, seamless, blazing, cutting-edge), badges or images that require
  network, HTML, decorative adjectives. The design comes from typography and
  hierarchy, not ornament.
- Every fact must come from the real Git log for the range; nothing invented.

### 3. Commit as its own reviewable unit

Commit the version bump and the CHANGELOG cut as a separate, reviewable commit
(e.g. `docs(changelog): ...` / `chore(core): release x.y.z`) before tagging or
dispatching. Do not mix it with unrelated changes.

### 4. Dispatch the release workflow

The release workflow is **manual-dispatch-only**. To release:

1. Confirm the `NPM_TOKEN` repository secret is configured (see below) and the
   `npm-publish` environment exists (Settings → Environments) — the publish job
   is gated on it.
2. Dispatch from the default branch or a tag (the release-ref guard refuses any
   other ref). On GitHub: **Actions → Release → Run workflow** (or `gh workflow
   run release.yml`). The workflow re-runs install/typecheck/test/build and then
   publishes.

Alternatively, a human may publish manually from a clean checkout:

```sh
cd core
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test && pnpm build
npm publish --provenance --access public
```

### 5. Verify on npm

After the run succeeds, verify the published version on npm
(`https://www.npmjs.com/package/@fathom/core` or `npm view @fathom/core
version`) and confirm the provenance attestation is shown.

## `NPM_TOKEN` secret

The release workflow authenticates with the `NPM_TOKEN` repository secret:

1. Create an npm access token with publish permission for the `@fathom` scope
   (npmjs.com → Access Tokens; an automation or granular token scoped to
   `@fathom/core`).
2. In the repository: **Settings → Secrets and variables → Actions → New
   repository secret**, name `NPM_TOKEN`, value = the token. Never commit the
   token.
3. The workflow passes it to npm as `NODE_AUTH_TOKEN` (npm's standard
   environment-variable auth convention) and requests the `id-token: write`
   permission, which GitHub Actions uses for the provenance (OIDC) signature.

## Publish flags

- `--provenance` — publishes with a provenance attestation (build environment
  + commit), verifiable on npm. Requires the `id-token: write` permission on
  GitHub Actions.
- `--access public` — required for scoped packages: `@fathom/core` is scoped,
  and scoped packages default to `restricted` (paid); `--access public` makes
  the published version publicly installable.

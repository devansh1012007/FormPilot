# Contributing to FormPilot

Thanks for helping build FormPilot. This guide covers the development setup, the expectations for changes, and where to look before you start.

## Development setup

Prerequisites:

- Node.js 18 or newer (20 recommended; CI runs Node 20)
- npm
- Chrome/Chromium 116+ (Manifest V3 side panel support)

```bash
git clone https://github.com/devansh1012007/FormPilot.git
cd FormPilot
npm install
```

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Build in watch mode (Vite) |
| `npm run typecheck` | `tsc --noEmit` strict typecheck |
| `npm test` | Run the Vitest suite once (jsdom) |
| `npm run test:watch` | Vitest in watch mode |
| `npm run build` | Typecheck + build the background/side-panel bundle and the content-script bundle into `dist/` |
| `npm run package` | Build + zip `dist/` into `formpilot.zip` |

## Loading the extension locally

1. `npm run build`
2. Open `chrome://extensions`
3. Enable Developer mode
4. Load unpacked, select the `dist/` directory

CI builds the same artifact on every push and pull request; a `formpilot-dist` artifact is attached to each CI run for testers.

## Project layout

```text
src/
  background/    service worker: session orchestration, message routing
  content/       content script entry: scanning, detection, interaction engine
  adapters/      FormAdapter interface, registry, google-forms, microsoft-forms, generic
  answering/     answer engine: matching ladder, confidence, execution modes
  providers/     AI provider interface + cloud and local implementations
  knowledge/     answer keys, memory, attachments, vector store adapters
  storage/       chrome.storage.local persistence
  navigation/    multi-page navigation and re-scanning
  submission/    manual/automatic submission control
  validation/    answer and field validation
  ui/            side panel React app (components, hooks, state, styles)
  shared/        types, message protocol, logging, utilities
tests/           Vitest suites and fixtures
docs/            product spec, architecture, adapter guide, compatibility, privacy, security
```

Read the documentation set before making non-trivial changes:

- [docs/PRODUCT-SPEC.md](./docs/PRODUCT-SPEC.md) - what FormPilot is and must do
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) - module walkthrough and message protocol
- [docs/ADAPTERS.md](./docs/ADAPTERS.md) - required reading for adapter work
- [docs/COMPATIBILITY.md](./docs/COMPATIBILITY.md) - platform matrix and limits

## Adding a platform adapter

Follow the guide in [docs/ADAPTERS.md](./docs/ADAPTERS.md): implement the `FormAdapter` interface, register it with the right priority, declare capabilities truthfully, add fixtures and tests, and complete the first-class checklist before the adapter is enabled as a platform adapter rather than a fallback.

## Testing expectations

- Every module under `src/` has unit tests in `tests/`, mirroring the directory structure (`src/shared/utils.ts` -> `tests/shared/utils.test.ts`).
- Adapter work requires HTML fixtures in `tests/fixtures/` covering the platforms's question types plus at least one dynamic/broken page.
- Cross-platform equivalence: the same logical form fed through different adapters must produce the same normalized answers. Add the case to your fixture if you change extraction.
- `npm run typecheck` and `npm test` must pass; CI enforces both plus a full build.

## Commit message style

Use [conventional commits](https://www.conventionalcommits.org/):

```text
feat(google-forms): extract "Other" option free text
fix(ui): keep session progress updates ordered
docs(readme): clarify quick start
chore(ci): upload dist artifact
```

Types in use: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `perf`. Scope is the module or adapter (`google-forms`, `ui`, `answering`, `ci`, ...).

## Pull request checklist

Before you open the PR:

1. `npm run typecheck` passes with no new errors.
2. `npm test` passes, including new tests that fail without your change.
3. `npm run build` produces a `dist/` that loads in Chrome.
4. You manually exercised the change on a real form when it touches adapters, interaction, navigation or submission.
5. Commit messages follow conventional commits.
6. The PR template checklist is filled in honestly.

If your change affects the normalized model or the message protocol, update `docs/ARCHITECTURE.md` and `docs/PRODUCT-SPEC.md` in the same PR.

## Security and privacy constraints

- Never log or persist API keys; route logging through the redacting logger (see [docs/SECURITY.md](./docs/SECURITY.md)).
- Nothing may bypass CAPTCHAs or access controls (see the policy in [docs/SECURITY.md](./docs/SECURITY.md)).
- No telemetry, no third-party analytics, no data leaving the device beyond user-configured providers (see [docs/PRIVACY.md](./docs/PRIVACY.md)).

## License

By contributing you agree your contributions are licensed under the MIT License covering this repository.

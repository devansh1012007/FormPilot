# FormPilot Architecture

Module-by-module walkthrough of the extension, the data flow between them, and the contracts that keep the platform-specific code separated from the answering engine.

Related documents: [PRODUCT-SPEC.md](./PRODUCT-SPEC.md) (what and why), [ADAPTERS.md](./ADAPTERS.md) (the adapter contract in depth), [COMPATIBILITY.md](./COMPATIBILITY.md) (platform support).

## Extension context model

FormPilot is a Manifest V3 extension with three execution contexts:

| Context | Entry point | Built by | Role |
|---|---|---|---|
| Background service worker | `src/background/service-worker.ts` -> `dist/background/service-worker.js` | `vite.config.ts` (ESM) | Session orchestration, provider calls, storage, message routing |
| Content script | `src/content/content-entry.ts` -> `dist/content/content-entry.js` | `vite.config.content.ts` (single-file IIFE) | DOM scanning, platform detection, field interaction |
| Side panel UI | `src/ui/sidepanel.html` -> `dist/sidepanel.html` | `vite.config.ts` (React) | Everything the user sees and configures |

The content script is injected into all frames (`all_frames: true` in `public/manifest.json`) so embedded forms are scanned too. MV3 content scripts cannot be ES modules, which is why the content bundle is built separately as a single-file IIFE that inlines the adapters and scanners.

## Data flow

A session runs like this:

```text
user opens panel
  -> useDetection hook sends DETECT_FORM
  -> background routes to the active tab's content script
  -> adapter registry runs detect() over [google-forms, microsoft-forms, generic]
  -> winning adapter extractForm() -> NormalizedForm
  -> DETECTION_RESULT (with form) back to the panel
user configures SessionConfig and starts
  -> START_SESSION -> background orchestrator
  -> for each question:
       answering engine builds AnswerContext (answer keys, memory snippets, RAG chunks)
       -> NormalizedAnswer (source, confidence, explanation)
       -> FILL_FIELD -> adapter fillField() -> FILL_RESULT (verified)
       -> VALIDATE_FIELD -> VALIDATION_RESULT
  -> NAVIGATE -> NAVIGATION_RESULT -> re-extract (branching may add questions)
  -> review (QUESTION_UPDATE cards in the panel)
  -> SUBMIT_FORM (manual by default) -> SUBMISSION_RESULT
  -> SESSION_ENDED broadcast
```

The key invariant: the answering engine only ever sees `NormalizedQuestion` / `NormalizedForm` / `NormalizedAnswer`. It never touches the DOM and never knows which platform it is answering for.

## The normalization contract

Everything crossing the adapter boundary is expressed in the shared model (`src/shared/types.ts`):

- **Extraction (DOM -> model):** adapters produce `NormalizedForm` with `FormSection` -> `NormalizedQuestion` -> `FormOption`. Question types are one of the 20 `QuestionType` values; platform specifics go into `locator.metadata` and `question.metadata`, never into titles.
- **Locators:** `FieldLocator` (strategy `css` | `xpath` | `aria` | `adapter` | `custom`) lets an adapter re-find a control after the platform re-renders it; the strategy plus metadata must be enough to relocate the element without cached node references.
- **Answers (model -> DOM):** the engine produces `NormalizedAnswer` (`value`, `optionIds`, `source`, `sourceRef`, `confidence`, `explanation`, `needsReview`); adapters translate that into clicks, typing and value setting, then re-read the DOM - `FillResult.verified` means the value actually stuck.
- **Capabilities:** `AdapterCapabilities` declares what a platform supports (navigation, back navigation, conditional questions, file upload, submission, validation, image questions, dynamic questions). The orchestrator and the UI degrade gracefully based on these flags instead of hard-coding platform checks.

## Module walkthrough

### src/shared - the contracts

- `types.ts` - the universal form model, answers, providers and the `KeyValueStore` abstraction. Everything platform-facing normalizes into these types.
- `messaging.ts` - the typed message protocol (below) plus `SessionConfig` and the session state model. Contains no-throw send helpers for use outside the extension runtime (tests).
- `logging.ts` - the `Logger` (context-bound, hierarchical via `child()`), `LogEntry` with session/platform/adapter/question bindings, failure categories, and `redact()` for secrets.
- `utils.ts` - `normalizeText` / `similarity` (matching ladder primitives), `chunkText` (RAG chunking), `withTimeout` / `withRetry` (provider calls), `sleep`, `debounce`, `generateId`, `truncate`.

### src/adapters - platform adapters and registry

- `adapter-interface.ts` - the `FormAdapter` contract and `AdapterRegistration`.
- `adapter-registry.ts` - `AdapterRegistry.detectBest()`: parallel detection, the 0.7 confidence gate for platform adapters, confidence-then-priority ordering, safe failure handling.
- `google-forms/` (`detector`, `parser`, `filler`, `validator`, `navigator`, `dom-helpers`, `context-store`), `microsoft-forms/` (same layout, plus `context` for the React-rendered live DOM) and `generic/` (`generic-detector`, `generic-parser`, `generic-filler`) - the three built-in adapters, each split by `FormAdapter` method.
- `index.ts` - `createDefaultRegistry()` assembling the built-ins (Google 100, Microsoft 100, generic 10).

See [ADAPTERS.md](./ADAPTERS.md) for the full authoring guide.

### src/content - scanning and interaction (content script)

- `content-entry.ts` - the IIFE entry: wires the scanners, the adapter registry and the interaction engine into the message listener.
- `dom-scanner.ts` - finds interactive elements and resolves labels (aria, label[for], legends, placeholders, table headers, preceding text, data attributes).
- `accessibility-scanner.ts` - detects ARIA widget roles (`listbox`, `option`, `radio`, `checkbox`, `textbox`, `combobox`) and maps them onto the universal form model.
- `interaction-engine.ts` - drives controls with real user-event sequences so framework-managed state (React/Angular/Vue controlled inputs) updates, then verifies the registered value changed.
- `mutation-observer.ts` - watches for re-renders and dynamically revealed questions, re-locating controls through locators instead of cached nodes.

### src/background - session orchestration

- `service-worker.ts` - the only file that touches `chrome.*` APIs: listener wiring for the typed message protocol, provider registry construction, answer-key persistence (under `answerKeys/`), interrupted-session recovery at cold start (the worker never auto-resumes; the panel drives `RESUME_SESSION`), and lazy injection of the content-script bundle when a tab does not answer `PING`.
- `session-manager.ts` - `SessionManager`: the lifecycle of one fill session on one tab (detect -> extract -> answer -> fill -> validate -> navigate -> submit). It is chrome-free - tab messaging, persistence, the provider registry and broadcasting are constructor-injected, so the whole state machine is unit-testable.

### src/answering - the answer engine

- `matching.ts` - the matching ladder (exact -> case-insensitive -> normalized -> fuzzy -> synonym -> semantic -> RAG).
- `non-ai-engine.ts`, `ai-engine.ts`, `hybrid-engine.ts` - the three execution modes; hybrid runs deterministic sources first and fills gaps with the AI provider.
- `confidence-engine.ts` - confidence scoring against the session threshold (`needsReview` below the bar).
- `answer-key-parser.ts` - answer-key ingestion for JSON / Markdown / YAML / CSV / TXT / key-value / natural-language input (`parseAnswerKey`).
- `answer-orchestrator.ts` - `AnswerOrchestrator`: assembles the `AnswerContext` (answer dataset, memory snippets, retrieved chunks) per question and emits `NormalizedAnswer` values for the session manager.

### src/providers - inference providers

- `provider-interface.ts` - the `LLMProvider` contract re-export plus `PROVIDER_KIND_LABELS` for the 8 provider types (openai, openai-compatible, gemini, anthropic, ollama, lmstudio, llamacpp, vllm).
- `openai.ts`, `openai-compatible.ts`, `gemini.ts`, `anthropic.ts` - cloud provider implementations; `openai-compatible` also covers OpenRouter and custom endpoints.
- `local-inference.ts` - the local servers (Ollama, LM Studio, llama.cpp, vLLM).
- `http.ts` - shared fetch plumbing (timeouts, retries, redacted error formatting via `formatError`).
- `provider-registry.ts` - `ProviderRegistry`: persists configurations under `providers/{id}`, builds provider instances by type and tests connections without leaking keys.

### src/knowledge - answer keys, memory, retrieval

- `markdown-memory.ts` - `MarkdownMemory`: Markdown memory files stored under `memory/` keys, with the `Key: value` line grammar (scoped by `## Section` headings), default template files, export/import and snippet extraction.
- `document-parser.ts` - format-aware parsing of answer keys and attachments (TXT, MD, CSV, JSON, YAML statically; XLSX, DOCX and PDF via dynamic imports so the heavy parsers stay out of the service worker bundle until needed; failures are reported in metadata instead of throwing).
- `retrieval-engine.ts` - `RetrievalEngine`: RAG over the shared store (chunks under `rag/<namespace>/`), searching by remote vector adapter, then local cosine ranking, then keyword scoring - each strategy degrades gracefully to the next.
- `attachment-manager.ts` - `AttachmentManager`: per-session attachment handling (parse -> chunk -> index under the session's namespace, tracked in `attachments/<sessionId>/index`).
- `vector-adapters/` - the pluggable vector store contract (`types.ts`) plus `local-store.ts` (in-extension store), `chroma.ts` and `qdrant.ts` (external vector databases).

### src/storage - persistence

- `storage-manager.ts` - `ChromeStorageManager` (the `chrome.storage.local` adapter for `KeyValueStore`; fails fast outside the extension) and `SessionStore`, which persists the active session snapshot under `session/current` so the orchestrator survives service worker restarts.
- All user data is local; there is no server (see [PRIVACY.md](./PRIVACY.md)).

### src/navigation - multi-page forms

- `navigation-manager.ts` - `NavigationManager`: sends `NAVIGATE` to the tab's content script and, per spec, always follows a successful navigation with a fresh `EXTRACT_FORM` so the page is re-scanned (conditional questions, dynamic sections) before answering continues.

### src/submission - submission control

- `submission-controller.ts` - `SubmissionController`: preflight checks before any automatic submission, including an explicit CAPTCHA/anti-automation marker check (`CAPTCHA_DETECTED_REASON`) - FormPilot refuses to submit automatically rather than bypassing host-side protections. Manual mode is enforced one level up: the session manager simply never calls submit.

### src/validation - validation

- `answer-validator.ts` - platform-independent answer checking: required-field emptiness, choice types needing `optionIds`, email and ISO-date shapes, and `QuestionConstraints` (lengths, min/max, patterns). DOM-level verification stays with the content script via `VALIDATE_FIELD`.

### src/ui - the side panel (React)

- `sidepanel.html` / `main.tsx` - panel shell; `App` renders the control surface into `#root`.
- `state/SessionContext.tsx` - the pure `panelReducer` (detection, session progress, live question updates, settings draft, provider/answer-key caches) exposed through `PanelProvider`; the reducer is component-free so it is unit-testable.
- `state/defaults.ts` - default `SessionConfig` (hybrid mode, answer key + memory + general knowledge on, auto-next, manual submission with review, 0.75 confidence threshold) and the one-level-deep merge for persisted drafts.
- `hooks/useDetection.ts` - triggers `DETECT_FORM` on mount/refresh, consumes `DETECTION_RESULT`.
- `hooks/useSession.ts` - start/pause/resume/stop/re-answer wiring; subscribes to `SESSION_UPDATE`, `SESSION_ENDED`, `QUESTION_UPDATE`.
- `lib/bridge.ts` - the only place the panel touches `chrome.runtime`: no-throw `sendMessage`, `subscribe`, reply types, and the `panelStorage` facade (lazy `ChromeStorageManager`, degrades to a no-op store in tests) plus memory-file helpers.
- `lib/display.ts` - pure display helpers (source labels, answer formatting, confidence percent, type labels, capability badges).
- `components/` - the panels: detection info, execution mode, answer sources, memory files, and the rest of the section list from the product spec (answer keys, providers/prompts, question review, navigation/submission).
- `styles/app.css` - the panel stylesheet.

## Message protocol

The typed union in `src/shared/messaging.ts` (`ExtensionMessage`). All payloads are structurally typed; directions shown are the intended flow.

| Message | Direction | Payload | Purpose |
|---|---|---|---|
| `PING` | panel -> background | - | Readiness check |
| `DETECT_FORM` | background -> content | - | Ask the content script to detect + pick an adapter |
| `DETECTION_RESULT` | content -> background/panel | `DetectionResult & { form?: NormalizedForm }` | Detection outcome, optionally with the extracted form |
| `EXTRACT_FORM` | background -> content | - | Request full form extraction |
| `FORM_EXTRACTED` | content -> background | `NormalizedForm` | Extracted universal form model |
| `GET_FORM_STATE` | background -> content | - | Request interactive form state |
| `FORM_STATE` | content -> background | `FormState` | Section index, answered counts, can-go/submit flags |
| `VALIDATE_FIELD` | background -> content | `{ questionId }` | Ask the adapter to re-read and confirm a field |
| `VALIDATION_RESULT` | content -> background | `ValidationResult` | Field validity |
| `START_SESSION` | panel -> background | `SessionConfig` | Start orchestrating a fill session |
| `PAUSE_SESSION` | panel -> background | - | Pause |
| `RESUME_SESSION` | panel -> background | - | Resume |
| `STOP_SESSION` | panel -> background | - | Stop and clean up |
| `GET_SESSION_PROGRESS` | panel -> background | - | Poll current progress |
| `REANSWER_QUESTION` | panel -> background | `{ questionId, manualValue? }` | Re-run matching for one question (or set a manual value) |
| `SESSION_UPDATE` | background -> panel | `SessionProgress` | Progress broadcast |
| `SESSION_ENDED` | background -> panel | `SessionProgress` | Terminal state broadcast |
| `QUESTION_UPDATE` | background -> panel | `{ question, answer?, status }` | Live question card update (`pending/answered/failed/review/manual`) |
| `FILL_FIELD` | background -> content | `{ questionId, answer }` | Write an answer through the adapter |
| `FILL_RESULT` | content -> background | `FillResult` | Fill outcome (with `verified` flag) |
| `NAVIGATE` | background -> content | `{ direction: 'next' \| 'previous' }` | Change section/page |
| `NAVIGATION_RESULT` | content -> background | `NavigationResult` | Navigation outcome (with `formChanged`) |
| `SUBMIT_FORM` | background -> content | - | Submit the form |
| `SUBMISSION_RESULT` | content -> background | `SubmissionResult` | Submission outcome and confirmation URL |
| `SAVE_ANSWER_KEY` | panel -> background | `{ name, text, format }` | Persist an ingested answer key |
| `GET_ANSWER_KEYS` | panel -> background | - | List stored answer keys |
| `ANSWER_KEYS_LIST` | background -> panel | `AnswerKeySummary[]` | Stored key summaries |
| `DELETE_ANSWER_KEY` | panel -> background | `{ name }` | Remove an answer key |
| `SAVE_PROVIDER_CONFIG` | panel -> background | `ProviderConfig` | Persist provider settings (locally) |
| `GET_PROVIDER_CONFIGS` | panel -> background | - | List provider configs |
| `PROVIDER_CONFIGS` | background -> panel | `ProviderConfig[]` | Provider config list |
| `TEST_PROVIDER` | panel -> background | `ProviderConfig` | Probe a provider endpoint |
| `PROVIDER_TEST_RESULT` | background -> panel | `{ ok, message, capabilities? }` | Probe outcome |
| `OPEN_SIDE_PANEL` | content/background -> background | - | Ask Chrome to open the side panel |
| `LOG_ENTRY` | any -> background | `LogEntry` | Forward a structured log record |

`SessionConfig` (the panel -> background payload) carries the full execution posture: `executionMode` (`non-ai | ai | hybrid`), `sources` (five toggles), `providerId` + `model`, the `prompt` hierarchy, `navigation` policy, `submission` policy, `confidenceThreshold` and the selected `memoryFiles`.

## Session persistence and restarts

The background worker is not guaranteed to stay alive. `SessionStore` persists the active session (config, progress, answers so far, extracted form) under `session/current`; on wake the orchestrator reloads the snapshot and continues. The panel hydrates its settings draft from `settings/session` and merges it over defaults so newer fields survive upgrades.

## Testing hooks in the design

- `BrowserContext.getDocument()` keeps adapters testable against fixture DOM in jsdom without Chrome.
- The `KeyValueStore` interface allows fake stores in tests; `ChromeStorageManager` fails fast when `chrome.storage` is missing instead of half-working.
- The panel's `sendMessage` resolves failures to `{ ok: false, error }` and `panelStorage` degrades to a no-op, so components are testable in plain jsdom.
- The `panelReducer` is a pure function, tested without React rendering.

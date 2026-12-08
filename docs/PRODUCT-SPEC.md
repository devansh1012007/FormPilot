# FormPilot Product Specification

This is the authoritative product specification for FormPilot, the universal AI-powered online form automation extension. It condenses the full design into one reference document. Implementation detail lives in the code and in [ARCHITECTURE.md](./ARCHITECTURE.md), [ADAPTERS.md](./ADAPTERS.md) and [COMPATIBILITY.md](./COMPATIBILITY.md).

## Table of contents

1. [Product vision](#1-product-vision)
2. [Platform compatibility strategy](#2-platform-compatibility-strategy)
3. [Universal form detection and normalization](#3-universal-form-detection-and-normalization)
4. [Core answering engine](#4-core-answering-engine)
5. [Answer key management](#5-answer-key-management)
6. [User memory and knowledge](#6-user-memory-and-knowledge)
7. [AI providers](#7-ai-providers)
8. [Attachments and RAG](#8-attachments-and-rag)
9. [Prompting](#9-prompting)
10. [Interaction engine](#10-interaction-engine)
11. [Navigation and submission](#11-navigation-and-submission)
12. [Side panel GUI](#12-side-panel-gui)
13. [Question review interface](#13-question-review-interface)
14. [Architecture layer diagram](#14-architecture-layer-diagram)
15. [Extension structure](#15-extension-structure)
16. [Adapter registry selection rules](#16-adapter-registry-selection-rules)
17. [Compatibility matrix](#17-compatibility-matrix)
18. [Generic compatibility limits](#18-generic-compatibility-limits)
19. [Logging](#19-logging)
20. [Testing strategy](#20-testing-strategy)
21. [Roadmap](#21-roadmap)
22. [Definition of Done](#22-definition-of-done)
23. [Final vision](#23-final-vision)

## 1. Product vision

FormPilot is a **universal** form automation tool. It is not a Google Forms script with extra steps; it is not coupled to any single form platform. The product:

- Works with Google Forms, Microsoft Forms, generic HTML forms, custom framework-rendered forms and multi-page (wizard) forms.
- Uses **one answering engine** for every platform. Platform-specific code exists only for detection, question extraction, interaction, validation and navigation, packaged behind adapters.
- Never requires the user to change answer keys, memory files, AI provider configuration or workflow when switching platforms. Only the adapter changes.
- Runs entirely as a Chrome/Chromium extension (Manifest V3) with a side panel GUI, storing all user data locally.
- Detects, answers, fills, navigates, validates and (optionally, never by default) submits online forms.

The success criterion is stated in section 23.

## 2. Platform compatibility strategy

Compatibility is organized in three levels.

### Level 1 - First-class platform adapters

First-class adapters implement the full `FormAdapter` contract for one platform.

**Google Forms** (`docs.google.com/forms`):

- All standard question types: short answer, paragraph, multiple choice, checkboxes, dropdown, linear scale, multiple-choice grid, checkbox grid, date, time, file upload.
- Sections and section navigation.
- Conditional branching (questions shown only after specific answers).
- The "Other" option with custom free-text entry.
- Image-based questions (question and option images) for vision-capable AI providers.
- Required-field detection and validation.

**Microsoft Forms** (`forms.office.com` / `forms.microsoft.com`):

- Choice, text, rating, ranking, Likert, date and file-upload questions.
- Branching (go-to-section based on answers).
- The dynamically React-rendered DOM of the live form (Microsoft re-renders fields on interaction; the adapter re-locates controls instead of caching stale nodes).

### Level 2 - Generic engine

The generic engine works on any web page via DOM heuristics. Supported elements:

- `input` (text, number, email, telephone, URL, date, time, file and other types), `textarea`, `select`
- Radio buttons and checkboxes
- Buttons and button groups (including button-group single/multi-select widgets)
- Native date/time pickers
- ARIA controls (roles such as `listbox`, `option`, `radio`, `checkbox`, `textbox`, `combobox`)
- Custom dropdowns and multi-selects that are reachable through DOM events

Label resolution uses these signals, in order of reliability:

1. `aria-labelledby` / `aria-label`
2. `label[for]` associations
3. Ancestor `label` wrapping
4. Legend for fieldset groups
5. `title` attribute
6. `placeholder` attribute
7. Column headers / nearby table headers
8. The closest preceding text block heuristic
9. Group label plus option text (for nested choices)
10. Known keywords and data attributes (`data-*`)

### Level 3 - Extensible adapter framework

Any platform can be added by implementing the TypeScript `FormAdapter` interface (verbatim from `src/adapters/adapter-interface.ts`):

```ts
export interface FormAdapter {
  /** Stable adapter identifier, e.g. "google-forms". */
  id: string;
  /** Human-readable adapter name. */
  name: string;
  /** Adapter version (semver-ish) for logs and compatibility testing. */
  version: string;

  /** Return how confident this adapter is that the page is its platform. */
  detect(context: BrowserContext): Promise<DetectionResult>;

  /** Extract and normalize all questions of the currently visible section. */
  extractForm(context: BrowserContext): Promise<NormalizedForm>;

  /** Fill a single question with a normalized answer. */
  fillField(question: NormalizedQuestion, answer: NormalizedAnswer): Promise<FillResult>;

  /** Re-read the DOM and confirm the question is in the expected state. */
  validateField(question: NormalizedQuestion): Promise<ValidationResult>;

  /** Move to the next / previous section when the platform supports it. */
  navigate(direction: 'next' | 'previous'): Promise<NavigationResult>;

  /** Snapshot of the current interactive form state. */
  getFormState(): Promise<FormState>;

  /** Declare what this adapter can do on the target platform. */
  getCapabilities(): AdapterCapabilities;
}
```

See [ADAPTERS.md](./ADAPTERS.md) for the full authoring guide.

**Registry selection order:** Google Forms > Microsoft Forms > other registered adapters > generic. Selection uses detection confidence plus adapter priority, and a low-confidence platform detection can never silently take over from the generic engine (section 16).

## 3. Universal form detection and normalization

Detection workflow:

1. The user opens a form in a tab (or a session starts on the active tab).
2. The content script scans the page for interactive elements.
3. The platform is identified by running detection over all registered adapters (registry, section 16).
4. The winning adapter's `extractForm` produces a `NormalizedForm`.
5. The answer engine works exclusively on the normalized model; it never sees platform DOM.

The universal model (from `src/shared/types.ts`):

```ts
export interface FormOption {
  id: string;
  label: string;
  value?: string;
}

export interface NormalizedQuestion {
  id: string;
  title: string;
  description?: string;
  type: QuestionType;
  required: boolean;
  options?: FormOption[];
  constraints?: QuestionConstraints;
  locator: FieldLocator;
  /** Platform-specific metadata (e.g. Google Forms data-item-id, image URLs). */
  metadata?: Record<string, unknown>;
}

export interface FormSection {
  id: string;
  title?: string;
  questions: NormalizedQuestion[];
}

export interface NormalizedForm {
  id: string;
  platform: string;
  url: string;
  title?: string;
  description?: string;
  sections: FormSection[];
  capabilities: AdapterCapabilities;
}
```

The 20 normalized `QuestionType` values:

| | | | |
|---|---|---|---|
| `single_choice` | `multiple_choice` | `dropdown` | `short_text` |
| `long_text` | `email` | `phone` | `number` |
| `date` | `time` | `url` | `linear_scale` |
| `rating` | `ranking` | `likert` | `single_choice_grid` |
| `multiple_choice_grid` | `file_upload` | `address` | `unknown` |

Locators preserve platform metadata so adapters can re-find controls after re-renders: `FieldLocator` uses `css`, `xpath`, `aria`, `adapter` or `custom` strategies plus an opaque `metadata` record (for example Google Forms `data-item-id` values).

## 4. Core answering engine

Three execution modes, selected per session:

- **Non-AI:** answers come only from answer keys, memory and attached documents (fuzzy and keyword matching, no network calls).
- **AI:** answers are generated by the configured AI provider for questions that have no key/memory/document match.
- **Hybrid (default posture):** deterministic sources first; AI fills the gaps; every answer records which path produced it.

Answer keys are accepted in JSON, Markdown, YAML, CSV and TXT (plus free-form key-value lists and natural-language text that gets parsed into key-value pairs). Answer generation and form filling are **separate modules**: the engine produces `NormalizedAnswer` values, and the interaction layer writes them through the adapter. This separation is what keeps the engine platform-independent.

## 5. Answer key management

Matching ladder, cheapest first:

1. Exact question-text match
2. Case-insensitive match
3. Normalized match (punctuation, whitespace, decoration stripped; see `normalizeText` in `src/shared/utils.ts`)
4. Fuzzy match (word-level similarity; see `similarity` in `src/shared/utils.ts`, Fuse.js-backed search)
5. Synonym match
6. Semantic match via AI (embeddings or model judgement)
7. Contextual match via RAG over attachments

Every match retains: the **source** (answer key file, memory file, vector store, attachment, AI knowledge or manual entry), a **confidence** score (0..1) and the **original reference** (which key entry / snippet / chunk produced the answer). Matches below the session confidence threshold are marked `needsReview` instead of being silently accepted.

## 6. User memory and knowledge

FormPilot stores all user data locally (see [PRIVACY.md](./PRIVACY.md)). The storage layout:

```text
formpilot:/
  memory/          Markdown memory files (persistent facts about the user)
  answer_keys/     ingested answer key files
  attachments/     uploaded documents (PDF, DOCX, TXT, MD, CSV, JSON, YAML, XLSX)
  vector_store/    local embedding index for RAG (stored under the rag/ key prefix)
  settings/        provider configs, preferences
  logs/            session logs (redacted)
```

Concrete storage keys in the v0.1.0 implementation: `memory/<name>` for memory files, `answerKeys/<name>` for answer keys, `attachments/<sessionId>/index` for a session's attachment summaries, `rag/<namespace>/<chunkId>` for indexed chunks, `settings/session` for the panel settings draft and `session/current` for the active session snapshot.

- Memory files are plain Markdown; the built-in editor creates and edits them in the side panel.
- The user selects which memory files (and which answer keys) participate in a session; the engine never reads files the user has not selected.
- **No automatic persistence without user control:** FormPilot never writes answers, memory or inferred facts unless the user explicitly saves them.

## 7. AI providers

Cloud providers: OpenAI, Google Gemini, Anthropic, OpenRouter and any OpenAI-compatible endpoint (including custom self-hosted endpoints).

Local providers: Ollama, LM Studio, llama.cpp, vLLM.

The provider contract (`src/shared/types.ts`) exposes `chat`, optional `embed` and `testConnection`, with capabilities declared up front:

```ts
export interface ProviderCapabilities {
  text: boolean;
  vision: boolean;
  embeddings: boolean;
  structuredOutput: boolean;
}
```

- The system distinguishes **text-capable** from **vision-capable** models using these flags (never runtime probing); image questions are routed only to vision-capable providers.
- Requests support JSON-constrained output, temperature and token limits; every call has a timeout and retry policy (see `withTimeout` / `withRetry` in `src/shared/utils.ts`), with fallback to the next configured provider when a provider fails.
- Provider configurations (including API keys) are stored locally in `chrome.storage.local`; they never leave the device except in direct calls to the provider the user configured.

## 8. Attachments and RAG

Supported attachment formats: PDF, DOCX, TXT, MD, CSV, JSON, YAML, XLSX.

Pipeline: parse -> chunk (`chunkText` in `src/shared/utils.ts`) -> embed (via the configured provider, when available) -> store in the local vector store -> retrieve by relevance at question time. Every retrieved chunk carries source attribution (`RetrievedChunk.source`) that is visible to the user in the review interface.

Optional external vector databases (ChromaDB, Qdrant) can be configured in addition to the local store. FAISS and Milvus connectors are planned connectors in the same interface, not implemented today.

## 9. Prompting

Prompt configuration is hierarchical and composable (from `src/shared/messaging.ts`):

- **Global** prompt (default system prompt for all sessions)
- **Per-form** prompt (applies to one form/URL)
- **Per-section** prompt
- **Per-question** prompt overrides
- **Formatting** instructions
- Language, tone, answer length (`concise` | `normal` | `detailed`)
- **Source priority** (ordered preference among answer key, memory, vector store, attachments, general knowledge)
- **Fallback behavior** when no source yields an answer: `skip`, `ai` or `ask_user`

## 10. Interaction engine

The interaction engine (content script) drives real DOM controls. Its contract:

```ts
export interface FormInteraction {
  /** Detect interactive questions in the current view. */
  detectQuestions(): Promise<NormalizedQuestion[]>;
  /** Select an option of a choice question (radio, checkbox, custom listbox). */
  selectOption(question: NormalizedQuestion, option: FormOption): Promise<FillResult>;
  /** Type text into a text-like control. */
  enterText(question: NormalizedQuestion, text: string): Promise<FillResult>;
  /** Set a value programmatically (dates, numbers, controlled inputs). */
  setValue(question: NormalizedQuestion, value: string | string[] | number): Promise<FillResult>;
  /** Verify the control state matches the expected answer. */
  validate(question: NormalizedQuestion, answer: NormalizedAnswer): Promise<ValidationResult>;
  /** Move to the next page/section of a multi-step form. */
  goNext(): Promise<NavigationResult>;
  /** Move to the previous page/section when supported. */
  goPrevious(): Promise<NavigationResult>;
  /** Submit the form. */
  submit(): Promise<SubmissionResult>;
}
```

**Dynamic app support.** React, Angular and Vue applications re-render and keep state outside the DOM. The interaction engine therefore:

- dispatches real user-event sequences (input, keydown, keypress, input, change, blur) rather than mutating properties directly,
- observes DOM mutations and re-locates re-rendered fields through locators,
- waits for delayed rendering of conditionally shown questions,
- verifies state after interaction (a fill counts as successful only when the framework-registered value changed, not just the DOM attribute).

**Embedded forms.** Forms inside iframes are supported through the `all_frames` content script declaration: same-origin iframes are fully accessible; cross-origin iframes work within the permissions the browser grants. FormPilot never bypasses browser security boundaries.

**Custom controls.** Custom dropdowns, multi-selects and other widget controls are handled through (in order): accessibility detection (ARIA), adapter-specific handling, and user-taught manual element selection. The user can save a reusable custom selector mapping. When a control is genuinely unsupported, FormPilot **reports it as unsupported** instead of pretending it worked.

## 11. Navigation and submission

- The form is **re-scanned after each navigation**: multi-page forms are answered page by page, because conditional branching may reveal new questions.
- Submission modes:
  - **Manual (default).** FormPilot fills everything, then waits; the user reviews and clicks submit themselves.
  - **Automatic.** FormPilot submits after the configured conditions are met (e.g. all required questions answered and validated, review passed).
- FormPilot never bypasses CAPTCHAs, authentication walls, paywalls or any other anti-automation or access-control mechanism.

## 12. Side panel GUI

The side panel is organized into sections:

- **A. Detection and session status** - what form was detected, on which platform, with which adapter and confidence.
- **B. Execution mode** - non-AI / AI / hybrid and answer-source toggles (answer key, memory, vector store, attachments, general knowledge).
- **C. Answer keys** - import, list, select and delete answer key files.
- **D. Memory** - Markdown memory file editor and per-session memory selection.
- **E. Attachments and knowledge** - upload documents, inspect the chunk index and RAG settings.
- **F. AI provider and prompting** - provider configuration (cloud/local, model, endpoint, key) and the prompt hierarchy.
- **G. Question review** - live question cards (section 13).
- **H. Navigation and submission** - navigation policy, submission mode, and the session log.

Session controls: **start**, **pause**, **resume**, **stop**, **review** and **retry** (re-answer a single question). Session states flow through `idle -> detecting -> running -> (paused | awaiting_review) -> submitting -> done | error`.

## 13. Question review interface

Each question card shows:

- Question title and description
- Question type and section
- The normalized answer value (and selected option labels)
- Answer source (answer key / memory / vector store / attachment / AI knowledge / manual)
- Original reference (which key entry, memory snippet or chunk)
- Confidence score (0..1) and whether it is flagged for review
- Explanation (why this answer was chosen)
- Status: `pending`, `answered`, `failed`, `review` or `manual`
- Actions: accept, edit, re-answer (re-run matching), retry

## 14. Architecture layer diagram

```text
+-----------------------------------------------------------------------------------+
| Side Panel GUI (React)                                                            |
|  detection status | mode & sources | keys | memory | attachments | providers |      |
|  prompts | question review | navigation & submission | logs                        |
+----------------------------------------+------------------------------------------+
                                         |  Extension messages (typed protocol)
+----------------------------------------v------------------------------------------+
| Background Service Worker - Session Orchestrator                                  |
|  session lifecycle | confidence engine | provider calls | storage | logging        |
+----------------------------------------+------------------------------------------+
                                         |  Tab messages
+----------------------------------------v------------------------------------------+
| Platform Detector / Adapter Registry (content script)                              |
|  google-forms (p=100) > microsoft-forms (p=100) > ... > generic (p=10)             |
+----------+----------------------+----------------------+--------------------------+
           v                      v                      v
  Google Forms Adapter   Microsoft Forms Adapter   Generic Adapter
           +----------------------+----------------------+
                                  v
                       Normalization Layer
                                  |
                       Unified Form Model (NormalizedForm)
                                  v
                  Answer Engine (Non-AI / AI / Hybrid)
                                  |
              Context Engine (Answer Keys / Memory / Vector DB)
                                  v
                            Validation
                                  v
                       Interaction Layer (FormInteraction)
                                  v
                         Navigation (re-scan)
                                  v
                    Submission (manual by default)
```

## 15. Extension structure

```text
src/
  background/    service worker: session orchestration, storage, provider calls
  content/       content script entry: DOM scanning, detection, interaction engine
  adapters/      platform adapters + registry
    google-forms/
    microsoft-forms/
    generic/
  answering/     answer engine: matching ladder, confidence, modes
  providers/     AI provider interface + cloud/local implementations
  knowledge/     answer keys, memory, attachments, vector store adapters
  storage/       chrome.storage.local persistence (KeyValueStore)
  navigation/    multi-page form navigation and re-scanning
  submission/    manual/automatic submission control
  validation/    answer and field validation
  ui/            side panel (React): components, hooks, state, styles
  shared/        types, messaging protocol, logging, utilities
tests/           unit and integration tests (Vitest, jsdom)
```

The full, current file tree is in the [README](../README.md).

## 16. Adapter registry selection rules

From `src/adapters/adapter-registry.ts`:

1. All registered adapters run `detect` in parallel (failures degrade to `detected: false`).
2. Adapters that did not detect a form are dropped.
3. Platform adapters (priority >= `PLATFORM_PRIORITY` = 100) must reach `PLATFORM_CONFIDENCE_THRESHOLD` (0.7) or they are skipped. The generic adapter (priority 10) is exempt: it is the fallback, not a platform claimant.
4. Remaining candidates are sorted by confidence, ties broken by priority.
5. If nothing detects a form, there is no form to answer; the session reports that instead of guessing.
6. A low-confidence platform detection **never** silently takes over from the generic engine.

Built-in registration order: Google Forms (100), Microsoft Forms (100), generic (10).

## 17. Compatibility matrix

| Platform | Priority | Strategy |
|---|---|---|
| Google Forms | P0 | Dedicated adapter, full feature support |
| Microsoft Forms | P0 | Dedicated adapter, full feature support |
| Generic HTML forms | P0 | Universal generic engine |
| Typeform | P1 | Planned dedicated adapter |
| Jotform | P1 | Planned dedicated adapter |
| SurveyMonkey | P1 | Planned dedicated adapter |
| Zoho Forms | P1 | Planned dedicated adapter |
| Formstack | P1 | Planned dedicated adapter |
| Tally | P1 | Planned dedicated adapter |
| Other platforms | P2 | Generic engine and/or community plugins |

Legend: **P0** = core targets for v1.0. **P1** = supported via dedicated adapters after v1.0. **P2** = best-effort via the generic engine or third-party plugins; never advertised as fully compatible.

Rule: FormPilot does not advertise unsupported integrations as fully compatible. See [COMPATIBILITY.md](./COMPATIBILITY.md) for the detailed matrix and current status.

## 18. Generic compatibility limits

Definitions:

- **Supported:** native controls and ARIA-compliant widgets; the full answer-fill-validate cycle works.
- **Partially supported:** detection and answering work, but some interaction requires user assistance (manual element selection, custom selector mapping).
- **Unsupported:** the control cannot be driven reliably; FormPilot reports it and the user handles it manually.

Common limitations:

- CAPTCHA and bot-detection challenges (never bypassed)
- Login walls and authenticated sessions FormPilot does not control
- Cross-origin iframe boundaries beyond what browser permissions allow
- Canvas-rendered controls with no DOM representation
- Third-party automation restrictions (sites that prohibit automation in their terms)
- Encrypted or obfuscated widgets
- Forms whose structure changes unpredictably mid-session
- Upload workflows that require proprietary drag-and-drop or external pickers

Policy: FormPilot never bypasses security controls, bot detection or access restrictions. When it cannot proceed, it says so.

## 19. Logging

Every log entry (`src/shared/logging.ts`) carries: session id, platform, adapter id + adapter version, question id, action, result, error details and timestamp. Failure categories: `detection`, `extraction`, `answer`, `matching`, `field_interaction`, `validation`, `navigation`, `submission`, `other`.

Secrets are redacted before anything is written: keys that look like `api-key`, `authorization`, `token`, `secret`, `password`, `credential`, `cookie` and token-shaped values (`sk-...`, `ghp_...`, `Bearer ...`) are replaced with `[REDACTED]`.

## 20. Testing strategy

- **Per-platform suites** for Google Forms and Microsoft Forms adapters, plus the generic engine.
- **Generic fixtures** covering: native controls, React-rendered forms, Angular-rendered forms, Vue-rendered forms, ARIA-only controls, embedded (iframe) forms, multi-page/wizard forms, dynamically added questions and unusual label patterns.
- **Cross-platform equivalence:** the same answering pipeline applied to equivalent Google Forms, Microsoft Forms and generic fixtures must produce the same normalized answers.
- **Test quality ladder:** unit tests (pure modules), adapter integration tests (fixtures + DOM via jsdom), browser integration tests (extension loaded in Chrome), end-to-end tests (full workflows), and regression tests backed by synthetic fixtures.

Unit tests live in `tests/` and run with `npm test` (Vitest + jsdom).

## 21. Roadmap

| Phase | Scope | Status |
|---|---|---|
| 1 - Universal core + Google Forms | Universal form model, adapter registry, generic engine skeleton, Google Forms adapter | Done (v0.1.0) |
| 2 - Microsoft Forms | Microsoft Forms adapter incl. dynamic React rendering | Done |
| 3 - AI / hybrid | AI and hybrid modes, cloud + local providers, confidence engine | Done |
| 4 - Knowledge and RAG | Answer keys (5 formats), Markdown memory, attachments, vector store, retrieval | Done |
| 5 - Universal compatibility | Accessibility-based detection, SPA navigation, iframes within permissions | Partial |
| 6 - Advanced automation | Scheduling, bulk sessions, more first-class adapters | Planned |

## 22. Definition of Done

v1.0 release criteria. "v0.1.0" marks what is already implemented in the current 0.1.0 code drop.

| # | Criterion | Status |
|---|---|---|
| 1 | Google Forms adapter covers all question types incl. grids, scales, sections, branching, "Other", image questions | v0.1.0 |
| 2 | Microsoft Forms adapter covers rating, ranking, Likert, date, file upload, branching, React rendering | v0.1.0 |
| 3 | Generic engine handles native inputs, textareas, selects, radios, checkboxes, buttons, pickers | v0.1.0 |
| 4 | Generic engine handles ARIA controls, custom dropdowns and multi-selects, or reports unsupported | v0.1.0 (partial) |
| 5 | NormalizedForm / NormalizedQuestion / FormOption model with 20 question types | v0.1.0 |
| 6 | Locators preserve platform metadata across re-renders | v0.1.0 |
| 7 | Adapter registry with Google > Microsoft > other > generic ordering and confidence gate | v0.1.0 |
| 8 | Three execution modes (non-AI / AI / hybrid) | v0.1.0 |
| 9 | Answer keys parse from JSON, Markdown, YAML, CSV, TXT, key-value and natural language | v0.1.0 |
| 10 | Matching ladder: exact, case-insensitive, normalized, fuzzy, synonym, semantic, RAG | v0.1.0 |
| 11 | Every match records source, confidence and original reference | v0.1.0 |
| 12 | Markdown memory editor with per-session selection; no automatic persistence | v0.1.0 |
| 13 | Storage layout: memory/, answer_keys/, attachments/, vector_store/, settings/, logs/ | v0.1.0 |
| 14 | Answer generation and form filling are separate modules | v0.1.0 |
| 15 | Cloud providers: OpenAI, Gemini, Anthropic, OpenAI-compatible/custom endpoints | v0.1.0 |
| 16 | Local providers: Ollama, LM Studio, llama.cpp, vLLM | v0.1.0 |
| 17 | Provider capabilities (text/JSON/vision/embeddings), timeouts, retries, fallback; text vs vision distinction | v0.1.0 |
| 18 | Attachments: PDF, DOCX, TXT, MD, CSV, JSON, YAML, XLSX | v0.1.0 |
| 19 | RAG: chunking, embedding, retrieval, visible source attribution; optional ChromaDB/Qdrant | v0.1.0 |
| 20 | Prompt hierarchy: global, per-form, per-section, per-question + formatting/language/tone/length/priority/fallback | v0.1.0 |
| 21 | Dynamic app support: React/Angular/Vue, SPA navigation, DOM mutation observation, state verification | v0.1.0 (partial) |
| 22 | Embedded forms: same-origin iframes and cross-origin within permissions; no security bypass | v0.1.0 (partial) |
| 23 | Navigation re-scan + manual (default) and automatic submission; no CAPTCHA/access-control bypass | v0.1.0 |
| 24 | Side panel GUI sections A-H with start/pause/resume/stop/review/retry controls | v0.1.0 |
| 25 | Structured logging with redaction; per-platform and cross-platform equivalence test suites | v0.1.0 |

Items marked partial (4, 21, 22) are the focus of Phase 5; the FAISS/Milvus vector store connectors, scheduling and bulk automation are Phase 6.

## 23. Final vision

The 12-step workflow:

1. Open the target form in a tab.
2. Open the FormPilot side panel.
3. FormPilot detects the form and identifies the platform.
4. Choose the execution mode (non-AI / AI / hybrid).
5. Provide answer keys (JSON/Markdown/YAML/CSV/TXT) if any.
6. Select memory files and upload attachments if any.
7. Configure the AI provider and prompts if using AI.
8. Start the session.
9. FormPilot extracts, answers, fills, validates and navigates page by page.
10. Review the question cards; edit, re-answer or accept as needed.
11. Submit manually (default) or let automatic submission finish the job.
12. Inspect the session log; save anything worth persisting back to memory.

**Success criterion:** the same engine, with the same answer keys, the same memory, the same AI configuration and the same workflow, answers a Google Form, a Microsoft Form and an unrelated website's form. Only the platform adapter changes.

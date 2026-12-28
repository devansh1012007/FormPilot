# FormPilot

Universal AI-powered online form automation - a Chrome/Chromium extension (Manifest V3, TypeScript strict, React side panel) that detects, answers, fills, navigates, validates and optionally submits online forms across platforms with one answering engine.

[![CI](https://github.com/devansh1012007/FormPilot/actions/workflows/ci.yml/badge.svg)](https://github.com/devansh1012007/FormPilot/actions/workflows/ci.yml)
[![Release](https://img.shields.io/badge/release-v0.1.0-blue)](https://github.com/devansh1012007/FormPilot/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

## What it does

FormPilot automates filling online forms:

- **Detects** the form on the active tab and identifies the platform (Google Forms, Microsoft Forms, or a generic web form).
- **Answers** every question using one platform-independent engine fed by your answer keys, your memory, your documents and (optionally) an AI provider.
- **Fills** the real DOM controls with proper user-event sequences, so framework-rendered forms (React, Angular, Vue) actually register the values.
- **Navigates** multi-page forms, re-scanning after every hop because conditional branching may reveal new questions.
- **Validates** every answer against constraints and re-reads the DOM to confirm the value stuck.
- **Submits** - only when you choose to. Manual submission is the default; automatic submission happens only after the conditions you configure.

The design rule: the answering engine is universal. Platform-specific code (detection, extraction, interaction, validation, navigation) lives behind adapters, so switching platforms never changes your answer keys, memory, AI configuration or workflow.

## Features

- **Three execution modes:** non-AI (keys, memory and documents only), AI (provider-generated answers), hybrid (deterministic sources first, AI fills the gaps).
- **Five answer sources:** answer keys, Markdown memory, vector store (RAG), attachments and AI knowledge - toggled per session.
- **Answer keys in JSON, Markdown, YAML, CSV and TXT** (plus free-form key-value and natural-language input).
- **Markdown memory:** editable `Key: value` memory files (with `## Section` scoping) that persist facts about you locally.
- **Retrieval-augmented answering:** attachments are parsed, chunked, embedded and searched with relevance ranking; every retrieved chunk carries visible source attribution.
- **Cloud and local AI providers:** OpenAI, Gemini, Anthropic, OpenAI-compatible/OpenRouter/custom endpoints, plus local Ollama, LM Studio, llama.cpp and vLLM servers.
- **Adapter registry with confidence gating:** Google Forms and Microsoft Forms adapters must beat a 0.7 detection confidence before taking over; otherwise the generic engine handles the page - a low-confidence platform detection never silently wins.
- **Live question review:** every question gets a card with the answer, its source, its original reference, confidence and an explanation; anything below your threshold is flagged for review.
- **Manual-by-default submission:** FormPilot refuses to bypass CAPTCHAs or anti-automation protections, and never auto-submits unless you explicitly configure it.

## Architecture

```text
+--------------------------------------------------------------------------------+
| Side Panel GUI (React)                                                         |
+---------------------------------------+----------------------------------------+
                                        |
                 Session Orchestrator (background service worker)
                                        |
                    Platform Detector / Adapter Registry
                                        |
             +--------------------------+--------------------------+
             |                          |                          |
      Google Forms adapter     Microsoft Forms adapter      Generic adapter
      (dedicated, p=100)       (dedicated, p=100)           (any HTML form, p=10)
             +--------------------------+--------------------------+
                                        |
                              Normalization Layer
                                        |
                       Unified Form Model (NormalizedForm)
                                        |
                    Answer Engine (Non-AI / AI / Hybrid)
                                        |
            Context Engine (Answer Keys / Memory / Vector DB)
                                        |
                                  Validation
                                        |
                             Interaction Layer
                                        |
                          Navigation (re-scan after each hop)
                                        |
                        Submission (manual by default)
```

Deep dive: [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) - module walkthrough, data flow, the normalization contract and the full message protocol.

## Quick start (developers)

Prerequisites: Node.js 18+ (20 recommended), npm, Chrome/Chromium 116+.

```bash
git clone https://github.com/devansh1012007/FormPilot.git
cd FormPilot
npm install
npm run build
```

Then load it into Chrome:

1. Open `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked**
4. Select the `dist/` directory

To just try it out, grab the `formpilot-vX.Y.Z.zip` from the [Releases](https://github.com/devansh1012007/FormPilot/releases) page instead - CI builds the same artifact on every push (the `formpilot-dist` workflow artifact) and every release tag.

## Usage walkthrough

1. Open the form you want to fill in a Chrome tab.
2. Open the FormPilot side panel from the toolbar.
3. FormPilot detects the form; the detection panel shows the platform, the adapter and its confidence.
4. Choose the execution mode: non-AI, AI or hybrid.
5. Import answer keys if you have them (JSON, Markdown, YAML, CSV or TXT).
6. Select the memory files to use for this session; upload attachments (PDF, DOCX, spreadsheets, ...) if you want RAG over your documents.
7. Configure the AI provider (cloud or local) and the prompt hierarchy (global, per-form, per-section, per-question) if you use AI.
8. Set navigation and submission policies. Submission is manual by default; keep it that way until you trust a workflow.
9. Press start. FormPilot answers, fills and validates question by question.
10. Watch the review cards: every answer shows its source, original reference, confidence and explanation. Edit or re-answer anything flagged for review.
11. Navigate page by page - FormPilot re-scans after each hop and picks up conditional questions.
12. Submit: click the form's own submit button yourself (default), or let configured automatic submission finish the job. Inspect the session log afterwards.

## Project structure

```text
formpilot/
  public/
    manifest.json               MV3 manifest (side panel, all-frames content script)
    icons/
  src/
    adapters/                   platform adapters + registry
      adapter-interface.ts      FormAdapter contract
      adapter-registry.ts       detection, 0.7 confidence gate, selection order
      index.ts                   createDefaultRegistry()
      google-forms/             detector, parser, filler, validator, navigator, dom-helpers, context-store
      microsoft-forms/          detector, parser, filler, validator, navigator, dom-helpers, context
      generic/                  generic-detector, generic-parser, generic-filler
    answering/                  the platform-independent answer engine
      matching.ts               the matching ladder (exact -> ... -> RAG)
      non-ai-engine.ts          keys/memory/documents only
      ai-engine.ts              provider-generated answers
      hybrid-engine.ts          deterministic first, AI fills the gaps
      confidence-engine.ts      scoring + review threshold
      answer-key-parser.ts      JSON/MD/YAML/CSV/TXT/key-value parsing
      answer-orchestrator.ts    per-question AnswerContext assembly
    background/
      service-worker.ts         MV3 entry; the only chrome.* boundary
      session-manager.ts        one session's lifecycle state machine
    content/
      content-entry.ts          IIFE content script entry
      dom-scanner.ts            element + label discovery
      accessibility-scanner.ts  ARIA widget detection
      interaction-engine.ts     event-sequence fills + verification
      mutation-observer.ts      re-render and dynamic question handling
    knowledge/
      markdown-memory.ts        Markdown memory files
      document-parser.ts        PDF/DOCX/XLSX/CSV/JSON/YAML/MD/TXT parsing
      attachment-manager.ts     per-session attachment indexing
      retrieval-engine.ts       RAG chunking, embedding, keyword fallback
      vector-adapters/          local store, Chroma, Qdrant
    navigation/
      navigation-manager.ts     NAVIGATE + mandatory re-extract
    providers/
      provider-interface.ts     LLMProvider contract
      provider-registry.ts     config persistence + factories + connection tests
      openai.ts openai-compatible.ts gemini.ts anthropic.ts
      local-inference.ts        Ollama, LM Studio, llama.cpp, vLLM
      http.ts                   shared fetch plumbing (timeouts, retries, redaction)
    storage/
      storage-manager.ts        chrome.storage.local adapter + session snapshots
    submission/
      submission-controller.ts  preflight + CAPTCHA refusal policy
    validation/
      answer-validator.ts       platform-independent answer checks
    ui/                         the side panel (React)
      sidepanel.html main.tsx App.tsx
      components/              Detection, ExecutionMode, AnswerSources, MemoryFiles,
                                Provider, PromptEditor, Navigation, Submission,
                                QuestionReviewCard/List, ControlBar, StatusBar
      hooks/                    useDetection, useSession
      lib/                     bridge (no-throw messaging + storage), display helpers
      state/                   SessionContext (pure reducer), defaults
      styles/
    shared/
      types.ts                  the universal form model (20 question types)
      messaging.ts              typed message protocol + SessionConfig
      logging.ts                context-bound logger + secret redaction
      utils.ts                  normalizeText, similarity, chunkText, timeouts, retries
  tests/                        Vitest suites mirroring src/ (jsdom)
    adapters/ answering/ background/ content/ knowledge/ providers/ shared/ storage/ ui/
    fixtures/                   google-forms/, microsoft-forms/, generic/ HTML fixtures
  docs/
  .github/                      CI, release workflow, issue/PR templates, Dependabot
```

## Testing

```bash
npm test          # Vitest suite (jsdom), mirrors the src/ layout in tests/
npm run typecheck # strict TypeScript, no emit
```

HTML fixtures live in `tests/fixtures/`: `google-forms/` (basic, advanced), `microsoft-forms/` (basic, advanced) and `generic/` (native-form, aria-controls, controlled-form). Adapter and content-script tests run against these fixtures in jsdom - no browser required for the unit suite.

## Roadmap

| Phase | Scope | Status |
|---|---|---|
| 1 - Universal core + Google Forms | universal form model, adapter registry, generic engine, Google Forms adapter | Done in v0.1.0 |
| 2 - Microsoft Forms | Microsoft Forms adapter incl. dynamic React rendering | Done |
| 3 - AI / hybrid | AI + hybrid modes, cloud + local providers, confidence engine | Done |
| 4 - Knowledge & RAG | answer keys (5 formats), Markdown memory, attachments, vector store, retrieval | Done |
| 5 - Universal compatibility | accessibility scanner, SPA support, iframes within permissions | Partial |
| 6 - Advanced automation | scheduling, bulk sessions, more first-class adapters | Planned |

## Compatibility

| Platform | Priority | Strategy | Status |
|---|---|---|---|
| Google Forms | P0 | Dedicated adapter | Implemented |
| Microsoft Forms | P0 | Dedicated adapter | Implemented |
| Generic HTML forms | P0 | Universal generic engine | Implemented (Phase 5 hardening in progress) |
| Typeform, Jotform, SurveyMonkey, Zoho Forms, Formstack, Tally | P1 | Planned dedicated adapters | Not implemented - generic engine only |
| Everything else | P2 | Generic engine / plugins | Best effort |

Full matrix, engine limits and the supported/partial/unsupported definitions: [docs/COMPATIBILITY.md](./docs/COMPATIBILITY.md). FormPilot does not advertise unsupported integrations as fully compatible, and never bypasses CAPTCHAs or access controls.

## Documentation

- [Product specification](./docs/PRODUCT-SPEC.md) - the authoritative spec
- [Architecture](./docs/ARCHITECTURE.md) - modules, data flow, message protocol
- [Adapter guide](./docs/ADAPTERS.md) - how to write a platform adapter
- [Compatibility](./docs/COMPATIBILITY.md) - platform matrix and limits
- [Privacy](./docs/PRIVACY.md) - local-first storage, no telemetry
- [Security](./docs/SECURITY.md) - reporting, key handling, redaction

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the development setup, scripts, test expectations, commit style and the PR checklist. Adapter contributions should start with [docs/ADAPTERS.md](./docs/ADAPTERS.md).

## License

[MIT](./LICENSE)

## Job application mode

FormPilot includes a resume-aware workflow for job applications. Import one PDF, DOCX, TXT or Markdown resume per target role in the side panel, enable **Resume-aware job application mode**, then start a session on the application page. FormPilot reads the visible job requirements, selects the closest saved profile using your configured model (with local keyword matching as a fallback), grounds responses in the selected resume, and can attach the original resume to Resume/CV file inputs.

Intermediate form sections can be navigated automatically where the active adapter supports them. Job application sessions always stop for review and never click the final Submit button. Work authorization, compensation, visa/sponsorship, legal, demographic and other applicant declarations are left for you to answer. Login, email/OTP verification and CAPTCHA gates trigger a Brave notification; FormPilot does not bypass them.

**Privacy:** resume files and extracted text are stored in local extension storage. When job mode is enabled, extracted resume text and visible job-page context are sent to the configured inference provider for role matching and answers. Review that provider's data policies before using a cloud model.

See [Job Application Mode](docs/JOB-APPLICATION-MODE.md) for setup, behavior, privacy and compatibility limits.

### OpenRouter

OpenRouter is a dedicated provider option. Select **OpenRouter**, enter your API key and a model ID such as `openai/gpt-4o-mini`. FormPilot uses `https://openrouter.ai/api/v1` automatically.

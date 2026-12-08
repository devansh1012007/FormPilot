# FormPilot Compatibility

Which platforms work, how well, and where the hard limits are. The product-wide rule: FormPilot does not advertise unsupported integrations as fully compatible.

## Compatibility matrix

| Platform | Priority | Strategy | Status |
|---|---|---|---|
| Google Forms | P0 | Dedicated adapter | Implemented in v0.1.0 |
| Microsoft Forms | P0 | Dedicated adapter | Implemented in v0.1.0 |
| Generic HTML forms | P0 | Universal generic engine | Implemented in v0.1.0 (core controls); accessibility/SPA edge cases in progress (Phase 5) |
| Typeform | P1 | Planned dedicated adapter | Not implemented - falls back to the generic engine |
| Jotform | P1 | Planned dedicated adapter | Not implemented - falls back to the generic engine |
| SurveyMonkey | P1 | Planned dedicated adapter | Not implemented - falls back to the generic engine |
| Zoho Forms | P1 | Planned dedicated adapter | Not implemented - falls back to the generic engine |
| Formstack | P1 | Planned dedicated adapter | Not implemented - falls back to the generic engine |
| Tally | P1 | Planned dedicated adapter | Not implemented - falls back to the generic engine |
| Other platforms | P2 | Generic engine and/or community plugins | Best effort |

Priority legend:

- **P0** - core targets for v1.0; first-class support, tested in CI.
- **P1** - dedicated adapters planned after v1.0; until then these sites run through the generic engine with no guarantees.
- **P2** - anything else on the web: the generic engine attempts detection, but FormPilot never claims full compatibility.

P1 platforms listed without an adapter are **not** advertised as supported: they get generic-engine treatment only.

## What the dedicated adapters cover

### Google Forms (P0, implemented)

All standard question types (short answer, paragraph, multiple choice, checkboxes, dropdown, linear scale, multiple-choice grid, checkbox grid, date, time, file upload), sections and section navigation, conditional branching, the "Other" option with free text, image questions, required-field detection and validation.

### Microsoft Forms (P0, implemented)

Choice, text, rating, ranking, Likert, date and file-upload questions, branching, and the dynamically React-rendered live-form DOM (re-locating controls after re-renders instead of caching stale nodes).

## Current implementation status of the generic engine

What the generic engine (Level 2) handles in v0.1.0:

- **Native controls:** `input` (text, number, email, telephone, URL, date, time, file), `textarea`, `select`, radio buttons, checkboxes, and button groups; label resolution via aria attributes, label associations, legends, titles, placeholders, table headers, preceding-text heuristics and data attributes.
- **ARIA controls:** widget roles (`listbox`, `option`, `radio`, `checkbox`, `textbox`, `combobox`) are detected and driven like their native equivalents.
- **Controlled React inputs:** fills go through full user-event sequences (keydown/keypress/input/change/blur) so framework-registered state updates, not just DOM attributes; the fill is verified by re-reading after the events settle. Angular and Vue get the same treatment; SPA edge cases are still being hardened (Phase 5).
- **Wizard navigation heuristics:** multi-step forms are detected via next/previous buttons and pagination markers; the form is re-scanned after every navigation because later pages may reveal conditional questions.
- **Embedded forms:** the content script is declared with `all_frames: true` in the manifest, so forms inside same-origin iframes are scanned and driven; cross-origin frames work only within what browser permissions allow - FormPilot never bypasses those boundaries.

In progress (Phase 5): broader accessibility-based detection of custom widgets, manual element selection with reusable custom selector mappings, and delayed/dynamic rendering waits. Unsupported controls are reported as unsupported, not silently mishandled.

## Generic compatibility limits

Definitions used throughout the project:

- **Supported:** native and ARIA-compliant controls where the full answer-fill-validate cycle works.
- **Partially supported:** detection and answering work, but interaction requires user assistance (manual element selection or a custom selector mapping).
- **Unsupported:** the control cannot be driven reliably; FormPilot reports it and the user completes it manually.

Common limitations:

- **CAPTCHA and bot detection** - never bypassed, no exceptions.
- **Authentication walls** - forms behind logins FormPilot does not control are out of scope.
- **Cross-origin iframe boundaries** - limited to what the browser permits; no bypass.
- **Canvas-rendered controls** - no DOM representation to interact with.
- **Third-party automation restrictions** - if a site's terms prohibit automation, FormPilot does not override them; users are responsible for where they run it.
- **Encrypted or obfuscated widgets** - cannot be interpreted.
- **Dynamically changing structure** - forms that mutate unpredictably mid-session can desync; the engine re-scans, but guarantees are impossible.
- **Upload workflows** - proprietary drag-and-drop targets and external pickers are not driven.

Policy: FormPilot never bypasses security controls, bot detection or access restrictions. When it cannot proceed, it reports the failure in the session log and marks the question for manual handling.

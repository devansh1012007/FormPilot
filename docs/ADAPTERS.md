# Writing a Platform Adapter

FormPilot supports new form platforms through adapters. An adapter owns everything platform-specific - detection, question extraction, filling, validation, navigation - while answering stays in the platform-independent engine. This guide explains the contract, the registry rules and the testing expectations.

The authoritative contract is `src/adapters/adapter-interface.ts`.

## The FormAdapter interface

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

Method-by-method expectations:

| Method | Must do | Must never do |
|---|---|---|
| `detect` | Return `detected` plus a `confidence` in 0..1 for the current page | Interact with the page, mutate DOM, or claim a page it does not own |
| `extractForm` | Return the visible section's questions as `NormalizedQuestion[]` with stable ids and locators | Answer questions, cache DOM nodes for later reuse, block on network |
| `fillField` | Dispatch real user-event sequences and verify the value stuck (`verified: true` in `FillResult` when re-read) | Set `.value` directly on framework-controlled inputs without the event sequence, or report success without checking |
| `validateField` | Re-read the DOM and confirm the control state matches the expected answer | Trust the previous fill result |
| `navigate` | Trigger the platform's next/previous control and report `formChanged` | Assume the same questions remain visible |
| `getFormState` | Report answered/required counts and can-go-next/previous/submit flags | Submit the form |
| `getCapabilities` | Declare supported features truthfully | Advertise capabilities the platform lacks |

## Registering the adapter

Registration happens in `src/adapters/index.ts`, which assembles the default registry:

```ts
export function createDefaultRegistry(): AdapterRegistry {
  const registry = new AdapterRegistry();
  registry.register({ adapter: googleFormsAdapter, priority: PLATFORM_PRIORITY });
  registry.register({ adapter: microsoftFormsAdapter, priority: PLATFORM_PRIORITY });
  registry.register({ adapter: genericAdapter, priority: GENERIC_PRIORITY });
  return registry;
}
```

`AdapterRegistration` is the adapter plus its selection priority:

```ts
export interface AdapterRegistration {
  adapter: FormAdapter;
  /** Platform adapters use 100, generic fallback uses a low priority. */
  priority: number;
}
```

## Priority and confidence rules

The registry (src/adapters/adapter-registry.ts) selects an adapter per page:

- `PLATFORM_PRIORITY` = 100. Use it for every dedicated platform adapter.
- `GENERIC_PRIORITY` = 10. Reserved for the generic fallback engine.
- `PLATFORM_CONFIDENCE_THRESHOLD` = 0.7. A platform adapter whose `detect` returns confidence below this is skipped - a low-confidence platform detection must never silently take over from the generic engine.
- Selection sorts by confidence first, then by priority as a tiebreaker (within 0.001).
- Detection failures inside an adapter degrade to `detected: false`; they never break the session.
- If nothing detects a form, the registry returns null and the session reports "no form detected".

Practical guidance: detect on cheap, stable signals (origin/hostname, well-known DOM markers, platform data attributes), and reserve confidence 0.9+ for exact-origin matches such as `docs.google.com/forms`.

## Versioning

The `version` field is semver-ish (e.g. `1.2.0`) and travels with every log entry (`adapterId` + `adapterVersion` in `LogEntry`). Bump it whenever you change extraction or filling behavior, because users' bug reports and compatibility tests reference it.

## Declaring capabilities

`getCapabilities()` returns `AdapterCapabilities`:

```ts
export interface AdapterCapabilities {
  navigation: boolean;
  previousNavigation: boolean;
  conditionalQuestions: boolean;
  fileUpload: boolean;
  submission: boolean;
  validation: boolean;
  imageQuestions: boolean;
  dynamicQuestions: boolean;
}
```

The engine and UI read these flags to decide what to offer: whether navigation controls are enabled, whether review-before-submit is required, whether image questions can be routed to vision-capable providers, and whether the form is re-scanned after mutations. Never hard-code platform checks outside the adapter - declare the capability here instead.

## Normalization contract

Everything `extractForm` returns must be expressed in the shared model from `src/shared/types.ts`:

- Map every platform question type to one of the 20 `QuestionType` values; use `unknown` only as a last resort (the review card will show it as unsupported).
- Give every question a stable `id` and a `locator` that survives re-renders (prefer platform data attributes via the `adapter` strategy with `metadata`).
- Put platform-specific details (image URLs, item ids, custom payloads) in `metadata`, never in `title`.
- Set `required`, `options` and `constraints` accurately - the validation layer and automatic submission conditions depend on them.

## Testing your adapter

- Unit tests live in `tests/` and run with `npm test` (Vitest + jsdom). Importantly, `BrowserContext.getDocument()` lets you test against a fixture DOM without Chrome.
- Store HTML fixtures under `tests/fixtures/<platform>/` (for example `tests/fixtures/google-forms/*.html`) - see the testing strategy in the [product spec](./PRODUCT-SPEC.md#20-testing-strategy).
- Cover at minimum: detection positive/negative cases, every supported question type's extraction, fill + verify for controlled inputs, validation, and navigation with `formChanged` reporting.
- Cross-platform equivalence: for the same logical form, your adapter's normalized output should match the generic engine's - same questions, same types, same answers.

## Checklist before enabling an adapter as first-class

- [ ] Detection is confident (>= 0.7) on real pages of the platform and low on everything else
- [ ] All question types the platform offers are extracted or explicitly mapped to `unknown`
- [ ] `fillField` verifies values stuck (framework state, not just DOM attributes) on re-rendered controls
- [ ] `validateField` re-reads the DOM independently
- [ ] `navigate` reports `formChanged` and the session re-scans afterwards
- [ ] Capabilities are declared truthfully and the UI degrades gracefully when a flag is false
- [ ] Fixtures cover the happy path plus at least one broken/dynamic page
- [ ] Unit tests pass (`npm test`) and typecheck is clean (`npm run typecheck`)
- [ ] `version` is set and every log line carries it
- [ ] Manual smoke test in Chrome against a live form of the platform, documented in the PR

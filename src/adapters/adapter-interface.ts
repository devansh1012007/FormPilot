/**
 * The standard interface every platform adapter implements. Platform-specific
 * code handles detection, question extraction, control interaction, validation
 * and navigation; answering stays entirely platform-independent.
 */
import type {
  AdapterCapabilities,
  BrowserContext,
  DetectionResult,
  FillResult,
  FormState,
  NavigationResult,
  NormalizedAnswer,
  NormalizedForm,
  NormalizedQuestion,
  ValidationResult,
} from '../shared/types';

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

/** A registered adapter plus its selection priority. */
export interface AdapterRegistration {
  adapter: FormAdapter;
  /** Platform adapters use 100, generic fallback uses a low priority. */
  priority: number;
}

/**
 * Central panel state: a pure reducer holding detection info, session
 * progress, live question updates, the settings draft and cached lists,
 * exposed through React context. The reducer is component-free so it can be
 * unit tested directly.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  useRef,
  type Dispatch,
  type ReactNode,
} from 'react';
import type {
  DetectionResult,
  NormalizedAnswer,
  NormalizedForm,
  NormalizedQuestion,
  ProviderConfig,
} from '../../shared/types';
import type {
  AnswerKeySummary,
  SessionConfig,
  SessionProgress,
} from '../../shared/messaging';
import { makeDefaultSessionConfig, mergeSessionConfig, type StorableSessionConfig } from './defaults';
import { panelStorage, SETTINGS_STORAGE_KEY } from '../lib/bridge';

/** Lifecycle status of a question in the review list. */
export type QuestionStatus = 'pending' | 'answered' | 'failed' | 'review' | 'manual';

/** Payload of the QUESTION_UPDATE runtime message. */
export interface QuestionUpdatePayload {
  question: NormalizedQuestion;
  answer?: NormalizedAnswer;
  status: QuestionStatus;
}

/** One entry of the live question review list. */
export interface QuestionUpdateEntry {
  question: NormalizedQuestion;
  answer?: NormalizedAnswer;
  status: QuestionStatus;
}

/** Derived, human-readable info about the detected form. */
export interface FormInfo {
  title: string | null;
  sectionTitle: string | null;
  questionCount: number;
  capabilities: NormalizedForm['capabilities'] | null;
  adapterVersion: string | null;
}

/** Complete panel state. */
export interface PanelState {
  detection: DetectionResult | null;
  form: NormalizedForm | null;
  formInfo: FormInfo;
  progress: SessionProgress | null;
  questionUpdates: Record<string, QuestionUpdateEntry>;
  /** Insertion order of question ids, for stable list rendering. */
  questionOrder: string[];
  settings: SessionConfig;
  providers: ProviderConfig[];
  answerKeys: AnswerKeySummary[];
  detecting: boolean;
}

/** Actions handled by the panel reducer. */
export type PanelAction =
  | { type: 'SESSION_UPDATE'; payload: SessionProgress }
  | { type: 'SESSION_ENDED'; payload: SessionProgress }
  | { type: 'QUESTION_UPDATE'; payload: QuestionUpdatePayload }
  | { type: 'SET_DETECTION'; detection: DetectionResult | null; form: NormalizedForm | null }
  | { type: 'SET_SETTINGS'; settings: SessionConfig }
  | { type: 'PATCH_SETTINGS'; patch: Partial<SessionConfig> }
  | { type: 'SET_PROVIDERS'; providers: ProviderConfig[] }
  | { type: 'SET_ANSWER_KEYS'; keys: AnswerKeySummary[] }
  | { type: 'SET_DETECTING'; detecting: boolean }
  | { type: 'RESET_SESSION' };

/**
 * Derive the displayable form info (title, section, counts, capabilities)
 * from a detection result and an optional normalized form.
 */
export function deriveFormInfo(
  detection: DetectionResult | null,
  form: NormalizedForm | null,
  sectionIndex?: number,
): FormInfo {
  const sections = form?.sections ?? [];
  const questionCount = sections.reduce((total, section) => total + section.questions.length, 0);
  const index =
    typeof sectionIndex === 'number' && sectionIndex >= 0
      ? Math.min(sectionIndex, Math.max(sections.length - 1, 0))
      : 0;
  const sectionTitle = sections.length > 0 ? (sections[index]?.title ?? sections[0]?.title ?? null) : null;
  const adapterVersion =
    detection?.adapterId ?? (detection?.platform ? `${detection.platform} adapter` : null);
  return {
    title: form?.title ?? detection?.formTitle ?? null,
    sectionTitle,
    questionCount,
    capabilities: form?.capabilities ?? null,
    adapterVersion,
  };
}

/** Create the initial panel state (defaults only, nothing persisted). */
export function createInitialPanelState(): PanelState {
  return {
    detection: null,
    form: null,
    formInfo: deriveFormInfo(null, null),
    progress: null,
    questionUpdates: {},
    questionOrder: [],
    settings: makeDefaultSessionConfig(),
    providers: [],
    answerKeys: [],
    detecting: false,
  };
}

/** Pure panel reducer. */
export function panelReducer(state: PanelState, action: PanelAction): PanelState {
  switch (action.type) {
    case 'SESSION_UPDATE': {
      const sectionIndex = action.payload.sectionIndex;
      const nextFormInfo =
        state.form !== null && typeof sectionIndex === 'number'
          ? deriveFormInfo(state.detection, state.form, sectionIndex)
          : state.formInfo;
      return {
        ...state,
        progress: action.payload,
        formInfo: nextFormInfo.sectionTitle === state.formInfo.sectionTitle ? state.formInfo : nextFormInfo,
      };
    }
    case 'SESSION_ENDED':
      return { ...state, progress: action.payload };
    case 'QUESTION_UPDATE': {
      const { question } = action.payload;
      const previous = state.questionUpdates[question.id];
      const entry: QuestionUpdateEntry = {
        question,
        answer: action.payload.answer ?? previous?.answer,
        status: action.payload.status,
      };
      return {
        ...state,
        questionUpdates: {
          ...state.questionUpdates,
          [question.id]: entry,
        },
        questionOrder: previous ? state.questionOrder : [...state.questionOrder, question.id],
      };
    }
    case 'SET_DETECTION':
      return {
        ...state,
        detection: action.detection,
        form: action.form,
        formInfo: deriveFormInfo(action.detection, action.form, state.progress?.sectionIndex),
      };
    case 'SET_SETTINGS':
      return { ...state, settings: action.settings };
    case 'PATCH_SETTINGS':
      return { ...state, settings: { ...state.settings, ...action.patch } };
    case 'SET_PROVIDERS':
      return { ...state, providers: action.providers };
    case 'SET_ANSWER_KEYS':
      return { ...state, answerKeys: action.keys };
    case 'SET_DETECTING':
      return { ...state, detecting: action.detecting };
    case 'RESET_SESSION':
      return { ...state, progress: null, questionUpdates: {}, questionOrder: [] };
    default: {
      // Exhaustiveness guard.
      const never: never = action;
      return never;
    }
  }
}

/** Settings patch (shallow partial of SessionConfig). */
export type SettingsPatch = Partial<SessionConfig>;

/** Value exposed through the panel context. */
export interface PanelContextValue {
  state: PanelState;
  dispatch: Dispatch<PanelAction>;
  /** Shallow-merge a patch into the settings draft. */
  patchSettings: (patch: SettingsPatch) => void;
}

const PanelContext = createContext<PanelContextValue | null>(null);

/** Root provider holding the panel state machine. */
export function PanelProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(panelReducer, undefined, createInitialPanelState);
  const hydrated = useRef(false);

  // Hydrate the settings draft from chrome.storage (defaults when absent).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const stored = await panelStorage.get<StorableSessionConfig>(SETTINGS_STORAGE_KEY);
      if (cancelled) return;
      dispatch({ type: 'SET_SETTINGS', settings: mergeSessionConfig(stored) });
      hydrated.current = true;
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Persist the settings draft whenever it changes (after hydration).
  useEffect(() => {
    if (!hydrated.current) return;
    void panelStorage.set(SETTINGS_STORAGE_KEY, state.settings);
  }, [state.settings]);

  const patchSettings = useCallback((patch: SettingsPatch) => {
    dispatch({ type: 'PATCH_SETTINGS', patch });
  }, []);

  return (
    <PanelContext.Provider value={{ state, dispatch, patchSettings }}>
      {children}
    </PanelContext.Provider>
  );
}

/** Access the panel state. Must be used inside a PanelProvider. */
export function usePanel(): PanelContextValue {
  const value = useContext(PanelContext);
  if (!value) {
    throw new Error('usePanel must be used within a PanelProvider');
  }
  return value;
}

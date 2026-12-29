/**
 * Section D - AI provider: provider type select, model, API key, base URL
 * (for compatible/local types), connection testing and saved configurations.
 */
import { useCallback, useEffect, useState } from 'react';
import { sendMessage, type ProviderConfigsReply, type ProviderTestReply, type SimpleReply } from '../lib/bridge';
import { usePanel } from '../state/SessionContext';
import type { ProviderCapabilities, ProviderConfig, ProviderType } from '../../shared/types';
import { generateId } from '../../shared/utils';
import { providerConfigHasChanges } from '../lib/dirty-state';

const PROVIDER_TYPES: ReadonlyArray<{ value: ProviderType; label: string }> = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'openrouter', label: 'OpenRouter' },
  { value: 'openai-compatible', label: 'OpenAI-compatible' },
  { value: 'gemini', label: 'Google Gemini' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'ollama', label: 'Ollama (local)' },
  { value: 'lmstudio', label: 'LM Studio (local)' },
  { value: 'llamacpp', label: 'llama.cpp (local)' },
  { value: 'vllm', label: 'vLLM (local)' },
];

const BASE_URL_TYPES: ReadonlySet<ProviderType> = new Set<ProviderType>([
  'openai-compatible',
  'ollama',
  'lmstudio',
  'llamacpp',
  'vllm',
]);

const PROVIDER_CAPABILITY_LABELS: ReadonlyArray<{ key: keyof ProviderCapabilities; label: string }> = [
  { key: 'text', label: 'Text' },
  { key: 'vision', label: 'Vision' },
  { key: 'embeddings', label: 'Embeddings' },
];

interface ProviderDraft {
  id: string;
  type: ProviderType;
  label: string;
  model: string;
  apiKey: string;
  baseUrl: string;
  embeddingModel: string;
}

function emptyDraft(): ProviderDraft {
  return {
    id: generateId('provider'),
    type: 'openai',
    label: '',
    model: '',
    apiKey: '',
    baseUrl: '',
    embeddingModel: '',
  };
}

function draftFromConfig(config: ProviderConfig): ProviderDraft {
  return {
    id: config.id,
    type: config.type,
    label: config.label ?? '',
    model: config.model,
    apiKey: config.apiKey ?? '',
    baseUrl: config.baseUrl ?? '',
    embeddingModel: config.embeddingModel ?? '',
  };
}

function draftToConfig(draft: ProviderDraft): ProviderConfig {
  const config: ProviderConfig = {
    id: draft.id,
    type: draft.type,
    model: draft.model.trim(),
  };
  if (draft.label.trim()) config.label = draft.label.trim();
  if (draft.apiKey.trim()) config.apiKey = draft.apiKey.trim();
  if (draft.baseUrl.trim()) config.baseUrl = draft.baseUrl.trim();
  if (draft.embeddingModel.trim()) config.embeddingModel = draft.embeddingModel.trim();
  return config;
}

export function ProviderPanel() {
  const { state, dispatch, patchSettings } = usePanel();
  const [draft, setDraft] = useState<ProviderDraft>(emptyDraft);
  const [savedSnapshot, setSavedSnapshot] = useState<ProviderConfig | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<ProviderTestReply | null>(null);
  const [saveNotice, setSaveNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const isDirty = providerConfigHasChanges(draftToConfig(draft), savedSnapshot);

  const refreshProviders = useCallback(async () => {
    const reply = await sendMessage<ProviderConfigsReply>({ type: 'GET_PROVIDER_CONFIGS' });
    if (reply.ok) {
      dispatch({ type: 'SET_PROVIDERS', providers: reply.configs ?? [] });
    }
  }, [dispatch]);

  useEffect(() => {
    void refreshProviders();
  }, [refreshProviders]);

  const update = useCallback(<K extends keyof ProviderDraft>(key: K, value: ProviderDraft[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setTestResult(null);
    setSaveNotice(null);
  }, []);

  const handleTest = useCallback(async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const reply = await sendMessage<ProviderTestReply>({
        type: 'TEST_PROVIDER',
        payload: draftToConfig(draft),
      });
      setTestResult(reply);
    } finally {
      setTesting(false);
    }
  }, [draft]);

  const handleSave = useCallback(async () => {
    const config = draftToConfig(draft);
    if (!config.model.trim()) {
      setSaveNotice({ ok: false, text: 'A model name is required before saving.' });
      return;
    }
    if (!isDirty) return;

    setSaving(true);
    try {
      const reply = await sendMessage<SimpleReply>({
        type: 'SAVE_PROVIDER_CONFIG',
        payload: config,
      });
      if (reply.ok) {
        await refreshProviders();
        setSavedSnapshot(config);
        patchSettings({ providerId: config.id, model: config.model });
        setSaveNotice({ ok: true, text: 'Provider configuration saved and activated.' });
      } else {
        setSaveNotice({ ok: false, text: reply.error ?? 'Failed to save provider configuration.' });
      }
    } catch (error) {
      setSaveNotice({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving(false);
    }
  }, [draft, isDirty, patchSettings, refreshProviders]);

  const useProvider = useCallback((config: ProviderConfig) => {
    patchSettings({ providerId: config.id, model: config.model });
    setSaveNotice({ ok: true, text: (config.label || config.model) + ' is now active.' });
  }, [patchSettings]);

  const editProvider = useCallback((config: ProviderConfig) => {
    setDraft(draftFromConfig(config));
    setSavedSnapshot(config);
    setTestResult(null);
    setSaveNotice(null);
  }, []);

  return (
    <section className="card">
      <h2 className="card-title">AI provider</h2>
      <div className="stack">
        <label className="field-row grow">
          <span className="q-label">Type</span>
          <select value={draft.type} onChange={(event) => update('type', event.target.value as ProviderType)}>
            {PROVIDER_TYPES.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        <label className="field-row grow">
          <span className="q-label">Model</span>
          <input
            type="text"
            value={draft.model}
            placeholder={draft.type === 'openrouter' ? 'e.g. openai/gpt-4o-mini' : 'e.g. gpt-4o-mini'}
            onChange={(event) => update('model', event.target.value)}
          />
        </label>
        <label className="field-row grow">
          <span className="q-label">API key</span>
          <input
            type="password"
            value={draft.apiKey}
            placeholder="sk-..."
            autoComplete="off"
            onChange={(event) => update('apiKey', event.target.value)}
          />
        </label>
        {draft.type === 'openrouter' && (
          <p className="empty-note">Endpoint: https://openrouter.ai/api/v1. Enter an OpenRouter model ID such as openai/gpt-4o-mini.</p>
        )}
        {BASE_URL_TYPES.has(draft.type) && (
          <label className="field-row grow">
            <span className="q-label">Base URL</span>
            <input
              type="text"
              value={draft.baseUrl}
              placeholder="http://localhost:11434/v1"
              onChange={(event) => update('baseUrl', event.target.value)}
            />
          </label>
        )}
      </div>

      <div className="card-section btn-row">
        <button type="button" className="btn" onClick={() => void handleTest()} disabled={testing}>
          {testing ? 'Testing...' : 'Test connection'}
        </button>
        <button
          type="button"
          className={'btn' + (isDirty ? ' btn-primary' : '')}
          onClick={() => void handleSave()}
          disabled={saving || !isDirty}
        >
          {saving ? 'Saving...' : savedSnapshot && !isDirty ? 'Saved' : 'Save config'}
        </button>
      </div>

      {testResult && (
        <div className={'banner ' + (testResult.ok ? 'banner-success' : 'banner-error')}>
          <div>{testResult.message || (testResult.ok ? 'Connection successful.' : 'Connection failed.')}</div>
          {testResult.capabilities && (
            <div className="badge-list">
              {PROVIDER_CAPABILITY_LABELS.map(({ key, label }) => {
                const on = testResult.capabilities?.[key] === true;
                return <span key={key} className={'badge ' + (on ? 'badge-on' : 'badge-off')}>{label}</span>;
              })}
            </div>
          )}
        </div>
      )}
      {saveNotice && <p className={'banner ' + (saveNotice.ok ? 'banner-success' : 'banner-error')}>{saveNotice.text}</p>}

      {state.providers.length > 0 && (
        <div className="card-section">
          <strong>Saved providers</strong>
          <ul className="item-list">
            {state.providers.map((config) => {
              const active = state.settings.providerId === config.id;
              return (
                <li key={config.id}>
                  <span className="item-main">
                    {config.label || config.model}
                    <span className="item-sub">
                      {config.type} / {config.model}{active ? ' / active' : ''}
                    </span>
                  </span>
                  <button
                    type="button"
                    className={'btn btn-small' + (active ? '' : ' btn-primary')}
                    disabled={active}
                    onClick={() => useProvider(config)}
                  >
                    {active ? 'Active' : 'Use'}
                  </button>
                  <button type="button" className="btn btn-small" onClick={() => editProvider(config)}>
                    Edit
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}

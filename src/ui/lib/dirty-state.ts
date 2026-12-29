import type { ProviderConfig } from '../../shared/types';
import type { SessionState } from '../../shared/messaging';

/** Fields editable in the provider configuration panel. */
const PROVIDER_CONFIG_FIELDS: ReadonlyArray<keyof ProviderConfig> = [
  'id',
  'type',
  'label',
  'model',
  'apiKey',
  'baseUrl',
  'embeddingModel',
];

/**
 * Compare the current provider draft with its last saved snapshot.
 * A blank, untouched new-provider form is clean; any configured value makes
 * it dirty until it is saved.
 */
export function providerConfigHasChanges(
  current: ProviderConfig,
  saved: ProviderConfig | null,
): boolean {
  if (!saved) {
    return (
      current.type !== 'openai' ||
      Boolean(
        current.label?.trim() ||
        current.model.trim() ||
        current.apiKey?.trim() ||
        current.baseUrl?.trim() ||
        current.embeddingModel?.trim()
      )
    );
  }

  return PROVIDER_CONFIG_FIELDS.some((field) => {
    const currentValue = current[field];
    const savedValue = saved[field];
    return String(currentValue ?? '').trim() !== String(savedValue ?? '').trim();
  });
}

/** Whether a manual answer contains a new, non-empty value to apply. */
export function hasPendingManualValue(value: string, lastAppliedValue: string | null): boolean {
  const normalized = value.trim();
  return normalized.length > 0 && normalized !== lastAppliedValue;
}


/**
 * Stop is available while a session is detecting, answering, paused or
 * waiting for applicant review. Once final submission begins, the page may
 * already have accepted the submit action and it cannot be reliably undone.
 */
export function canStopSession(state: SessionState | null | undefined): boolean {
  return state === 'detecting' ||
    state === 'running' ||
    state === 'paused' ||
    state === 'awaiting_review';
}

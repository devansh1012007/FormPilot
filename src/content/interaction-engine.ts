/**
 * Trusted interaction with form controls: setting values through native
 * property setters (with React controlled-input support) and toggling
 * ARIA widgets by clicking and verifying their state.
 */
import { sleep } from '../shared/utils';

/**
 * Set the value of an input or textarea through the native value setter
 * (so framework hooks fire), dispatch input/change events, invoke any
 * React onChange prop found on the element and verify the value stuck.
 *
 * @param el - The input or textarea element.
 * @param value - The value to set.
 * @returns True when the control reports the new value afterwards.
 */
export async function setValueTrusted(
  el: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): Promise<boolean> {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor?.set) {
    descriptor.set.call(el, value);
  } else {
    el.value = value;
  }

  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));

  // React controlled inputs track state through onChange props stored under
  // a __reactProps$ key on the DOM node; calling onChange with a
  // synthetic-ish event makes React register the value.
  const record = el as unknown as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!/^__reactProps\$/.test(key)) continue;
    const props = record[key] as { onChange?: (event: unknown) => void } | undefined;
    if (typeof props?.onChange === 'function') {
      props.onChange({
        target: el,
        currentTarget: el,
        stopPropagation: () => undefined,
        preventDefault: () => undefined,
      });
    }
  }

  await Promise.resolve();
  return el.value === value;
}

/**
 * Click an ARIA control and poll until it reports a selected state
 * (aria-checked / aria-selected / aria-pressed, or native checked).
 *
 * @param el - The widget element to activate.
 * @param timeoutMs - Maximum time to wait for the state, default 1500ms.
 * @returns True when the control reports a selected state.
 */
export async function setAriaState(el: HTMLElement, timeoutMs = 1500): Promise<boolean> {
  if (isSelected(el)) return true;
  el.click();
  if (isSelected(el)) return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(25);
    if (isSelected(el)) return true;
  }
  return false;
}

/**
 * Whether a control currently reports a selected / checked state:
 * checkbox.checked, radio.checked, aria-checked="true", option.selected,
 * aria-pressed="true" or aria-selected="true".
 *
 * @param el - The control element.
 * @returns True when the control is selected.
 */
export function isSelected(el: Element): boolean {
  if (el instanceof HTMLInputElement) {
    const type = (el.type || 'text').toLowerCase();
    if (type === 'checkbox' || type === 'radio') return el.checked;
  }
  if (el instanceof HTMLOptionElement) return el.selected;
  return (
    el.getAttribute('aria-checked') === 'true' ||
    el.getAttribute('aria-selected') === 'true' ||
    el.getAttribute('aria-pressed') === 'true'
  );
}

/**
 * Read the current value of a control: input / textarea value, selected
 * option values, ARIA state attributes, aria-valuenow, or editable text.
 *
 * @param el - The control element.
 * @returns The current value, or null when the control holds nothing.
 */
export function currentValue(el: Element): string | null {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    return el.value === '' ? null : el.value;
  }
  if (el instanceof HTMLSelectElement) {
    const values = Array.from(el.selectedOptions).map((option) => option.value || option.text);
    return values.length > 0 ? values.join(',') : null;
  }
  if (el instanceof HTMLOptionElement) {
    return el.selected ? el.value || el.text : null;
  }
  for (const attribute of ['aria-checked', 'aria-selected', 'aria-pressed'] as const) {
    if (el.hasAttribute(attribute)) return el.getAttribute(attribute);
  }
  if (el.hasAttribute('aria-valuenow')) return el.getAttribute('aria-valuenow');
  const editable =
    (typeof (el as HTMLElement).isContentEditable === 'boolean' && (el as HTMLElement).isContentEditable) ||
    el.hasAttribute('contenteditable') ||
    el.getAttribute('role') === 'textbox';
  if (editable) {
    const text = (el.textContent ?? '').trim();
    return text.length > 0 ? text : null;
  }
  return null;
}

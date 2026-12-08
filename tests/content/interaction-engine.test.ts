import { beforeEach, describe, expect, it, vi } from 'vitest';
import { currentValue, isSelected, setAriaState, setValueTrusted } from '../../src/content/interaction-engine';
import { loadFixture } from './fixtures';

describe('setValueTrusted on controlled-form.html', () => {
  beforeEach(() => {
    loadFixture('controlled-form');
  });

  it('sets the value through the native setter and dispatches input and change', async () => {
    const input = document.getElementById('nickname') as HTMLInputElement;
    const onInput = vi.fn();
    const onChange = vi.fn();
    input.addEventListener('input', onInput);
    input.addEventListener('change', onChange);

    const ok = await setValueTrusted(input, 'Ada Lovelace');

    expect(ok).toBe(true);
    expect(input.value).toBe('Ada Lovelace');
    expect(onInput).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('invokes React onChange props so controlled inputs register the value', async () => {
    const input = document.getElementById('nickname') as HTMLInputElement;
    const onChange = vi.fn();
    (input as unknown as Record<string, unknown>)['__reactProps$test'] = { onChange };

    const ok = await setValueTrusted(input, 'Grace Hopper');

    expect(ok).toBe(true);
    expect(input.value).toBe('Grace Hopper');
    expect(onChange).toHaveBeenCalledTimes(1);
    const event = onChange.mock.calls[0][0] as { target: unknown; currentTarget: unknown };
    expect(event.target).toBe(input);
    expect(event.currentTarget).toBe(input);
  });

  it('returns false when the control does not accept the value', async () => {
    const input = document.getElementById('nickname') as HTMLInputElement;
    Object.defineProperty(input, 'value', {
      get: () => 'stuck',
      set: () => undefined,
      configurable: true,
    });

    const ok = await setValueTrusted(input, 'Ada');

    expect(ok).toBe(false);
  });
});

describe('setAriaState and isSelected on aria-controls.html', () => {
  beforeEach(() => {
    loadFixture('aria-controls');
  });

  it('clicks a role=checkbox widget and verifies aria-checked flips to true', async () => {
    const box = document.getElementById('tos-checkbox') as HTMLElement;
    expect(box.getAttribute('aria-checked')).toBe('false');
    expect(isSelected(box)).toBe(false);

    const ok = await setAriaState(box);

    expect(ok).toBe(true);
    expect(box.getAttribute('aria-checked')).toBe('true');
    expect(isSelected(box)).toBe(true);
  });

  it('clicks listbox options and verifies aria-selected flips to true', async () => {
    const option = document.getElementById('opt-banana') as HTMLElement;
    expect(isSelected(option)).toBe(false);

    const ok = await setAriaState(option);

    expect(ok).toBe(true);
    expect(option.getAttribute('aria-selected')).toBe('true');
    expect(isSelected(option)).toBe(true);
  });

  it('reports failures when a widget cannot reach a selected state', async () => {
    const slider = document.getElementById('volume-slider') as HTMLElement;
    const ok = await setAriaState(slider, 60);
    expect(ok).toBe(false);
  });
});

describe('isSelected on native-form.html', () => {
  beforeEach(() => {
    loadFixture('native-form');
  });

  it('recognizes native radio selection state', () => {
    const radio = document.querySelector('input[name="plan"][value="pro"]') as HTMLInputElement;
    expect(isSelected(radio)).toBe(false);
    radio.click();
    expect(isSelected(radio)).toBe(true);
  });
});

describe('currentValue', () => {
  beforeEach(() => {
    loadFixture('native-form');
  });

  it('reads input and textarea values', () => {
    const input = document.getElementById('fullname') as HTMLInputElement;
    expect(currentValue(input)).toBeNull();
    input.value = 'Ada';
    expect(currentValue(input)).toBe('Ada');
  });

  it('reads select values and option state', () => {
    const select = document.getElementById('country') as HTMLSelectElement;
    expect(currentValue(select)).toBe('us');
    const option = select.options[1] as HTMLOptionElement;
    expect(currentValue(option)).toBeNull();
    option.selected = true;
    expect(currentValue(option)).toBe('ca');
  });

  it('reads ARIA state attributes', () => {
    const checkbox = document.createElement('div');
    checkbox.setAttribute('aria-checked', 'false');
    expect(currentValue(checkbox)).toBe('false');
    checkbox.setAttribute('aria-checked', 'true');
    expect(currentValue(checkbox)).toBe('true');

    const slider = document.createElement('div');
    slider.setAttribute('aria-valuenow', '40');
    expect(currentValue(slider)).toBe('40');
  });
});

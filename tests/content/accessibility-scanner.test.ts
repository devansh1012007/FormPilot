import { beforeEach, describe, expect, it } from 'vitest';
import { getAccessibleName, getImplicitRole, isVisible } from '../../src/content/accessibility-scanner';
import { loadFixture } from './fixtures';

const byId = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

describe('getAccessibleName on aria-controls.html', () => {
  beforeEach(() => {
    loadFixture('aria-controls');
  });

  it('concatenates the elements referenced by aria-labelledby', () => {
    expect(getAccessibleName(byId('fruit-listbox'))).toBe('Favorite fruit');
    expect(getAccessibleName(byId('city-input'))).toBe('City Province');
  });

  it('uses aria-label when no labelledby is present', () => {
    expect(getAccessibleName(byId('tos-checkbox'))).toBe('Accept terms');
    expect(getAccessibleName(byId('volume-slider'))).toBe('Volume');
  });

  it('reads the text of option elements', () => {
    expect(getAccessibleName(byId('opt-apple'))).toBe('Apple');
    expect(getAccessibleName(byId('opt-banana'))).toBe('Banana');
  });
});

describe('getAccessibleName on native controls', () => {
  beforeEach(() => {
    loadFixture('native-form');
  });

  it('uses the wrapping label for grouped radios', () => {
    const basic = document.querySelector('input[name="plan"][value="basic"]') as HTMLElement;
    expect(getAccessibleName(basic)).toBe('Basic');
    const pro = document.querySelector('input[name="plan"][value="pro"]') as HTMLElement;
    expect(getAccessibleName(pro)).toBe('Pro');
  });

  it('uses the bound label[for] and button text', () => {
    expect(getAccessibleName(byId('fullname'))).toBe('Full name');
    expect(getAccessibleName(byId('next-btn'))).toBe('Next');
    expect(getAccessibleName(byId('submit-btn'))).toBe('Submit');
  });
});

describe('getImplicitRole', () => {
  beforeEach(() => {
    loadFixture('native-form');
  });

  it('maps input types, selects and buttons to roles', () => {
    expect(getImplicitRole(byId('fullname'))).toBe('textbox');
    expect(getImplicitRole(byId('country'))).toBe('combobox');
    expect(getImplicitRole(byId('next-btn'))).toBe('button');
    const checkbox = document.querySelector('input[type="checkbox"]') as HTMLElement;
    expect(getImplicitRole(checkbox)).toBe('checkbox');
    const radio = document.querySelector('input[type="radio"]') as HTMLElement;
    expect(getImplicitRole(radio)).toBe('radio');
  });

  it('ignores explicit role attributes', () => {
    expect(getImplicitRole(byId('next-btn'))).toBe('button');
  });
});

describe('getImplicitRole on aria-controls.html', () => {
  beforeEach(() => {
    loadFixture('aria-controls');
  });

  it('returns no implicit role for generic divs with explicit roles', () => {
    expect(getImplicitRole(byId('volume-slider'))).toBeUndefined();
    expect(getImplicitRole(byId('tos-checkbox'))).toBeUndefined();
    expect(getImplicitRole(byId('city-input'))).toBe('textbox');
  });
});

describe('isVisible', () => {
  beforeEach(() => {
    loadFixture('aria-controls');
  });

  it('treats plain elements as visible', () => {
    expect(isVisible(byId('fruit-listbox'))).toBe(true);
    expect(isVisible(byId('opt-apple'))).toBe(true);
    expect(isVisible(byId('volume-slider'))).toBe(true);
  });

  it('filters aria-hidden and hidden elements', () => {
    expect(isVisible(byId('opt-cherry'))).toBe(false);
    expect(isVisible(byId('secret-checkbox'))).toBe(false);

    const hidden = document.createElement('div');
    hidden.setAttribute('hidden', '');
    byId('widget-panel').appendChild(hidden);
    expect(isVisible(hidden)).toBe(false);
  });
});

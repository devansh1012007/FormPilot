import { describe, expect, it } from 'vitest';
import { DomWatcher, waitForChange, waitForCondition } from '../../src/content/mutation-observer';

describe('waitForCondition', () => {
  it('resolves true once the predicate holds', async () => {
    let flag = false;
    setTimeout(() => {
      flag = true;
    }, 30);
    await expect(waitForCondition(() => flag, 1000, 10)).resolves.toBe(true);
  });

  it('checks the predicate immediately without polling', async () => {
    await expect(waitForCondition(() => true, 1000, 10)).resolves.toBe(true);
  });

  it('resolves false on timeout', async () => {
    await expect(waitForCondition(() => false, 50, 10)).resolves.toBe(false);
  });

  it('treats predicate exceptions as false', async () => {
    await expect(waitForCondition(() => {
      throw new Error('boom');
    }, 40, 10)).resolves.toBe(false);
  });
});

describe('waitForChange', () => {
  it('resolves true when the subtree mutates', async () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    setTimeout(() => {
      target.setAttribute('data-x', '1');
    }, 20);

    await expect(waitForChange(target, 1000)).resolves.toBe(true);
    target.remove();
  });

  it('resolves false on timeout', async () => {
    const target = document.createElement('div');
    document.body.appendChild(target);

    await expect(waitForChange(target, 50)).resolves.toBe(false);
    target.remove();
  });
});

describe('DomWatcher', () => {
  it('debounces mutation bursts into a single callback', async () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    let calls = 0;

    const watcher = new DomWatcher(() => {
      calls += 1;
    }, 40);
    watcher.observe(target);

    target.appendChild(document.createElement('span'));
    target.appendChild(document.createElement('span'));
    target.setAttribute('data-a', '1');
    await new Promise((resolve) => setTimeout(resolve, 140));

    expect(calls).toBe(1);
    watcher.disconnect();
    target.remove();
  });

  it('stops calling back after disconnect', async () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    let calls = 0;

    const watcher = new DomWatcher(() => {
      calls += 1;
    }, 20);
    watcher.observe(target);
    watcher.disconnect();

    target.setAttribute('data-a', '1');
    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(calls).toBe(0);
    target.remove();
  });
});

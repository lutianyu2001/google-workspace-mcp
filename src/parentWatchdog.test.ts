import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchParent } from './parentWatchdog.js';

describe('watchParent', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each([
    ['init', 1],
    ['a subreaper such as systemd --user', 2352],
  ])('reports the parent gone once the process belongs to %s', (_name, newParent) => {
    let parent = 4000;
    const onExit = vi.fn();
    watchParent(onExit, () => parent);

    vi.advanceTimersByTime(60_000);
    expect(onExit).not.toHaveBeenCalled();

    parent = newParent;
    vi.advanceTimersByTime(60_000);
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledWith(4000);
  });
});

import { describe, expect, it } from 'vitest';
import { illustrationsLeftNotice } from '@/lib/boards/illustrations-left';

describe('illustrationsLeftNotice', () => {
  it('stays quiet while there are plenty', () => {
    expect(illustrationsLeftNotice({ newPhotos: 20, redos: 70 }, false)).toBeNull();
    expect(illustrationsLeftNotice({ newPhotos: 5, redos: 55 }, true)).toBeNull();
  });

  it('counts down new photos when they run low', () => {
    expect(illustrationsLeftNotice({ newPhotos: 19, redos: 69 }, false)).toEqual({
      kind: 'newPhotos',
      count: 19,
    });
  });

  it('switches to redos once new photos run out', () => {
    expect(illustrationsLeftNotice({ newPhotos: 0, redos: 50 }, false)).toEqual({
      kind: 'redos',
      count: 50,
    });
    expect(illustrationsLeftNotice({ newPhotos: 0, redos: 0 }, true)).toEqual({
      kind: 'redos',
      count: 0,
    });
  });
});

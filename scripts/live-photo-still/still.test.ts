import { describe, expect, it } from 'vitest';
import { findStillImageTime, parseHexdump, pickBestFrame } from './still';

// Real packets from an iPhone 16 Plus Live Photo (iOS 18.5).
const STILL_MARKER_DUMP = `00000000: 0000 0009 0000 0001 ff00 0000 5000 0000  ............P...
00000010: 023f f049 2e80 0000 003f 74d3 0d80 0000  .?.I.....?t.....`;
const OTHER_SINGLE_DUMP = '00000000: 0000 000a 0000 0001 0006                 ..........';

describe('parseHexdump', () => {
  it('reads bytes and ignores the ASCII column', () => {
    expect(Array.from(parseHexdump(OTHER_SINGLE_DUMP))).toEqual([0, 0, 0, 0x0a, 0, 0, 0, 1, 0, 6]);
  });
});

describe('findStillImageTime', () => {
  it('returns the timestamp of the 9-byte -1 marker sample', () => {
    const tracks = [
      [{ ptsTime: 0, data: parseHexdump(OTHER_SINGLE_DUMP) }],
      [
        { ptsTime: 0, data: new Uint8Array(20) },
        { ptsTime: 0.033, data: new Uint8Array(20) },
      ],
      [{ ptsTime: 0.9, data: parseHexdump(STILL_MARKER_DUMP) }],
    ];
    expect(findStillImageTime(tracks)).toBe(0.9);
  });

  it('returns null when no track holds the marker', () => {
    expect(
      findStillImageTime([[{ ptsTime: 0, data: parseHexdump(OTHER_SINGLE_DUMP) }]])
    ).toBeNull();
  });
});

describe('pickBestFrame', () => {
  const frames = [
    { time: 0, sharpness: 99 },
    { time: 0.5, sharpness: 3 },
    { time: 0.8, sharpness: 5 },
    { time: 0.9, sharpness: 4 },
    { time: 1.5, sharpness: 2 },
    { time: 2.9, sharpness: 98 },
  ];

  it('stays near the marker, taking the sharpest neighbour', () => {
    expect(pickBestFrame(frames, 3, 0.9).time).toBe(0.8);
  });

  it('without a marker, skips the shaky first and last 15%', () => {
    expect(pickBestFrame(frames, 3, null).time).toBe(0.8);
  });

  it('falls back to all frames when the window is empty', () => {
    expect(pickBestFrame(frames, 3, 10).time).toBe(0);
  });
});

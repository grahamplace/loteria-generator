import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installPrintPalettes } from '../helpers/print-palettes';
import { coverCrop, drawCard, isLightColor, type LotteriaCard } from '@/lib/generate-boards';
import { editableBoardStyle, presetBoardStyle, resolveBoardStyle } from '@/lib/themes/render-style';
import { mergeBoardStyles, type BoardStyleOptions } from '@/lib/themes/presets';
import { boardStyleSchema } from '@/lib/validations';

const card: LotteriaCard = { id: '1', label: 'El Sol', illustration: 'sun.png', number: 7 };
const img = { naturalWidth: 1024, naturalHeight: 1536 } as HTMLImageElement;

/** A canvas context that records calls; measured text always fits. */
function recordingContext() {
  const calls: string[] = [];
  const target: Record<string, unknown> = {};
  const ctx = new Proxy(target, {
    get(store, key: string) {
      if (key in store) return store[key];
      return (store[key] = vi.fn(() => {
        calls.push(key);
        if (key === 'measureText') return { width: 10 };
        if (key === 'getTransform') return { a: 1 };
        if (key === 'createLinearGradient') return { addColorStop: () => {} };
      }));
    },
    set(store, key: string, value) {
      store[key] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

function draw(options: BoardStyleOptions) {
  const { ctx, calls } = recordingContext();
  drawCard(ctx, card, img, 0, 0, 500, 750, resolveBoardStyle(options), false, 88);
  return { ctx, calls };
}

beforeEach(() => {
  installPrintPalettes();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => recordingContext().ctx as never
  );
});

describe('number background', () => {
  it('draws a circle by default and for boards saved before the setting', () => {
    const { calls } = draw({});
    expect(calls).toContain('arc');
    expect(calls).not.toContain('strokeText');
  });
  it('drops the circle and outlines the number when turned off', () => {
    const { ctx, calls } = draw({ presetId: 'classic', numberBadge: false });
    expect(calls).not.toContain('arc');
    expect(ctx.strokeText).toHaveBeenCalledWith('7', expect.any(Number), expect.any(Number));
    expect(ctx.fillText).toHaveBeenCalledWith('7', expect.any(Number), expect.any(Number));
  });
  it('tells light numbers from dark ones to pick a contrasting outline', () => {
    expect(isLightColor('#ffffff')).toBe(true);
    expect(isLightColor('#000000')).toBe(false);
    expect(isLightColor('#d1001f')).toBe(false);
  });
});

describe('faded edges', () => {
  it('fills the card edge to edge when turned off, with the border on top', () => {
    const { ctx, calls } = draw({ presetId: 'classic', fadeEdges: false });
    const [, , , , , x, y, width, height] = vi.mocked(ctx.drawImage).mock.calls[0] as number[];
    expect([x, y, width]).toEqual([0, 0, 500]);
    expect(height).toBeLessThan(750);
    expect(calls.indexOf('drawImage')).toBeLessThan(calls.indexOf('stroke'));
  });
  it('keeps the art inside the inner line of a double border', () => {
    const { ctx } = draw({ presetId: 'custom', cardBorderStyle: 'double', fadeEdges: false });
    const [, , , , , x, y, width] = vi.mocked(ctx.drawImage).mock.calls[0] as number[];
    expect([x, y, width]).toEqual([8, 8, 484]);
  });
  it('keeps the margin around faded art by default', () => {
    const { ctx } = draw({});
    const [, x] = vi.mocked(ctx.drawImage).mock.calls[0] as unknown as number[];
    expect(x).toBeGreaterThan(0);
  });
  it('crops without distorting, keeping more of the top when asked', () => {
    expect(coverCrop(img, 1, 0.25)).toEqual({ sx: 0, sy: 128, sw: 1024, sh: 1024 });
    expect(coverCrop(img, 0.5)).toEqual({ sx: 128, sy: 0, sw: 768, sh: 1536 });
  });
});

describe('saving both settings', () => {
  it('validates, survives as Custom, and resets with a new theme', () => {
    const saved = mergeBoardStyles(null, {
      ...presetBoardStyle('classic'),
      presetId: 'custom',
      numberBadge: false,
      fadeEdges: false,
    });
    expect(boardStyleSchema.safeParse(saved).success).toBe(true);
    expect(boardStyleSchema.safeParse({ fadeEdges: 'no' }).success).toBe(false);
    expect(editableBoardStyle(saved)).toMatchObject({ numberBadge: false, fadeEdges: false });
    const wedding = mergeBoardStyles(saved, {
      ...presetBoardStyle('wedding'),
      presetId: 'wedding',
    });
    expect(editableBoardStyle(wedding)).toMatchObject({ numberBadge: true, fadeEdges: true });
    expect(editableBoardStyle(mergeBoardStyles(wedding, { presetId: 'custom' }))).toMatchObject({
      numberBadge: false,
      fadeEdges: false,
    });
  });
});

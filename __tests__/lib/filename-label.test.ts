import { describe, it, expect } from 'vitest';
import { chosenFilenameLabel, filenameToLabel } from '@/lib/filename-label';

describe('filenameToLabel', () => {
  it('strips a single extension', () => {
    expect(filenameToLabel('el corazon.jpg')).toBe('el corazon');
  });

  it('strips only the last extension on dotted names', () => {
    expect(filenameToLabel('La Dama.v2.PNG')).toBe('La Dama.v2');
  });

  it('returns the name unchanged when there is no extension', () => {
    expect(filenameToLabel('noext')).toBe('noext');
  });

  it('trims surrounding whitespace', () => {
    expect(filenameToLabel('  El Perro .png ')).toBe('El Perro');
  });

  it('returns empty string for empty or whitespace-only input', () => {
    expect(filenameToLabel('')).toBe('');
    expect(filenameToLabel('   ')).toBe('');
    expect(filenameToLabel('.png')).toBe('');
  });

  it('handles uppercase extensions', () => {
    expect(filenameToLabel('GATO.JPEG')).toBe('GATO');
  });

  it('joins accents that macOS stores separately', () => {
    expect(filenameToLabel('El A\u0301rbol.jpg')).toBe('El \u00c1rbol');
  });
});

describe('chosenFilenameLabel', () => {
  it.each([
    'Tía Rosa.jpg',
    'La Abuela (1).png',
    'image of grandma.jpg',
    'Photo Booth.jpg',
    'Foto de Ana.jpg',
    '54 El Tio.jpg',
    'El Compadre.heic',
  ])('keeps %s', (name) => {
    expect(chosenFilenameLabel(name)).toBe(filenameToLabel(name));
  });

  it.each([
    'IMG_4821.jpg',
    'IMG_E4821.HEIC',
    'IMG-20260102-WA0003.jpg',
    'IMG_4821 (1).jpg',
    'IMG_4821 copy.jpg',
    'DSC01234.JPG',
    'PXL_20260102_123456789.PORTRAIT.jpg',
    '20260102_123456.jpg',
    'image0.jpeg',
    'image.jpg',
    'Screenshot 2026-01-02 at 9.41.00.png',
    'Screenshot_20260102-094100.png',
    'WhatsApp Image 2026-01-02 at 9.41.00.jpeg',
    'FullSizeRender.jpg',
    '3F2504E0-4F89-41D3-9A0C-0305E82C3301.jpg',
    '',
    null,
  ])('skips %s', (name) => {
    expect(chosenFilenameLabel(name)).toBe('');
  });
});

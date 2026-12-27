import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('next-intl', () => ({
  useLocale: () => 'en',
  useTranslations: () => (key: string, params?: Record<string, unknown>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));
vi.mock('posthog-js', () => ({ default: { capture: vi.fn() } }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
vi.mock('@/lib/generate-boards', () => ({
  generateLoteriaSetPdf: vi.fn(),
  clampBoardCount: (n: number) => n,
}));

import { BoardActionBar } from '@/components/board-action-bar';
import { BOARD_UNLOCK_PRICE_DISPLAY } from '@/lib/constants';

function renderBar(props: { cardCount: number; maxCards: number; isUnlocked: boolean }) {
  const onUnlockRequired = vi.fn();
  render(
    <BoardActionBar
      {...props}
      onFilesSelected={vi.fn()}
      processingCount={0}
      photoMode="illustrated"
      photoModeSaving={false}
      onPhotoModeChange={vi.fn()}
      onUnlockRequired={onUnlockRequired}
      onOpenDefaults={vi.fn()}
    />
  );
  return { onUnlockRequired };
}

const unlockLabel = `unlockMoreCards:${JSON.stringify({ price: BOARD_UNLOCK_PRICE_DISPLAY })}`;

describe('BoardActionBar card limit', () => {
  it('swaps Choose photos for an Unlock button at the free limit', () => {
    const { onUnlockRequired } = renderBar({ cardCount: 4, maxCards: 4, isUnlocked: false });

    expect(screen.queryByRole('button', { name: 'choosePhotos' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: unlockLabel }));
    expect(onUnlockRequired).toHaveBeenCalledOnce();
  });

  it('keeps Choose photos below the free limit', () => {
    renderBar({ cardCount: 3, maxCards: 4, isUnlocked: false });

    expect(screen.getByRole('button', { name: 'choosePhotos' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: unlockLabel })).not.toBeInTheDocument();
  });

  it('shows a disabled Choose photos, not Unlock, on a full unlocked board', () => {
    renderBar({ cardCount: 54, maxCards: 54, isUnlocked: true });

    expect(screen.getByRole('button', { name: 'choosePhotos' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: unlockLabel })).not.toBeInTheDocument();
  });
});

describe('BoardActionBar free-to-try badge', () => {
  it('flags illustrating as free to try on a free board', () => {
    renderBar({ cardCount: 0, maxCards: 4, isUnlocked: false });

    const toggle = screen.getByRole('switch', { name: 'illustrated' });
    expect(toggle).toHaveAccessibleDescription(/freeToTry/);
    expect(screen.getByText('freeToTry')).toBeVisible();
  });

  it('drops the badge once the board is unlocked', () => {
    renderBar({ cardCount: 4, maxCards: 54, isUnlocked: true });

    expect(screen.getByRole('switch', { name: 'illustrated' })).toBeInTheDocument();
    expect(screen.queryByText('freeToTry')).not.toBeInTheDocument();
  });
});

describe('BoardActionBar picker tracking', () => {
  it('captures picker open and native cancel with the source', async () => {
    const posthog = (await import('posthog-js')).default;
    vi.mocked(posthog.capture).mockClear();
    const { container } = render(
      <BoardActionBar
        cardCount={0}
        maxCards={4}
        isUnlocked={false}
        onFilesSelected={vi.fn()}
        processingCount={0}
        photoMode="illustrated"
        photoModeSaving={false}
        onPhotoModeChange={vi.fn()}
        onUnlockRequired={vi.fn()}
        onOpenDefaults={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'choosePhotos' }));
    expect(posthog.capture).toHaveBeenCalledWith('photo_picker_opened', {
      source: 'action_bar',
      card_count: 0,
    });

    const input = container.querySelector('input[type="file"]')!;
    input.dispatchEvent(new Event('cancel'));
    expect(posthog.capture).toHaveBeenCalledWith('photo_picker_cancelled', {
      source: 'action_bar',
      card_count: 0,
    });
  });
});

describe('BoardActionBar file names', () => {
  function renderWithMode(photoMode: 'illustrated' | 'original') {
    const onFilesSelected = vi.fn();
    const { container } = render(
      <BoardActionBar
        cardCount={0}
        maxCards={4}
        isUnlocked={false}
        onFilesSelected={onFilesSelected}
        processingCount={0}
        photoMode={photoMode}
        photoModeSaving={false}
        onPhotoModeChange={vi.fn()}
        onUnlockRequired={vi.fn()}
        onOpenDefaults={vi.fn()}
      />
    );
    const file = new File(['x'], 'Tia Rosa.png', { type: 'image/png' });
    const pick = () =>
      fireEvent.change(container.querySelector('input[type="file"]')!, {
        target: { files: [file] },
      });
    return { onFilesSelected, file, pick };
  }

  it('leaves naming to the AI unless the box is checked', async () => {
    const { onFilesSelected, file, pick } = renderWithMode('illustrated');
    expect(screen.getByRole('checkbox', { name: 'useFileNames' })).not.toBeChecked();
    pick();
    await waitFor(() =>
      expect(onFilesSelected).toHaveBeenCalledWith([file], { useFileNames: false })
    );
  });

  it('passes the choice along once checked', async () => {
    const { onFilesSelected, file, pick } = renderWithMode('illustrated');
    fireEvent.click(screen.getByRole('checkbox', { name: 'useFileNames' }));
    pick();
    await waitFor(() =>
      expect(onFilesSelected).toHaveBeenCalledWith([file], { useFileNames: true })
    );
  });

  it('hides the box when photos are kept as-is, which always uses file names', () => {
    renderWithMode('original');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });
});

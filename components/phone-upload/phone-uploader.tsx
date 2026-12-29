'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import posthog from 'posthog-js';
import { Check, ImagePlus, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { PhoneLinkExpired } from '@/components/phone-upload/phone-link-expired';
import {
  CONVERTIBLE_IMAGE_ACCEPT,
  convertForUpload,
  isUploadCandidate,
} from '@/lib/convert-upload-image';
import { FREE_CARD_LIMIT, TOTAL_CARD_COUNT } from '@/lib/constants';
import { filenameToLabel } from '@/lib/filename-label';
import { UPLOAD_IMAGE_ACCEPT } from '@/lib/image-formats';
import type { PhotoMode } from '@/lib/themes/presets';
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_DISPLAY } from '@/lib/upload-limits';
import { cn } from '@/lib/utils';
import { Link } from '@/i18n/navigation';

type PhotoStatus = 'waiting' | 'uploading' | 'added' | 'failed' | 'unreadable' | 'tooLarge';

interface Photo {
  id: number;
  file: File;
  /** Set once converted: Android browsers can't show the original HEIC. */
  previewUrl?: string;
  status: PhotoStatus;
}

type UploadOutcome = 'added' | 'failed' | 'full' | 'generationLimit' | 'expired';

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function PhoneUploader({
  boardId,
  boardName,
  photoMode,
  initialCardCount,
  initialIsUnlocked,
}: {
  boardId: string;
  boardName: string;
  photoMode: PhotoMode;
  initialCardCount: number;
  initialIsUnlocked: boolean;
}) {
  const t = useTranslations('PhoneUpload');
  const locale = useLocale();
  const inputRef = useRef<HTMLInputElement>(null);
  const nextId = useRef(0);
  const busyRef = useRef(false);
  const previewUrls = useRef<string[]>([]);
  const [cardCount, setCardCount] = useState(initialCardCount);
  const [isUnlocked, setIsUnlocked] = useState(initialIsUnlocked);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);
  const [skipped, setSkipped] = useState(0);
  const [generationLimit, setGenerationLimit] = useState(false);
  const [expired, setExpired] = useState(false);

  const limit = isUnlocked ? TOTAL_CARD_COUNT : FREE_CARD_LIMIT;
  const remaining = Math.max(0, limit - cardCount);
  const isFull = remaining === 0;
  const addedCount = photos.filter((photo) => photo.status === 'added').length;

  // The board can change on the computer (unlocked, cards deleted) while this
  // page is in the background, so re-check when the phone comes back to it.
  const refresh = useCallback(async () => {
    if (busyRef.current) return;
    try {
      const response = await fetch('/api/phone-upload', { cache: 'no-store' });
      if (busyRef.current) return;
      if (response.status === 401) return setExpired(true);
      if (!response.ok) return;
      const board = await response.json();
      if (board.boardId !== boardId) return setExpired(true);
      setCardCount(board.cardCount);
      setIsUnlocked(board.isUnlocked);
      setGenerationLimit(false);
    } catch {
      // Offline for a moment; the next upload reports any real problem.
    }
  }, [boardId]);

  useEffect(() => {
    posthog.capture('phone_upload_opened', { board_id: boardId });
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [boardId, refresh]);

  useEffect(() => {
    const urls = previewUrls.current;
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const uploading = progress !== null;
  useEffect(() => {
    if (!uploading) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [uploading]);

  function patchPhoto(id: number, patch: Partial<Photo>) {
    setPhotos((prev) => prev.map((photo) => (photo.id === id ? { ...photo, ...patch } : photo)));
  }

  async function send(file: File): Promise<UploadOutcome> {
    try {
      const response = await fetch('/api/phone-upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          boardId,
          originalImageBase64: await readAsDataUrl(file),
          originalFilename: file.name,
          label: photoMode === 'original' ? filenameToLabel(file.name).slice(0, 200) : '',
          locale: locale === 'es-MX' ? 'es-MX' : 'en',
        }),
      });
      if (response.ok) return 'added';
      if (response.status === 401) return 'expired';
      const { code } = await response.json().catch(() => ({ code: undefined }));
      if (code === 'CARD_LIMIT_REACHED') return 'full';
      if (code === 'GENERATION_LIMIT_REACHED') return 'generationLimit';
      return 'failed';
    } catch {
      return 'failed';
    }
  }

  /** One at a time: keeps the order picked, and phones short on memory from decoding many at once. */
  async function upload(queue: Photo[]) {
    busyRef.current = true;
    let added = 0;
    for (const [index, photo] of queue.entries()) {
      setProgress({ current: index + 1, total: queue.length });
      patchPhoto(photo.id, { status: 'uploading' });

      let file: File;
      try {
        file = await convertForUpload(photo.file);
      } catch {
        patchPhoto(photo.id, { status: 'unreadable' });
        continue;
      }
      if (!photo.previewUrl) {
        const previewUrl = URL.createObjectURL(file);
        previewUrls.current.push(previewUrl);
        patchPhoto(photo.id, { previewUrl });
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        patchPhoto(photo.id, { status: 'tooLarge' });
        continue;
      }

      const outcome = await send(file);
      if (outcome === 'added') {
        added++;
        setCardCount((count) => count + 1);
        patchPhoto(photo.id, { status: 'added' });
      } else if (outcome === 'failed') {
        patchPhoto(photo.id, { status: 'failed' });
      } else {
        // Nothing after this one can succeed either.
        const unsent = new Set(queue.slice(index).map((item) => item.id));
        setPhotos((prev) => prev.filter((item) => !unsent.has(item.id)));
        if (outcome === 'expired') setExpired(true);
        else {
          setSkipped((count) => count + unsent.size);
          if (outcome === 'full') setCardCount(limit);
          else setGenerationLimit(true);
        }
        break;
      }
    }
    busyRef.current = false;
    setProgress(null);
    if (added > 0) {
      posthog.capture('photos_uploaded', {
        count: added,
        method: 'picker',
        source: 'phone_link',
        board_id: boardId,
        photo_mode: photoMode,
      });
    }
  }

  function addFiles(files: File[]) {
    if (busyRef.current) return;
    const candidates = files.filter(isUploadCandidate);
    if (candidates.length === 0) return;
    const queue = candidates.slice(0, remaining).map(
      (file): Photo => ({
        id: nextId.current++,
        file,
        status: 'waiting',
      })
    );
    setSkipped(candidates.length - queue.length);
    setPhotos((prev) => [...prev, ...queue]);
    void upload(queue);
  }

  if (expired) return <PhoneLinkExpired />;

  const limitMessage = generationLimit
    ? t(isUnlocked ? 'generationLimit' : 'generationLimitLocked')
    : isFull
      ? isUnlocked
        ? t('full')
        : t('fullLocked', { limit: FREE_CARD_LIMIT })
      : null;

  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col gap-5 px-5 pt-[calc(2rem+env(safe-area-inset-top))] pb-[calc(2rem+env(safe-area-inset-bottom))]">
      <header className="text-center">
        <h1 className="line-clamp-2 font-display text-3xl font-bold break-words text-balance">
          {boardName}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground tabular-nums">
          {cardCount}/{limit}
        </p>
      </header>

      <input
        ref={inputRef}
        type="file"
        multiple
        accept={`${UPLOAD_IMAGE_ACCEPT},${CONVERTIBLE_IMAGE_ACCEPT}`}
        className="hidden"
        onChange={(event) => {
          addFiles(Array.from(event.target.files ?? []));
          event.target.value = '';
        }}
      />

      {(!limitMessage || uploading) && (
        <Button
          size="lg"
          className="min-h-14 w-full touch-manipulation text-base font-semibold"
          disabled={uploading}
          onClick={() => inputRef.current?.click()}
        >
          {uploading ? (
            <Spinner className="size-5" aria-hidden="true" />
          ) : (
            <ImagePlus className="size-5" aria-hidden="true" />
          )}
          {photos.length > 0 ? t('addMore') : t('choosePhotos')}
        </Button>
      )}

      <div role="status" className="space-y-2 text-center text-sm text-balance empty:hidden">
        {progress ? (
          <p className="text-muted-foreground tabular-nums">{t('uploading', progress)}</p>
        ) : (
          <>
            {addedCount > 0 && (
              <p className="font-medium text-foreground">{t('added', { count: addedCount })}</p>
            )}
            {skipped > 0 && <p>{t('skipped', { count: skipped })}</p>}
            {limitMessage && <p className="text-muted-foreground">{limitMessage}</p>}
          </>
        )}
      </div>

      {photos.length > 0 && (
        <ul aria-label={t('photosLabel')} className="grid grid-cols-3 gap-3">
          {photos.map((photo, index) => (
            <li
              key={photo.id}
              className="relative aspect-[3/4] overflow-hidden rounded-lg border border-border bg-muted"
            >
              {photo.previewUrl && (
                // eslint-disable-next-line @next/next/no-img-element -- local object URL
                <img
                  src={photo.previewUrl}
                  alt={t('photoAlt', { number: index + 1 })}
                  className={cn('size-full object-cover', photo.status !== 'added' && 'opacity-50')}
                />
              )}
              <PhotoBadge
                status={photo.status}
                retryDisabled={uploading || limitMessage !== null}
                onRetry={() => void upload([photo])}
              />
            </li>
          ))}
        </ul>
      )}

      {/* Signed out, this goes through sign-in and back to the board. Hidden
          mid-upload, when leaving would drop the photos still waiting. */}
      {!uploading && (
        <Button
          asChild
          variant="outline"
          className="mt-auto min-h-11 touch-manipulation self-center"
        >
          <Link href={`/boards/${boardId}`} prefetch={false}>
            {t('openBoard')}
          </Link>
        </Button>
      )}
    </main>
  );
}

function PhotoBadge({
  status,
  retryDisabled,
  onRetry,
}: {
  status: PhotoStatus;
  retryDisabled: boolean;
  onRetry: () => void;
}) {
  const t = useTranslations('PhoneUpload');
  if (status === 'waiting' || status === 'uploading') {
    return (
      <span className="absolute inset-0 flex items-center justify-center">
        {status === 'uploading' && <Spinner className="size-6" aria-label={t('statusUploading')} />}
      </span>
    );
  }
  if (status === 'added') {
    return (
      <span className="absolute right-1.5 bottom-1.5 flex size-6 items-center justify-center rounded-full bg-accent text-accent-foreground shadow-sm">
        <Check className="size-4" aria-hidden="true" />
        <span className="sr-only">{t('statusAdded')}</span>
      </span>
    );
  }
  return (
    <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-background/80 p-1.5 text-center text-xs font-medium">
      {t(status, { maxSize: MAX_UPLOAD_DISPLAY })}
      {status === 'failed' && (
        <Button
          variant="outline"
          size="sm"
          className="min-h-11 touch-manipulation px-2 text-xs"
          disabled={retryDisabled}
          onClick={onRetry}
        >
          <RotateCw className="size-3.5" aria-hidden="true" />
          {t('retry')}
        </Button>
      )}
    </span>
  );
}

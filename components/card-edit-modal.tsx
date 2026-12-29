'use client';

import { useRef, useState } from 'react';
import Image from 'next/image';
import { PhotoCropDialog } from '@/components/photo-crop-dialog';
import type { PixelRect } from '@/lib/crop-image';
import { X, Trash2, ImageIcon, Sparkles, Loader2, Check, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import type { PhotoMode } from '@/lib/themes/presets';
import { LotteriaCard } from '@/lib/generate-boards';
import { cardImageProps, CARD_GRID_THUMB_WIDTH } from '@/lib/card-image';
import { generationErrorKind } from '@/lib/generation-error';
import { REILLUSTRATE_NOTES_MAX } from '@/lib/constants';
import { ReillustrateError } from '@/lib/reillustrate-error';
import posthog from 'posthog-js';
import { recordReillustrate, REPEAT_WINDOW_MS } from '@/lib/reillustrate-repeat';
import { useTranslations } from 'next-intl';

interface CardEditModalProps {
  card: LotteriaCard & { promptOverlay?: string | null };
  originalImage?: string;
  /** The uploaded photo's file name as a label, when it is worth offering. */
  fileNameLabel?: string;
  onSave: (newLabel: string, newRiddle: string) => void;
  onDelete?: () => void;
  onClose: () => void;
  cropData?: PixelRect | null;
  onCrop?: (crop: PixelRect | null) => Promise<void>;
  preserveOriginal?: boolean;
  isProcessing?: boolean;
  processingError?: string;
  onChangePhotoMode?: (mode: PhotoMode) => Promise<void>;
  onReillustrate?: (notes: string) => Promise<void>;
  isLocked?: boolean;
  onUnlockRequired?: () => void;
}

// Keyed by source so a previous image's load event cannot dismiss the overlay.
function CardFacePreview({
  src,
  alt,
  switching,
  isProcessing,
}: {
  src: string;
  alt: string;
  switching: boolean;
  isProcessing: boolean;
}) {
  const t = useTranslations('BoardEditor.CardEditModal');
  const [imageState, setImageState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const busy = switching || isProcessing || imageState === 'loading';

  return (
    <div className="relative w-full aspect-[2/3] rounded-lg overflow-hidden bg-muted">
      <Image
        key={attempt}
        {...cardImageProps(src, CARD_GRID_THUMB_WIDTH)}
        alt={alt}
        fill
        sizes="(max-width: 768px) 128px, 160px"
        loading="eager"
        className="object-cover"
        onLoad={() => setImageState('loaded')}
        onError={() => setImageState('error')}
      />
      {busy ? (
        <div
          role="status"
          className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background/85 px-3 text-center text-sm font-medium text-foreground backdrop-blur-[2px]"
        >
          <Loader2
            className="size-5 shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          <span>
            {t(
              isProcessing
                ? 'creatingIllustration'
                : switching
                  ? 'switchingPhotoMode'
                  : 'loadingImage'
            )}
          </span>
        </div>
      ) : imageState === 'error' ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background px-3 text-center text-sm">
          <p role="alert">{t('imageLoadError')}</p>
          <Button
            variant="outline"
            onClick={() => {
              setImageState('loading');
              setAttempt((value) => value + 1);
            }}
          >
            {t('retryImage')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function illustrationErrorKind(err: unknown): 'limit' | 'other' {
  return err instanceof ReillustrateError && err.code === 'GENERATION_LIMIT_REACHED'
    ? 'limit'
    : 'other';
}

export function CardEditModal({
  card,
  originalImage,
  fileNameLabel,
  onSave,
  onDelete,
  onClose,
  cropData,
  onCrop,
  preserveOriginal = false,
  isProcessing = false,
  processingError,
  onChangePhotoMode,
  onReillustrate,
  isLocked = false,
  onUnlockRequired,
}: CardEditModalProps) {
  const t = useTranslations('BoardEditor.CardEditModal');
  const themeText = useTranslations('Themes.Builder');
  const [cropping, setCropping] = useState(false);
  const [label, setLabel] = useState(card.label);
  const [riddle, setRiddle] = useState(card.riddle ?? '');
  const [switching, setSwitching] = useState(false);
  const [modeError, setModeError] = useState<'' | 'limit' | 'other'>('');
  const [notes, setNotes] = useState(card.promptOverlay ?? '');
  const [reillustrating, setReillustrating] = useState(false);
  const [reillustrateError, setReillustrateError] = useState<'' | 'limit' | 'other'>('');
  // Which button started the request, so its error renders next to that button.
  const [reillustrateSource, setReillustrateSource] = useState<'notes' | 'retry'>('notes');
  const [notesMissing, setNotesMissing] = useState(false);
  const labelRef = useRef<HTMLInputElement>(null);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const canReillustrate = Boolean(originalImage && onReillustrate);
  const mode: PhotoMode = preserveOriginal ? 'original' : 'illustrated';
  const previewSrc = card.illustration || '/placeholder.svg';
  // Retrying a safety refusal fails the same way, so offer the original instead.
  const blocked = generationErrorKind(processingError) === 'content_blocked';
  async function changeMode(next: PhotoMode) {
    if (!onChangePhotoMode || switching || isProcessing) return;
    setSwitching(true);
    setModeError('');
    try {
      await onChangePhotoMode(next);
    } catch (err) {
      setModeError(illustrationErrorKind(err));
    } finally {
      setSwitching(false);
    }
  }

  async function reillustrate(source: 'notes' | 'retry' = 'notes') {
    if (!onReillustrate || reillustrating || switching || isProcessing) return;
    // An edit needs something to change; only the error retry redraws without notes.
    if (source === 'notes' && !notes.trim()) {
      setNotesMissing(true);
      notesRef.current?.focus();
      return;
    }
    setReillustrating(true);
    setReillustrateError('');
    setReillustrateSource(source);
    try {
      await onReillustrate(notes);
      const trimmed = notes.trim();
      const secondsSinceLast = recordReillustrate(card.id);
      posthog.capture('card_reillustrated', {
        card_number: card.number,
        has_notes: trimmed.length > 0,
        notes_length: trimmed.length,
        notes_changed: trimmed !== (card.promptOverlay ?? '').trim(),
        is_repeat: secondsSinceLast !== null && secondsSinceLast * 1000 <= REPEAT_WINDOW_MS,
        seconds_since_last: secondsSinceLast,
      });
    } catch (err) {
      setReillustrateError(illustrationErrorKind(err));
    } finally {
      setReillustrating(false);
    }
  }

  const illustrationErrorBlock = (kind: '' | 'limit' | 'other', otherMessage: string) =>
    kind ? (
      <div className="space-y-2">
        <p role="alert" className="text-sm text-destructive">
          {kind === 'other'
            ? otherMessage
            : t(
                isLocked
                  ? 'reillustrateLimitLocked'
                  : preserveOriginal
                    ? 'newPhotoLimit'
                    : 'reillustrateLimit'
              )}
        </p>
        {kind === 'limit' && isLocked && onUnlockRequired && (
          <Button
            onClick={() => {
              onUnlockRequired();
              onClose();
            }}
          >
            {t('reillustrateUnlock')}
          </Button>
        )}
      </div>
    ) : null;
  const reillustrateErrorBlock = illustrationErrorBlock(reillustrateError, t('reillustrateError'));

  const handleSave = () => {
    if (label.trim()) {
      posthog.capture('card_label_edited', {
        card_number: card.number,
        has_riddle: riddle.trim().length > 0,
        is_file_name: Boolean(fileNameLabel) && label.trim() === fileNameLabel,
      });
      onSave(label.trim(), riddle.trim());
    }
  };

  if (cropping && originalImage && onCrop)
    return (
      <PhotoCropDialog
        src={originalImage}
        initialCrop={cropData}
        onSave={onCrop}
        onClose={() => setCropping(false)}
      />
    );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="max-w-[calc(100%-2rem)] sm:max-w-md max-h-[90dvh] flex flex-col gap-0 p-0 overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 md:px-6 py-3 md:py-4 border-b shrink-0">
          <DialogTitle>{t('titleWithNumber', { number: card.number })}</DialogTitle>
          <button
            onClick={onClose}
            aria-label={t('closeAriaLabel')}
            className="inline-flex size-11 shrink-0 touch-manipulation items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="px-4 md:px-6 py-3 md:py-4 space-y-3 overflow-y-auto overscroll-contain">
          {originalImage && onChangePhotoMode && (
            <fieldset disabled={switching || isProcessing} className="space-y-2">
              <legend className="sr-only">{t('photoModeLabel')}</legend>
              <div className="grid grid-cols-2 gap-2">
                {(['original', 'illustrated'] as const).map((choice) => {
                  const Icon = choice === 'original' ? ImageIcon : Sparkles;
                  return (
                    <label key={choice} className="relative min-w-0 cursor-pointer">
                      <input
                        type="radio"
                        name={`card-photo-mode-${card.id}`}
                        value={choice}
                        checked={mode === choice}
                        onChange={() => void changeMode(choice)}
                        className="peer absolute inset-0 z-10 size-full cursor-pointer opacity-0 disabled:cursor-wait"
                      />
                      <span className="flex min-h-11 touch-manipulation items-center justify-center gap-2 rounded-md border border-border px-2 py-2 text-sm text-foreground peer-checked:border-primary peer-checked:bg-primary/5 peer-checked:text-primary peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary peer-disabled:cursor-wait peer-disabled:opacity-60">
                        {mode === choice ? (
                          <Check className="size-4 shrink-0" aria-hidden="true" />
                        ) : (
                          <Icon className="size-4 shrink-0" aria-hidden="true" />
                        )}
                        <span>
                          {t(choice === 'original' ? 'useOriginalPhoto' : 'useIllustration')}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          )}
          {illustrationErrorBlock(modeError, t('photoModeError'))}
          {processingError && onChangePhotoMode && (
            <div className="space-y-2">
              <p role="alert" className="text-sm text-destructive">
                {t(blocked ? 'illustrationBlocked' : 'illustrationFailed')}
              </p>
              <Button
                variant={blocked ? 'default' : 'outline'}
                disabled={switching || reillustrating || isProcessing}
                onClick={() =>
                  void (blocked
                    ? changeMode('original')
                    : canReillustrate
                      ? reillustrate('retry')
                      : changeMode('illustrated'))
                }
              >
                {(switching || reillustrating) && (
                  <Loader2
                    className="size-4 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                )}
                {t(blocked ? 'useOriginalPhoto' : 'retryIllustration')}
              </Button>
              {reillustrateSource === 'retry' && reillustrateErrorBlock}
            </div>
          )}
          {/* Image preview */}
          <div className="flex justify-center gap-3">
            {originalImage && (
              <div className="min-w-0 flex-1 max-w-40 space-y-1">
                <p className="text-xs text-muted-foreground text-center">{t('originalLabel')}</p>
                <div className="relative w-full aspect-[2/3] rounded-lg overflow-hidden bg-muted">
                  <Image
                    {...cardImageProps(originalImage, CARD_GRID_THUMB_WIDTH)}
                    alt={t('originalLabel')}
                    fill
                    sizes="(max-width: 768px) 128px, 160px"
                    className="object-cover"
                  />
                </div>
              </div>
            )}
            <div className="min-w-0 flex-1 max-w-40 space-y-1">
              {originalImage && (
                <p className="text-xs text-muted-foreground text-center">
                  {preserveOriginal ? t('originalPhotoLabel') : t('illustrationLabel')}
                </p>
              )}
              {processingError && !preserveOriginal ? (
                // card.illustration falls back to the original photo, which
                // would read as a finished illustration.
                <div className="flex w-full aspect-[2/3] items-center justify-center rounded-lg bg-destructive/10">
                  <AlertTriangle className="size-8 text-destructive/60" aria-hidden="true" />
                </div>
              ) : (
                <CardFacePreview
                  key={previewSrc}
                  src={previewSrc}
                  alt={card.label}
                  switching={switching}
                  isProcessing={isProcessing}
                />
              )}
            </div>
          </div>

          {onCrop && originalImage && (
            <Button
              variant="outline"
              disabled={switching || isProcessing}
              onClick={() => setCropping(true)}
            >
              {themeText('crop')}
            </Button>
          )}

          {/* Label input */}
          <div>
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <label className="text-sm font-medium" htmlFor="card-label">
                {t('labelField')}
              </label>
              {fileNameLabel && label.trim() !== fileNameLabel && (
                <button
                  type="button"
                  title={fileNameLabel}
                  onClick={() => {
                    setLabel(fileNameLabel);
                    // This button disappears once used; keep focus in the dialog.
                    labelRef.current?.focus();
                  }}
                  // The ::after box makes the tap area 44px tall without adding height.
                  className="relative shrink-0 touch-manipulation rounded-sm text-xs text-muted-foreground underline-offset-4 after:absolute after:-inset-x-2 after:-top-5 after:-bottom-2 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                >
                  {t('useFileName')}
                </button>
              )}
            </div>
            <input
              id="card-label"
              ref={labelRef}
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="w-full px-3 py-2 border rounded-md text-[16px] md:text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              placeholder={t('labelPlaceholder')}
              aria-label={t('labelInputAriaLabel')}
            />
          </div>

          {/* Notes + re-illustrate */}
          {canReillustrate && (
            <div className="space-y-2">
              <label className="block text-sm font-medium" htmlFor="card-notes">
                {t('notesField')}
              </label>
              <textarea
                id="card-notes"
                ref={notesRef}
                value={notes}
                aria-invalid={notesMissing || undefined}
                aria-describedby={notesMissing ? 'card-notes-error' : undefined}
                onChange={(e) => {
                  setNotes(e.target.value);
                  setNotesMissing(false);
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void reillustrate();
                  }
                }}
                rows={2}
                maxLength={REILLUSTRATE_NOTES_MAX}
                className="w-full px-3 py-2 border rounded-md text-[16px] md:text-sm focus:outline-none focus:ring-2 focus:ring-primary resize-y"
                placeholder={t('notesPlaceholder')}
              />
              <Button
                variant="outline"
                className="w-full sm:w-auto"
                disabled={reillustrating || switching || isProcessing}
                onClick={() => void reillustrate()}
              >
                {reillustrating ? (
                  <Loader2
                    className="size-4 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : (
                  <Sparkles className="size-4" aria-hidden="true" />
                )}
                {t('reillustrateButton')}
              </Button>
              {notesMissing && (
                <p id="card-notes-error" role="alert" className="text-sm text-destructive">
                  {t('notesRequired')}
                </p>
              )}
              {reillustrateSource === 'notes' && reillustrateErrorBlock}
            </div>
          )}

          {/* Riddle input */}
          <div>
            <label className="block text-sm font-medium mb-2" htmlFor="card-riddle">
              {t('riddleField')}
            </label>
            <textarea
              id="card-riddle"
              value={riddle}
              onChange={(e) => setRiddle(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  handleSave();
                }
              }}
              rows={3}
              maxLength={500}
              className="w-full px-3 py-2 border rounded-md text-[16px] md:text-sm focus:outline-none focus:ring-2 focus:ring-primary resize-y"
              placeholder={t('riddlePlaceholder')}
              aria-label={t('riddleInputAriaLabel')}
            />
            <p className="text-xs text-muted-foreground mt-1">{t('riddleHint')}</p>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center gap-3 px-4 md:px-6 py-3 md:py-4 border-t shrink-0">
          {onDelete && (
            <Button
              variant="outline"
              size="sm"
              className="text-destructive border-destructive/30 hover:bg-destructive hover:text-white hover:border-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive focus-visible:ring-offset-2"
              onClick={onDelete}
            >
              <Trash2 className="w-3.5 h-3.5 mr-1.5" />
              {t('deleteButton')}
            </Button>
          )}
          <div className="flex-1" />
          <Button variant="outline" className="bg-transparent" onClick={onClose}>
            {t('cancelButton')}
          </Button>
          <Button
            className="bg-primary hover:bg-primary/90"
            onClick={handleSave}
            disabled={!label.trim()}
          >
            {t('saveButton')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

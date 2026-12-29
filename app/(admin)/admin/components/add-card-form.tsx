'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { uploadAdminCard } from '@/lib/admin-card-upload';
import {
  CONVERTIBLE_IMAGE_ACCEPT,
  convertForUpload,
  isUploadCandidate,
} from '@/lib/convert-upload-image';
import type { PixelRect } from '@/lib/crop-image';
import { filenameToLabel } from '@/lib/filename-label';
import { ImageCropModal } from './image-crop-modal';

interface Photo {
  file: File;
  previewUrl: string;
  crop?: PixelRect;
}

/** Adds one card to a board, with the same choices as the bulk create form. */
export function AddCardForm({ boardId, onClose }: { boardId: string; onClose: () => void }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [reIllustrate, setReIllustrate] = useState(false);
  const [useFilenameLabel, setUseFilenameLabel] = useState(true);
  const [cropping, setCropping] = useState(false);
  const [reading, setReading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const previewUrl = photo?.previewUrl;
  useEffect(() => {
    if (!previewUrl) return;
    return () => URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  const filenameLabel = photo && useFilenameLabel ? filenameToLabel(photo.file.name) : '';

  async function onFileSelected(selected: File | undefined) {
    if (!selected) return;
    setPhoto(null);
    setError(null);
    setReading(true);
    try {
      if (!isUploadCandidate(selected)) throw new Error('Not an image');
      const file = await convertForUpload(selected);
      setPhoto({ file, previewUrl: URL.createObjectURL(file) });
    } catch {
      setError(`Couldn’t read ${selected.name}. Save as JPG and retry.`);
    } finally {
      setReading(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting || reading) return;
    if (!photo) {
      setError((prev) => prev ?? 'Choose a photo');
      inputRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const card = await uploadAdminCard(`/api/admin/boards/${boardId}/cards`, {
        file: photo.file,
        label: filenameLabel,
        keepPhoto: !reIllustrate,
        crop: photo.crop,
      });
      // The card exists either way; a failed one shows its error in the grid.
      if (card.status === 'error') toast.error(`Card #${card.number} added, but its photo failed`);
      else toast.success(`Card #${card.number} added`);
      router.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add card');
      setSubmitting(false);
    }
  }

  return (
    <>
      <form
        onSubmit={handleSubmit}
        noValidate
        aria-label="Add card"
        className="mb-4 flex flex-col gap-3 rounded-lg border border-foreground/10 bg-background p-4 shadow-sm"
      >
        <input
          ref={inputRef}
          type="file"
          name="photo"
          aria-label="Photo"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'add-card-error' : undefined}
          accept={`image/*,${CONVERTIBLE_IMAGE_ACCEPT}`}
          disabled={submitting}
          onChange={(e) => onFileSelected(e.target.files?.[0])}
          className="block w-full rounded-md text-base text-foreground/70 file:mr-3 file:min-h-11 file:cursor-pointer file:rounded-md file:border-0 file:bg-primary file:px-4 file:py-2 file:text-sm file:font-semibold file:text-white hover:file:bg-primary/90 file:[touch-action:manipulation] focus-visible:outline-2 focus-visible:outline-primary sm:text-sm md:file:min-h-0"
        />

        {photo && (
          <button
            type="button"
            onClick={() => setCropping(true)}
            disabled={submitting}
            aria-label={`Crop ${photo.file.name}`}
            className="relative w-28 touch-manipulation overflow-hidden rounded-md border border-foreground/10 focus-visible:outline-2 focus-visible:outline-primary"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo.previewUrl} alt="" className="aspect-[2/3] w-full object-cover" />
            <span className="absolute left-1 top-1 rounded bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-white">
              {photo.crop ? 'cropped' : 'crop…'}
            </span>
            <span className="absolute inset-x-0 bottom-0 truncate bg-black/50 px-1 py-0.5 text-[10px] text-white">
              {filenameLabel || '(AI label)'}
            </span>
          </button>
        )}

        <div className="flex flex-col">
          <label className="flex min-h-11 items-center gap-2 text-sm text-foreground md:min-h-7">
            <input
              type="checkbox"
              checked={reIllustrate}
              disabled={submitting}
              onChange={(e) => setReIllustrate(e.target.checked)}
            />
            Re-illustrate with AI
          </label>
          <label className="flex min-h-11 items-center gap-2 text-sm text-foreground md:min-h-7">
            <input
              type="checkbox"
              checked={useFilenameLabel}
              disabled={submitting}
              onChange={(e) => setUseFilenameLabel(e.target.checked)}
            />
            Use filename as label (skip AI labeling)
          </label>
        </div>

        {error && (
          <p id="add-card-error" role="alert" className="break-words text-sm text-primary">
            {error}
          </p>
        )}

        <div className="flex gap-2">
          <Button
            type="submit"
            size="sm"
            disabled={submitting || reading}
            className="h-11 touch-manipulation md:h-8"
          >
            {(submitting || reading) && <Spinner aria-hidden="true" />}
            Add
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onClose}
            disabled={submitting}
            className="h-11 touch-manipulation md:h-8"
          >
            Cancel
          </Button>
        </div>
      </form>

      {cropping && photo && (
        <ImageCropModal
          src={photo.previewUrl}
          initialCrop={photo.crop}
          onSave={(crop) => {
            setPhoto({ ...photo, crop });
            setCropping(false);
          }}
          onCancel={() => setCropping(false)}
        />
      )}
    </>
  );
}

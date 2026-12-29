'use client';

import { useState, useEffect, useRef } from 'react';
import Image from 'next/image';
import { GripVertical, AlertTriangle, Layers, Plus, Sparkles, Unlock, Check } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { CardEditModal } from './card-edit-modal';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  DragEndEvent,
  DragStartEvent,
  DragOverEvent,
  DragOverlay,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  rectSortingStrategy,
  arrayMove,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslations } from 'next-intl';
import { generationErrorKind } from '@/lib/generation-error';
import { TOTAL_CARD_COUNT } from '@/lib/constants';
import { useUnlockPriceDisplay } from '@/hooks/use-unlock-price';
import { cardImageProps, CARD_GRID_THUMB_WIDTH } from '@/lib/card-image';
import { estimateProgress, processingStage } from '@/lib/processing-progress';

interface DisplayCard {
  id: string;
  /**
   * Stable React/dnd-kit identifier that survives the optimistic `temp-xxx` →
   * server UUID swap. Prevents AnimatePresence from replaying the enter
   * animation when the server response arrives.
   */
  clientKey: string;
  number: number;
  label: string;
  riddle?: string | null;
  illustration: string;
  originalImage?: string;
  isProcessing?: boolean;
  isSplitting?: boolean;
  /** Server start time (ms) for cards already processing at page load. */
  processingSince?: number;
  error?: string;
  isDefault?: boolean;
  promptOverlay?: string | null;
  fileNameLabel?: string;
  preserveOriginal?: boolean;
  cropData?: import('@/lib/crop-image').PixelRect | null;
}

interface BoardCardGridProps {
  cards: DisplayCard[];
  onDeleteCard: (id: string) => void;
  onCropCard?: (id: string, crop: import('@/lib/crop-image').PixelRect | null) => Promise<void>;
  onChangePhotoMode?: (
    id: string,
    photoMode: import('@/lib/themes/presets').PhotoMode
  ) => Promise<void>;
  onReillustrate?: (id: string, notes: string) => Promise<void>;
  onUpdateLabel: (id: string, label: string, riddle: string) => void;
  onReorderCards: (startIndex: number, endIndex: number) => void;
  onAddMore?: () => void;
  onAddClassic?: () => void;
  /** New photos will be illustrated; the Add custom tile says so with a sparkle. */
  illustrate?: boolean;
  isLocked?: boolean;
  atCardLimit?: boolean;
  onUnlockRequired?: () => void;
}

interface SortableCardProps {
  card: DisplayCard;
  onCardClick: () => void;
  isDragging?: boolean;
}

function SortableCard({ card, onCardClick, isDragging }: SortableCardProps) {
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({
    id: card.clientKey,
    disabled: card.isProcessing,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 50 : undefined,
    borderRadius: '2px',
  };

  return (
    <motion.div
      ref={setNodeRef}
      style={style}
      initial={{ opacity: 0, scale: 0.8 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.8 }}
      transition={{
        opacity: { duration: 0.2 },
        scale: { duration: 0.2 },
      }}
      className={`group relative bg-[#f5f0e1] overflow-hidden shadow-md hover:shadow-lg border-2 border-black/80 outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 ${
        card.isProcessing ? 'cursor-wait' : 'cursor-pointer active:cursor-grabbing'
      } ${isDragging ? 'ring-2 ring-primary ring-offset-2' : ''}`}
      onClick={onCardClick}
      {...attributes}
      {...listeners}
    >
      <CardContent card={card} />
    </motion.div>
  );
}

function CardContent({ card, isOverlay = false }: { card: DisplayCard; isOverlay?: boolean }) {
  const t = useTranslations('BoardEditor.CardGrid');
  const tSheet = useTranslations('BoardEditor.SheetSplit');
  const blocked = generationErrorKind(card.error) === 'content_blocked';
  const revealing = useRevealDelay(Boolean(card.isProcessing), Boolean(card.error));

  return (
    <>
      {/* Card number overlay */}
      <div
        className={`absolute top-2 left-2 ${card.isDefault ? 'bg-accent text-primary-foreground' : 'bg-(--loteria-classic-badge) text-(--loteria-number-ink)'} rounded-full w-9 h-9 flex items-center justify-center font-bold text-lg z-[1] shadow-md font-caveat`}
      >
        {/* Nudge left: Caveat digits sit slightly right of the glyph box, so
            flex-centering leaves them visually off-center in the circle. */}
        <span className="block -translate-x-px">{card.number}</span>
      </div>

      {/* Drag handle indicator */}
      {!card.isProcessing && (
        <div
          className={`absolute top-2 right-2 z-[2] bg-black/50 rounded-md p-1.5 transition-opacity ${
            isOverlay ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          <GripVertical className="w-4 h-4 text-white" />
        </div>
      )}

      {/* Image - portrait aspect ratio matching traditional Lotería cards (2:3) */}
      <div className="relative w-full aspect-[2/3] bg-muted overflow-hidden">
        {card.isProcessing || revealing ? (
          <ProcessingProgress
            photo={card.illustration}
            since={card.processingSince}
            splittingLabel={card.isSplitting ? tSheet('splitting') : undefined}
            complete={revealing && !card.isProcessing}
          />
        ) : card.error ? (
          <div className="w-full h-full flex flex-col items-center justify-center bg-destructive/10 gap-2 px-4">
            <AlertTriangle className="w-8 h-8 text-destructive/60" />
            <p className="text-xs font-medium text-destructive">
              {t(blocked ? 'imageBlocked' : 'generationFailed')}
            </p>
            <p className="text-[10px] text-destructive/60 text-center line-clamp-2">
              {t(blocked ? 'openToUseOriginal' : 'deleteAndRetry')}
            </p>
          </div>
        ) : card.illustration ? (
          <Image
            // Cards render ~180px wide (360px at 2x). Private illustrations get
            // a webp thumbnail from the proxy instead of the full-size ~2-4MB
            // source PNG; public default-card art goes through /_next/image.
            {...cardImageProps(card.illustration, CARD_GRID_THUMB_WIDTH)}
            alt={card.label}
            fill
            sizes="(max-width: 768px) 32vw, 200px"
            className="object-cover pointer-events-none"
            draggable={false}
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-muted">
            <p className="text-xs text-muted-foreground">{t('noImage')}</p>
          </div>
        )}
      </div>

      {/* Label */}
      <div className="p-3 bg-[#f5f0e1]">
        {card.isProcessing ? (
          <div className="h-5 bg-muted-foreground/15 rounded animate-pulse" />
        ) : (
          <p className="font-jost text-sm font-semibold text-center text-foreground line-clamp-2 uppercase tracking-wide">
            {card.label || t('noLabel')}
          </p>
        )}
      </div>
    </>
  );
}

/** How long the full bar shows before the finished card replaces it. */
const REVEAL_DELAY_MS = 450;

/**
 * True for a moment after a card finishes processing successfully, so the
 * progress bar can fill to 100% before the art appears. Set during render
 * (not in an effect) so the finished image never flashes for a frame first.
 */
function useRevealDelay(isProcessing: boolean, hasError: boolean) {
  const [prevProcessing, setPrevProcessing] = useState(isProcessing);
  const [revealing, setRevealing] = useState(false);

  if (isProcessing !== prevProcessing) {
    setPrevProcessing(isProcessing);
    setRevealing(prevProcessing && !isProcessing && !hasError);
  }

  useEffect(() => {
    if (!revealing) return;
    const id = setTimeout(() => setRevealing(false), REVEAL_DELAY_MS);
    return () => clearTimeout(id);
  }, [revealing]);

  return revealing;
}

/**
 * Time-based progress for a card being illustrated. The job reports no real
 * progress, so the bar eases toward ~95% (see lib/processing-progress.ts) and
 * the card swaps to the finished art when it lands. The user's own photo sits
 * faded behind it so the tile reads as "this one, in progress".
 */
function ProcessingProgress({
  photo,
  since,
  splittingLabel,
  complete = false,
}: {
  photo: string;
  since?: number;
  splittingLabel?: string;
  /** The card just finished: fill the bar before the art is revealed. */
  complete?: boolean;
}) {
  const t = useTranslations('BoardEditor.CardGrid.progress');
  // Fixed at mount: the component lives exactly as long as the card is
  // processing, and the clientKey keeps it mounted across the temp → server id swap.
  const [startedAt] = useState(() => Math.min(since ?? Date.now(), Date.now()));
  const [now, setNow] = useState(startedAt);

  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const elapsed = now - startedAt;
  const progress = complete ? 1 : estimateProgress(elapsed);
  const label = splittingLabel ?? t(processingStage(elapsed));

  return (
    <div className="relative w-full h-full bg-gradient-to-br from-primary/10 to-accent/10">
      {photo && (
        <Image
          {...cardImageProps(photo, CARD_GRID_THUMB_WIDTH)}
          alt=""
          aria-hidden
          fill
          sizes="(max-width: 768px) 32vw, 200px"
          className="object-cover opacity-40 blur-[2px] grayscale pointer-events-none"
          draggable={false}
        />
      )}
      <div className="absolute inset-x-2 bottom-2 rounded-md bg-[#f5f0e1]/90 px-2 py-1.5 shadow-sm sm:inset-x-3 sm:bottom-3 sm:px-2.5 sm:py-2">
        <p
          className="mb-1.5 text-center text-[11px] leading-tight font-medium text-foreground text-balance line-clamp-2 sm:text-xs"
          aria-live="polite"
        >
          {label}
        </p>
        <div
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          className="h-1.5 w-full overflow-hidden rounded-full bg-primary/15"
        >
          <div
            className={`h-full w-full origin-left rounded-full bg-primary transition-transform motion-reduce:transition-none ${
              complete ? 'duration-300 ease-out' : 'duration-1000 ease-linear'
            }`}
            style={{ transform: `scaleX(${progress})` }}
          />
        </div>
      </div>
    </div>
  );
}

function DragOverlayCard({ card }: { card: DisplayCard }) {
  return (
    <div
      className="bg-[#f5f0e1] overflow-hidden shadow-2xl ring-2 ring-primary cursor-grabbing rotate-3 scale-105 border-2 border-black/80"
      style={{ borderRadius: '2px' }}
    >
      <CardContent card={card} isOverlay />
    </div>
  );
}

export function BoardCardGrid({
  cards,
  onDeleteCard,
  onCropCard,
  onChangePhotoMode,
  onReillustrate,
  onUpdateLabel,
  onReorderCards,
  onAddMore,
  onAddClassic,
  illustrate = false,
  isLocked = false,
  atCardLimit = false,
  onUnlockRequired,
}: BoardCardGridProps) {
  const t = useTranslations('BoardEditor.CardGrid');
  const unlockPrice = useUnlockPriceDisplay();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [editingCardId, setEditingCard] = useState<string | null>(null);
  const editingCard = cards.find((card) => card.id === editingCardId);
  const [deletingCardId, setDeletingCardId] = useState<string | null>(null);
  // Track the live-reordered cards during drag
  const [liveCards, setLiveCards] = useState<DisplayCard[]>(cards);

  const deletingCard = deletingCardId ? cards.find((c) => c.id === deletingCardId) : null;
  const justDragged = useRef(false);

  function handleCardClick(card: DisplayCard) {
    if (justDragged.current) return;
    if (card.isProcessing) return;
    setEditingCard(card.id);
  }

  function handleDeleteCard() {
    if (!deletingCardId) return;
    onDeleteCard(deletingCardId);
    setDeletingCardId(null);
  }

  // Sync liveCards with cards prop when not dragging
  useEffect(() => {
    if (!activeId) {
      setLiveCards(cards);
    }
  }, [cards, activeId]);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8, // Require 8px movement before drag starts
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 200, // 200ms delay for touch to distinguish from scroll
        tolerance: 5,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const activeCard = activeId ? cards.find((c) => c.clientKey === activeId) : null;

  const handleDragStart = (event: DragStartEvent) => {
    setActiveId(event.active.id as string);
    setLiveCards(cards);
  };

  const handleDragOver = (event: DragOverEvent) => {
    const { active, over } = event;

    if (over && active.id !== over.id) {
      setLiveCards((currentCards) => {
        const oldIndex = currentCards.findIndex((c) => c.clientKey === active.id);
        const newIndex = currentCards.findIndex((c) => c.clientKey === over.id);

        if (oldIndex !== -1 && newIndex !== -1) {
          return arrayMove(currentCards, oldIndex, newIndex);
        }
        return currentCards;
      });
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active } = event;

    // Find where the card started (in original cards array)
    const oldIndex = cards.findIndex((c) => c.clientKey === active.id);
    // Find where the card ended up (in liveCards after all drag overs)
    const newIndex = liveCards.findIndex((c) => c.clientKey === active.id);

    if (oldIndex !== newIndex) {
      onReorderCards(oldIndex, newIndex);
    }

    justDragged.current = true;
    setActiveId(null);
    setTimeout(() => {
      justDragged.current = false;
    }, 0);
  };

  const handleDragCancel = () => {
    justDragged.current = true;
    setActiveId(null);
    setLiveCards(cards);
    setTimeout(() => {
      justDragged.current = false;
    }, 0);
  };

  if (cards.length === 0) {
    return null;
  }

  // Use liveCards for display during drag, otherwise use cards
  const displayCards = activeId ? liveCards : cards;

  return (
    <div className="w-full">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        <SortableContext
          items={displayCards.map((c) => c.clientKey)}
          strategy={rectSortingStrategy}
        >
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-4 xl:grid-cols-5 gap-2 sm:gap-3">
            <AnimatePresence>
              {displayCards.map((card) => (
                <SortableCard
                  key={card.clientKey}
                  card={card}
                  onCardClick={() => handleCardClick(card)}
                  isDragging={activeId === card.clientKey}
                />
              ))}
            </AnimatePresence>

            {/* Inline unlock tile (Treatment C) when locked at card limit */}
            {isLocked && atCardLimit && onUnlockRequired ? (
              <div
                className="col-span-3 md:col-span-3 lg:col-span-4 xl:col-span-5 md:row-span-2 rounded-sm border-2 border-dashed border-primary/40 p-3 md:p-5 flex items-center gap-3 md:gap-5"
                style={{
                  background: 'linear-gradient(135deg, #faf5e6 0%, #f2e6c8 100%)',
                }}
              >
                <div className="shrink-0 w-11 h-11 md:w-14 md:h-14 rounded-full bg-primary text-white flex items-center justify-center shadow-lg">
                  <Unlock className="w-5 h-5 md:w-6 md:h-6" aria-hidden="true" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-[9px] md:text-[10px] font-mono uppercase tracking-wider text-primary mb-0.5">
                    {t('freeLimitReached')}
                  </div>
                  <div className="font-bold text-[13px] md:text-[14px] leading-tight">
                    {t('keepBuildingPrefix')}{' '}
                    <span className="font-caveat text-[18px] md:text-xl text-primary">
                      {t('moreCards', { count: TOTAL_CARD_COUNT - cards.length })}
                    </span>{' '}
                    {t('keepBuildingSuffix')}
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-foreground/70">
                    <span className="flex items-center gap-1">
                      <Check className="w-3 h-3 text-emerald-600" />
                      {t('featureCards')}
                    </span>
                    <span className="flex items-center gap-1">
                      <Check className="w-3 h-3 text-emerald-600" />
                      {t('featureExports')}
                    </span>
                    <span className="flex items-center gap-1">
                      <Check className="w-3 h-3 text-emerald-600" />
                      {t('featureWatermarks')}
                    </span>
                  </div>
                </div>
                <button
                  onClick={onUnlockRequired}
                  className="px-3.5 py-2 rounded-lg bg-primary text-white font-semibold text-xs flex items-center gap-1.5 shadow-sm whitespace-nowrap hover:bg-primary/90 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  {t('unlockButton', { price: unlockPrice })}
                </button>
              </div>
            ) : onAddMore || onAddClassic ? (
              <>
                {onAddMore ? (
                  <button
                    onClick={onAddMore}
                    className="rounded-sm flex flex-col text-muted-foreground hover:text-primary hover:bg-primary/5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                    style={{ border: '1.5px dashed rgba(0,0,0,0.2)' }}
                  >
                    <div className="aspect-[2/3] flex flex-col items-center justify-center gap-1.5">
                      <div className="w-8 h-8 rounded-full bg-white border border-border flex items-center justify-center">
                        <Plus className="w-4 h-4" />
                      </div>
                      <span className="px-2 text-center text-[10px] font-semibold text-balance uppercase tracking-wider">
                        {illustrate && (
                          <Sparkles
                            className="mr-1 inline size-3 align-[-2px]"
                            aria-hidden="true"
                          />
                        )}
                        {t('addMore')}
                      </span>
                    </div>
                    <div className="p-3">
                      <p className="text-sm font-semibold text-center uppercase tracking-wide opacity-0 select-none">
                        &nbsp;
                      </p>
                    </div>
                  </button>
                ) : null}
                {onAddClassic ? (
                  <button
                    onClick={onAddClassic}
                    className="rounded-sm flex flex-col text-secondary-foreground hover:text-primary hover:bg-secondary/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                    style={{ border: '1.5px dashed var(--secondary)' }}
                    aria-label={t('addClassicTile')}
                  >
                    <div className="aspect-[2/3] flex flex-col items-center justify-center gap-1.5">
                      <div className="w-8 h-8 rounded-full bg-secondary/15 border border-secondary/40 flex items-center justify-center">
                        <Layers className="w-4 h-4 text-secondary-foreground" aria-hidden="true" />
                      </div>
                      <span className="px-2 text-center text-[10px] font-semibold text-balance uppercase tracking-wider">
                        {t('addClassicTile')}
                      </span>
                    </div>
                    <div className="p-3">
                      <p className="text-sm font-semibold text-center uppercase tracking-wide opacity-0 select-none">
                        &nbsp;
                      </p>
                    </div>
                  </button>
                ) : null}
              </>
            ) : null}
          </div>
        </SortableContext>

        <DragOverlay>{activeCard ? <DragOverlayCard card={activeCard} /> : null}</DragOverlay>
      </DndContext>

      {editingCard && (
        <CardEditModal
          key={editingCard.id}
          preserveOriginal={editingCard.preserveOriginal}
          isProcessing={editingCard.isProcessing}
          processingError={editingCard.error}
          onChangePhotoMode={
            !editingCard.isDefault && editingCard.originalImage && onChangePhotoMode
              ? (mode) => onChangePhotoMode(editingCard.id, mode)
              : undefined
          }
          onReillustrate={
            !editingCard.isDefault && editingCard.originalImage && onReillustrate
              ? (notes) => onReillustrate(editingCard.id, notes)
              : undefined
          }
          isLocked={isLocked}
          onUnlockRequired={onUnlockRequired}
          card={{
            id: editingCard.id,
            promptOverlay: editingCard.promptOverlay,
            label: editingCard.label,
            illustration: editingCard.illustration,
            number: editingCard.number,
            riddle: editingCard.riddle,
          }}
          originalImage={editingCard.originalImage}
          fileNameLabel={editingCard.fileNameLabel}
          cropData={editingCard.cropData}
          onCrop={
            editingCard.preserveOriginal && onCropCard
              ? (crop) => onCropCard(editingCard.id, crop)
              : undefined
          }
          onSave={(newLabel, newRiddle) => {
            onUpdateLabel(editingCard.id, newLabel, newRiddle);
            setEditingCard(null);
          }}
          onDelete={() => {
            setDeletingCardId(editingCard.id);
            setEditingCard(null);
          }}
          onClose={() => setEditingCard(null)}
        />
      )}

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={!!deletingCardId} onOpenChange={() => setDeletingCardId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('deleteDialogTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {deletingCard
                ? t(deletingCard.label ? 'deleteDialogDescWithLabel' : 'deleteDialogDescNoLabel', {
                    number: deletingCard.number,
                    label: deletingCard.label,
                  })
                : t('deleteDialogDescNoLabel')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('deleteDialogCancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={handleDeleteCard} className="bg-red-600 hover:bg-red-700">
              {t('deleteDialogConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

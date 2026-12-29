'use client';

import { useState, useEffect, useRef } from 'react';
import { useSearchParams, useParams } from 'next/navigation';
import { Link, useRouter } from '@/i18n/navigation';
import { Layers, Lock, Smartphone, Unlock, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useBoard } from '@/hooks/use-boards';
import { chosenFilenameLabel } from '@/lib/filename-label';
import { useBoardCards } from '@/hooks/use-board-cards';
import { BoardSwitcher } from '@/components/board-switcher';
import { AccountMenu } from '@/components/account-menu';
import { rememberBoard } from '@/lib/boards/recent-board';
import { BoardPreviewPanel } from '@/components/board-preview-panel';
import { BoardActionBar, BoardActionBarRef } from '@/components/board-action-bar';
import { BoardCardGrid } from '@/components/board-card-grid';
import { SheetUnlockBanner } from '@/components/sheet-unlock-banner';
import { PhotoDropZone } from '@/components/photo-drop-zone';
import { UnlockPrompt, type UnlockTrigger } from '@/components/unlock-prompt';
import { PhoneLinkDialog } from '@/components/phone-upload/phone-link-dialog';
import { usePhoneLink } from '@/hooks/use-phone-link';
import { DefaultCardsPicker } from '@/components/default-cards-picker';
import { toast } from 'sonner';
import posthog from 'posthog-js';
import { LanguageSwitch } from '@/components/language-switch';
import { useTranslations, useLocale } from 'next-intl';
import { FREE_CARD_LIMIT, TOTAL_CARD_COUNT } from '@/lib/constants';
import { illustrationsLeftNotice } from '@/lib/boards/illustrations-left';
import { useUnlockPriceDisplay } from '@/hooks/use-unlock-price';
import {
  OnboardingTrigger,
  OnboardingCompleteWatcher,
} from '@/components/onboarding/onboarding-trigger';
import { ANCHOR_UPLOAD, TOUR_BOARD_ADD_PHOTO } from '@/components/onboarding/onboarding-steps';
import { firePurchaseConversion, consumePendingSignupConversion } from '@/lib/google-ads';

export default function BoardEditorPage() {
  const { boardId } = useParams<{ boardId: string }>();
  return <BoardEditor key={boardId} boardId={boardId} />;
}

function BoardEditor({ boardId }: { boardId: string }) {
  const t = useTranslations('BoardEditor.Page');
  const locale = useLocale();
  const unlockPrice = useUnlockPriceDisplay();
  const router = useRouter();
  const searchParams = useSearchParams();
  const actionBarRef = useRef<BoardActionBarRef>(null);

  const {
    board,
    isLoading: boardLoading,
    updateBoard,
    refreshBoard,
    pendingPhotoMode,
    illustrationsRemaining,
    refreshIllustrationsRemaining,
  } = useBoard(boardId);
  const {
    cards,
    isLoading: cardsLoading,
    addCards,
    addDefaultCards,
    updateCardLabel,
    changePhotoMode,
    reillustrateCard,
    refreshCards,
    syncCards,
    deleteCard,
    reorderCards,
    cardLimit,
    CardStreamSubscriptions,
  } = useBoardCards(boardId, board?.isUnlocked, board?.photoMode, refreshBoard);

  const [isEditingName, setIsEditingName] = useState(false);
  const [editedName, setEditedName] = useState('');
  const wasEditingName = useRef(false);
  const [unlockPromptOpen, setUnlockPromptOpen] = useState(false);
  const [defaultsPickerOpen, setDefaultsPickerOpen] = useState(false);
  const phoneLink = usePhoneLink(boardId, syncCards);
  const [unlockTrigger, setUnlockTrigger] = useState<UnlockTrigger>('card_limit');

  // Completes the Google-OAuth signup conversion started on the sign-up page:
  // new users land here via /start, so the dashboard never sees them.
  useEffect(() => {
    if (consumePendingSignupConversion()) {
      posthog.capture('signed_up', { method: 'google' });
    }
  }, []);

  // Handle payment success/cancel from Stripe redirect
  useEffect(() => {
    const payment = searchParams.get('payment');
    if (payment === 'success') {
      firePurchaseConversion(searchParams.get('session_id') ?? undefined);
      toast.success(t('toasts.boardUnlockedTitle'), {
        description: t('toasts.boardUnlockedDesc'),
      });
      refreshBoard();
      router.replace(`/boards/${boardId}`);
    } else if (payment === 'cancelled') {
      toast.info(t('toasts.paymentCancelled'));
      router.replace(`/boards/${boardId}`);
    }
  }, [searchParams, boardId, refreshBoard, router]);

  useEffect(() => {
    if (board?.id === boardId) {
      if (!board.viewingAsAdmin) rememberBoard(boardId);
      document.title = `${board.name} — Lotería Generator`;
    }
  }, [boardId, board?.id, board?.name, board?.viewingAsAdmin]);

  useEffect(() => {
    if (wasEditingName.current && !isEditingName) {
      document.getElementById(`board-switcher-${boardId}`)?.focus();
    }
    wasEditingName.current = isEditingName;
  }, [boardId, isEditingName]);

  // Each finished illustration uses one up. Debounced so a batch refreshes once.
  const processingCount = cards.filter((c) => c.status === 'processing' || c.isProcessing).length;
  const previousProcessingCount = useRef(0);
  const countIsStale = useRef(false);
  useEffect(() => {
    if (processingCount < previousProcessingCount.current) countIsStale.current = true;
    previousProcessingCount.current = processingCount;
    if (!countIsStale.current || !board?.isUnlocked) return;
    const timer = setTimeout(() => {
      countIsStale.current = false;
      void refreshIllustrationsRemaining();
    }, 1000);
    return () => clearTimeout(timer);
  }, [processingCount, board?.isUnlocked, refreshIllustrationsRemaining]);

  // Update edited name when board loads
  useEffect(() => {
    if (board?.name) {
      setEditedName(board.name);
    }
  }, [board?.name]);

  async function handleSaveName() {
    if (editedName.trim() && editedName !== board?.name) {
      await updateBoard({ name: editedName.trim() });
    }
    setIsEditingName(false);
  }

  function openUnlockPrompt(trigger: UnlockTrigger) {
    setUnlockTrigger(trigger);
    setUnlockPromptOpen(true);
    posthog.capture('unlock_prompt_shown', {
      trigger,
      board_id: boardId,
      theme: board?.styleOptions?.presetId ?? 'classic',
      locale,
    });
  }

  function handleFilesSelected(files: File[], options: { useFileNames: boolean }) {
    const slotsAvailable = cardLimit - cards.length;
    const filesToAdd = files.slice(0, slotsAvailable);

    if (files.length > slotsAvailable && !board?.isUnlocked) {
      openUnlockPrompt('card_limit');
    }

    if (filesToAdd.length > 0) {
      addCards(filesToAdd, options);
    }
  }

  function handleCardLimitReached() {
    openUnlockPrompt('card_limit');
  }

  const isLoading = boardLoading || cardsLoading;
  const atCardLimit = !board?.isUnlocked && cards.length >= cardLimit;

  // Convert BoardCard to format expected by components
  const displayCards = cards.map((card) => ({
    id: card.id,
    clientKey: card.clientKey,
    number: card.number,
    label: card.label,
    riddle: card.riddle,
    preserveOriginal: card.preserveOriginal,
    cropData: card.cropData,
    imageVersion: card.imageVersion,
    illustration:
      card.localIllustration ||
      card.localOriginalImage ||
      (card.isDefault && card.illustrationUrl
        ? card.illustrationUrl
        : card.illustrationUrl
          ? `/api/images/${boardId}/${card.id}/illustration?v=${card.imageVersion ?? 0}`
          : card.originalImageUrl
            ? `/api/images/${boardId}/${card.id}/original`
            : ''),
    originalImage:
      card.localOriginalImage ||
      (card.originalImageUrl ? `/api/images/${boardId}/${card.id}/original` : undefined),
    isProcessing: card.isProcessing || card.status === 'processing',
    isSplitting: card.isSplitting,
    processingSince: card.processingSince,
    error:
      card.status === 'error' ? card.errorMessage || t('toasts.errorProcessingCard') : undefined,
    isDefault: card.isDefault,
    promptOverlay: card.promptOverlay,
    // A sheet's file name describes the whole sheet, not the card cut from it.
    fileNameLabel: card.fromSheet ? '' : chosenFilenameLabel(card.originalFilename),
  }));

  const alreadyAddedDefaultIds = new Set(
    cards.map((c) => c.defaultCardId).filter((id): id is string => !!id)
  );
  const leftNotice =
    board?.isUnlocked && illustrationsRemaining && board.photoMode !== 'original'
      ? illustrationsLeftNotice(illustrationsRemaining, cards.length >= cardLimit)
      : null;
  const remainingSlots = Math.max(0, cardLimit - cards.length);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background">
        <header className="border-b border-black/5 bg-white/70 backdrop-blur-sm sticky top-0 z-30">
          <div className="max-w-[1400px] mx-auto px-6 py-3 flex items-center justify-between">
            <Skeleton className="h-6 w-48" />
            <LanguageSwitch />
          </div>
        </header>
        <main className="mx-auto grid max-w-[1400px] gap-5 px-3 py-5 md:px-6 lg:grid-cols-[minmax(0,1fr)_19rem] xl:grid-cols-[minmax(0,1fr)_21rem]">
          <div className="space-y-4">
            <Skeleton className="h-[36rem] w-full rounded-xl" />
            <Skeleton className="h-36 w-full rounded-xl" />
          </div>
          <Skeleton className="hidden h-[36rem] rounded-xl lg:block" />
        </main>
      </div>
    );
  }

  if (!board) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <h2 className="text-xl font-semibold mb-2">{t('boardNotFoundTitle')}</h2>
          <Button asChild>
            <Link href="/start">{t('boardNotFoundCta')}</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background flex flex-col">
      {/* Header */}
      <header className="border-b border-border bg-background/95 backdrop-blur-sm sticky top-0 z-30">
        <div className="max-w-[1400px] mx-auto px-4 md:px-6 py-3 flex items-center justify-between gap-3">
          <div className="flex flex-1 items-center gap-3 min-w-0">
            <div className="flex-1 min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                {isEditingName ? (
                  <Input
                    value={editedName}
                    onChange={(e) => setEditedName(e.target.value)}
                    onBlur={handleSaveName}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSaveName();
                      if (e.key === 'Escape') setIsEditingName(false);
                    }}
                    className="min-w-0 max-w-[240px] h-11 text-base"
                    name="boardName"
                    autoComplete="off"
                    autoFocus
                    aria-label={t('renameInputAriaLabel')}
                  />
                ) : (
                  <h1 className="min-w-0 text-[17px] md:text-[15px]">
                    <BoardSwitcher
                      board={board}
                      onRename={() => {
                        setEditedName(board.name);
                        setIsEditingName(true);
                      }}
                    />
                  </h1>
                )}
                {board.isUnlocked ? (
                  <span className="hidden md:inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                    <Unlock className="w-2.5 h-2.5" />
                    {t('unlockedBadge')}
                  </span>
                ) : (
                  <span className="hidden md:inline-flex shrink-0 items-center gap-1 px-1.5 py-0.5 rounded-md text-[9px] md:text-[10px] font-mono uppercase tracking-wider md:tracking-normal md:font-medium bg-primary/10 text-primary border border-primary/20">
                    <Lock className="w-2.5 h-2.5" />
                    {t('freeBadge')}
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <LanguageSwitch />
            <AccountMenu />
            {!board.isUnlocked && atCardLimit && (
              <button
                onClick={() => openUnlockPrompt('card_limit')}
                className="hidden md:flex px-3 min-h-11 rounded-lg text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90 items-center gap-1 md:gap-1.5 shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
              >
                <Unlock className="w-3.5 h-3.5" />
                <span className="hidden md:inline">{t('unlockButtonPrefix')}</span>{' '}
                {t('unlockButtonShort', { price: unlockPrice })}
              </button>
            )}
          </div>
        </div>
      </header>

      {board.viewingAsAdmin && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-secondary/40 bg-secondary/15 px-3 py-2 text-sm"
        >
          <span className="font-medium">Viewing a customer’s board as admin</span>
          <a
            href={`/admin/boards/${boardId}`}
            className="font-medium text-primary underline underline-offset-2 hover:text-primary/80"
          >
            Back to admin
          </a>
        </div>
      )}

      <main className="flex-1 flex flex-col">
        <OnboardingTrigger
          tour={TOUR_BOARD_ADD_PHOTO}
          enabled={cards.length === 0 && !board.viewingAsAdmin}
        />
        <OnboardingCompleteWatcher done={cards.length > 0} />
        <div className="mx-auto grid w-full max-w-[1400px] flex-1 gap-5 px-3 pt-3 pb-[calc(6rem+env(safe-area-inset-bottom))] md:px-6 md:pt-5 lg:grid-cols-[minmax(0,1fr)_19rem] lg:pb-6 xl:grid-cols-[minmax(0,1fr)_21rem]">
          <div className="min-w-0 space-y-4">
            {!board.isUnlocked && (board.sheetCardsFound ?? 0) > cards.length && (
              <SheetUnlockBanner
                foundCount={board.sheetCardsFound ?? 0}
                onUnlock={() => openUnlockPrompt('card_limit')}
              />
            )}
            <BoardActionBar
              ref={actionBarRef}
              onFilesSelected={handleFilesSelected}
              cardCount={cards.length}
              maxCards={cardLimit}
              processingCount={processingCount}
              styleOptions={board.styleOptions}
              photoMode={pendingPhotoMode ?? board.photoMode}
              photoModeSaving={pendingPhotoMode !== null}
              onPhotoModeChange={(photoMode) => updateBoard({ photoMode })}
              isUnlocked={board.isUnlocked}
              onUnlockRequired={handleCardLimitReached}
              onOpenDefaults={() => setDefaultsPickerOpen(true)}
              onAddFromPhone={
                board.viewingAsAdmin ? undefined : () => phoneLink.openDialog('action_bar')
              }
            />
            {/* Cards; photos dropped anywhere here are added like the drop area above. */}
            <PhotoDropZone onDropFiles={(files) => actionBarRef.current?.dropFiles(files)}>
              {cards.length > 0 ? (
                <div className="min-w-0">
                  <div className="flex items-center justify-between mb-3">
                    <h2 className="text-[13px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                      {t('yourCards')}
                      <span className="ml-2 font-normal tracking-normal tabular-nums">
                        {cards.length}/{cardLimit}
                      </span>
                      {leftNotice && (
                        <span className="ml-2 font-normal normal-case tracking-normal tabular-nums text-foreground">
                          {t(leftNotice.kind === 'redos' ? 'redosLeft' : 'illustrationsLeft', {
                            count: leftNotice.count,
                          })}
                        </span>
                      )}
                    </h2>
                    <span className="text-[11px] font-mono text-muted-foreground hidden md:block">
                      {t('dragToReorder')}
                    </span>
                  </div>
                  <BoardCardGrid
                    cards={displayCards}
                    onCropCard={async (cardId, cropData) => {
                      const response = await fetch(`/api/boards/${boardId}/cards`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ cardId, cropData }),
                      });
                      if (!response.ok) throw new Error('Crop failed');
                      await refreshCards();
                    }}
                    onChangePhotoMode={changePhotoMode}
                    onReillustrate={reillustrateCard}
                    onDeleteCard={deleteCard}
                    onUpdateLabel={updateCardLabel}
                    onReorderCards={reorderCards}
                    onAddMore={() => actionBarRef.current?.triggerFileSelect('add_tile')}
                    onAddClassic={() => setDefaultsPickerOpen(true)}
                    illustrate={(pendingPhotoMode ?? board.photoMode) !== 'original'}
                    isLocked={!board.isUnlocked}
                    atCardLimit={atCardLimit}
                    onUnlockRequired={handleCardLimitReached}
                  />
                </div>
              ) : (
                /* Empty state for boards with no cards */
                <div className="flex-1 flex items-center justify-center px-6 py-10">
                  <div className="text-center max-w-sm">
                    <div className="w-16 h-16 rounded-full bg-primary/10 flex items-center justify-center mx-auto mb-4">
                      <Upload className="w-8 h-8 text-primary" />
                    </div>
                    <h2 className="text-xl font-bold mb-2">{t('emptyStateTitle')}</h2>
                    <p className="text-sm text-muted-foreground mb-6">{t('emptyStateDesc')}</p>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <button
                        id={ANCHOR_UPLOAD}
                        onClick={() => actionBarRef.current?.triggerFileSelect('empty_state')}
                        className="attention-bounce px-5 py-3 rounded-lg bg-primary text-white text-sm font-semibold flex items-center gap-2 shadow-sm hover:bg-primary/90 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                      >
                        <Upload className="w-4 h-4" />
                        <span className="lg:hidden">{t('emptyStateCtaShort')}</span>
                        <span className="hidden lg:inline">{t('emptyStateCta')}</span>
                      </button>
                      <button
                        onClick={() => setDefaultsPickerOpen(true)}
                        className="px-5 py-3 rounded-lg bg-secondary/15 border border-secondary/40 text-foreground text-sm font-semibold flex items-center gap-2 hover:bg-secondary/25 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                      >
                        <Layers className="w-4 h-4" aria-hidden="true" />
                        {t('emptyStateAddClassic')}
                      </button>
                      {!board.viewingAsAdmin && (
                        <button
                          onClick={() => phoneLink.openDialog('empty_state')}
                          className="hidden min-h-11 basis-full items-center justify-center gap-2 text-sm font-semibold text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 lg:flex"
                        >
                          <Smartphone className="w-4 h-4" aria-hidden="true" />
                          {t('emptyStateFromPhone')}
                        </button>
                      )}
                    </div>
                    <p className="mt-5 font-mono text-[11px] tracking-wider text-muted-foreground">
                      {t('emptyStateFreePaidNote', {
                        free: FREE_CARD_LIMIT,
                        price: unlockPrice,
                        total: TOTAL_CARD_COUNT,
                      })}
                    </p>
                  </div>
                </div>
              )}
            </PhotoDropZone>
          </div>
          <BoardPreviewPanel
            boardId={boardId}
            styles={board.styleOptions}
            photoMode={board.photoMode}
            boardName={board.name}
            cards={displayCards}
            isUnlocked={board.isUnlocked}
            canAddPhotos={
              pendingPhotoMode === null && (cards.length < cardLimit || !board.isUnlocked)
            }
            onAddPhotos={() => actionBarRef.current?.triggerFileSelect('preview')}
            onUnlock={() => openUnlockPrompt('preview')}
            onSaveDesign={updateBoard}
          />
        </div>
      </main>

      {/* Unlock Prompt */}
      <UnlockPrompt
        boardId={boardId}
        boardName={board.name}
        trigger={unlockTrigger}
        open={unlockPromptOpen}
        onOpenChange={setUnlockPromptOpen}
      />

      <PhoneLinkDialog phoneLink={phoneLink} cardCount={cards.length} />

      <DefaultCardsPicker
        open={defaultsPickerOpen}
        onClose={() => setDefaultsPickerOpen(false)}
        onAdd={(ids) => addDefaultCards(ids)}
        alreadyAddedIds={alreadyAddedDefaultIds}
        remainingSlots={remainingSlots}
        cardLimit={cardLimit}
      />

      {CardStreamSubscriptions}
    </div>
  );
}

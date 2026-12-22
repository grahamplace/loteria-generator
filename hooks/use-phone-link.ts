'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale } from 'next-intl';
import posthog from 'posthog-js';

/** While the code is on screen the user is watching for photos, so check often. */
const OPEN_POLL_MS = 3_000;
/** After closing it, their phone may still be uploading. */
const CLOSED_POLL_MS = 10_000;
/** Reopening reuses the code unless it is about to run out. */
const MIN_REUSE_MS = 10 * 60 * 1000;

interface Link {
  url: string;
  expiresAt: number;
}

export interface PhoneLink {
  open: boolean;
  setOpen: (open: boolean) => void;
  openDialog: (source: 'action_bar' | 'empty_state') => void;
  status: 'loading' | 'ready' | 'expired' | 'error';
  url: string | null;
  createLink: () => Promise<void>;
}

/**
 * The "add photos from your phone" code for a board. While a code is live and
 * the tab is visible, calls `onSync` on a timer to bring in photos the phone
 * added. It stops when the code expires, so a forgotten tab doesn't keep the
 * database awake.
 */
export function usePhoneLink(boardId: string, onSync: () => Promise<void>): PhoneLink {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState<Link | null>(null);
  const [status, setStatus] = useState<PhoneLink['status']>('loading');

  const onSyncRef = useRef(onSync);
  useEffect(() => {
    onSyncRef.current = onSync;
  }, [onSync]);

  const createLink = useCallback(async () => {
    setStatus('loading');
    try {
      const response = await fetch(`/api/boards/${boardId}/phone-link`, { method: 'POST' });
      if (!response.ok) throw new Error('Failed to create phone link');
      const { path, expiresAt } = await response.json();
      const url = new URL(path, window.location.origin);
      if (locale === 'es-MX') url.searchParams.set('lang', 'es');
      setLink({ url: url.toString(), expiresAt: new Date(expiresAt).getTime() });
      setStatus('ready');
    } catch {
      setLink(null);
      setStatus('error');
    }
  }, [boardId, locale]);

  function openDialog(source: 'action_bar' | 'empty_state') {
    setOpen(true);
    posthog.capture('phone_link_opened', { source, board_id: boardId });
    if (!link || link.expiresAt - Date.now() < MIN_REUSE_MS) void createLink();
  }

  useEffect(() => {
    if (!link) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;

    async function tick() {
      clearTimeout(timer);
      if (document.visibilityState === 'visible') await onSyncRef.current();
      if (stopped) return;
      if (Date.now() >= link!.expiresAt) {
        setLink(null);
        setStatus('expired');
        return;
      }
      timer = setTimeout(tick, open ? OPEN_POLL_MS : CLOSED_POLL_MS);
    }
    function onVisible() {
      if (document.visibilityState === 'visible') void tick();
    }

    timer = setTimeout(tick, open ? OPEN_POLL_MS : 0);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [link, open]);

  return { open, setOpen, openDialog, status, url: link?.url ?? null, createLink };
}

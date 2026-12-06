'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Ban, Loader2, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * Toggle a user's ban. Banning signs them out and blocks sign-in, so it takes
 * an inline confirm; unbanning is one click.
 */
export function BanUserButton({ userId, banned }: { userId: string; banned: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);

  // Move focus into the confirm step, and back to the trigger on cancel.
  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
    else if (wasConfirming.current) triggerRef.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  function setBanned(next: boolean) {
    startTransition(async () => {
      try {
        const res = await fetch(`/api/admin/users/${userId}/ban`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ banned: next }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? `Request failed (${res.status})`);
        }
        toast.success(next ? 'User banned' : 'User unbanned');
        setConfirming(false);
        router.refresh();
      } catch (err) {
        toast.error((err as Error).message || 'Failed to update ban');
      }
    });
  }

  if (banned) {
    return (
      <Button size="sm" variant="outline" onClick={() => setBanned(false)} disabled={pending}>
        {pending ? (
          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
        ) : (
          <Undo2 className="mr-1.5 h-3.5 w-3.5" />
        )}
        Unban
      </Button>
    );
  }

  if (confirming) {
    return (
      <div className="flex items-center gap-2">
        <Button
          ref={confirmRef}
          size="sm"
          variant="destructive"
          onClick={() => setBanned(true)}
          disabled={pending}
        >
          {pending && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
          Confirm ban
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={pending}>
          Cancel
        </Button>
      </div>
    );
  }

  return (
    <Button ref={triggerRef} size="sm" variant="outline" onClick={() => setConfirming(true)}>
      <Ban className="mr-1.5 h-3.5 w-3.5" />
      Ban user…
    </Button>
  );
}

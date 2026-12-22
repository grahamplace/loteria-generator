'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CheckCircle2 } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import type { PhoneLink } from '@/hooks/use-phone-link';

/** Shows the code to scan, then counts photos as they arrive from the phone. */
export function PhoneLinkDialog({
  phoneLink,
  cardCount,
}: {
  phoneLink: PhoneLink;
  cardCount: number;
}) {
  const t = useTranslations('BoardEditor.PhoneLink');
  return (
    <Dialog open={phoneLink.open} onOpenChange={phoneLink.setOpen}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader className="sm:text-center">
          <DialogTitle className="text-balance">{t('title')}</DialogTitle>
          <DialogDescription className="text-balance">{t('description')}</DialogDescription>
        </DialogHeader>
        {/* Mounted per opening, so the count starts from the cards already there. */}
        <PhoneLinkBody phoneLink={phoneLink} cardCount={cardCount} />
      </DialogContent>
    </Dialog>
  );
}

function PhoneLinkBody({ phoneLink, cardCount }: { phoneLink: PhoneLink; cardCount: number }) {
  const t = useTranslations('BoardEditor.PhoneLink');
  const { status, url, createLink, setOpen } = phoneLink;
  const [initialCount] = useState(cardCount);
  const added = Math.max(0, cardCount - initialCount);

  return (
    <div className="flex flex-col items-center gap-4">
      <div className="flex size-60 items-center justify-center rounded-xl border border-border bg-white p-4 text-foreground">
        {status === 'ready' && url ? (
          <QRCodeSVG
            value={url}
            level="M"
            fgColor="currentColor"
            bgColor="transparent"
            className="size-full"
            role="img"
            aria-label={t('qrLabel')}
          />
        ) : status === 'loading' || status === 'ready' ? (
          <Spinner className="size-6" aria-label={t('loading')} />
        ) : (
          <div role="alert" className="flex flex-col items-center gap-3 text-center text-sm">
            <p>{t(status === 'expired' ? 'expired' : 'error')}</p>
            <Button className="min-h-11" onClick={() => void createLink()}>
              {t(status === 'expired' ? 'newCode' : 'retry')}
            </Button>
          </div>
        )}
      </div>
      <p
        role="status"
        className="flex min-h-6 items-center gap-2 text-sm text-muted-foreground tabular-nums"
      >
        {added > 0 ? (
          <>
            <CheckCircle2 className="size-4 text-accent" aria-hidden="true" />
            <span className="font-medium text-foreground">{t('added', { count: added })}</span>
          </>
        ) : (
          status === 'ready' && t('waiting')
        )}
      </p>
      {added > 0 && (
        <Button className="min-h-11 w-full" onClick={() => setOpen(false)}>
          {t('done')}
        </Button>
      )}
    </div>
  );
}

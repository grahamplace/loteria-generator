import { useTranslations } from 'next-intl';

export function PhoneLinkExpired() {
  const t = useTranslations('PhoneUpload');
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-2 px-6 text-center">
      <h1 className="font-display text-3xl font-bold text-balance">{t('expiredTitle')}</h1>
      <p className="max-w-xs text-muted-foreground text-balance">{t('expiredDesc')}</p>
    </main>
  );
}

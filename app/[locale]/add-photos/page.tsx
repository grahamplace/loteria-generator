import type { Metadata } from 'next';
import { count, eq } from 'drizzle-orm';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { db, cards } from '@/db';
import { PhoneUploader } from '@/components/phone-upload/phone-uploader';
import { PhoneLinkExpired } from '@/components/phone-upload/phone-link-expired';
import { getPhoneUploadBoard } from '@/lib/phone-upload/board';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'PhoneUpload' });
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

/**
 * Where a scanned code lands (via app/p/[token]). No sign-in: the cookie that
 * route set names the one board this phone may add photos to.
 */
export default async function AddPhotosPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);

  const access = await getPhoneUploadBoard();
  if (!access) return <PhoneLinkExpired />;

  const { board } = access;
  const [{ value: cardCount }] = await db
    .select({ value: count() })
    .from(cards)
    .where(eq(cards.boardId, board.id));

  return (
    <PhoneUploader
      boardId={board.id}
      boardName={board.name}
      photoMode={board.photoMode}
      initialCardCount={cardCount}
      initialIsUnlocked={board.isUnlocked}
    />
  );
}

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getCurrentUser, requireCurrentUser } from '@/app/own-auth';
import { getEnv, readCatalog, readProgress } from '@/lib/server';
import { validUploadId } from '@/lib/uploads';
import TitleDetail from './title-detail';

export const dynamic = 'force-dynamic';
type Props = { params: Promise<{ titleId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { titleId } = await params;
  const user = await getCurrentUser();
  if (!user || !titleId || !validUploadId(titleId)) return { title: 'RenFlix', robots: { index: false, follow: false } };
  const title = (await readCatalog(titleId, user.userId))[0];
  if (!title) return { title: 'Релиз не найден — RenFlix', robots: { index: false, follow: false } };
  const siteOrigin = new URL(getEnv().RENFLIX_SITE_ORIGIN || 'http://localhost:3000').origin;
  const name = `${title.name} — RenFlix`;
  const description = (title.description || `${title.kind === 'series' ? 'Сериал' : 'Фильм'} «${title.name}» в RenFlix.`).replace(/\s+/g, ' ').slice(0, 180);
  const images = title.posterUrl ? [new URL(title.posterUrl, siteOrigin).href] : [];
  return { title: name, description, robots: { index: false, follow: false },
    openGraph: { title: name, description, url: `${siteOrigin}/title/${title.id}`, images },
    twitter: { card: 'summary_large_image', title: name, description, images },
  };
}

export default async function TitlePage({ params }: Props) {
  const { titleId } = await params;
  const user = await requireCurrentUser(`/title/${encodeURIComponent(titleId)}`);
  if (!validUploadId(titleId)) notFound();
  const title = (await readCatalog(titleId, user.userId))[0];
  if (!title) notFound();
  const progress = await readProgress(user.userId, titleId);
  return <TitleDetail title={title} progress={progress} />;
}

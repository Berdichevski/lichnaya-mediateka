import LibraryApp from '@/app/components/library-app';
import { requireCurrentUser } from '@/app/own-auth';
import { readCatalog, readProgress } from '@/lib/server';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const user = await requireCurrentUser('/');
  const [titles, progress] = await Promise.all([readCatalog(undefined, user.userId), readProgress(user.userId)]);
  return <LibraryApp initialTitles={titles} initialProgress={progress} user={{ displayName: user.displayName, email: user.email }} />;
}

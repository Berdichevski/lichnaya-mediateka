import { notFound } from 'next/navigation';
import { requireCurrentUser } from '@/app/own-auth';
import { readCatalog } from '@/lib/server';
import { validUploadId } from '@/lib/uploads';
import TitleEditor from './title-editor';

export const dynamic = 'force-dynamic';

export default async function EditTitlePage({ params }: { params: Promise<{ titleId: string }> }) {
  const { titleId } = await params;
  const user = await requireCurrentUser(`/studio/${encodeURIComponent(titleId)}`);
  if (!validUploadId(titleId)) notFound();
  const title = (await readCatalog(titleId, user.userId))[0];
  if (!title || !title.canEdit) notFound();
  return <TitleEditor initialTitle={title} />;
}

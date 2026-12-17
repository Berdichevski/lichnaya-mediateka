import VideoPlayer from '@/app/watch/[mediaId]/video-player';
import { requireCurrentUser } from '@/app/own-auth';
import { readWatchPayload } from '@/lib/watch-data';

export const dynamic = 'force-dynamic';

export default async function WatchPage({ params }: { params: Promise<{ mediaId: string }> }) {
  const { mediaId } = await params;
  const user = await requireCurrentUser(`/watch/${encodeURIComponent(mediaId)}`);
  return <VideoPlayer {...await readWatchPayload(mediaId, user)} />;
}

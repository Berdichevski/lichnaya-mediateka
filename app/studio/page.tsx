import { requireCurrentUser } from '@/app/own-auth';
import StudioClient from '@/app/studio/studio-client';

export const dynamic = 'force-dynamic';

export default async function StudioPage() {
  const user = await requireCurrentUser('/studio');
  return <StudioClient user={{ displayName: user.displayName, email: user.email }} />;
}

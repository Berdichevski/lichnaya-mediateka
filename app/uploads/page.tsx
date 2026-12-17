import { requireCurrentUser } from '@/app/own-auth';
import { readOwnJobs } from '@/lib/processing-server';
import UploadsClient from './uploads-client';

export const dynamic = 'force-dynamic';
export default async function UploadsPage() {
  const user = await requireCurrentUser('/uploads');
  return <UploadsClient initialJobs={await readOwnJobs(user.userId, user.isAdmin)} />;
}

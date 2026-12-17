import { requireCurrentUser } from '@/app/own-auth';
import ProfileClient from '@/app/profile/profile-client';

export const dynamic = 'force-dynamic';

export default async function ProfilePage() {
  return <ProfileClient user={await requireCurrentUser('/profile')} />;
}

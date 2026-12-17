export type AdminUser = {
  id: string; email: string; displayName: string; createdAt: number; lastSeenAt: number | null;
  lastLoginAt: number | null; surface: string | null; startedVideos: number; titleCount: number;
};
export type AdminEvent = { id: number; userId: string; email: string; kind: string; titleId: string | null; titleName: string | null; createdAt: number };
export type AdminOverview = {
  checkedAt: number;
  summary: { users: number; online: number; active24h: number; films: number; series: number; videos: number; startedVideos: number };
  users: AdminUser[]; usersHasMore: boolean;
  events: AdminEvent[]; eventsHasMore: boolean;
  daily: Array<{ day: string; users: number }>;
  popular: Array<{ id: string; name: string; viewers: number; startedVideos: number }>;
  jobs: Array<{ id: string; titleName: string; email: string; state: string; percent: number | null; updatedAt: number }>;
};
export type AdminUserDetail = {
  user: { id: string; displayName: string; email: string };
  progress: Array<{ mediaId: string; titleId: string; titleName: string; episodeTitle: string | null; seasonNumber: number | null; episodeNumber: number | null; positionSeconds: number; durationSeconds: number; updatedAt: number }>;
  hasMore: boolean;
};

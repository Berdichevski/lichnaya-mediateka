export type ProfileTitle = {
  id: string;
  name: string;
  kind: 'film' | 'series';
  updatedAt: number;
  posterUrl: string | null;
  mediaCount: number;
  videoBytes: number;
  processing: boolean;
  deleting: boolean;
  ownerName?: string | null;
  ownerEmail?: string | null;
};

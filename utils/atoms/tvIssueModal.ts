import { atom } from "jotai";

/** What the TV's report issue sheet files an issue against. */
export type TVIssueModalState = {
  /** The title's name, shown over the sheet. */
  title: string;
  /** Seerr's media id for the title (its mediaInfo), not TMDB's. */
  mediaId: number;
  /** The affected series context, when the sheet opened from Jellyfin. */
  seasonNumber?: number;
  episodeNumber?: number;
  /** The Seerr server the title was resolved on; the sheet refuses on another. */
  seerrServerUrl?: string;
} | null;

export const tvIssueModalAtom = atom<TVIssueModalState>(null);

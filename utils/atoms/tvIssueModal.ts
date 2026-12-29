import { atom } from "jotai";
import type { SeerrIssueSeason } from "@/utils/seerr/issues";

/** What the TV's report issue sheet files an issue against. */
export type TVIssueModalState = {
  /** The title's name, shown over the sheet. */
  title: string;
  /** Seerr's media id for the title (its mediaInfo), not TMDB's. */
  mediaId: number;
  /** The seasons a series report can name. None for a film. */
  seasons?: SeerrIssueSeason[];
  /** What the page shows, which the sheet starts on. */
  seasonNumber?: number;
  episodeNumber?: number;
  /** The Seerr server the title was resolved on; the sheet refuses on another. */
  seerrServerUrl?: string;
} | null;

export const tvIssueModalAtom = atom<TVIssueModalState>(null);

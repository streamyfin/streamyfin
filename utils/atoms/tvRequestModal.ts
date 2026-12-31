import { atom } from "jotai";
import type { MediaRequestBody, MediaType } from "@/utils/seerr/types";

export type TVRequestModalState = {
  requestBody: MediaRequestBody;
  title: string;
  id: number;
  mediaType: MediaType;
  /** Whether Sonarr's settings for anime are the ones to start from. */
  isAnime: boolean;
  onRequested: () => void;
} | null;

export const tvRequestModalAtom = atom<TVRequestModalState>(null);

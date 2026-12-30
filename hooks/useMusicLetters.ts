import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Platform } from "react-native";
import { toast } from "sonner-native";
import type { MusicLetters } from "@/components/music/MusicLetterList";
import type { useLetterJump } from "@/hooks/useLetterJump";

/**
 * The letters beside a music list that loads page by page, for its
 * `MusicLetterList`. `query` is the list from the letter on, with the rows being
 * left as its placeholder.
 *
 * A letter that cannot be loaded leaves the list as it was: without a
 * connection the rows on screen can be all there is.
 */
export const useMusicLetters = (
  jump: ReturnType<typeof useLetterJump>,
  /** Whether this list can start at a letter at all. */
  canJump: boolean,
  query: Pick<
    UseInfiniteQueryResult,
    "data" | "isError" | "isFetching" | "isPaused" | "isPlaceholderData"
  >,
): MusicLetters | undefined => {
  const { t } = useTranslation();
  const { letter, serial, failures, jumpTo, goBack } = jump;
  const { isPlaceholderData } = query;

  // While rendering, not in an effect: React then starts over before it draws,
  // and the list never sees the empty result that would lose its place.
  // A connection lost between two tries pauses the query, which then never fails.
  const hasFailed =
    (query.isError && query.data === undefined) ||
    (query.isPaused && isPlaceholderData);
  if (canJump && letter && hasFailed) goBack();

  // Once for each: `t` changes with the app's language.
  const reported = useRef(failures);
  useEffect(() => {
    if (failures === reported.current) return;
    reported.current = failures;
    toast.error(t("library.jump_failed"));
  }, [failures, t]);

  // The rail is there for a finger: a remote cannot focus it.
  if (!canJump || Platform.isTV) return undefined;
  // What the screen shows then is another list, standing in for this one: a jump
  // would have nothing to leave up, nor to come back to.
  if (query.data === undefined) return undefined;
  return {
    active: letter,
    onSelect: (picked) => jumpTo(picked, isPlaceholderData),
    resultKey: isPlaceholderData ? null : `${serial}`,
    isLanding: letter !== null && isPlaceholderData && query.isFetching,
  };
};

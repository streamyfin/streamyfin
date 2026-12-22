export type MiniPlayerKind = "music" | "book";

export interface MiniPlayerSourceInput {
  /** The audiobook player holds a book, a restored one included. */
  hasBook: boolean;
  /** The music player holds a track. */
  hasTrack: boolean;
  audio: { output: "phone" | "cast"; live: boolean };
}

export interface MiniPlayerSource {
  kind: MiniPlayerKind;
  secondButton: "next" | "skipBack";
  /** The line under the title is the TV's name. */
  onTv: boolean;
  showsClose: boolean;
  swipeDownStops: boolean;
}

/**
 * What the bar shows: one book or one queue at a time, since they share the
 * audio session. A book wins when both restored something at launch.
 */
export const miniPlayerSource = ({
  hasBook,
  hasTrack,
  audio,
}: MiniPlayerSourceInput): MiniPlayerSource | null => {
  if (!hasBook && !hasTrack) return null;
  return {
    kind: hasBook ? "book" : "music",
    secondButton: hasBook ? "skipBack" : "next",
    onTv: audio.output === "cast",
    showsClose: false,
    swipeDownStops: false,
  };
};

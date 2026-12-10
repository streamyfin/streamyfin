/** What beginSession does after present() or load() rejected. */
export type FailedPresentationOutcome =
  | "closed"
  | "restore"
  | "player-gone"
  | "unpresented"
  | "cancelled";

/**
 * "closed": the session ref no longer points at the failed session, because
 * an onDismiss tore it down or a newer request took the player; its
 * bookkeeping is done and touching the ref would undo the newer state.
 * "restore": an in-place swap failed with the player still up on the old
 * stream; point the ref back and dismiss so onDismiss closes it.
 * "player-gone": the swap failed because the player is already gone, and no
 * onDismiss can be relied on for this session (one may still be queued, but
 * dismiss() with nothing presented resolves silently); the ref has to be
 * cleared here, or every later play takes the replace path against no
 * player.
 * "unpresented": a first presentation never reached the screen.
 * "cancelled": the same, because the player was ended before it was presented
 * (Android: a Stop, or its activity going away, before its setup ran). The
 * user closed it, so the caller must not open it in another player.
 */
export function resolveFailedPresentation(input: {
  sessionIsCurrent: boolean;
  swapped: boolean;
  playerPresented: boolean;
  /** presentPlayer rejected PRESENT_CANCELLED. */
  cancelled?: boolean;
}): FailedPresentationOutcome {
  if (!input.sessionIsCurrent) return "closed";
  if (!input.swapped) return input.cancelled ? "cancelled" : "unpresented";
  return input.playerPresented ? "restore" : "player-gone";
}

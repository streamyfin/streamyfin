/**
 * Where an item a remote player reports sits in the queue it was sent. The report names the item, not its place, so an
 * item queued twice resolves to the copy at `near`, else the next one after it, else the last one before; -1 when the
 * queue does not have it.
 */
export const placeInQueue = (
  itemIds: readonly (string | null | undefined)[],
  itemId: string | null,
  near: number,
): number => {
  if (!itemId) return -1;
  if (itemIds[near] === itemId) return near;
  const after = itemIds.indexOf(itemId, Math.max(0, near + 1));
  if (after >= 0) return after;
  return near > 0 ? itemIds.lastIndexOf(itemId, near - 1) : -1;
};

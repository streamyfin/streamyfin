import { BackgroundDownloader } from "@/modules";

// Never stored: native can give the same ids to other transfers once the app is relaunched.
const cancelledTaskIds = new Set<number>();

/**
 * Cancels a running transfer and remembers its task id. Its completion can still arrive: iOS
 * cancels asynchronously, and the event may already be on its way. By then the item can have been
 * started again, with a record that has no task id yet and waits for a file of the same name.
 */
export function cancelTransfer(taskId: number): void {
  cancelledTaskIds.add(taskId);
  BackgroundDownloader.cancelDownload(taskId);
}

export function isCancelledTransfer(taskId: number): boolean {
  return cancelledTaskIds.has(taskId);
}

// The items handed back to native after a relaunch whose new transfer has not started yet. Not
// stored either: the next launch looks at every record again.
const awaitingStart = new Set<string>();

/**
 * Says that `itemId` was handed back to native. Until its new transfer starts, an error can only
 * come from the one it replaces: iOS can report it after it stopped listing it.
 */
export function awaitStart(itemId: string): void {
  awaitingStart.add(itemId);
}

export function noteStarted(itemId: string): void {
  awaitingStart.delete(itemId);
}

export function isAwaitingStart(itemId: string): boolean {
  return awaitingStart.has(itemId);
}

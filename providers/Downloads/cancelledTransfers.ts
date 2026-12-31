import BackgroundDownloader from "@/modules/background-downloader";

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

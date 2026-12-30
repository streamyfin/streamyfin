import { useState } from "react";

/**
 * Whether the load of `list` that failed is running again. Retry has to stay up
 * meanwhile: the focus leaves the page with it, and on Android TV a second
 * press then opens the tab the focus landed on.
 */
export const useTVRetrying = (
  list: string,
  isLoading: boolean,
  hasFailed: boolean,
) => {
  // Kept from the last load that ended, whoever starts the next one.
  const [failedList, setFailedList] = useState<string | null>(null);
  const failed = hasFailed ? list : null;
  if (!isLoading && failedList !== failed) setFailedList(failed);

  return isLoading && failedList === list;
};

const reading = new Set<Promise<unknown>>();

/** Follows a play pressed here until it started or gave up: songs another client adds meanwhile wait for it. */
export const followLocalStart = <T>(start: Promise<T>): Promise<T> => {
  reading.add(start);
  const end = () => void reading.delete(start);
  start.then(end, end);
  return start;
};

/** Waits for the plays pressed here: false when one still reads what to play after `timeoutMs`. */
export const waitForLocalStarts = async (
  timeoutMs: number,
): Promise<boolean> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isLate = false;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      isLate = true;
      resolve();
    }, timeoutMs);
  });
  // Another one may be pressed during the wait.
  while (reading.size > 0 && !isLate)
    await Promise.race([Promise.allSettled([...reading]), late]);
  clearTimeout(timer);
  return reading.size === 0;
};

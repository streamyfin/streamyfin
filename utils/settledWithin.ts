/** Resolves once the work settles, either way, or after `ms` if it has not. */
export const settledWithin = (
  work: Promise<unknown>,
  ms: number,
): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const settle = () => {
      clearTimeout(timer);
      resolve();
    };
    work.then(settle, settle);
  });

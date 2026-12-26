/**
 * The saved accounts "Forgot PIN?" is removing, for the TV switch sheet and the
 * TV sign-in page. A slow keychain keeps their cards on screen meanwhile:
 * picking one opened a PIN step for an account about to go, or switched to it.
 */
const removing = new Set<string>();

const keyOf = (serverUrl: string, userId: string) => `${serverUrl} ${userId}`;

/** True until the removal ends: the card stays, and ignores a press. */
export const isRemovingAccount = (serverUrl: string, userId: string): boolean =>
  removing.has(keyOf(serverUrl, userId));

/** Runs the removal. One that fails gives the account back. */
export const whileRemovingAccount = async (
  serverUrl: string,
  userId: string,
  remove: () => Promise<void>,
): Promise<void> => {
  const key = keyOf(serverUrl, userId);
  removing.add(key);
  try {
    await remove();
  } finally {
    removing.delete(key);
  }
};

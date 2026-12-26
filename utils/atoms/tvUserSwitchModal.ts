import { atom } from "jotai";
import type { SavedServerAccount } from "@/utils/secureCredentials";
import { store } from "@/utils/store";
import type { createSubmission } from "@/utils/submission";

export type TVUserSwitchModalState = {
  serverUrl: string;
  serverName: string;
  accounts: SavedServerAccount[];
  currentUserId: string;
  onAccountSelect: (account: SavedServerAccount) => void;
  onPasswordSubmit: (username: string, password: string) => Promise<void>;
  /** Forgets the saved account, as "Forgot PIN?" says it does. */
  onAccountRemove: (account: SavedServerAccount) => Promise<void>;
} | null;

export const tvUserSwitchModalAtom = atom<TVUserSwitchModalState>(null);

/**
 * The account whose PIN or password the sheet is asking for. What is typed
 * never goes in here.
 */
export type TVUserSwitchEntryState = {
  account: SavedServerAccount;
  /** Dismissed once the step is left: an answer that comes later is dropped. */
  submission: ReturnType<typeof createSubmission>;
  /** Closes the sheet; with the account, switches to it first. */
  onDone: (account?: SavedServerAccount) => void;
} | null;

export const tvUserSwitchEntryAtom = atom<TVUserSwitchEntryState>(null);

export const leaveTVUserSwitchEntry = () => {
  store.get(tvUserSwitchEntryAtom)?.submission.dismiss();
  store.set(tvUserSwitchEntryAtom, null);
};

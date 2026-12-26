import { atom } from "jotai";

/** A question the TV asks on a page of its own before it does something. */
export interface TVConfirm {
  readonly title: string;
  /**
   * What the yes does, one sentence each. Read again at the yes: when it is no
   * longer what was shown, the page shows it and waits for another one. Empty,
   * there is nothing left to ask about.
   */
  readonly sentences: () => readonly string[];
  readonly confirmLabel: string;
  /** Where the row that asks is, under the panel. */
  readonly place: string;
  readonly onConfirm: () => void;
}

export const tvConfirmAtom = atom<TVConfirm | null>(null);

import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * The text of a field while it is typed, for the phone and the TV alike:
 * nothing is written until `commit`, which leaving the screen calls too.
 */
export const useTextDraft = ({
  value,
  canOpen,
  onChange,
}: {
  readonly value: string | undefined;
  readonly canOpen: boolean;
  readonly onChange: (next: string) => void;
}) => {
  // Null until the user types: the field shows the value that holds, and
  // leaving it writes nothing.
  const [draft, setDraft] = useState<string | null>(null);
  // A lock landing while typing drops the draft: it must not come back with
  // the lock lifted.
  if (draft !== null && !canOpen) setDraft(null);

  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    if (draft !== (value ?? "")) onChange(draft);
  };
  // Taken off the screen while typed in, it gets no end of editing: the cross
  // of the settings' search clears its results without leaving the field.
  const latestCommit = useRef(commit);
  useLayoutEffect(() => {
    latestCommit.current = commit;
  });
  useEffect(() => () => latestCommit.current(), []);

  return { text: draft ?? value ?? "", setDraft, commit };
};

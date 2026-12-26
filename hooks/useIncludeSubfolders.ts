import { atom, useAtom } from "jotai";
import { useCallback } from "react";
import { MUSIC_FOLDER_INCLUDE_SUBFOLDERS_KEY } from "@/constants/Music";
import { storage } from "@/utils/mmkv";

// What was picked since launch, shared by every folder on screen: the native
// stack keeps a parent folder mounted under the one it opened.
const pickedAtom = atom<boolean | null>(null);

/**
 * Whether a music folder's Play all and Shuffle reach into its subfolders,
 * remembered across folders and launches. On until turned off: a folder that
 * only holds folders has nothing to play without them.
 */
export const useIncludeSubfolders = () => {
  const [picked, setPicked] = useAtom(pickedAtom);
  const value =
    picked ?? storage.getBoolean(MUSIC_FOLDER_INCLUDE_SUBFOLDERS_KEY) ?? true;

  const onChange = useCallback(
    (next: boolean) => {
      storage.set(MUSIC_FOLDER_INCLUDE_SUBFOLDERS_KEY, next);
      setPicked(next);
    },
    [setPicked],
  );

  return { value, onChange };
};

import { getItemNavigation } from "@/utils/itemNavigation";
import type { TabBarLibrary } from "./tabBarLibrary";

/**
 * The screen at the root of the tab: the one a press on the library's card
 * opens, named as the tab's stack knows it.
 */
export const tabBarLibraryRoot = (library: TabBarLibrary) => {
  const { pathname, params } = getItemNavigation(library, "(pinned)");
  return { name: pathname.slice(1), params: { ...params } };
};

/** Whether a stack still starts on that screen, for that library. */
export const startsOnRoot = (
  first:
    | { readonly name: string; readonly params?: object | undefined }
    | undefined,
  root: ReturnType<typeof tabBarLibraryRoot>,
): boolean => {
  if (first?.name !== root.name) return false;
  const params = (first.params ?? {}) as Record<string, unknown>;
  return Object.entries(root.params).every(
    ([key, value]) => params[key] === value,
  );
};

import { atom } from "jotai";

/**
 * The pages that are scrolled, by the key of their route in the stack. The
 * header is drawn outside its page, and reads here whether to show the title.
 */
export const scrolledPagesAtom = atom<ReadonlySet<string>>(new Set<string>());

export const setPageScrolledAtom = atom(
  null,
  (get, set, page: string, isScrolled: boolean) => {
    const pages = get(scrolledPagesAtom);
    if (pages.has(page) === isScrolled) return;
    const next = new Set(pages);
    if (isScrolled) next.add(page);
    else next.delete(page);
    set(scrolledPagesAtom, next);
  },
);

import { useFocusEffect } from "expo-router";
import { useSetAtom } from "jotai";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
} from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { HEADER_ROW_HEIGHT, HEADER_TITLE_SCROLL } from "@/constants/Header";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { setPageScrolledAtom } from "@/utils/atoms/scrolledPages";

/**
 * The key of the page's route in its stack, where the page lies under a clear
 * header that the system does not inset it for: Android's phones and tablets.
 * Null on iOS and on a TV. See components/common/ClearHeader.tsx.
 */
export const ClearHeaderContext = createContext<string | null>(null);

/** How far down Android's header reaches over the page. 0 on iOS and on a TV. */
export const useClearHeaderInset = (): number => {
  const { top } = useSafeAreaInsets();
  return useContext(ClearHeaderContext) === null ? 0 : top + HEADER_ROW_HEIGHT;
};

/** Tells the header whether its page is scrolled: the title goes, the clock gets its shade. */
export const useHeaderScrolled = (isScrolled: boolean) => {
  const page = useContext(ClearHeaderContext);
  const setScrolled = useSetAtom(setPageScrolledAtom);
  useEffect(() => {
    if (page !== null) setScrolled(page, isScrolled);
  }, [page, isScrolled, setScrolled]);
};

/**
 * What a page's list needs under Android's clear header: `inset` above its
 * content, which iOS adds by itself, and `onScroll`. On iOS and on a TV both
 * are nothing. `hasList` is for a page that shows something else at times: the
 * list it shows next starts at its top, which no scroll tells.
 */
export const useClearHeader = ({ hasList = true } = {}) => {
  const page = useContext(ClearHeaderContext);
  const inset = useClearHeaderInset();
  const setScrolled = useSetAtom(setPageScrolledAtom);
  // The pages of a tabs layout share one header, and each has its own scroll.
  const isScrolled = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (page !== null) setScrolled(page, isScrolled.current);
    }, [page, setScrolled]),
  );

  useEffect(() => {
    if (hasList) return;
    isScrolled.current = false;
    if (page !== null) setScrolled(page, false);
  }, [hasList, page, setScrolled]);

  const onScroll = useCallback(
    ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
      isScrolled.current = nativeEvent.contentOffset.y > HEADER_TITLE_SCROLL;
      if (page !== null) setScrolled(page, isScrolled.current);
    },
    [page, setScrolled],
  );

  return {
    inset,
    onScroll: page === null ? undefined : onScroll,
    /** For a RefreshControl, which would spin behind the buttons. */
    refreshOffset: page === null ? undefined : inset,
  };
};

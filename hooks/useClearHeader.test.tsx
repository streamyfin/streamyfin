import { act, renderHook } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import type { PropsWithChildren } from "react";
import { scrolledPagesAtom } from "@/utils/atoms/scrolledPages";
import { ClearHeaderContext, useClearHeader } from "./useClearHeader";

jest.mock("expo-router", () => ({
  useFocusEffect: jest.requireActual("react").useEffect,
}));

const PAGE = "home-1";
const onPage = ({ children }: PropsWithChildren) => (
  <ClearHeaderContext.Provider value={PAGE}>
    {children}
  </ClearHeaderContext.Provider>
);
const isScrolled = () => getDefaultStore().get(scrolledPagesAtom).has(PAGE);

// Home lost the server while scrolled. Its list came back at the top, without a
// scroll to say so, and the title stayed away.
test("a page that loses its list is at its top again", async () => {
  const { result, rerender } = await renderHook(
    ({ hasList }: { hasList: boolean }) => useClearHeader({ hasList }),
    { wrapper: onPage, initialProps: { hasList: true } },
  );
  await act(() =>
    result.current.onScroll?.({
      nativeEvent: { contentOffset: { x: 0, y: 300 } },
    } as never),
  );
  expect(isScrolled()).toBe(true);

  await rerender({ hasList: false });
  expect(isScrolled()).toBe(false);
  await rerender({ hasList: true });
  expect(isScrolled()).toBe(false);
});

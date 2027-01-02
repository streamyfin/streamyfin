import { act, screen } from "@testing-library/react-native";

/**
 * What the first component on screen that has `prop` was given for it. Testing
 * Library only exposes host elements, so this walks up their fibers to the
 * component that holds the prop.
 */
const findListProp = <T>(prop: string): T => {
  for (const node of screen.container.queryAll(() => true)) {
    let fiber = (node as any).unstable_fiber;
    while (fiber) {
      const value = fiber.memoizedProps?.[prop];
      if (value != null) return value;
      fiber = fiber.return;
    }
  }
  throw new Error(`No list with ${prop} on screen`);
};

/**
 * Calls a handler of the first list on screen, the way the list does when the
 * user scrolls or pulls it. Jest has no layout or touches, so what would
 * trigger it never happens.
 */
export const callListHandler = async (prop: string, ...args: unknown[]) => {
  const handler = findListProp<(...args: unknown[]) => void>(prop);
  await act(async () => handler(...args));
};

/** The scroll near the end of the first list on screen, which loads its next page. */
export const reachListEnd = () => callListHandler("onEndReached");

/** The pull down on the first refreshable list on screen. */
export const pullToRefresh = () => callListHandler("onRefresh");

/** The items of the first list on screen, drawn or not. */
export const listData = () => findListProp<unknown[]>("data");

/** The scroll that leaves these items of the first list on the screen. */
export const scrollListTo = (from: number, to: number) =>
  callListHandler("onViewableItemsChanged", {
    viewableItems: Array.from({ length: to - from + 1 }, (_, offset) => ({
      index: from + offset,
    })),
    changed: [],
  });

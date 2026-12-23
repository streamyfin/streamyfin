import { act, renderHook } from "@testing-library/react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { useTVHeldUnderSheet } from "./useTVHeldUnderSheet";

type Props = { latest: string; sheetOpen: boolean };

const openSheet = async (OS: "ios" | "android") => {
  stubReactNative({ OS, isTV: true });
  const hook = await renderHook(
    ({ latest, sheetOpen }: Props) => useTVHeldUnderSheet(latest, sheetOpen),
    { initialProps: { latest: "old", sheetOpen: false } },
  );
  await hook.rerender({ latest: "old", sheetOpen: true });
  return hook;
};

afterEach(() => jest.restoreAllMocks());

test("Apple TV shows what changed once the page has the focus back", async () => {
  const { result, rerender } = await openSheet("ios");
  await rerender({ latest: "new", sheetOpen: false });
  expect(result.current.shown).toBe("old");
  await act(async () => result.current.onFocus());
  expect(result.current.shown).toBe("new");
});

// Menu closes the sheet natively: the focus can be back before JavaScript
// hears of it.
test("Apple TV shows what changed when the focus came back before the sheet's end was known", async () => {
  const { result, rerender } = await openSheet("ios");
  await act(async () => result.current.onFocus());
  expect(result.current.shown).toBe("old");
  await rerender({ latest: "old", sheetOpen: false });
  await rerender({ latest: "new", sheetOpen: false });
  expect(result.current.shown).toBe("new");
});

test("a second sheet over the page waits for its own end", async () => {
  const { result, rerender } = await openSheet("ios");
  await act(async () => result.current.onFocus());
  await act(async () => result.current.onBlur());
  await rerender({ latest: "new", sheetOpen: false });
  expect(result.current.shown).toBe("old");
  await act(async () => result.current.onFocus());
  expect(result.current.shown).toBe("new");
});

test("Android TV holds nothing", async () => {
  const { result, rerender } = await openSheet("android");
  await rerender({ latest: "new", sheetOpen: true });
  expect(result.current.shown).toBe("new");
});

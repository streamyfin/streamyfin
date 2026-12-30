import { renderHook } from "@testing-library/react-native";
import { useTVRetrying } from "./useTVRetrying";

const setUp = () =>
  renderHook(
    (props: { list: string; isLoading: boolean; hasFailed: boolean }) =>
      useTVRetrying(props.list, props.isLoading, props.hasFailed),
    { initialProps: { list: "all", isLoading: true, hasFailed: false } },
  );

test("only counts a load as a retry once the one before it failed", async () => {
  const { result, rerender } = await setUp();
  expect(result.current).toBe(false);

  await rerender({ list: "all", isLoading: false, hasFailed: true });
  expect(result.current).toBe(false);
  await rerender({ list: "all", isLoading: true, hasFailed: false });
  expect(result.current).toBe(true);

  await rerender({ list: "all", isLoading: false, hasFailed: false });
  await rerender({ list: "all", isLoading: true, hasFailed: false });
  expect(result.current).toBe(false);
});

// Another filter, or another tab: nothing failed there yet.
test("does not call the first load of another list a retry", async () => {
  const { result, rerender } = await setUp();
  await rerender({ list: "all", isLoading: false, hasFailed: true });

  await rerender({ list: "drama", isLoading: true, hasFailed: false });
  expect(result.current).toBe(false);
});

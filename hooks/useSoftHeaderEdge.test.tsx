import { renderHook } from "@testing-library/react-native";
import { useSoftHeaderEdge } from "./useSoftHeaderEdge";

const mockNavigation = { setOptions: jest.fn() };
jest.mock("expo-router", () => ({ useNavigation: () => mockNavigation }));

// react-native-screens looks for the page's list again only on a new value.
test("changes the header's edge once the list is there", async () => {
  const { rerender } = await renderHook(
    ({ shown }: { shown: boolean }) => useSoftHeaderEdge(shown),
    { initialProps: { shown: false } },
  );
  await rerender({ shown: true });

  expect(mockNavigation.setOptions.mock.calls).toEqual([
    [{ scrollEdgeEffects: { top: "automatic" } }],
    [{ scrollEdgeEffects: { top: "soft" } }],
  ]);
});

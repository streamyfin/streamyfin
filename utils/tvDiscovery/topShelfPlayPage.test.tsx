import { render } from "@testing-library/react-native";
import TopShelfPlayRedirect from "@/app/topshelf/play";
import { router } from "@/test-utils/expoRouter";

const mockPlayMedia = jest.fn(async () => true);

jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouterModule"),
  useRootNavigationState: () => ({ key: "root" }),
  useLocalSearchParams: () => ({ id: "episode-1" }),
}));
// Signed out: the item is not looked up, and the link plays as it is.
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return { apiAtom: atom(null), userAtom: atom(null) };
});
jest.mock("@/hooks/usePlayMedia", () => ({
  usePlayMedia: () => mockPlayMedia,
}));

// A play is dropped once its screen is left, and this one leaves by itself.
test("a top shelf tile plays although its route gives way to Home", async () => {
  await render(<TopShelfPlayRedirect />);

  expect(router.replace).toHaveBeenCalledWith(
    "/(auth)/(tabs)/(home)",
    undefined,
  );
  expect(mockPlayMedia).toHaveBeenCalledWith(
    { itemId: "episode-1", offline: false },
    expect.objectContaining({ outlivesScreen: true }),
  );
});

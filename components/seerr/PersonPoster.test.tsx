import { fireEvent, render, screen } from "@testing-library/react-native";
import { appRouter } from "@/test-utils/stubModules";
import PersonPoster from "./PersonPoster";

let mockSegments = ["(auth)", "(tabs)", "(more)"];

jest.mock("expo-router", () => ({ useSegments: () => mockSegments }));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock("@/hooks/useSeerr", () => ({
  useSeerr: () => ({ seerrApi: { imageProxy: (p: string) => `proxy:${p}` } }),
}));
jest.mock("@/components/posters/Poster", () => ({
  __esModule: true,
  default: () => null,
}));

beforeEach(() => {
  mockSegments = ["(auth)", "(tabs)", "(more)"];
});

describe("PersonPoster", () => {
  test("renders inside (more) and navigates within it", async () => {
    await render(<PersonPoster id='42' name='Ada Actor' />);

    await fireEvent.press(screen.getByText("Ada Actor"));

    expect(appRouter.push).toHaveBeenCalledWith(
      "/(auth)/(tabs)/(more)/seerr/person/42",
    );
  });

  // The TV settings tab never mounts the Seerr routes: a link there opened
  // nothing, so the poster does not render at all.
  test("renders nothing in (tv-settings)", async () => {
    mockSegments = ["(auth)", "(tabs)", "(tv-settings)"];
    await render(<PersonPoster id='42' name='Ada Actor' />);

    expect(screen.queryByText("Ada Actor")).toBeNull();
  });
});

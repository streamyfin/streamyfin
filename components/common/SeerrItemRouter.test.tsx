import { fireEvent, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { appRouter } from "@/test-utils/stubModules";
import { MediaType, type TvResult } from "@/utils/seerr/types";
import { TouchableSeerrRouter } from "./SeerrItemRouter";

let mockSegments = ["(auth)", "(tabs)", "(more)"];

jest.mock("expo-router", () => ({ useSegments: () => mockSegments }));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);

const RESULT = {
  id: 2190,
  mediaType: MediaType.TV,
  name: "South Park",
} as unknown as TvResult;

const renderRouter = () =>
  render(
    <TouchableSeerrRouter
      result={RESULT}
      mediaTitle='South Park'
      releaseYear={1997}
      canRequest={true}
      posterSrc=''
      mediaType={MediaType.TV}
    >
      <Text>Card</Text>
    </TouchableSeerrRouter>,
  );

beforeEach(() => {
  mockSegments = ["(auth)", "(tabs)", "(more)"];
});

describe("TouchableSeerrRouter", () => {
  test("renders inside (more) and navigates within it", async () => {
    await renderRouter();

    await fireEvent.press(screen.getByText("Card"));

    expect(appRouter.push).toHaveBeenCalledWith({
      pathname: "/(auth)/(tabs)/(more)/seerr/page",
      params: expect.objectContaining({ mediaTitle: "South Park" }),
    });
  });

  // The TV settings tab never mounts the Seerr routes: a link there opened
  // nothing, so the card does not render at all.
  test("renders nothing in (tv-settings)", async () => {
    mockSegments = ["(auth)", "(tabs)", "(tv-settings)"];
    await renderRouter();

    expect(screen.queryByText("Card")).toBeNull();
  });
});

import { fireEvent, render, screen } from "@testing-library/react-native";
import { makeSeerrApi, makeUseSeerr } from "@/test-utils/seerr";
import { appRouter } from "@/test-utils/stubModules";
import { type DiscoverSlider, DiscoverSliderType } from "@/utils/seerr/types";
import CompanySlide from "./CompanySlide";

let mockTab = "(search)";
jest.mock("expo-router", () => ({
  ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
  useSegments: () => ["(auth)", "(tabs)", mockTab],
}));
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
const mockUseSeerr = makeUseSeerr(makeSeerrApi(() => undefined));
jest.mock("@/hooks/useSeerr", () => ({
  ...jest.requireActual("@/hooks/useSeerr"),
  useSeerr: () => mockUseSeerr(),
}));
// FlashList ships as ES modules, which Jest does not load.
jest.mock("@shopify/flash-list", () => ({
  FlashList: jest.requireActual("react-native").FlatList,
}));

const studios = {
  id: 8,
  type: DiscoverSliderType.STUDIOS,
  order: 8,
  enabled: true,
  isBuiltIn: true,
} as DiscoverSlider;
const data = [{ id: 2, name: "Disney", image: "/disney.png" }];

// The segments are those of the tab on screen, not of the tab the row is in.
test("opens a studio in the tab on screen, not the one the row was drawn under", async () => {
  mockTab = "(home)";
  const view = await render(<CompanySlide slide={studios} data={data} />);

  mockTab = "(search)";
  await view.rerender(<CompanySlide slide={studios} data={data} />);
  await fireEvent.press(screen.getByTestId(/disney/));

  expect(appRouter.push).toHaveBeenCalledWith(
    expect.objectContaining({
      pathname: "/(auth)/(tabs)/(search)/seerr/company/2",
    }),
  );
});

import { render, screen } from "@testing-library/react-native";
import type { ComponentProps } from "react";
import { HeaderControls } from "@/components/video-player/controls/HeaderControls";

jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock("@/hooks/useOrientation", () => ({
  useOrientation: () => ({ orientation: 1, lockOrientation: jest.fn() }),
}));
// The menu needs the player contexts, which this spec is not about.
jest.mock("@/components/video-player/controls/dropdown/DropdownView", () => ({
  __esModule: true,
  default: () => null,
}));

const header = (showControls: boolean) => (
  <HeaderControls
    {...({
      item: { Id: "film", Type: "Movie" },
      showControls,
      switchOnEpisodeMode: jest.fn(),
      goToPreviousItem: jest.fn(),
      goToNextItem: jest.fn(),
    } as ComponentProps<typeof HeaderControls>)}
  />
);

const container = () => {
  const tree = screen.toJSON();
  if (!tree || Array.isArray(tree)) throw new Error("expected one container");
  return tree.props;
};

// A link opened over a film hides the controls while the player screen is being
// removed. Android must not turn the header into a new native view at that point:
// its buttons still belong to the old parent and the app crashes.
test("keeps the header a native view when the controls hide", async () => {
  await render(header(true));
  expect(container()).toMatchObject({
    pointerEvents: "auto",
    collapsable: false,
  });

  await screen.rerender(header(false));
  expect(container()).toMatchObject({
    pointerEvents: "none",
    collapsable: false,
  });
});

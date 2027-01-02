import { HEADER_ROW_HEIGHT } from "@/constants/Header";
import {
  ANDROID_HEADER_HEIGHT,
  setHeaderHeight,
} from "./withAndroidHeaderHeight";

// expo/config-plugins pulls in the xcode package, which Jest cannot parse. The
// style helpers are the real ones.
jest.mock("expo/config-plugins", () => ({
  withAndroidStyles: (config: unknown) => config,
  AndroidConfig: {
    Styles: jest.requireActual("@expo/config-plugins/build/android/Styles"),
  },
}));

const theme = {
  $: { name: "AppTheme", parent: "Theme.EdgeToEdge.Material3" },
  item: [{ $: { name: "colorPrimary" }, _: "@color/colorPrimary" }],
};

test("gives the app's Toolbar Material's height, and is repeatable", () => {
  const once = setHeaderHeight({ resources: { style: [theme] } });
  const { resources } = setHeaderHeight(once);

  expect(resources.style).toHaveLength(2);
  expect(resources.style).toEqual(
    expect.arrayContaining([
      {
        $: { name: "AppToolbar", parent: "Widget.Material3.Toolbar" },
        item: [{ $: { name: "maxButtonHeight" }, _: "64dp" }],
      },
      expect.objectContaining({
        item: [
          theme.item[0],
          { $: { name: "toolbarStyle" }, _: "@style/AppToolbar" },
        ],
      }),
    ]),
  );
});

// The pages start their content below the row they think the Toolbar has.
test("is the height the pages are laid out for", () => {
  expect(ANDROID_HEADER_HEIGHT).toBe(`${HEADER_ROW_HEIGHT}dp`);
});

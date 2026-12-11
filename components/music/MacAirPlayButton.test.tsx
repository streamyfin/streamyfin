import { render, screen } from "@testing-library/react-native";
import { Platform } from "react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { MacAirPlayButton } from "./MacAirPlayButton";

// The system picker is drawn natively.
jest.mock("@/modules/system-volume/RoutePickerView", () => ({
  RoutePickerView: (props: object) =>
    require("react").createElement(require("react-native").View, {
      testID: "route-picker",
      ...props,
    }),
}));

const onPlatform = (OS: "ios" | "android", isTV: boolean, mac: boolean) => {
  stubReactNative({ OS, isTV });
  jest
    .spyOn(
      Platform as { readonly isMacCatalyst: boolean },
      "isMacCatalyst",
      "get",
    )
    .mockReturnValue(mac);
};

// The output sheet is not built on the Mac, so its now playing screen had no
// way to AirPlay once the sheet replaced the separate AirPlay button.
test("shows the system AirPlay picker on the Mac", async () => {
  onPlatform("ios", false, true);
  await render(<MacAirPlayButton />);
  expect(screen.getByTestId("route-picker").props).toMatchObject({
    tintColor: "#666666",
    activeTintColor: "#9334E9",
  });
});

// The output sheet holds AirPlay everywhere else.
test.each([
  ["an iPhone or an iPad", "ios", false],
  ["an Apple TV", "ios", true],
  ["Android", "android", false],
] as const)("shows nothing on %s", async (_label, OS, isTV) => {
  onPlatform(OS, isTV, false);
  await render(<MacAirPlayButton />);
  expect(screen.queryByTestId("route-picker")).toBeNull();
});

// A book plays on the phone only: the output sheet's Cast receivers would
// connect a session that does not play it, so the book player shows AirPlay
// alone, on an iPhone as on the Mac.
test("shows the system AirPlay picker on an iPhone for the book player", async () => {
  onPlatform("ios", false, false);
  await render(<MacAirPlayButton onPhone />);
  expect(screen.getByTestId("route-picker")).toBeTruthy();
});

test.each([
  ["an Apple TV", "ios", true],
  ["Android", "android", false],
] as const)(
  "shows nothing on %s for the book player",
  async (_label, OS, isTV) => {
    onPlatform(OS, isTV, false);
    await render(<MacAirPlayButton onPhone />);
    expect(screen.queryByTestId("route-picker")).toBeNull();
  },
);

// The book player's row draws 22 pt glyphs: the music player's 2.8 scale there
// drew the AirPlay glyph about twice the size of its neighbours.
test("draws the picker at the size and colours a row of controls asks for", async () => {
  onPlatform("ios", false, true);
  await render(
    <MacAirPlayButton
      size={22}
      scale={1.6}
      tintColor='#ffffff'
      activeTintColor='#a78bfa'
    />,
  );
  expect(screen.getByTestId("route-picker").props).toMatchObject({
    style: { width: 22, height: 22 },
    tintColor: "#ffffff",
    activeTintColor: "#a78bfa",
  });
  expect(screen.toJSON()).toMatchObject({
    props: { style: { transform: [{ scale: 1.6 }] } },
  });
});

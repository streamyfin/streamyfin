import { render, screen } from "@testing-library/react-native";
import type React from "react";
import { Pressable, Text } from "react-native";
import { TVQRCodeDisplay } from "./TVQRCodeDisplay";

jest.mock("i18next", () => ({
  t: (key: string, params?: { server?: string }) =>
    params?.server ? `${key} (${params.server})` : key,
}));
// The real scale reads the settings atom, which loads the whole settings UI.
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ callout: 20, heading: 28 }),
}));
// The real button's focus animation pulls in Reanimated.
jest.mock("@/components/tv/TVButton", () => ({
  TVButton: (props: { onPress: () => void; children: React.ReactNode }) =>
    MockTVButton(props),
}));
const MockTVButton = (props: {
  onPress: () => void;
  children: React.ReactNode;
}) => <Pressable onPress={props.onPress}>{props.children}</Pressable>;
// The QR code itself is native SVG; what matters is whether it renders.
jest.mock("react-native-qrcode-svg", () => ({
  __esModule: true,
  default: (props: { value: string }) => MockQRCode(props),
}));
const MockQRCode = (props: { value: string }) => <Text>{props.value}</Text>;

const renderTurnedOff = (serverName?: string) =>
  render(
    <TVQRCodeDisplay
      serverUrl='http://jellyfin.local:8096'
      serverName={serverName}
      code='123456'
      status='disabled'
      onNewCode={() => {}}
      onBack={() => {}}
    />,
  );

// The phone sheet and the TV's own alert name the server; this screen printed
// its address instead.
test("names the server Quick Connect is turned off on", async () => {
  await renderTurnedOff("Home");

  expect(
    screen.getByText("companion_login.error_quick_connect_disabled (Home)"),
  ).toBeTruthy();
});

test("falls back to the server's address when it has no name", async () => {
  await renderTurnedOff();

  expect(
    screen.getByText(
      "companion_login.error_quick_connect_disabled (http://jellyfin.local:8096)",
    ),
  ).toBeTruthy();
});

// The QR code encodes the server id, so it spins until the id is in instead
// of flashing a code that then changes.
test("spins in place of the QR code while the server id is read", async () => {
  const view = await render(
    <TVQRCodeDisplay
      serverUrl='http://jellyfin.local:8096'
      code='123456'
      status='waiting'
      qrPending
      onNewCode={() => {}}
    />,
  );

  expect(
    view.root?.queryAll((instance) => instance.type === "ActivityIndicator"),
  ).toHaveLength(1);
  expect(screen.queryByText(/web\/#\/quickconnect/)).toBeNull();
  // The code itself is up from the start.
  expect(screen.getByText("123456")).toBeTruthy();
});

test("shows the QR code once the server id is in", async () => {
  const view = await render(
    <TVQRCodeDisplay
      serverUrl='http://jellyfin.local:8096'
      code='123456'
      serverId='server-1'
      status='waiting'
      onNewCode={() => {}}
    />,
  );

  expect(
    view.root?.queryAll((instance) => instance.type === "ActivityIndicator"),
  ).toHaveLength(0);
  expect(screen.getByText(/web\/#\/quickconnect/)).toBeTruthy();
});

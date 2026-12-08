import { fireEvent, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { TVAddUserForm } from "./TVAddUserForm";

// The real scale reads the settings atom, which loads the whole settings UI.
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ callout: 20, heading: 28, title: 32 }),
}));
// Assert on the payload a phone would scan, not on the native SVG.
jest.mock("react-native-qrcode-svg", () => ({
  __esModule: true,
  default: (props: { value: string }) => MockQRCode(props),
}));
const MockQRCode = ({ value }: { value: string }) => <Text>{value}</Text>;

test("shows a scannable password reset link without signing in", async () => {
  const resetUrl = "https://media.example.com/jellyfin/web/#/forgotpassword";
  const onLogin = jest.fn();
  const onQuickConnect = jest.fn();
  await render(
    <TVAddUserForm
      serverName='Home'
      serverAddress='https://media.example.com/jellyfin'
      onLogin={onLogin}
      onQuickConnect={onQuickConnect}
      onBack={() => {}}
      onForgotPassword={async () => resetUrl}
    />,
  );
  expect(screen.queryByText(resetUrl)).toBeNull();
  await fireEvent.press(screen.getByText("login.forgot_password"));

  expect(await screen.findByText(resetUrl)).toBeTruthy();
  expect(screen.getByText("login.forgot_password_scan")).toBeTruthy();
  expect(onLogin).not.toHaveBeenCalled();
  expect(onQuickConnect).not.toHaveBeenCalled();
});

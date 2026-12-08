import { fireEvent, render, screen } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import { router } from "@/test-utils/expoRouter";
import { tvPasswordResetUrlAtom } from "@/utils/atoms/tvPasswordReset";
import { TVAddUserForm } from "./TVAddUserForm";

// The real scale reads the settings atom, which loads the whole settings UI.
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ callout: 20, heading: 28, title: 32 }),
}));
test("opens password recovery separately without signing in", async () => {
  const resetUrl = "https://media.example.com/jellyfin/web/#/forgotpassword";
  const onLogin = jest.fn();
  const onQuickConnect = jest.fn();
  const store = createStore();
  await render(
    <Provider store={store}>
      <TVAddUserForm
        serverName='Home'
        serverAddress='https://media.example.com/jellyfin'
        onLogin={onLogin}
        onQuickConnect={onQuickConnect}
        onBack={() => {}}
        onForgotPassword={async () => resetUrl}
      />
    </Provider>,
  );
  await fireEvent.press(screen.getByText("login.forgot_password"));

  expect(router.push).toHaveBeenCalledWith("/tv-password-reset");
  expect(store.get(tvPasswordResetUrlAtom)).toBe(resetUrl);
  expect(screen.queryByText("login.forgot_password_scan")).toBeNull();
  expect(onLogin).not.toHaveBeenCalled();
  expect(onQuickConnect).not.toHaveBeenCalled();
});

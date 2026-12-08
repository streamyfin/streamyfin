import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { Pressable, Text } from "react-native";
import TVPasswordReset from "@/app/tv-password-reset";
import { router } from "@/test-utils/expoRouter";
import { pressTVBack } from "@/test-utils/tvBackPress";
import { tvPasswordResetUrlAtom } from "@/utils/atoms/tvPasswordReset";

jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ heading: 28, callout: 20 }),
}));
jest.mock("@/components/tv/TVButton", () => ({
  TVButton: (props: Parameters<typeof MockButton>[0]) => MockButton(props),
}));
const MockButton = ({
  children,
  onPress,
}: {
  children: ReactNode;
  onPress: () => void;
}) => <Pressable onPress={onPress}>{children}</Pressable>;
jest.mock("react-native-qrcode-svg", () => ({
  __esModule: true,
  default: (props: { value: string }) => MockQRCode(props),
}));
const MockQRCode = ({ value }: { value: string }) => <Text>{value}</Text>;

const resetUrl = "https://media.example.com/web/#/forgotpassword";

test("shows a scannable link and closes once even if the remote sends two events", async () => {
  const canGoBack = jest.spyOn(router, "canGoBack").mockReturnValue(true);
  try {
    const store = createStore();
    store.set(tvPasswordResetUrlAtom, resetUrl);
    const modal = await render(
      <Provider store={store}>
        <TVPasswordReset />
      </Provider>,
    );
    expect(screen.getByText(resetUrl)).toBeTruthy();
    expect(screen.getByText("login.forgot_password_scan")).toBeTruthy();

    await fireEvent.press(screen.getByText("common.close"));
    await act(async () => expect(pressTVBack()).toBe(true));
    expect(router.back).toHaveBeenCalledTimes(1);

    await modal.unmount();
    expect(store.get(tvPasswordResetUrlAtom)).toBeNull();
  } finally {
    canGoBack.mockRestore();
  }
});

test("the remote back button dismisses the modal", async () => {
  const canGoBack = jest.spyOn(router, "canGoBack").mockReturnValue(true);
  try {
    await render(<TVPasswordReset />);
    await act(async () => expect(pressTVBack()).toBe(true));
    expect(router.back).toHaveBeenCalledTimes(1);
  } finally {
    canGoBack.mockRestore();
  }
});

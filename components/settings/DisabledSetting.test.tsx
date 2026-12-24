import { render, screen } from "@testing-library/react-native";
import DisabledSetting from "./DisabledSetting";

test("says in the user's language that the administrator locked the setting", async () => {
  await render(<DisabledSetting disabled />);
  expect(screen.getByText("home.settings.disabled_by_admin")).toBeTruthy();
});

test("a screen can give its own reason, or none", async () => {
  const { rerender } = await render(<DisabledSetting disabled text='Why' />);
  expect(screen.getByText("Why")).toBeTruthy();

  await rerender(<DisabledSetting disabled showText={false} />);
  expect(screen.queryByText("home.settings.disabled_by_admin")).toBeNull();
});

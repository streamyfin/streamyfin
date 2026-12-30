import { render, screen } from "@testing-library/react-native";
import { TVAddUserForm } from "./TVAddUserForm";

// The real scale reads the settings atom, which loads the whole settings UI.
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ title: 40, heading: 31, callout: 20 }),
}));
jest.mock("@/components/Button", () => ({ Button: () => null }));

const preferredFocusOf = (placeholder: string) => {
  let node = screen.getByPlaceholderText(placeholder).parent;
  while (node && !("hasTVPreferredFocus" in node.props)) node = node.parent;
  return node?.props.hasTVPreferredFocus;
};

const form = (loading = false) => (
  <TVAddUserForm
    serverName='Home'
    serverAddress='http://jellyfin.local:8096'
    onLogin={jest.fn()}
    onQuickConnect={jest.fn()}
    onBack={jest.fn()}
    loading={loading}
  />
);

// Without one, Android TV opened the form with nothing focused.
test("opens with the focus on the username, and on nothing else", async () => {
  await render(form());

  expect(preferredFocusOf("login.username_placeholder")).toBe(true);
  expect(preferredFocusOf("login.password_placeholder")).toBeFalsy();
});

// A field that is enabled again in the commit that asks for the focus never
// gets it, so a failed login left the form with nothing focused.
test("keeps the username's focus request through a login", async () => {
  const { rerender } = await render(form());
  await rerender(form(true));

  expect(preferredFocusOf("login.username_placeholder")).toBe(true);
});

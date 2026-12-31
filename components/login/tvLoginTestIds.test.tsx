import { render, screen } from "@testing-library/react-native";
import { Platform } from "react-native";
import { TVAddServerForm } from "./TVAddServerForm";
import { TVAddUserForm } from "./TVAddUserForm";
import { TVServerSelectionScreen } from "./TVServerSelectionScreen";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({}),
}));
jest.mock("@/components/tv/settings", () => ({
  TVCustomHeaderEditor: () => null,
}));
jest.mock("@/hooks/useTVBackPress", () => ({ useTVBackPress: () => {} }));

beforeEach(() => {
  jest.spyOn(Platform, "isTV", "get").mockReturnValue(true);
});
afterEach(() => {
  jest.restoreAllMocks();
});

const noop = async () => {};

// The end-to-end flows drive these screens with the remote alone, so each id
// has to be on the element that takes the focus, not on a view inside it.
const expectFocusable = (testID: string) =>
  expect(screen.getByTestId(testID).props.focusable).toBe(true);

test("the first screen names its add server card", async () => {
  await render(
    <TVServerSelectionScreen
      onServerSelect={noop}
      onAddServer={noop}
      onDeleteServer={noop}
    />,
  );
  expectFocusable("tv-login-add-server");
});

test("the server form names its address and its connect button", async () => {
  await render(<TVAddServerForm onConnect={noop} onBack={noop} />);
  expectFocusable("tv-login-server-url");
  expectFocusable("tv-login-connect");
});

test("the account form names its two fields and its login button", async () => {
  await render(
    <TVAddUserForm
      serverName='Home'
      serverAddress='https://jellyfin.example.com'
      onLogin={noop}
      onQuickConnect={noop}
      onBack={noop}
    />,
  );
  expectFocusable("tv-login-username");
  expectFocusable("tv-login-password");
  expectFocusable("tv-login-submit");
});

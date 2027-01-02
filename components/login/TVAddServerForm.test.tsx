import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Text as MockText } from "react-native";
import type { CustomHeader } from "@/utils/customHeaders";
import type { TVCustomHeaderEditorProps } from "../tv/settings/TVCustomHeaderEditor";
import { TVAddServerForm } from "./TVAddServerForm";
import type { TVInput } from "./TVInput";

jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({}),
}));
let mockPressBack: () => boolean | undefined = () => false;
jest.mock("@/hooks/useTVBackPress", () => ({
  useTVBackPress: (handler: () => boolean | undefined) => {
    mockPressBack = handler;
  },
}));
jest.mock("@/components/Button", () => ({
  Button: (props: React.ComponentProps<typeof MockText>) => (
    <MockText {...props} />
  ),
}));
let mockTypeHeaders: (headers: CustomHeader[]) => void = () => {};
jest.mock("@/components/tv/settings", () => ({
  TVCustomHeaderEditor: ({ onHeadersChange }: TVCustomHeaderEditorProps) => {
    mockTypeHeaders = onHeadersChange;
    return null;
  },
}));
const mockInput = jest.fn(
  (_props: React.ComponentProps<typeof TVInput>) => null,
);
jest.mock("./TVInput", () => ({
  TVInput: (props: React.ComponentProps<typeof TVInput>) => mockInput(props),
}));

// A login link opens the form with its check already running. A field enabled
// only once the check fails asks for the focus while it still cannot take it,
// and both TV platforms drop that request.
test("lets the address take the focus while a check runs", async () => {
  const form = (loading: boolean) => (
    <TVAddServerForm
      initialServerURL='typo.example.com'
      onConnect={async () => {}}
      onBack={() => {}}
      loading={loading}
    />
  );
  await render(form(true));
  await screen.rerender(form(false));

  for (const [props] of mockInput.mock.calls) {
    expect(props).toMatchObject({ hasTVPreferredFocus: true, disabled: false });
  }
});

// A back press nobody handles closes the app on Android TV.
test("goes back while a check runs", async () => {
  const onBack = jest.fn();
  await render(
    <TVAddServerForm onConnect={async () => {}} onBack={onBack} loading />,
  );

  expect(mockPressBack()).toBe(true);
  expect(onBack).toHaveBeenCalledTimes(1);
});

// Left out here, nothing would say why the gateway refuses the app.
test("connects with a header that cannot be sent, for the check to name it", async () => {
  const onConnect = jest.fn(async () => {});
  await render(
    <TVAddServerForm
      initialServerURL='media.example.com'
      onConnect={onConnect}
      onBack={() => {}}
    />,
  );
  await fireEvent.press(screen.getByText(/custom_headers\.advanced_title/));
  const accent = { key: "X-Gateway", value: "clé", enabled: true };
  await act(async () =>
    mockTypeHeaders([accent, { key: "", value: "", enabled: true }]),
  );
  await fireEvent.press(screen.getByText("server.connect_button"));

  expect(onConnect).toHaveBeenCalledWith("media.example.com", [accent]);
});

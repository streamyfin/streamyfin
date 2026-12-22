import { render, screen } from "@testing-library/react-native";
import { TVAddServerForm } from "./TVAddServerForm";
import type { TVInput } from "./TVInput";

jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({}),
}));
jest.mock("@/components/Button", () => ({ Button: () => null }));
jest.mock("@/components/tv/settings", () => ({
  TVCustomHeaderEditor: () => null,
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

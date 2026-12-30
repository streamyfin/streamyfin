import { fireEvent, render, screen } from "@testing-library/react-native";
import i18n from "i18next";
import { useState } from "react";
import { initReactI18next } from "react-i18next";
import {
  type KeyboardRoom,
  KeyboardRoomContext,
} from "@/hooks/useKeyboardRoom";
import { clearMmkv } from "@/test-utils/mmkv";
import { clearSecureStore } from "@/test-utils/secureStore";
import en from "@/translations/en.json";
import type { CustomHeader } from "@/utils/customHeaders";
import {
  getServerCustomHeaders,
  updateServerCustomHeaders,
} from "@/utils/secureCredentials";
import { CustomHeaderList } from "./CustomHeaderList";

jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({}),
}));

i18n.use(initReactI18next).init({
  lng: "en",
  resources: { en: { translation: en } },
  interpolation: { escapeValue: false },
});

const TEXTS = en.custom_headers;
const says = (character: string) =>
  TEXTS.refused_character.replace("{{character}}", character);

const Form = ({ initial }: { initial: CustomHeader[] }) => {
  const [headers, setHeaders] = useState(initial);
  return (
    <CustomHeaderList
      headers={headers}
      onChange={setHeaders}
      onCommit={setHeaders}
    />
  );
};
const row = (key: string, value: string): CustomHeader[] => [
  { key, value, enabled: true },
];

test("says under the value which character cannot be sent, while it is typed", async () => {
  await render(<Form initial={row("X-Gateway", "")} />);
  const field = screen.getByPlaceholderText(TEXTS.header_value_placeholder);

  await fireEvent.changeText(field, "cl");
  expect(screen.queryByText(says("é"))).toBeNull();
  await fireEvent.changeText(field, "clé");
  expect(screen.getByText(says("é"))).toBeOnTheScreen();
  await fireEvent.changeText(field, "cle");
  expect(screen.queryByText(says("é"))).toBeNull();
});

test("says it under the name too", async () => {
  await render(<Form initial={row("", "abc")} />);
  await fireEvent.changeText(
    screen.getByPlaceholderText(TEXTS.header_name_placeholder),
    "X-Clé",
  );
  expect(screen.getByText(says("é"))).toBeOnTheScreen();
});

test("points at a header saved before the rule", async () => {
  await render(<Form initial={row("X-Gateway", "10 €")} />);
  expect(screen.getByText(says("€"))).toBeOnTheScreen();
});

test("says it for a preset's value", async () => {
  await render(
    <Form
      initial={[
        {
          key: "CF-Access-Client-Id",
          value: "clé",
          enabled: true,
          presetId: "cloudflare",
        },
      ]}
    />,
  );
  expect(screen.getByText(says("é"))).toBeOnTheScreen();
});

// Each field is saved as it loses the focus, and the page stays open.
test("keeps a header just saved while its name is spoiled", async () => {
  clearMmkv();
  clearSecureStore();
  const SERVER = "https://jellyfin.example.com";
  const Page = () => {
    const [headers, setHeaders] = useState<CustomHeader[]>([]);
    return (
      <CustomHeaderList
        headers={headers}
        onChange={setHeaders}
        onCommit={(next) => updateServerCustomHeaders(SERVER, next)}
      />
    );
  };
  const write = async (placeholder: string, text: string) => {
    const field = screen.getByPlaceholderText(placeholder);
    await fireEvent(field, "focus");
    await fireEvent.changeText(field, text);
    await fireEvent(field, "blur");
  };
  const saved = () =>
    getServerCustomHeaders(SERVER).map(({ key, value }) => ({ key, value }));

  await render(<Page />);
  await fireEvent.press(screen.getByText(TEXTS.add_custom));
  await write(TEXTS.header_name_placeholder, "X-Key");
  await write(TEXTS.header_value_placeholder, "original");
  expect(saved()).toEqual([{ key: "X-Key", value: "original" }]);

  await write(TEXTS.header_name_placeholder, "X-Keyé");
  await write(TEXTS.header_value_placeholder, "changed");
  expect(saved()).toEqual([{ key: "X-Key", value: "original" }]);

  await write(TEXTS.header_name_placeholder, "X-Key2");
  expect(saved()).toEqual([{ key: "X-Key2", value: "changed" }]);
});

describe("above the keyboard", () => {
  const show = jest.fn();
  const page = (initial: CustomHeader[], keyboardHeight: number) => {
    const room: KeyboardRoom = { keyboardHeight, show };
    return (
      <KeyboardRoomContext.Provider value={room}>
        <Form initial={initial} />
      </KeyboardRoomContext.Provider>
    );
  };
  const value = () =>
    screen.getByPlaceholderText(TEXTS.header_value_placeholder);
  beforeEach(() => show.mockClear());

  test("shows the message as it appears, not again at each letter", async () => {
    await render(page(row("X-Gateway", ""), 300));
    await fireEvent(value(), "focus");
    await fireEvent.changeText(value(), "cl");
    expect(show).not.toHaveBeenCalled();
    await fireEvent.changeText(value(), "clé");
    expect(show).toHaveBeenCalledTimes(1);
    await fireEvent.changeText(value(), "cléa");
    expect(show).toHaveBeenCalledTimes(1);
  });

  test("shows it once the keyboard is up for a field already wrong", async () => {
    const { rerender } = await render(page(row("X-Gateway", "clé"), 0));
    await fireEvent(value(), "focus");
    expect(show).not.toHaveBeenCalled();
    await rerender(page(row("X-Gateway", "clé"), 300));
    expect(show).toHaveBeenCalledTimes(1);
    // Another keyboard, taller.
    await rerender(page(row("X-Gateway", "clé"), 340));
    expect(show).toHaveBeenCalledTimes(2);
  });

  test("leaves the page alone for the message of another field", async () => {
    await render(page(row("X-Gateway", "clé"), 300));
    await fireEvent(
      screen.getByPlaceholderText(TEXTS.header_name_placeholder),
      "focus",
    );
    expect(show).not.toHaveBeenCalled();
  });
});

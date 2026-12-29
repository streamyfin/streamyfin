import { fireEvent, render, screen } from "@testing-library/react-native";
import i18n from "i18next";
import { useState } from "react";
import { initReactI18next } from "react-i18next";
import en from "@/translations/en.json";
import type { CustomHeader } from "@/utils/customHeaders";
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

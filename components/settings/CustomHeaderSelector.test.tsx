import { render, screen } from "@testing-library/react-native";
import i18n from "i18next";
import { Provider } from "jotai";
import { initReactI18next } from "react-i18next";
import { clearMmkv } from "@/test-utils/mmkv";
import { clearSecureStore } from "@/test-utils/secureStore";
import en from "@/translations/en.json";
import {
  bumpCustomHeadersVersion,
  updateIntegrationHeaderConfig,
} from "@/utils/customHeaders";
import { storage } from "@/utils/mmkv";
import { store } from "@/utils/store";
import { CustomHeaderSelector } from "./CustomHeaderSelector";

jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock("@/hooks/useHeldBackHeaders", () => ({
  useHeldBackHeaders: () => ({ address: undefined, heldBack: null }),
}));

const SERVER = "https://jellyfin.example.com";
const TEXTS = en.custom_headers;
const notSent = (name: string) => TEXTS.not_sent.replace("{{name}}", name);

beforeAll(() =>
  i18n.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  }),
);
beforeEach(() => {
  clearMmkv();
  clearSecureStore();
  storage.set("serverUrl", SERVER);
});

/** Seerr set to reuse the headers of Jellyfin, saved by a build that took any character. */
const renderReusing = (...headers: [name: string, value: string][]) => {
  storage.set(
    "previousServers",
    JSON.stringify([
      {
        address: SERVER,
        name: "Home",
        accounts: [],
        customHeaders: headers.map(([key, value]) => ({
          key,
          value,
          enabled: true,
        })),
      },
    ]),
  );
  updateIntegrationHeaderConfig(
    "seerr",
    { source: "jellyfin", customHeaders: [] },
    undefined,
  );
  bumpCustomHeadersVersion();
  return render(
    <Provider store={store}>
      <CustomHeaderSelector integrationKey='seerr' />
    </Provider>,
  );
};

test("names the Jellyfin header that is not sent, rather than saying there is none", async () => {
  await renderReusing(["X-Probe", "clé"]);

  expect(screen.getByText(notSent("X-Probe"))).toBeOnTheScreen();
  expect(screen.queryByText(TEXTS.no_jellyfin_headers)).toBeNull();
  // Not in the list of those that are sent, and its value nowhere.
  expect(screen.queryByText("X-Probe")).toBeNull();
  expect(screen.queryByText(/clé/)).toBeNull();
});

test("lists the headers that are sent, and names each one that is not", async () => {
  await renderReusing(["X-Probe", "clé"], ["X-Plain", "abc"], ["X-Two", "é"]);

  expect(screen.getByText("X-Plain")).toBeOnTheScreen();
  expect(screen.getByText(notSent("X-Probe"))).toBeOnTheScreen();
  expect(screen.getByText(notSent("X-Two"))).toBeOnTheScreen();
  expect(screen.queryByText(notSent("X-Plain"))).toBeNull();
});

test("says there is none when Jellyfin has none", async () => {
  await renderReusing();

  expect(screen.getByText(TEXTS.no_jellyfin_headers)).toBeOnTheScreen();
});

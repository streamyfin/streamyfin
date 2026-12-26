import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { Provider as JotaiProvider } from "jotai";
import { Alert } from "react-native";
import { SeerrApi } from "@/hooks/useSeerr";
import { clearMmkv } from "@/test-utils/mmkv";
import { userAtom } from "@/utils/atoms/api";
import { updateIntegrationHeaderConfig } from "@/utils/customHeaders";
import { store } from "@/utils/store";
import { SeerrSettings } from "./Seerr";

const mockProbe = jest.fn();

jest.mock(
  "@/constants/TVTypography",
  () => jest.requireActual("@/test-utils/stubModules").emptyTVTypographyModule,
);
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock("@/providers/JellyfinProvider", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
  userAtom: jest.requireActual("@/utils/atoms/api").userAtom,
}));
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({ settings: {}, updateSettings: () => undefined }),
}));
jest.mock("@/hooks/useSeerr", () => ({
  SeerrApi: jest.fn().mockImplementation(() => ({
    test: async () => ({ isValid: false }),
  })),
  useSeerr: () => ({}),
}));
jest.mock("@/utils/serverUrl/probes/seerr", () => ({
  seerrProbe: async (url: string, _signal: AbortSignal, headers: object) => {
    mockProbe(url, headers);
    return { status: "ok" };
  },
}));
jest.mock("./CustomHeaderSelector", () => ({
  CustomHeaderSelector: () => null,
}));

const SEERR = "https://seerr.example.com";
const HEADERS = { "X-Gate": "s3cret" };
const LOGIN = "home.settings.plugins.seerr.login_button";
const PLACEHOLDER = "home.settings.plugins.seerr.server_url_placeholder";
const alert = jest.spyOn(Alert, "alert");

const answer = (text: string) =>
  act(async () =>
    alert.mock.calls
      .at(-1)?.[2]
      ?.find((button) => button.text === text)
      ?.onPress?.(),
  );
const typeAddress = async (address: string) => {
  const field = screen.getByPlaceholderText(PLACEHOLDER);
  await fireEvent.changeText(field, address);
  await fireEvent(field, "blur");
};
const renderForm = () =>
  render(
    <JotaiProvider store={store}>
      <QueryClientProvider
        client={
          // No cache timers: a pending one keeps Jest from exiting.
          new QueryClient({
            defaultOptions: {
              queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
              mutations: { gcTime: Number.POSITIVE_INFINITY, retry: false },
            },
          })
        }
      >
        <SeerrSettings />
      </QueryClientProvider>
    </JotaiProvider>,
  );

describe("the Seerr address typed while Seerr has custom headers", () => {
  beforeEach(() => {
    clearMmkv();
    mockProbe.mockClear();
    jest.mocked(SeerrApi).mockClear();
    alert.mockReset().mockImplementation(() => undefined);
    store.set(userAtom, { Id: "user-1", Name: "alice" } as never);
    updateIntegrationHeaderConfig(
      "seerr",
      {
        source: "custom",
        customHeaders: [{ key: "X-Gate", value: "s3cret", enabled: true }],
      },
      undefined,
    );
  });

  test("is sent nothing when the field is left, before a yes", async () => {
    await renderForm();
    await typeAddress(SEERR);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(mockProbe).not.toHaveBeenCalled();

    await answer("custom_headers.send");
    expect(mockProbe.mock.calls).toEqual([[SEERR, HEADERS]]);
  });

  test("is sent nothing on a no, and asked about again at the sign-in", async () => {
    await renderForm();
    await typeAddress(SEERR);
    await answer("common.cancel");
    await fireEvent.press(screen.getByText(LOGIN));

    expect(alert).toHaveBeenCalledTimes(2);
    expect(mockProbe).not.toHaveBeenCalled();
    expect(SeerrApi).not.toHaveBeenCalled();
  });

  // The press ends the typing first, and both want the address tried.
  test("is asked about once by a press on Login from the field", async () => {
    await renderForm();
    await typeAddress(SEERR);
    await fireEvent.press(screen.getByText(LOGIN));
    expect(alert).toHaveBeenCalledTimes(1);

    await answer("custom_headers.send");
    await waitFor(() => expect(SeerrApi).toHaveBeenCalled());
    expect(jest.mocked(SeerrApi).mock.calls[0].slice(0, 2)).toEqual([
      SEERR,
      HEADERS,
    ]);
  });

  // Set after the address was found, they agree to none: Seerr has no address
  // in force before the first sign-in.
  test("is asked about at the sign-in when the headers came after it", async () => {
    const headers = (value: string) =>
      updateIntegrationHeaderConfig(
        "seerr",
        {
          source: value ? "custom" : "none",
          customHeaders: [{ key: "X-Gate", value, enabled: true }],
        },
        undefined,
      );
    headers("");
    await renderForm();
    await typeAddress(SEERR);
    expect(alert).not.toHaveBeenCalled();

    headers("s3cret");
    await fireEvent.press(screen.getByText(LOGIN));
    await answer("custom_headers.send");
    await waitFor(() => expect(SeerrApi).toHaveBeenCalled());
    expect(jest.mocked(SeerrApi).mock.calls[0][1]).toEqual(HEADERS);
  });

  // Android closes the question on screen when another alert is raised.
  test("is asked about again when the question went without an answer", async () => {
    await renderForm();
    await typeAddress(SEERR);
    await act(async () => alert.mock.calls[0][3]?.onDismiss?.());
    await fireEvent.press(screen.getByText(LOGIN));
    expect(alert).toHaveBeenCalledTimes(2);
  });

  test("is sent nothing on a yes given once another account is in", async () => {
    await renderForm();
    await typeAddress(SEERR);
    await act(async () => store.set(userAtom, { Id: "user-2" } as never));
    await answer("custom_headers.send");
    expect(mockProbe).not.toHaveBeenCalled();
  });

  test("is sent nothing on a yes given once the form is gone", async () => {
    const form = await renderForm();
    await typeAddress(SEERR);
    await form.unmount();
    await answer("custom_headers.send");
    expect(mockProbe).not.toHaveBeenCalled();
  });
});

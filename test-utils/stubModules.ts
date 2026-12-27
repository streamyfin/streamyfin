// `unitSetup.ts` wires `deviceModule`, `wifiSsidModule`, `systemLogModule` and
// `jellyfinProbeModule` for every unit spec, because they stand for native
// code or the network. The rest stand for the app's own code, so a spec that
// needs one mocks it itself.

/** `@/components/BitrateSelector` with one "Max" entry, for specs that never open the selector. */
export const bitrateSelectorModule = {
  BITRATES: [{ key: "Max", value: undefined }],
};

/**
 * `@/hooks/useAppRouter` with one router for the whole spec, so a spec can
 * assert `appRouter.push` without declaring its own mock.
 */
export const appRouter = {
  push: jest.fn<any, any>(() => true),
  replace: jest.fn(),
  back: jest.fn(),
};
export const appRouterModule = {
  __esModule: true,
  default: () => appRouter,
};

/** `@/utils/device` with a fixed device id and name. */
export const deviceModule = {
  getOrSetDeviceId: () => "device-1",
  getDeviceId: () => "device-1",
  getDeviceName: () => "Spec device",
};

/** `@/modules/wifi-ssid` with no network name and a no-op settings action. */
export const wifiSsidModule = {
  getSSID: jest.fn(async () => ({ ssid: null, connectedToWifi: false })),
  openLocationSettings: () => {},
};

/** `@/modules/system-log`: `write` records the lines the app log sent to it. */
export const systemLogModule = { write: jest.fn() };

/** `@/providers/InactivityProvider` without the idle timer. */
export const inactivityModule = {
  useInactivity: () => ({ resetInactivityTimer: () => {} }),
};

/** `expo` without the native MPV module that `codecSupport` probes. */
export const expoWithoutNativeModule = {
  requireOptionalNativeModule: () => null,
};

/** `@/providers/OfflineModeProvider` reporting online. */
export const onlineModule = { useOfflineMode: () => false };

/** `@/constants/TVTypography` with no sizes, for specs that render no TV text. */
export const emptyTVTypographyModule = { useScaledTVTypography: () => ({}) };

/**
 * `@/utils/serverUrl/probes/jellyfin` with a `jellyfinProbe` that finds the
 * server and records its calls. A spec drives it with
 * `jest.mocked(jellyfinProbe).mockResolvedValue(...)`.
 */
export const jellyfinProbeModule = () => ({
  ...jest.requireActual("@/utils/serverUrl/probes/jellyfin"),
  jellyfinProbe: jest.fn(async () => ({ status: "ok" })),
});

/** `expo-blur` whose `BlurView` draws only its children: the blur is native. */
export const blurModule = () => ({
  ...jest.requireActual("expo-blur"),
  BlurView: ({ children }: { children: unknown }) => children,
});

/** `react-native-qrcode-svg` drawing nothing: the code is native SVG. */
export const qrCodeModule = { __esModule: true, default: () => null };

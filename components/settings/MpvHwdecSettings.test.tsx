import { fireEvent, render, screen } from "@testing-library/react-native";
import type { OptionGroup } from "@/components/PlatformDropdown";
import { stubReactNative } from "@/test-utils/reactNative";
import { VideoPlayer } from "@/utils/atoms/settings";
import { MpvHwdecSettings } from "./MpvHwdecSettings";

const mockUpdateSettings = jest.fn();
let mockSettings: Record<string, unknown> = {};
let mockPluginSettings: Record<string, { locked: boolean }> | undefined;

jest.mock("@/utils/atoms/settings", () => ({
  VideoPlayer: { MPV: 0, ExoPlayer: 1 },
  getActiveVideoPlayerEngine: (settings: { videoPlayer?: number }) =>
    settings.videoPlayer ?? 0,
  useSettings: () => ({
    settings: mockSettings,
    updateSettings: mockUpdateSettings,
    pluginSettings: mockPluginSettings,
  }),
}));
// The dropdown opens in a native sheet. Here it lists its choices in order.
jest.mock("@/components/PlatformDropdown", () => {
  const { Text, View } = jest.requireActual("react-native");
  return {
    PlatformDropdown: ({
      groups,
      disabled,
    }: {
      groups: OptionGroup[];
      disabled?: boolean;
    }) => (
      <View
        testID='dropdown'
        accessibilityState={{ disabled: disabled === true }}
      >
        {groups.flatMap((group) =>
          group.options.map((option) =>
            option.type === "radio" ? (
              <Text
                key={String(option.value)}
                testID='choice'
                onPress={option.onPress}
              >
                {`${option.label}${option.selected ? " (selected)" : ""}`}
              </Text>
            ) : null,
          ),
        )}
      </View>
    ),
  };
});

const KEY = "home.settings.video_decoding";
const choices = () =>
  screen.getAllByTestId("choice").map((choice) => choice.props.children);

beforeEach(() => {
  stubReactNative({ OS: "android" });
  mockSettings = {};
  mockPluginSettings = undefined;
  mockUpdateSettings.mockClear();
});
afterAll(() => stubReactNative());

describe("the video decoding setting", () => {
  test("offers three choices, Copy picked until one is saved", async () => {
    await render(<MpvHwdecSettings />);

    expect(choices()).toEqual([
      `${KEY}.auto`,
      `${KEY}.copy (selected)`,
      `${KEY}.direct`,
    ]);
    expect(screen.getByText(`${KEY}.hint`)).toBeTruthy();
  });

  test("saves the choice, and marks the one saved", async () => {
    mockSettings = { mpvHwdecMode: "auto" };
    await render(<MpvHwdecSettings />);
    expect(choices()[0]).toBe(`${KEY}.auto (selected)`);

    fireEvent.press(screen.getByText(`${KEY}.direct`));

    expect(mockUpdateSettings).toHaveBeenCalledWith({ mpvHwdecMode: "direct" });
  });

  test("does not open when the admin locked it", async () => {
    mockPluginSettings = { mpvHwdecMode: { locked: true } };
    await render(<MpvHwdecSettings />);

    expect(
      screen.getByTestId("dropdown").props.accessibilityState.disabled,
    ).toBe(true);
  });

  // It steers mpv on a phone: nothing else would follow it.
  test.each([
    ["iOS", { OS: "ios" }, {}],
    ["Android TV", { OS: "android", isTV: true }, {}],
    ["ExoPlayer", { OS: "android" }, { videoPlayer: VideoPlayer.ExoPlayer }],
  ] as const)("is not there on %s", async (_name, platform, settings) => {
    stubReactNative(platform);
    mockSettings = settings;
    await render(<MpvHwdecSettings />);

    expect(screen.queryByTestId("dropdown")).toBeNull();
  });
});

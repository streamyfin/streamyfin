import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import type { OptionGroup } from "@/components/PlatformDropdown";
import { QualitySettings } from "./QualitySettings";

const mockUpdateSettings = jest.fn();
const mockDetectBitrate = jest.fn();
const mockLast: { bitrate?: number; at?: number; failure?: string } = {};
let mockNetworkKnown = true;
let mockPluginSettings: Record<string, { locked: boolean }> | undefined;

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { cause?: string }) =>
      values?.cause ? `${key}: ${values.cause}` : key,
    i18n: { language: "en" },
  }),
}));
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  const { makeApi } = jest.requireActual("@/test-utils/jellyfinApi");
  return { apiAtom: atom(makeApi()) };
});
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({
    settings: {
      defaultBitrate: { key: "Max", value: undefined },
      autoBitrateRatio: 0.7,
      autoBitrateTtlMinutes: 60,
      autoBitrateInNetworkMin: 140_000_000,
      autoBitrateAdapt: true,
      neverTranscodeAtMax: false,
    },
    updateSettings: mockUpdateSettings,
    pluginSettings: mockPluginSettings,
  }),
}));
jest.mock("@/utils/jellyfin/bitrateTest", () => ({
  detectBitrate: (...args: unknown[]) => mockDetectBitrate(...args),
  lastDetection: () => (mockNetworkKnown ? mockLast : {}),
  ensureNetworkKnown: async () => {
    mockNetworkKnown = true;
  },
  // No measure made elsewhere while these settings are open.
  onDetectionChanged: () => () => {},
}));
// Each dropdown lists its choices under its title, in the order it offers
// them, and says whether it opens.
jest.mock("@/components/PlatformDropdown", () => {
  const { Text, View } = jest.requireActual("react-native");
  return {
    PlatformDropdown: ({
      groups,
      title,
      disabled,
    }: {
      groups: OptionGroup[];
      title: string;
      disabled?: boolean;
    }) => (
      <View
        testID={`dropdown-${title}`}
        accessibilityState={{ disabled: disabled === true }}
      >
        {groups.flatMap((group) =>
          group.options.map((option) =>
            option.type === "radio" ? (
              <Text key={String(option.value)} onPress={option.onPress}>
                {`${option.label}${option.selected ? " (selected)" : ""}`}
              </Text>
            ) : null,
          ),
        )}
      </View>
    ),
  };
});

// The group's switches, in its order.
describe.each([
  ["neverTranscodeAtMax", 0, false],
  ["autoBitrateAdapt", 1, true],
] as const)("the %s switch", (key, position, initial) => {
  const rendered = async () => {
    await render(<QualitySettings />);
    return screen.getAllByRole("switch")[position];
  };

  test("is locked when the admin locked it", async () => {
    mockPluginSettings = { [key]: { locked: true } };
    await rendered();

    expect(
      screen
        .getAllByRole("switch")
        .map((toggle) => toggle.props.disabled === true),
    ).toEqual([position === 0, position === 1]);
  });

  test("stores what it is turned to", async () => {
    const toggle = await rendered();
    expect(toggle.props.value).toBe(initial);

    fireEvent(toggle, "valueChange", !initial);

    expect(mockUpdateSettings).toHaveBeenCalledWith({ [key]: !initial });
  });
});

test("say what never transcoding at Max does", async () => {
  await render(<QualitySettings />);

  expect(
    screen.getByText("home.settings.quality.never_transcode_at_max_hint"),
  ).toBeTruthy();
});

const choicesOf = (title: string) =>
  within(screen.getByTestId(`dropdown-${title}`))
    .getAllByText(/.*/)
    .map((choice) => choice.props.children);

beforeEach(() => {
  mockPluginSettings = undefined;
  mockNetworkKnown = true;
  mockUpdateSettings.mockClear();
  mockDetectBitrate.mockReset();
  for (const key of Object.keys(mockLast)) {
    delete mockLast[key as keyof typeof mockLast];
  }
});

describe("the Auto settings of the quality group", () => {
  test("offer the shares of the measured speed, the one set marked", async () => {
    await render(<QualitySettings />);

    expect(choicesOf("home.settings.quality.share")).toEqual([
      "50%",
      "60%",
      "70% (selected)",
      "80%",
      "90%",
    ]);
    fireEvent.press(screen.getByText("50%"));
    expect(mockUpdateSettings).toHaveBeenCalledWith({ autoBitrateRatio: 0.5 });
  });

  test("offer how long a measure is used", async () => {
    await render(<QualitySettings />);

    expect(choicesOf("home.settings.quality.remeasure_after")).toEqual([
      "home.settings.security.inactivity_timeout.15_minutes",
      "home.settings.security.inactivity_timeout.30_minutes",
      "home.settings.security.inactivity_timeout.1_hour (selected)",
      "home.settings.security.inactivity_timeout.4_hours",
      "home.settings.security.inactivity_timeout.24_hours",
    ]);
    fireEvent.press(
      screen.getByText("home.settings.security.inactivity_timeout.15_minutes"),
    );
    expect(mockUpdateSettings).toHaveBeenCalledWith({
      autoBitrateTtlMinutes: 15,
    });
  });

  test("offer the floors in the server's network, none among them", async () => {
    await render(<QualitySettings />);

    expect(choicesOf("home.settings.quality.in_network_min")).toEqual([
      "home.settings.quality.in_network_min_none",
      "40 Mb/s",
      "80 Mb/s",
      "140 Mb/s (selected)",
      "200 Mb/s",
    ]);
    fireEvent.press(
      screen.getByText("home.settings.quality.in_network_min_none"),
    );
    expect(mockUpdateSettings).toHaveBeenCalledWith({
      autoBitrateInNetworkMin: 0,
    });
  });

  test("say when nothing was measured yet", async () => {
    await render(<QualitySettings />);

    expect(
      screen.getByText("home.settings.quality.last_measure_none"),
    ).toBeTruthy();
  });

  // The measure the settings show is the server's, with the options set.
  test("measure the server again on demand, and show what it gives", async () => {
    mockDetectBitrate.mockImplementation(async () => {
      mockLast.bitrate = 36_400_000;
      mockLast.at = Date.now();
      return 36_400_000;
    });
    await render(<QualitySettings />);

    fireEvent.press(screen.getByText("home.settings.quality.measure_now"));

    await waitFor(() => expect(screen.getByText("36.4 Mb/s")).toBeTruthy());
    expect(mockDetectBitrate).toHaveBeenCalledWith(expect.anything(), true, {
      ratio: 0.7,
      ttlMs: 60 * 60_000,
      inNetworkMinBitrate: 140_000_000,
    });
  });

  // Kept from an earlier launch, it is the network's: it shows once NetInfo
  // has said which network the device is on.
  test("show the measure kept for the network once it is known", async () => {
    mockNetworkKnown = false;
    mockLast.bitrate = 46_500_000;
    await render(<QualitySettings />);

    await waitFor(() => expect(screen.getByText("46.5 Mb/s")).toBeTruthy());
  });

  test("say why the last measure failed", async () => {
    mockLast.failure = "The bitrate test answered 403";
    await render(<QualitySettings />);

    expect(
      screen.getByText(
        "home.settings.quality.last_measure_failed: The bitrate test answered 403",
      ),
    ).toBeTruthy();
  });
});

// Moved out of the "Other" group: everything that decides the bitrate is in
// one place, as on TV.
describe("a list the admin locked", () => {
  const lists = [
    ["defaultBitrate", "home.settings.other.default_quality"],
    ["autoBitrateRatio", "home.settings.quality.share"],
    ["autoBitrateTtlMinutes", "home.settings.quality.remeasure_after"],
    ["autoBitrateInNetworkMin", "home.settings.quality.in_network_min"],
  ] as const;

  test.each(lists)(
    "%s does not open, and the others do",
    async (key, title) => {
      mockPluginSettings = { [key]: { locked: true } };
      await render(<QualitySettings />);

      const closed = lists
        .map(([, list]) => list)
        .filter(
          (list) =>
            screen.getByTestId(`dropdown-${list}`).props.accessibilityState
              .disabled,
        );
      expect(closed).toEqual([title]);
    },
  );
});

describe("the default quality setting", () => {
  test("offers Auto first, under its name in the app language", async () => {
    await render(<QualitySettings />);

    expect(choicesOf("home.settings.other.default_quality")).toEqual([
      "item_card.quality_auto",
      "Max (selected)",
      "120 Mb/s",
      "80 Mb/s",
      "40 Mb/s",
      "20 Mb/s",
      "8 Mb/s",
      "4 Mb/s",
      "2 Mb/s",
      "1 Mb/s",
      "500 Kb/s",
      "250 Kb/s",
    ]);
  });

  test("stores Auto when it is picked", async () => {
    await render(<QualitySettings />);

    fireEvent.press(screen.getByText("item_card.quality_auto"));

    expect(mockUpdateSettings).toHaveBeenCalledWith({
      defaultBitrate: { key: "Auto", value: undefined },
    });
  });

  test("comes first in the group", async () => {
    await render(<QualitySettings />);

    const titles = screen
      .getAllByTestId(/^dropdown-/)
      .map((dropdown) => dropdown.props.testID);
    expect(titles[0]).toBe("dropdown-home.settings.other.default_quality");
  });
});

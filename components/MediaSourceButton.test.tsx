import {
  accessibilityLabel,
  background,
  frame,
  shapes,
} from "@expo/ui/swift-ui/modifiers";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { render } from "@testing-library/react-native";
import type React from "react";
import { View } from "react-native";
import type { SelectedOptions } from "@/components/ItemContent";
import { MediaSourceButton } from "@/components/MediaSourceButton";
import type { OptionGroup } from "@/components/PlatformDropdown";
import { Colors } from "@/constants/Colors";
import {
  TINTED_ROUND_BUTTON_COLOR,
  TINTED_ROUND_BUTTON_SIZE,
} from "@/constants/TintedPage";
import { stubReactNative } from "@/test-utils/reactNative";

// What the button hands the dropdown: the native label is the part under test.
let mockDropdownProps: {
  nativeLabel?: React.ReactNode;
  groups?: OptionGroup[];
} = {};
jest.mock("./PlatformDropdown", () => ({
  PlatformDropdown: (props: { nativeLabel?: React.ReactNode }) => {
    mockDropdownProps = props;
    return null;
  },
}));
// The SwiftUI views stand in as views that keep what they were given.
jest.mock("@expo/ui/swift-ui", () => {
  const { View } = jest.requireActual("react-native");
  return {
    Image: (props: object) => <View testID='swiftui-image' {...props} />,
    ProgressView: (props: object) => (
      <View testID='swiftui-progress' {...props} />
    ),
  };
});
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({ settings: {} }),
}));

const MOVIE: BaseItemDto = {
  Id: "movie-1",
  Type: "Movie",
  MediaSources: [{ Id: "source-1", MediaStreams: [] }],
};

const renderButton = async (item?: BaseItemDto) => {
  await render(
    <MediaSourceButton
      item={item}
      selectedOptions={{} as never}
      setSelectedOptions={jest.fn()}
    />,
  );
  return render(<View>{mockDropdownProps.nativeLabel}</View>);
};

beforeEach(() => {
  mockDropdownProps = {};
  stubReactNative({ OS: "ios" });
});

describe("MediaSourceButton", () => {
  // A React Native trigger inside the SwiftUI menu is hosted in a view whose
  // frame both layout engines set, and the button could be left below its
  // place on the page. A label drawn by SwiftUI has nothing to be hosted.
  test("draws its label in SwiftUI on iOS: the slider symbol on a light circle", async () => {
    const { getByTestId } = await renderButton(MOVIE);

    const image = getByTestId("swiftui-image");
    expect(image.props.systemName).toBe("slider.horizontal.3");
    expect(image.props.color).toBe(Colors.foreground);
    expect(image.props.modifiers).toEqual([
      frame({
        width: TINTED_ROUND_BUTTON_SIZE,
        height: TINTED_ROUND_BUTTON_SIZE,
      }),
      background(TINTED_ROUND_BUTTON_COLOR, shapes.circle()),
      accessibilityLabel("item_card.media_options"),
    ]);
  });

  // The progress view stands for the button while it loads, so a screen
  // reader names it as the button, not as a bare progress indicator.
  test("shows a native progress view on that circle until the item is there", async () => {
    const { getByTestId, queryByTestId } = await renderButton(undefined);

    expect(queryByTestId("swiftui-image")).toBeNull();
    expect(getByTestId("swiftui-progress").props.modifiers).toEqual([
      frame({
        width: TINTED_ROUND_BUTTON_SIZE,
        height: TINTED_ROUND_BUTTON_SIZE,
      }),
      background(TINTED_ROUND_BUTTON_COLOR, shapes.circle()),
      accessibilityLabel("item_card.media_options"),
    ]);
  });

  test("keeps its React Native trigger alone on Android", async () => {
    stubReactNative({ OS: "android" });
    await renderButton(MOVIE);

    expect(mockDropdownProps.nativeLabel).toBeUndefined();
  });

  describe("picking another version", () => {
    const version = (Id: string, audio: number, subtitle?: number) => ({
      Id,
      Name: Id,
      DefaultAudioStreamIndex: audio,
      DefaultSubtitleStreamIndex: subtitle,
      MediaStreams: [
        { Type: "Audio" as const, Index: audio, Language: "eng" },
        {
          Type: "Subtitle" as const,
          Index: audio + 1,
          Language: "eng",
          DisplayTitle: "English",
        },
      ],
    });
    const [first, second] = [version("First", 1), version("Second", 4, 5)];
    let options: SelectedOptions | undefined;
    const button = () => (
      <MediaSourceButton
        item={{ ...MOVIE, MediaSources: [first, second] }}
        selectedOptions={options as SelectedOptions}
        setSelectedOptions={(next) => {
          options = typeof next === "function" ? next(options) : next;
        }}
      />
    );
    const press = (label: string) => {
      const row = mockDropdownProps.groups
        ?.flatMap((group) => group.options)
        .find((option) => option.label === label);
      (row as { onPress: () => void }).onPress();
    };
    beforeEach(() => {
      options = {
        bitrate: { key: "Max", value: undefined },
        mediaSource: first,
        audioIndex: 1,
        subtitleIndex: -1,
      };
    });

    // The indexes of the version left named other tracks in the new one.
    test("takes that version's own tracks", async () => {
      await render(button());
      press("Second");
      expect(options).toMatchObject({
        mediaSource: { Id: "Second" },
        audioIndex: 4,
        subtitleIndex: 5,
      });
    });

    test("keeps subtitles off once they were turned off", async () => {
      const { rerender } = await render(button());
      press("common.none");
      await rerender(button());
      press("Second");
      expect(options).toMatchObject({ audioIndex: 4, subtitleIndex: -1 });
    });
  });
});

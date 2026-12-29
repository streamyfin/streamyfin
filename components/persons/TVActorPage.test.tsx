import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { Animated, Dimensions, Platform } from "react-native";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import {
  defaultValues,
  settingsAtom,
  TVTypographyScale,
} from "@/utils/atoms/settings";
import * as scaleSizeModule from "@/utils/scaleSize";
import { TVActorPage } from "./TVActorPage";

jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock("expo-router", () => ({ useSegments: () => [] }));
jest.mock("@/hooks/useAppRouter", () => () => ({ push: () => {} }));
jest.mock(
  "@/hooks/useTVItemActionModal",
  () =>
    jest.requireActual("@/test-utils/tvItemActionModal")
      .tvItemActionModalModule,
);
// Navigation is not under test; the real module pulls in the downloads.
jest.mock("@/components/common/TouchableItemRouter", () => ({
  getItemNavigation: () => "/items/page",
}));
jest.mock("@/utils/jellyfin/user-library/getUserItemData", () => ({
  getUserItemData: async () => ({
    Id: "person-1",
    Name: "Jane Doe",
    Type: "Person",
    Overview: "Biography",
  }),
}));
// A card stands in as what the remote focuses.
jest.mock("@/components/tv/TVPosterCard", () => {
  const { Pressable } = jest.requireActual("react-native");
  return {
    TVPosterCard: ({
      item,
      onFocus,
    }: {
      item: BaseItemDto;
      onFocus: () => void;
    }) => <Pressable testID={`poster ${item.Id}`} onFocus={onFocus} />,
  };
});

const FADE_MS = 500;

const WITH_BACKDROP: BaseItemDto = {
  Id: "with-backdrop",
  Name: "With Backdrop",
  Type: "Movie",
  BackdropImageTags: ["backdrop"],
};
const WITHOUT_IMAGE: BaseItemDto = {
  Id: "without-image",
  Name: "Without Image",
  Type: "Movie",
};

const SERIES: BaseItemDto = { Id: "series", Name: "Series", Type: "Series" };

const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;

const backdrops = () => screen.queryAllByTestId(/\/Images\/Backdrop/);

type Answer = BaseItemDto[] | Promise<BaseItemDto[]>;

/** What the server lists for the person, by type. */
const answer = (byType: { Movie?: Answer; Series?: Answer }) =>
  // The SDK writes the query into the URL.
  api.mock.onGet(/\/Items\?/).reply(async (config) => {
    const type = new URL(config.url ?? "").searchParams.get("includeItemTypes");
    return [200, { Items: (await byType[type as "Movie" | "Series"]) ?? [] }];
  });

/**
 * What the native scroll view reads as a poster takes the focus: the closest
 * props of that name on the way up from the poster to the page.
 */
const snapOf = (testID: string) => {
  let node = screen.getByTestId(testID).parent;
  const read: { alignment?: string; offset?: number } = {};
  for (; node; node = node.parent) {
    read.alignment ??= node.props.snapToAlignment;
    read.offset ??= node.props.scrollSnapOffset;
  }
  return read;
};

const advance = async (ms: number) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
};

describe("TVActorPage", () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["performance"] });
    // The native driver runs the fade off the JS thread, and in Jest it would
    // end at once. End it after its duration instead, as on a device.
    jest.spyOn(Animated, "parallel").mockImplementation(
      () =>
        ({
          start: (done?: (result: { finished: boolean }) => void) => {
            setTimeout(() => done?.({ finished: true }), FADE_MS);
          },
          stop: () => {},
          reset: () => {},
        }) as Animated.CompositeAnimation,
    );
    api.mock.reset();
    answer({ Movie: [WITH_BACKDROP, WITHOUT_IMAGE] });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  // getItemImageUrl answers null for an item with no image, where the old
  // helper built an untagged URL; the crossfade returned early on that null
  // and the previous film's backdrop stayed on screen.
  it("takes the backdrop away when the focused film has no image", async () => {
    await render(<TVActorPage personId='person-1' />, {
      wrapper: QueryWrapper,
    });
    await screen.findByTestId("poster without-image");
    await advance(60 + FADE_MS);
    expect(backdrops()).toHaveLength(1);

    await fireEvent(screen.getByTestId("poster without-image"), "focus");
    await advance(FADE_MS);

    expect(backdrops()).toHaveLength(0);
  });

  // The tvOS scroll view refuses to let the focus leave upwards while it is
  // scrolled. The focused poster scrolled the page, so up never reached the
  // tab bar: the first row has to keep the page at its top.
  describe("the first row of posters", () => {
    const top = Dimensions.get("window").height;

    it("keeps the page at its top on Apple TV, where up leaves for the tab bar", async () => {
      answer({ Movie: [WITH_BACKDROP], Series: [SERIES] });
      await render(<TVActorPage personId='person-1' />, {
        wrapper: QueryWrapper,
      });
      await screen.findByTestId("poster series");

      expect(snapOf("poster with-backdrop")).toEqual({
        alignment: "item",
        offset: top,
      });
      // The second row is left to scroll as tvOS sees fit.
      expect(snapOf("poster series").offset).toBeUndefined();
    });

    it("is the series row for a person with no movie", async () => {
      answer({ Series: [SERIES] });
      await render(<TVActorPage personId='person-1' />, {
        wrapper: QueryWrapper,
      });
      await screen.findByTestId("poster series");

      expect(snapOf("poster series")).toEqual({
        alignment: "item",
        offset: top,
      });
    });

    // Still under the movies' loader, it starts too low to be seen from the top.
    it("is not the series row while the movies are on their way", async () => {
      answer({ Movie: new Promise(() => {}), Series: [SERIES] });
      await render(<TVActorPage personId='person-1' />, {
        wrapper: QueryWrapper,
      });
      await screen.findByTestId("poster series");

      expect(snapOf("poster series").offset).toBeUndefined();
    });

    it("scrolls as before on Android TV, whose tab bar takes the focus anyway", async () => {
      jest.replaceProperty(Platform, "OS", "android");
      await render(<TVActorPage personId='person-1' />, {
        wrapper: QueryWrapper,
      });
      await screen.findByTestId("poster with-backdrop");

      expect(snapOf("poster with-backdrop")).toEqual({});
    });
  });

  // Only Apple TV holds the page at its top, so only there does the header
  // have to leave room for the first row.
  it.each([
    ["Apple TV", "ios", 3],
    ["Android TV", "android", 4],
  ] as const)(
    "shows an Extra large biography on %s (%s) in %i lines",
    async (_, os, lines) => {
      jest.replaceProperty(Platform, "OS", os);
      // The size of a TV screen, where the sizes are used as they are.
      jest.spyOn(scaleSizeModule, "scaleSize").mockImplementation((n) => n);
      const store = getDefaultStore();
      const before = store.get(settingsAtom);
      store.set(settingsAtom, {
        ...defaultValues,
        tvTypographyScale: TVTypographyScale.ExtraLarge,
      });
      try {
        await render(<TVActorPage personId='person-1' />, {
          wrapper: QueryWrapper,
        });

        expect((await screen.findByText("Biography")).props.numberOfLines).toBe(
          lines,
        );
      } finally {
        await act(async () => store.set(settingsAtom, before as never));
      }
    },
  );
});

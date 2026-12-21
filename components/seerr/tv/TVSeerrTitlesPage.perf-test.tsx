import { fireEvent, screen } from "@testing-library/react-native";
import axios from "axios";
import MockAdapter from "axios-mock-adapter";
import { measureRenders } from "reassure";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { storage } from "@/utils/mmkv";
import { Permission } from "@/utils/seerr/permissions";
import {
  DiscoverSliderType,
  MediaType,
  type MovieResult,
} from "@/utils/seerr/types";

stubReactNative({ isTV: true });

// useSeerr reads the signed-in user when its module loads. Keep the real
// client construction in the measurement and stub only the HTTP responses.
const { SEERR_USER_STORAGE_KEY } = require("@/constants/Seerr");
storage.set(
  SEERR_USER_STORAGE_KEY,
  JSON.stringify({ id: 1, permissions: Permission.REQUEST }),
);
const { TVSeerrTitlesPage } = require("./TVSeerrTitlesPage");
const { settingsAtom } = require("@/utils/atoms/settings");

const PAGE_SIZE = 20;
const PAGES = 3;

test("TV Seerr genre grid appends two pages of posters while scrolling", async () => {
  const { Wrapper } = createPerfWrapper((store) => {
    store.set(settingsAtom, {
      seerrServerUrl: "https://seerr.example",
      seerrApiKey: "test-key",
    });
  });
  const server = new MockAdapter(axios);
  server.onGet("/api/v1/settings/public").reply(200, { cacheImages: false });
  server.onGet("/api/v1/discover/movies").reply(({ params: { page } }) => {
    const results = Array.from(
      { length: PAGE_SIZE },
      (_, index): MovieResult => {
        const id = (page - 1) * PAGE_SIZE + index + 1;
        return {
          id,
          mediaType: MediaType.MOVIE,
          title: `Movie ${id}`,
          posterPath: `/movie-${id}.jpg`,
          releaseDate: "2021-09-15",
        };
      },
    );
    return [200, { page, totalPages: PAGES, results }];
  });

  try {
    await measureRenders(
      <TVSeerrTitlesPage
        source={{
          kind: "genre",
          type: DiscoverSliderType.MOVIE_GENRES,
          id: "28",
        }}
        heading={null}
      />,
      {
        wrapper: Wrapper,
        beforeEach: () => {
          resetPerfRunState();
          server.resetHistory();
        },
        scenario: async () => {
          await screen.findByText(`Movie ${PAGE_SIZE}`);
          const [grid] = screen.container.queryAll(
            (node) => node.type === "RCTScrollView",
          );
          for (let page = 1; page < PAGES; page++) {
            const height = page * 2000;
            await fireEvent.scroll(grid, {
              nativeEvent: {
                layoutMeasurement: { height: 1080, width: 1920 },
                contentOffset: { y: height - 1080, x: 0 },
                contentSize: { height, width: 1920 },
              },
            });
            await screen.findByText(`Movie ${(page + 1) * PAGE_SIZE}`);
          }
          expect(screen.getByText("Movie 1")).toBeTruthy();
        },
      },
    );
  } finally {
    server.restore();
  }
});

import { act, fireEvent, screen } from "@testing-library/react-native";
import { measureRenders } from "reassure";
import { TVRequestModal } from "@/components/seerr/tv/TVRequestModal";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import {
  makeSeerrApi,
  makeUseSeerr,
  type SeerrReply,
} from "@/test-utils/seerr";
import { MediaType } from "@/utils/seerr/types";

// The Seerr client is the real `SeerrApi` on an adapter that answers from
// `reply` below; the hook that hands it out is the only thing replaced.
jest.mock("@/hooks/useSeerr", () => ({
  ...jest.requireActual("@/hooks/useSeerr"),
  useSeerr: () => mockUseSeerr(),
}));

const sonarr = {
  id: 1,
  name: "Sonarr",
  isDefault: true,
  is4k: false,
};

const reply: SeerrReply = ({ url }) => {
  if (url === "/api/v1/service/sonarr") {
    return { data: [sonarr] };
  }
  if (url === "/api/v1/service/sonarr/1") {
    return {
      data: {
        server: {
          ...sonarr,
          activeProfileId: 2,
          activeDirectory: "/tv/hd",
          activeTags: [10],
        },
        profiles: [
          { id: 1, name: "SD" },
          { id: 2, name: "HD - 1080p" },
          { id: 3, name: "Ultra-HD" },
        ],
        rootFolders: [
          { id: 1, path: "/tv/hd" },
          { id: 2, path: "/tv/archive" },
        ],
        tags: [
          { id: 10, label: "Requested" },
          { id: 11, label: "Archive" },
        ],
      },
    };
  }
  if (url === "/api/v1/user") {
    return {
      data: {
        pageInfo: { page: 1 },
        results: [
          { id: 1, displayName: "Requester" },
          { id: 2, displayName: "Another User" },
        ],
      },
    };
  }
  return { data: {}, status: 200 };
};

const seerrApi = makeSeerrApi(reply);
const mockUseSeerr = makeUseSeerr(seerrApi);

const flushQueries = async () => {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(50);
    });
  }
};

// The option rows draw their label beside the selector cards, which carry the
// same words; only the copy inside a pressable takes the event.
const pressLabeled = (text: string) => {
  for (const label of screen.getAllByText(text)) {
    try {
      fireEvent.press(label);
      return;
    } catch {}
  }
  throw new Error(`"${text}" is not inside a pressable`);
};

describe("TVRequestModal Performance", () => {
  test("mounts the request options and toggles profile, folder, user, and tag", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(
      <TVRequestModal
        visible
        requestBody={{ mediaId: 1399, mediaType: MediaType.TV, seasons: [1] }}
        title='The Show'
        id={1399}
        mediaType={MediaType.TV}
        onClose={() => {}}
        onRequested={() => {}}
      />,
      {
        wrapper: Wrapper,
        beforeEach: resetPerfRunState,
        scenario: async () => {
          await screen.findByText("HD - 1080p");
          await flushQueries();

          // Profile: open the selector, wait out its focus delay, pick SD.
          // The act boundary between the press and the timer advance lets the
          // effect that gates the option cards register its timeout first.
          await act(async () => {
            pressLabeled("Quality profile");
          });
          await act(async () => {
            await jest.advanceTimersByTimeAsync(200);
          });
          await act(async () => {
            fireEvent.press(screen.getByText("SD"));
          });

          // Folder and request-as the same way.
          await act(async () => {
            pressLabeled("Root folder");
          });
          await act(async () => {
            await jest.advanceTimersByTimeAsync(200);
          });
          await act(async () => {
            fireEvent.press(screen.getByText("/tv/archive"));
          });
          await act(async () => {
            pressLabeled("Request as");
          });
          await act(async () => {
            await jest.advanceTimersByTimeAsync(200);
          });
          await act(async () => {
            fireEvent.press(screen.getByText("Another User"));
          });

          // A tag toggle and the request itself.
          await act(async () => {
            pressLabeled("Archive");
          });
          await act(async () => {
            pressLabeled("Request");
          });
        },
      },
    );
  });
});

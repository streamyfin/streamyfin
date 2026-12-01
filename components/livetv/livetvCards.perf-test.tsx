import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getDefaultStore } from "jotai";
import { TVChannelCard } from "@/components/livetv/TVChannelCard";
import { TVGuideProgramCell } from "@/components/livetv/TVGuideProgramCell";
import { apiAtom } from "@/providers/JellyfinProvider";
import { measureParentRerenders } from "@/test-utils/rerender";

const api = getDefaultStore().get(apiAtom);
const noop = () => {};

const channel: BaseItemDto = {
  Id: "channel-1",
  Name: "Channel One",
  Type: "TvChannel",
  ChannelNumber: "101",
  ImageTags: { Primary: "tag-channel-1" },
};

const program: BaseItemDto = {
  Id: "program-1",
  Name: "The Programme",
  Type: "Program",
  StartDate: "2024-01-01T20:00:00.000Z",
  EndDate: "2024-01-01T21:00:00.000Z",
  Overview: "A programme on now.",
  ImageTags: { Primary: "tag-program-1" },
};

describe("Live TV cards and cells", () => {
  test("a TVChannelCard re-renders when its parent updates", async () => {
    await measureParentRerenders(() => (
      <TVChannelCard channel={channel} api={api} onPress={noop} />
    ));
  });

  test("a TVGuideProgramCell re-renders when its parent updates", async () => {
    await measureParentRerenders(() => (
      <TVGuideProgramCell
        program={program}
        width={220}
        isCurrentlyAiring
        onPress={noop}
      />
    ));
  });
});

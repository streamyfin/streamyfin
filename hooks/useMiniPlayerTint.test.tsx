import { renderHook, waitFor } from "@testing-library/react-native";
import { MINI_PLAYER_TINT_TONES } from "@/constants/MiniPlayer";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { remoteTint } from "@/utils/remotePlayer/remoteTint";
import { useMiniPlayerTint } from "./useMiniPlayerTint";

jest.mock("@/utils/imageColors", () => ({
  extractImageColor: jest.fn(async () => "#3366CC"),
}));

const image = "https://server.example/image";

it.each([
  ["the bar's by default", undefined, MINI_PLAYER_TINT_TONES],
  ["the full screen's for null", null, undefined],
])("the tint's tones are %s", async (_, tones, expected) => {
  const { result } = await renderHook(
    () => useMiniPlayerTint(image, undefined, tones),
    { wrapper: QueryWrapper },
  );

  expect(result.current).toEqual(remoteTint(null, expected));
  await waitFor(() =>
    expect(result.current).toEqual(remoteTint("#3366CC", expected)),
  );
});

import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { LOGO_WAIT_MS } from "@/constants/TintedPage";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { downloadFile } from "@/utils/customHeaders/downloadFile";
import { pngLuminances } from "@/utils/pngLuminances";
import { luminanceOf } from "@/utils/remotePlayer/remoteTint";
import { isLogoReadable, useLogoReadable } from "./useLogoReadable";

jest.mock("expo-file-system", () => ({
  Paths: { cache: "file:///cache" },
  File: class {
    exists = false;
    bytes = async () => new Uint8Array();
  },
}));
jest.mock("@/utils/customHeaders/downloadFile", () => ({
  downloadFile: jest.fn(),
}));
jest.mock("@/utils/pngLuminances", () => ({ pngLuminances: jest.fn() }));
jest.mock("@/utils/jellyfin/image/getItemImageUrl", () => ({
  getItemImageUrl: (_api: unknown, { Id }: BaseItemDto) => `https://s/${Id}`,
}));

const PAGE = "#905030";
const [RED, WHITE, BLACK] = ["#C8102E", "#FFFFFF", "#000000"].map(luminanceOf);
const mix = (share: number, of: number, rest: number) =>
  Array.from({ length: 20 }, (_, at) => (at < share * 20 ? of : rest));

describe("isLogoReadable", () => {
  test("a red logo sinks into a red page, a white or a black one does not", () => {
    expect(isLogoReadable(mix(1, RED, RED), PAGE)).toBe(false);
    expect(isLogoReadable(mix(1, WHITE, WHITE), PAGE)).toBe(true);
    expect(isLogoReadable(mix(1, BLACK, BLACK), PAGE)).toBe(true);
  });

  test("some white in a red one is enough, a glint is not", () => {
    expect(isLogoReadable(mix(0.3, WHITE, RED), PAGE)).toBe(true);
    expect(isLogoReadable(mix(0.1, WHITE, RED), PAGE)).toBe(false);
  });
});

describe("useLogoReadable", () => {
  const read = (
    item: BaseItemDto,
    { hasLogo = true, page = PAGE as string | null } = {},
  ) =>
    renderHook(() => useLogoReadable(item, hasLogo, page), {
      wrapper: QueryWrapper,
    });

  beforeEach(() => {
    jest.mocked(downloadFile).mockReset();
    jest.mocked(pngLuminances).mockReset();
  });

  test("tells a logo that sinks into the page", async () => {
    jest.mocked(pngLuminances).mockReturnValue(mix(1, RED, RED));
    const { result } = await read({ Id: "sinks" });
    await waitFor(() => expect(result.current).toBe(false));
  });

  test("a logo that can't be read is shown", async () => {
    jest.mocked(downloadFile).mockRejectedValue(new Error("offline"));
    const { result } = await read({ Id: "offline" });
    await waitFor(() => expect(result.current).toBe(true));
  });

  test("without a logo there is nothing to wait for", async () => {
    const { result } = await read({ Id: "none" }, { hasLogo: false });
    expect(result.current).toBe(true);
    expect(downloadFile).not.toHaveBeenCalled();
  });

  test("an answer that does not come holds the title back for a moment only", async () => {
    jest.useFakeTimers();
    try {
      jest.mocked(downloadFile).mockReturnValue(new Promise(() => {}));
      const { result } = await read({ Id: "slow" });
      expect(result.current).toBeUndefined();
      await act(async () => jest.advanceTimersByTime(LOGO_WAIT_MS));
      expect(result.current).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });
});

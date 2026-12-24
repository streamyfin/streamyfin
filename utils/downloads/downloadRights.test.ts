import { canConvertVideo, canDownloadItem } from "./downloadRights";

const account = (policy: object) => ({ Policy: policy as never });

describe("canDownloadItem", () => {
  const allowed = account({ EnableContentDownloading: true });

  test("follows the account's download right", () => {
    expect(canDownloadItem(allowed, { CanDownload: true })).toBe(true);
    expect(
      canDownloadItem(account({ EnableContentDownloading: false }), {
        CanDownload: true,
      }),
    ).toBe(false);
  });

  test("refuses an item the server says cannot be downloaded", () => {
    expect(canDownloadItem(allowed, { CanDownload: false })).toBe(false);
  });

  // The server only sends CanDownload when the request asks for the field.
  test("does not take a missing CanDownload for a refusal", () => {
    expect(canDownloadItem(allowed, {})).toBe(true);
    expect(canDownloadItem(allowed, { CanDownload: null })).toBe(true);
  });

  test("refuses while the account or its rights are unknown", () => {
    expect(canDownloadItem(null, { CanDownload: true })).toBe(false);
    expect(canDownloadItem({}, { CanDownload: true })).toBe(false);
    expect(canDownloadItem(account({}), { CanDownload: true })).toBe(false);
  });
});

describe("canConvertVideo", () => {
  test("follows the account's video transcoding right", () => {
    expect(
      canConvertVideo(account({ EnableVideoPlaybackTranscoding: true })),
    ).toBe(true);
    expect(
      canConvertVideo(account({ EnableVideoPlaybackTranscoding: false })),
    ).toBe(false);
  });

  test("refuses while the account or its rights are unknown", () => {
    expect(canConvertVideo(undefined)).toBe(false);
    expect(canConvertVideo({ Policy: null } as never)).toBe(false);
    expect(canConvertVideo(account({}))).toBe(false);
  });
});

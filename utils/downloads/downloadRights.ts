import type {
  BaseItemDto,
  UserDto,
} from "@jellyfin/sdk/lib/generated-client/models";

type Account = Pick<UserDto, "Policy"> | null | undefined;

/**
 * Whether this account may download this item. A right that has not loaded is
 * a refusal. An item without `CanDownload` is not: the server only sends the
 * field when the request asks for it.
 */
export const canDownloadItem = (
  user: Account,
  item: Pick<BaseItemDto, "CanDownload">,
): boolean =>
  user?.Policy?.EnableContentDownloading === true && item.CanDownload !== false;

/**
 * Whether the server converts video for this account. Asked for a conversion
 * without this right, it answers with no error: it repackages the original and
 * drops the image subtitle, so the app has to know beforehand.
 */
export const canConvertVideo = (user: Account): boolean =>
  user?.Policy?.EnableVideoPlaybackTranscoding === true;

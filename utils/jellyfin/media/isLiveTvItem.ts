/** A channel, or a program of the guide: what plays as live television. */
export const isLiveTvItem = (
  item: { Type?: string | null } | null | undefined,
): boolean =>
  item?.Type === "Program" ||
  // Jellyfin types a channel TvChannel or LiveTvChannel, by endpoint.
  item?.Type === "TvChannel" ||
  item?.Type === "LiveTvChannel";

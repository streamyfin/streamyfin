import { Platform } from "react-native";
import { withDefaultHeader } from "@/utils/customHeaders/optionalHeaders";
import { APP_VERSION } from "@/utils/version";

/**
 * `headers` plus the app's name and version, for the session WebSocket.
 *
 * iOS and tvOS send no User-Agent with a WebSocket handshake on their own, and
 * a gateway can take a request without one for a bot: CrowdSec has a rule for
 * it. Android is left alone, since OkHttp sends its own.
 */
export const withUserAgent = (
  headers: Record<string, string>,
): Record<string, string> => {
  if (Platform.OS !== "ios") return headers;

  const system = `${Platform.isTV ? "tvOS" : "iOS"} ${Platform.Version}`;
  return withDefaultHeader(
    headers,
    "User-Agent",
    `Streamyfin/${APP_VERSION} (${system})`,
  );
};

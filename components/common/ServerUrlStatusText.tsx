import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  type StyleProp,
  type TextStyle,
  View,
  type ViewStyle,
} from "react-native";
import { Colors } from "@/constants/Colors";
import type { ServerUrlResolverState } from "@/hooks/useServerUrlResolver";
import { Text } from "./Text";

/** What the resolver has to say, or nothing while idle. */
export const serverUrlStatusMessage = (
  state: ServerUrlResolverState,
  t: TFunction,
): string | undefined => {
  switch (state.status) {
    case "idle":
      return undefined;
    case "resolving":
      return t("server_url.resolving");
    case "ok":
      return t("server_url.resolved", { url: state.resolvedUrl });
    case "error":
      if (state.redirectedTo) {
        return t("server_url.redirects_elsewhere", {
          address: state.redirectedTo,
        });
      }
      return state.reason === "wrong-service"
        ? t("server_url.wrong_service")
        : state.reason === "invalid" || state.reason === "empty"
          ? t("server_url.invalid_url")
          : t("server_url.unreachable");
  }
};

/**
 * Compact status line for the server-URL resolver, for screens whose layout
 * (e.g. ListItem rows) doesn't fit the full `ServerUrlField`. Renders nothing
 * while idle.
 */
export function ServerUrlStatusText({
  state,
  style,
}: {
  state: ServerUrlResolverState;
  /**
   * Spacing from the caller. NativeWind resolves a `className` written on
   * this component into `style` before the props get here, so `style` is the
   * one to read: reading `className` left every caller's margin and padding
   * unapplied.
   */
  style?: StyleProp<ViewStyle & TextStyle>;
  className?: string;
}) {
  const { t } = useTranslation();

  if (state.status === "idle") return null;

  if (state.status === "resolving") {
    return (
      <View style={style} className='flex-row items-center'>
        <ActivityIndicator size='small' color={Colors.foregroundMuted} />
        <Text className='text-xs text-foreground-muted ml-2'>
          {serverUrlStatusMessage(state, t)}
        </Text>
      </View>
    );
  }

  if (state.status === "ok") {
    return (
      <Text style={style} className='text-xs text-success'>
        {serverUrlStatusMessage(state, t)}
      </Text>
    );
  }

  return (
    <Text style={style} className='text-xs text-danger'>
      {serverUrlStatusMessage(state, t)}
    </Text>
  );
}

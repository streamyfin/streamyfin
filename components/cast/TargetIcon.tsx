import { MaterialIcons } from "@expo/vector-icons";
import type { ReactNode } from "react";
import { useRemoteTarget } from "@/modules/mpv-player/src/cast";

/**
 * The icon beside the name of where playback goes: devices for another Jellyfin client, as the native screens draw it,
 * and the Cast glyph of the place it stands in, its child, for a receiver.
 */
export const TargetIcon = ({
  size,
  color,
  children,
}: {
  size: number;
  color?: string;
  children: ReactNode;
}) =>
  useRemoteTarget().target?.kind === "playon" ? (
    <MaterialIcons name='devices' size={size} color={color} />
  ) : (
    children
  );

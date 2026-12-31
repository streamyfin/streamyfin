import { LinearGradient } from "expo-linear-gradient";
import { useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import { RowChevron } from "@/components/common/RowChevron";
import { Image } from "@/components/common/ServerImage";
import { Colors } from "@/constants/Colors";
import useRouter from "@/hooks/useAppRouter";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { withAlpha } from "@/utils/color";
import { getUserImageUrl } from "@/utils/jellyfin/image/getUserImageUrl";
import { settingsPageRoute } from "@/utils/settings/routes";
import { RowText } from "./rows/RowFrame";

const AVATAR_SIZE = 52;

/**
 * The profile at the top of the settings home: who is signed in, on which
 * server. It opens the account. Taken from #1664's hero; the avatar goes
 * through ServerImage so a proxy's headers reach it.
 */
export const SettingsHero = () => {
  const { t } = useTranslation();
  const router = useRouter();
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const connected = Boolean(api && user);
  // The image URL carries no token: getUserImageUrl builds it without one.
  const imageUrl =
    api && user?.Id
      ? getUserImageUrl({
          serverAddress: api.basePath,
          userId: user.Id,
          primaryImageTag: user.PrimaryImageTag,
        })
      : null;
  const name = user?.Name ?? "";
  const host = api?.basePath?.replace(/^https?:\/\//, "") ?? "";

  return (
    <Pressable
      testID='settings-hero'
      onPress={() => router.push(settingsPageRoute("account"))}
      accessibilityRole='button'
      accessibilityLabel={name}
      accessibilityValue={{ text: host }}
      accessibilityHint={t("home.settings.switch_user.account")}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <LinearGradient
        // One purple at both ends: iOS blends color and opacity apart, so a fade
        // to another color deepens before it clears.
        colors={[Colors.primarySubtle, withAlpha(Colors.primary, 0)]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.row}
      >
        {imageUrl ? (
          <Image source={{ uri: imageUrl }} style={styles.avatar} />
        ) : (
          <View style={[styles.avatar, styles.initial]}>
            <RowText style={styles.initialText}>
              {(name[0] ?? "?").toUpperCase()}
            </RowText>
          </View>
        )}
        <View style={styles.text}>
          <RowText style={styles.name} numberOfLines={1}>
            {name}
          </RowText>
          <View style={styles.server}>
            <View
              style={[
                styles.dot,
                {
                  backgroundColor: connected
                    ? Colors.success
                    : Colors.foregroundMuted,
                },
              ]}
            />
            <RowText style={styles.host} numberOfLines={1}>
              {host}
            </RowText>
          </View>
        </View>
        <RowChevron />
      </LinearGradient>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    overflow: "hidden",
    // The gradient starts translucent.
    backgroundColor: Colors.surface,
  },
  pressed: { opacity: 0.8 },
  row: { flexDirection: "row", alignItems: "center", padding: 16, gap: 12 },
  avatar: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: AVATAR_SIZE / 2,
  },
  initial: {
    backgroundColor: Colors.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  initialText: { fontSize: 22, fontWeight: "bold", color: Colors.white },
  text: { flex: 1 },
  name: { fontSize: 18, fontWeight: "bold" },
  server: { flexDirection: "row", alignItems: "center", marginTop: 2 },
  dot: { width: 8, height: 8, borderRadius: 4, marginRight: 6 },
  host: { fontSize: 13, color: Colors.foregroundMuted, flexShrink: 1 },
});

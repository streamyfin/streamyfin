import { Link, Stack } from "expo-router";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, ViewStyle } from "react-native";

import { ThemedText } from "@/components/ThemedText";
import { ThemedView } from "@/components/ThemedView";
import { TVButton } from "@/components/tv/TVButton";
import { useScaledTVTypography } from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";

// In full: "/home" is the Home page of the TV settings.
const HOME = "/(auth)/(tabs)/(home)";

const GoHomeButton = () => {
  const { t } = useTranslation();
  const { callout } = useScaledTVTypography();
  const router = useRouter();

  return Platform.isTV ? (
    <TVButton
      variant='secondary'
      hasTVPreferredFocus
      onPress={() => router.replace(HOME)}
      style={styles.tvButton}
    >
      <ThemedText type='link' style={{ fontSize: callout }}>
        {t("not_found.go_home")}
      </ThemedText>
    </TVButton>
  ) : (
    <Link href={HOME} replace style={styles.link}>
      <ThemedText type='link'>{t("not_found.go_home")}</ThemedText>
    </Link>
  );
};

// Covered by components/RouteNotFound.test.tsx.
export default function NotFoundScreen() {
  const { t } = useTranslation();

  return (
    <>
      <Stack.Screen
        options={{
          title: t("home.oops"),
          ...(Platform.OS === "android" && { headerTransparent: true }),
        }}
      />
      <ThemedView style={styles.container}>
        <ThemedText type='title'>{t("not_found.title")}</ThemedText>
        <GoHomeButton />
      </ThemedView>
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  } as ViewStyle,
  link: {
    marginTop: 15,
    paddingVertical: 15,
  } as ViewStyle,
  tvButton: {
    marginTop: 15,
  } as ViewStyle,
});

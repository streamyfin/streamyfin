import { useNavigation } from "expo-router";
import { t } from "i18next";
import { useAtom } from "jotai";
import { useEffect } from "react";
import { Platform, ScrollView, View } from "react-native";
import { HeaderButton } from "@/components/common/HeaderButton";
import { Text } from "@/components/common/Text";
import { ListGroup } from "@/components/list/ListGroup";
import { ListItem } from "@/components/list/ListItem";
import { QuickConnect } from "@/components/settings/QuickConnect";
import { UserInfo } from "@/components/settings/UserInfo";
import { NOTIFICATIONS_SETTINGS_ROUTE } from "@/constants/Notifications";
import useRouter from "@/hooks/useAppRouter";
import { useMyNotifications } from "@/hooks/useMyNotifications";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useJellyfin, userAtom } from "@/providers/JellyfinProvider";
import { rowsOf } from "@/utils/settings/layout";
import { platformFamilyOf } from "@/utils/settings/rowModel";

// TV-specific settings component
const SettingsTV = Platform.isTV ? require("./settings.tv").default : null;

// Mobile settings component
function SettingsMobile() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { supported: notificationsSupported, mine: notifications } =
    useMyNotifications();
  const [_user] = useAtom(userAtom);
  const { logout } = useJellyfin();

  const navigation = useNavigation();
  useEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <HeaderButton
          variant='text'
          onPress={() => {
            logout();
          }}
        >
          <Text className='text-red-600'>
            {t("home.settings.log_out_button")}
          </Text>
        </HeaderButton>
      ),
    });
  }, []);

  return (
    <ScrollView
      contentInsetAdjustmentBehavior='automatic'
      contentContainerStyle={{
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
    >
      <View
        className='p-4 flex flex-col'
        style={{ paddingTop: Platform.OS === "android" ? 10 : 0 }}
      >
        <View className='mb-4'>
          <UserInfo />
        </View>

        <QuickConnect className='mb-4' />

        {/* On every phone: Quick Connect needs no local network access.
            Covered by components/companion/companionLoginEntry.test.tsx. */}
        <View className='mb-4'>
          <ListGroup title={t("pairing.pair_with_phone_title")}>
            <ListItem
              onPress={() =>
                router.push("/(auth)/(tabs)/(more)/companion-login")
              }
              title={t("pairing.pair_with_phone")}
              textColor='blue'
            />
          </ListGroup>
        </View>

        <View className='mb-4'>
          <ListGroup title={t("home.settings.categories.title")}>
            <ListItem
              onPress={() => router.push("/settings/playback/page")}
              showArrow
              title={t("home.settings.pages.playback")}
            />
            <ListItem
              onPress={() => router.push("/settings/gestures/page")}
              showArrow
              title={t("home.settings.pages.gestures")}
            />
            <ListItem
              onPress={() => router.push("/settings/quality/page")}
              showArrow
              title={t("home.settings.quality.title")}
            />
            <ListItem
              onPress={() => router.push("/settings/audio-subtitles/page")}
              showArrow
              title={t("home.settings.audio_subtitles.title")}
            />
            <ListItem
              onPress={() => router.push("/settings/segment-skip/page")}
              showArrow
              title={t("home.settings.pages.segment_skip")}
            />
            <ListItem
              onPress={() => router.push("/settings/music/page")}
              showArrow
              title={t("home.settings.music.title")}
            />
            {!Platform.isTV && (
              <ListItem
                onPress={() => router.push("/settings/audiobooks/page")}
                showArrow
                title={t("audiobooks.title")}
              />
            )}
            <ListItem
              onPress={() => router.push("/settings/home/page")}
              showArrow
              title={t("home.settings.pages.home")}
            />
            <ListItem
              onPress={() => router.push("/settings/interface/page")}
              showArrow
              title={t("home.settings.pages.interface")}
            />
            {/* Only once the server's plugin answered: an older one has no such screen. */}
            {notificationsSupported && notifications !== undefined && (
              <ListItem
                onPress={() => router.push(NOTIFICATIONS_SETTINGS_ROUTE)}
                showArrow
                title={t("home.settings.notifications.title")}
              />
            )}
            {/* The Live Activity is all it holds, and only an iPhone has one. */}
            {rowsOf("downloads", platformFamilyOf(Platform)).length > 0 && (
              <ListItem
                onPress={() => router.push("/settings/downloads/page")}
                showArrow
                title={t("home.settings.pages.downloads")}
              />
            )}
            <ListItem
              onPress={() => router.push("/settings/network/page")}
              showArrow
              title={t("home.settings.network.title")}
            />
            <ListItem
              onPress={() => router.push("/settings/integrations/page")}
              showArrow
              title={t("home.settings.pages.integrations")}
            />
            <ListItem
              onPress={() => router.push("/settings/video-player/page")}
              showArrow
              title={t("home.settings.video_player.title")}
            />
            <ListItem
              onPress={() => router.push("/settings/storage/page")}
              showArrow
              title={t("home.settings.pages.storage")}
            />
            <ListItem
              onPress={() => router.push("/settings/logs/page")}
              showArrow
              title={t("home.settings.pages.logs")}
            />
            <ListItem
              onPress={() => router.push("/settings/about/page")}
              showArrow
              title={t("home.settings.pages.about")}
            />
          </ListGroup>
        </View>
      </View>
    </ScrollView>
  );
}

export default function settings() {
  // Use TV settings component on TV platforms
  if (Platform.isTV && SettingsTV) {
    return <SettingsTV />;
  }

  return <SettingsMobile />;
}

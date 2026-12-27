import { Ionicons } from "@expo/vector-icons";
import {
  type BaseItemDto,
  PlayCommand,
  type SessionInfoDto,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getSessionApi } from "@jellyfin/sdk/lib/utils/api/session-api";
import { useAtomValue } from "jotai";
import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  FlatList,
  Modal,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import { useControllableSessions } from "@/hooks/useSessions";
import { useStartPosition } from "@/hooks/useStartPosition";
import { apiAtom } from "@/providers/JellyfinProvider";
import { HeaderIcon } from "./common/HeaderIcon";
import { Text } from "./common/Text";
import { Loader } from "./Loader";
import { RoundButton } from "./RoundButton";

interface Props extends React.ComponentProps<typeof View> {
  item: BaseItemDto;
  /** The version selected on the page: its resume point is the item's `UserData`. */
  mediaSourceId?: string;
  size?: "default" | "large";
}

/**
 * A component of its own inside the modal, mounted with each opening: the server is asked for sessions only while the
 * list is open, and a press belongs to the list it was made in.
 */
const SessionList: React.FC<{
  item: BaseItemDto;
  mediaSourceId?: string;
  onPlayed: () => void;
}> = ({ item, mediaSourceId, onPlayed }) => {
  const { sessions, isLoading } = useControllableSessions();
  const api = useAtomValue(apiAtom);
  const { t } = useTranslation();
  const resolveStartPosition = useStartPosition();
  const sending = useRef(false);
  // An answer that comes back after the list was closed has nothing to do.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const playInSession = async (
    session: SessionInfoDto,
    startPositionTicks: number,
  ) => {
    if (!api || !item.Id || !session.Id || sending.current) return;
    sending.current = true;

    try {
      await getSessionApi(api).play({
        sessionId: session.Id,
        itemIds: [item.Id],
        playCommand: PlayCommand.PlayNow,
        startPositionTicks,
        mediaSourceId,
      });
      if (mounted.current) onPlayed();
    } catch (error) {
      console.error("Error playing in remote session:", error);
      if (!mounted.current) return;
      // A toast would be drawn under the native modal.
      Alert.alert(t("home.sessions.play_failed", { name: session.DeviceName }));
    } finally {
      sending.current = false;
    }
  };

  if (isLoading) {
    return (
      <View style={styles.loadingContainer}>
        <Loader />
      </View>
    );
  }

  if (!sessions || sessions.length === 0) {
    return (
      <Text style={styles.noSessionsText}>{t("cast.output.no_devices")}</Text>
    );
  }

  return (
    <FlatList
      data={sessions}
      keyExtractor={(session) => session.Id || "unknown"}
      renderItem={({ item: session }) => (
        <TouchableOpacity
          style={styles.sessionItem}
          onPress={() =>
            resolveStartPosition(
              item.UserData?.PlaybackPositionTicks,
              (positionTicks) => void playInSession(session, positionTicks),
            )
          }
        >
          <View style={styles.sessionInfo}>
            <Text style={styles.sessionName}>{session.DeviceName}</Text>
            <Text style={styles.sessionDetails}>
              {session.UserName} • {session.Client}
            </Text>
            {session.NowPlayingItem && (
              <Text style={styles.nowPlaying} numberOfLines={1}>
                {t("home.sessions.now_playing")}{" "}
                {session.NowPlayingItem.SeriesName
                  ? `${session.NowPlayingItem.SeriesName} :`
                  : ""}
                {session.NowPlayingItem.Name}
              </Text>
            )}
          </View>
          <Ionicons name='play-sharp' size={20} color='#888' />
        </TouchableOpacity>
      )}
      contentContainerStyle={styles.listContent}
    />
  );
};

export const PlayInRemoteSessionButton: React.FC<Props> = ({
  item,
  mediaSourceId,
  ...props
}) => {
  const [modalVisible, setModalVisible] = useState(false);
  const { t } = useTranslation();

  return (
    <View {...props}>
      <RoundButton
        testID='play-in-remote-session'
        onPress={() => setModalVisible(true)}
        size={props.size}
      >
        <HeaderIcon
          name='remoteSession'
          size={props.size === "large" ? undefined : 18}
        />
      </RoundButton>

      <Modal
        animationType='slide'
        transparent={true}
        visible={modalVisible}
        onRequestClose={() => setModalVisible(false)}
      >
        <View style={styles.centeredView}>
          <View style={styles.modalView}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {t("home.sessions.select_session")}
              </Text>
              <TouchableOpacity
                testID='close-remote-sessions'
                onPress={() => setModalVisible(false)}
              >
                <Ionicons name='close' size={24} color='white' />
              </TouchableOpacity>
            </View>

            <View style={styles.modalContent}>
              <SessionList
                item={item}
                mediaSourceId={mediaSourceId}
                onPlayed={() => setModalVisible(false)}
              />
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  centeredView: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "rgba(0, 0, 0, 0.7)",
  },
  modalView: {
    width: "90%",
    maxHeight: "80%",
    backgroundColor: "#1c1c1c",
    borderRadius: 20,
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#333",
  },
  modalContent: {
    // Not `flex: 1`: the modal has a maximum height but none of its own, and
    // a zero basis then leaves the list no height at all.
    flexShrink: 1,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "600",
  },
  loadingContainer: {
    padding: 40,
    alignItems: "center",
  },
  noSessionsText: {
    padding: 40,
    textAlign: "center",
    color: "#888",
  },
  listContent: {
    paddingVertical: 8,
  },
  sessionItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: "#333",
  },
  sessionInfo: {
    flex: 1,
  },
  sessionName: {
    fontSize: 16,
    fontWeight: "500",
    marginBottom: 4,
  },
  sessionDetails: {
    fontSize: 13,
    opacity: 0.7,
    marginBottom: 2,
  },
  nowPlaying: {
    fontSize: 12,
    opacity: 0.5,
    fontStyle: "italic",
  },
});

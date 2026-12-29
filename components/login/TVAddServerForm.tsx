import { t } from "i18next";
import React, { useCallback, useState } from "react";
import { ScrollView, View } from "react-native";
import { Button } from "@/components/Button";
import { Text } from "@/components/common/Text";
import { TVCustomHeaderEditor } from "@/components/tv/settings";
import { Colors } from "@/constants/Colors";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { useTVBackPress } from "@/hooks/useTVBackPress";
import { type CustomHeader, usableCustomHeaders } from "@/utils/customHeaders";
import { scaleSize } from "@/utils/scaleSize";
import { TVInput } from "./TVInput";

interface TVAddServerFormProps {
  /** What the field starts with. */
  initialServerURL?: string;
  onConnect: (url: string, headers?: CustomHeader[]) => Promise<unknown>;
  onBack: () => void;
  loading?: boolean;
  disabled?: boolean;
}

export const TVAddServerForm: React.FC<TVAddServerFormProps> = ({
  initialServerURL = "",
  onConnect,
  onBack,
  loading = false,
  disabled = false,
}) => {
  const typography = useScaledTVTypography();
  const [serverURL, setServerURL] = useState(initialServerURL);
  // An editor with nothing usable in it passes `undefined` so it keeps whatever
  // is already saved for the server instead of clearing it (see
  // checkJellyfinServer).
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [pendingHeaders, setPendingHeaders] = useState<CustomHeader[]>([]);

  const handleConnect = async () => {
    if (serverURL.trim()) {
      const usableHeaders = usableCustomHeaders(pendingHeaders);
      await onConnect(
        serverURL.trim(),
        usableHeaders.length > 0 ? usableHeaders : undefined,
      );
    }
  };

  const isDisabled = disabled || loading;

  // Taken during a check too: a back press left unhandled closes the app on
  // Android TV.
  const handleBack = useCallback(() => {
    if (disabled) return false;
    onBack();
    return true;
  }, [disabled, onBack]);

  useTVBackPress(() => handleBack(), [handleBack]);

  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{
        flexGrow: 1,
        justifyContent: "center",
        alignItems: "center",
        paddingVertical: scaleSize(60),
      }}
      showsVerticalScrollIndicator={false}
    >
      <View
        style={{
          width: "100%",
          maxWidth: 800,
          paddingHorizontal: scaleSize(60),
        }}
      >
        {/* Title */}
        <Text
          style={{
            fontSize: typography.heading,
            fontWeight: "bold",
            color: Colors.foreground,
            textAlign: "left",
            marginBottom: scaleSize(24),
            paddingHorizontal: scaleSize(8),
          }}
        >
          {t("server.enter_url_to_jellyfin_server")}
        </Text>

        {/* Server URL Input */}
        <View
          style={{
            marginBottom: scaleSize(24),
            paddingHorizontal: scaleSize(8),
          }}
        >
          <TVInput
            testID='tv-login-server-url'
            placeholder={t("server.server_url_placeholder")}
            value={serverURL}
            onChangeText={setServerURL}
            keyboardType='url'
            autoCapitalize='none'
            textContentType='URL'
            returnKeyType='done'
            hasTVPreferredFocus
            // Not while loading: a link opens the form with its check already
            // running, and a field enabled only as the check fails never gets
            // the focus it asks for.
            disabled={disabled}
          />
        </View>

        {/* Connect Button */}
        <View style={{ marginBottom: scaleSize(24) }}>
          <Button
            testID='tv-login-connect'
            onPress={handleConnect}
            loading={loading}
            disabled={loading || !serverURL.trim()}
            color='white'
          >
            {t("server.connect_button")}
          </Button>
        </View>

        {/* Custom proxy auth headers, needed before the first request when the
            server sits behind an access gateway. */}
        <View style={{ marginBottom: scaleSize(24) }}>
          <Button
            onPress={() => setShowAdvanced(!showAdvanced)}
            disabled={isDisabled}
            className='bg-surface-raised border border-outline'
          >
            {`${showAdvanced ? "▼" : "▶"} ${t("custom_headers.advanced_title")}`}
          </Button>
        </View>

        {showAdvanced && (
          <TVCustomHeaderEditor
            serviceLabel={t("custom_headers.title")}
            headers={pendingHeaders}
            onHeadersChange={setPendingHeaders}
            disabled={isDisabled}
          />
        )}
      </View>
    </ScrollView>
  );
};

import { t } from "i18next";
import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  type StyleProp,
  type TextStyle,
  View,
} from "react-native";
import QRCode from "react-native-qrcode-svg";
import { Text } from "@/components/common/Text";
import { TVButton } from "@/components/tv/TVButton";
import { Colors } from "@/constants/Colors";
import { QUICK_CONNECT_CODE_LIFETIME_MS } from "@/constants/QuickConnect";
import { useScaledTVTypography } from "@/constants/TVTypography";
import type { QuickConnectStatus } from "@/hooks/useQuickConnect";
import { useTVBackPress } from "@/hooks/useTVBackPress";
import { quickConnectPairingUrl } from "@/utils/quickConnectPairing";
import { scaleSize } from "@/utils/scaleSize";

const CardMessage: React.FC<{
  children: React.ReactNode;
  style?: StyleProp<TextStyle>;
}> = ({ children, style }) => {
  const typography = useScaledTVTypography();
  return (
    <Text
      style={[
        {
          fontSize: typography.callout,
          color: Colors.foregroundMuted,
          textAlign: "center",
        },
        style,
      ]}
    >
      {children}
    </Text>
  );
};

const CardButton: React.FC<{ onPress: () => void; label: string }> = ({
  onPress,
  label,
}) => {
  const typography = useScaledTVTypography();
  return (
    <TVButton onPress={onPress} hasTVPreferredFocus>
      <Text
        style={{
          fontSize: typography.callout,
          fontWeight: "600",
          // The default TV button turns white when focused, and this
          // one is focused from the start.
          color: Colors.black,
        }}
      >
        {label}
      </Text>
    </TVButton>
  );
};

const QRPanel: React.FC<{
  serverUrl: string;
  code: string;
  serverId?: string;
  qrPending?: boolean;
}> = ({ serverUrl, code, serverId, qrPending }) => {
  const typography = useScaledTVTypography();
  const cardPadding = scaleSize(16);
  const qrSize = scaleSize(280);
  const qrData = quickConnectPairingUrl(serverUrl, code, serverId);

  return (
    <>
      <View
        style={{
          padding: cardPadding,
          borderRadius: scaleSize(12),
          backgroundColor: Colors.white,
        }}
      >
        {qrPending ? (
          <View
            style={{
              width: qrSize,
              height: qrSize,
              justifyContent: "center",
              alignItems: "center",
            }}
          >
            <ActivityIndicator
              testID='quick-connect-qr-loading'
              color={Colors.black}
              size='large'
            />
          </View>
        ) : (
          <QRCode
            value={qrData}
            size={qrSize}
            color={Colors.black}
            backgroundColor={Colors.white}
          />
        )}
      </View>

      <Text
        style={{
          fontSize: typography.heading,
          fontWeight: "bold",
          color: Colors.foreground,
          letterSpacing: scaleSize(8),
          marginTop: scaleSize(16),
        }}
      >
        {code}
      </Text>

      <CardMessage style={{ marginTop: scaleSize(8) }}>
        {/* Over http the camera would open the web client and have the
        password typed in clear on the local network. */}
        {/^https:\/\//i.test(serverUrl)
          ? t("pairing.scan_quick_connect")
          : t("pairing.scan_with_app")}
      </CardMessage>

      <CardMessage style={{ marginTop: scaleSize(4) }}>
        {t("login.quick_connect_instructions")}
      </CardMessage>
    </>
  );
};

interface TVQRCodeDisplayProps {
  /** The server the TV started Quick Connect on. */
  serverUrl: string;
  /** The Quick Connect code the server handed out. */
  code: string;
  /** The server's id, for the phone to tell a TV on another server apart. */
  serverId?: string;
  /** The server's id is still being read; the QR code would change under it. */
  qrPending?: boolean;
  /** The server's name, for the turned-off message; its address without one. */
  serverName?: string;
  status: QuickConnectStatus;
  /** Asks the server for a new code once this one has expired. */
  onNewCode: () => void;
  onBack?: () => void;
}

/**
 * The TV side of Quick Connect: the code, and a QR code a phone scans to
 * approve it, with the Streamyfin app or with the camera and the server's web
 * client. The TV then signs in by itself; no password crosses the network.
 */
export const TVQRCodeDisplay: React.FC<TVQRCodeDisplayProps> = ({
  serverUrl,
  code,
  serverId,
  qrPending,
  serverName,
  status,
  onNewCode,
  onBack,
}) => {
  const typography = useScaledTVTypography();

  // The server drops the request after its lifetime; a new code restarts it.
  // Counted from when the code is shown, whatever the polling is doing: a
  // stopped attempt must not leave a dead code up for good.
  const [expired, setExpired] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies(code): a new code restarts the timer
  useEffect(() => {
    setExpired(false);
    const timer = setTimeout(
      () => setExpired(true),
      QUICK_CONNECT_CODE_LIFETIME_MS,
    );
    return () => clearTimeout(timer);
  }, [code]);
  useEffect(() => {
    if (status === "expired") setExpired(true);
  }, [status]);

  const signingIn = status === "authenticating" || status === "signed-in";
  const disabled = status === "disabled";

  const cardPadding = scaleSize(16);
  const sectionPadding = scaleSize(32);
  const outerPadding = scaleSize(60);

  const handleBack = useCallback(() => {
    if (!onBack) return false;
    onBack();
    return true;
  }, [onBack]);

  useTVBackPress(() => handleBack(), [handleBack]);

  return (
    <View
      style={{
        flex: 1,
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      <View
        style={{
          width: "100%",
          maxWidth: 800,
          paddingHorizontal: outerPadding,
        }}
      >
        {/* QR Code */}
        <View
          style={{
            alignItems: "center",
            paddingVertical: sectionPadding,
            paddingHorizontal: cardPadding,
            borderRadius: scaleSize(16),
            backgroundColor: Colors.white05,
          }}
        >
          <Text
            style={{
              fontSize: typography.heading,
              fontWeight: "bold",
              color: Colors.foreground,
              marginBottom: scaleSize(8),
            }}
          >
            {t("login.quick_connect")}
          </Text>

          {disabled || signingIn ? (
            <>
              <CardMessage style={{ marginVertical: scaleSize(16) }}>
                {disabled
                  ? t("companion_login.error_quick_connect_disabled", {
                      server: serverName || serverUrl,
                    })
                  : t("common.loading")}
              </CardMessage>
              {disabled && onBack && (
                <CardButton onPress={onBack} label={t("common.back")} />
              )}
            </>
          ) : expired || status === "expired" ? (
            <>
              <CardMessage style={{ marginVertical: scaleSize(16) }}>
                {t("pairing.code_expired")}
              </CardMessage>
              <CardButton
                onPress={onNewCode}
                label={t("pairing.get_new_code")}
              />
            </>
          ) : (
            <QRPanel
              serverUrl={serverUrl}
              code={code}
              serverId={serverId}
              qrPending={qrPending}
            />
          )}
        </View>
      </View>
    </View>
  );
};

import { Ionicons } from "@expo/vector-icons";
import {
  BottomSheetBackdrop,
  type BottomSheetBackdropProps,
  BottomSheetScrollView,
} from "@gorhom/bottom-sheet";
import { requireOptionalNativeModule } from "expo-modules-core";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { TouchableOpacity, useWindowDimensions, View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import { toast } from "sonner-native";
import { BottomSheetModal } from "@/components/common/BottomSheetModal";
import { Colors } from "@/constants/Colors";
import { SHEET_MAX_HEIGHT_RATIO } from "@/constants/Values";
import type { QuickConnectStatus } from "@/hooks/useQuickConnect";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { quickConnectPairingUrl } from "@/utils/quickConnectPairing";
import { Button } from "../Button";
import { Text } from "../common/Text";

const QR_CODE_SIZE = 200;

interface Props {
  /** The Quick Connect code to display, or null when hidden. */
  code: string | null;
  status: QuickConnectStatus;
  serverName: string;
  serverUrl: string;
  onNewCode: () => void;
  onClose: () => void;
}

/**
 * Shows the Quick Connect code while the app polls for authorization.
 * In-app sheet instead of a native Alert so it can dismiss itself once the
 * session is authorized — a native alert has no programmatic dismiss and
 * lingers over the app after login completes.
 */
export const QuickConnectCodeModal: React.FC<Props> = ({
  code,
  status,
  serverName,
  serverUrl,
  onNewCode,
  onClose,
}) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const bottomSheetModalRef = useRef<BottomSheetModal>(null);
  const [qrExpanded, setQrExpanded] = useState(false);
  const { height: windowHeight } = useWindowDimensions();
  const isPresentedRef = useRef(false);
  // Stop resets the provider to idle. Preserve the message while dismissing,
  // or while a replacement code is on its way, rather than flashing a dead code.
  const lastStatusRef = useRef(status);
  if (status !== "idle") lastStatusRef.current = status;
  const displayStatus = status === "idle" ? lastStatusRef.current : status;
  const expired = displayStatus === "expired";
  const disabled = displayStatus === "disabled";
  const signingIn =
    displayStatus === "authenticating" || displayStatus === "signed-in";
  const showCode = !expired && !disabled && !signingIn;

  // Keep the last code around so the dismiss animation doesn't flash empty
  // when the parent clears the code to close the sheet.
  const lastCodeRef = useRef<string | null>(null);
  if (code) lastCodeRef.current = code;
  const shownCode = code ?? lastCodeRef.current;

  useEffect(() => {
    if (code) {
      setQrExpanded(false);
      bottomSheetModalRef.current?.present();
    } else if (isPresentedRef.current) {
      bottomSheetModalRef.current?.dismiss();
      isPresentedRef.current = false;
    }
  }, [code]);

  const handleSheetChanges = useCallback(
    (index: number) => {
      if (index >= 0) {
        isPresentedRef.current = true;
      } else if (index === -1 && isPresentedRef.current) {
        isPresentedRef.current = false;
        onClose();
      }
    },
    [onClose],
  );

  const renderBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => (
      <BottomSheetBackdrop
        {...props}
        disappearsOnIndex={-1}
        appearsOnIndex={0}
      />
    ),
    [],
  );

  const copyCode = useCallback(async () => {
    if (!shownCode) return;
    // Builds that don't ship the expo-clipboard native module yet: probe with
    // requireOptionalNativeModule (returns null instead of throwing/logging)
    // and skip — importing the JS wrapper there would error out.
    if (!requireOptionalNativeModule("ExpoClipboard")) return;
    const Clipboard = await import("expo-clipboard");
    await Clipboard.setStringAsync(shownCode);
    toast.success(t("login.code_copied"));
  }, [shownCode, t]);

  return (
    <BottomSheetModal
      ref={bottomSheetModalRef}
      maxDynamicContentSize={windowHeight * SHEET_MAX_HEIGHT_RATIO}
      onChange={handleSheetChanges}
      handleIndicatorStyle={{ backgroundColor: Colors.white }}
      backgroundStyle={{ backgroundColor: Colors.surface }}
      backdropComponent={renderBackdrop}
    >
      <BottomSheetScrollView
        contentContainerStyle={{
          paddingLeft: Math.max(16, insets.left),
          paddingRight: Math.max(16, insets.right),
          paddingBottom: Math.max(16, insets.bottom),
        }}
      >
        <View>
          <Text className='font-bold text-2xl text-foreground'>
            {t("login.quick_connect")}
          </Text>
          {showCode ? (
            <>
              <TouchableOpacity
                className='mt-6 p-6 border border-surface-raised rounded-xl bg-surface flex flex-row items-center justify-center'
                onPress={copyCode}
              >
                <Text
                  className='text-center font-bold text-5xl text-foreground'
                  style={{ letterSpacing: 10 }}
                >
                  {shownCode}
                </Text>
                <Ionicons
                  name='copy-outline'
                  size={22}
                  color={Colors.foreground}
                  style={{ opacity: 0.4, marginLeft: 16 }}
                />
              </TouchableOpacity>
              <Text className='mt-2 text-foreground-muted text-center text-xs'>
                {t("login.tap_code_to_copy")}
              </Text>
              <Text className='mt-3 mb-5 text-foreground-muted text-center px-4'>
                {t("login.quick_connect_instructions")}
              </Text>
              {shownCode && serverUrl && (
                <View className='mb-5 border border-surface-raised rounded-xl overflow-hidden'>
                  <TouchableOpacity
                    accessibilityRole='button'
                    accessibilityState={{ expanded: qrExpanded }}
                    onPress={() => setQrExpanded((expanded) => !expanded)}
                    className='p-4 flex-row items-center justify-between'
                  >
                    <Text className='text-foreground'>
                      {t("login.qr_code")}
                    </Text>
                    <Ionicons
                      name={qrExpanded ? "chevron-up" : "chevron-down"}
                      size={20}
                      color={Colors.foreground}
                    />
                  </TouchableOpacity>
                  {qrExpanded && (
                    <View className='items-center px-4 pb-4'>
                      <View className='p-4 bg-white rounded-xl'>
                        <QRCode
                          value={quickConnectPairingUrl(serverUrl, shownCode)}
                          size={QR_CODE_SIZE}
                          color={Colors.black}
                          backgroundColor={Colors.white}
                        />
                      </View>
                      {/* Over http the camera would open the web client and
                      have the password typed in clear, as on TV. */}
                      <Text className='mt-3 text-foreground-muted text-center'>
                        {/^https:\/\//i.test(serverUrl)
                          ? t("pairing.scan_quick_connect")
                          : t("pairing.scan_with_app")}
                      </Text>
                    </View>
                  )}
                </View>
              )}
            </>
          ) : (
            <Text className='mt-6 mb-5 text-foreground-muted text-center px-4'>
              {disabled
                ? t("companion_login.error_quick_connect_disabled", {
                    server: serverName,
                  })
                : signingIn
                  ? t("common.loading")
                  : t("pairing.code_expired")}
            </Text>
          )}
          {expired && (
            <Button className='mb-3' color='purple' onPress={onNewCode}>
              {t("pairing.get_new_code")}
            </Button>
          )}
          <Button color='purple' onPress={onClose}>
            {showCode ? t("login.got_it") : t("common.close")}
          </Button>
        </View>
      </BottomSheetScrollView>
    </BottomSheetModal>
  );
};

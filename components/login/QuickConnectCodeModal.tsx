import { Ionicons } from "@expo/vector-icons";
import {
  BottomSheetBackdrop,
  type BottomSheetBackdropProps,
  BottomSheetScrollView,
} from "@gorhom/bottom-sheet";
import { requireOptionalNativeModule } from "expo-modules-core";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { TouchableOpacity, View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import { toast } from "sonner-native";
import { BottomSheetModal } from "@/components/common/BottomSheetModal";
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
  const snapPoints = useMemo(() => [qrExpanded ? "90%" : "50%"], [qrExpanded]);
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

  useEffect(() => {
    setQrExpanded(false);
  }, [code]);

  useEffect(() => {
    if (code) {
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
    const value = code ?? lastCodeRef.current;
    if (!value) return;
    // Builds that don't ship the expo-clipboard native module yet: probe with
    // requireOptionalNativeModule (returns null instead of throwing/logging)
    // and skip — importing the JS wrapper there would error out.
    if (!requireOptionalNativeModule("ExpoClipboard")) return;
    const Clipboard = await import("expo-clipboard");
    await Clipboard.setStringAsync(value);
    toast.success(t("login.code_copied"));
  }, [code, t]);

  return (
    <BottomSheetModal
      ref={bottomSheetModalRef}
      snapPoints={snapPoints}
      enableDynamicSizing={false}
      onChange={handleSheetChanges}
      handleIndicatorStyle={{ backgroundColor: "white" }}
      backgroundStyle={{ backgroundColor: "#171717" }}
      backdropComponent={renderBackdrop}
    >
      <BottomSheetScrollView
        contentContainerStyle={{
          flexGrow: 1,
          paddingLeft: Math.max(16, insets.left),
          paddingRight: Math.max(16, insets.right),
          paddingBottom: Math.max(16, insets.bottom),
        }}
      >
        <View style={{ flexGrow: 1 }}>
          <Text className='font-bold text-2xl text-neutral-100'>
            {t("login.quick_connect")}
          </Text>
          {showCode ? (
            <>
              <TouchableOpacity
                className='mt-6 p-6 border border-neutral-800 rounded-xl bg-neutral-900 flex flex-row items-center justify-center'
                onPress={copyCode}
              >
                <Text
                  className='text-center font-bold text-5xl text-neutral-100'
                  style={{ letterSpacing: 10 }}
                >
                  {code ?? lastCodeRef.current}
                </Text>
                <Ionicons
                  name='copy-outline'
                  size={22}
                  color='white'
                  style={{ opacity: 0.4, marginLeft: 16 }}
                />
              </TouchableOpacity>
              <Text className='mt-2 text-neutral-500 text-center text-xs'>
                {t("login.tap_code_to_copy")}
              </Text>
              <Text className='mt-3 mb-5 text-neutral-400 text-center px-4'>
                {t("login.quick_connect_instructions")}
              </Text>
              {code && serverUrl && (
                <View className='mb-5 border border-neutral-800 rounded-xl overflow-hidden'>
                  <TouchableOpacity
                    accessibilityRole='button'
                    accessibilityState={{ expanded: qrExpanded }}
                    onPress={() => setQrExpanded((expanded) => !expanded)}
                    className='p-4 flex-row items-center justify-between'
                  >
                    <Text className='text-neutral-100'>
                      {t("login.show_qr_code")}
                    </Text>
                    <Ionicons
                      name={qrExpanded ? "chevron-up" : "chevron-down"}
                      size={20}
                      color='white'
                    />
                  </TouchableOpacity>
                  {qrExpanded && (
                    <View className='items-center px-4 pb-4'>
                      <View className='p-4 bg-white rounded-xl'>
                        <QRCode
                          value={quickConnectPairingUrl(serverUrl, code)}
                          size={QR_CODE_SIZE}
                          color='#000000'
                          backgroundColor='#FFFFFF'
                        />
                      </View>
                      <Text className='mt-3 text-neutral-400 text-center'>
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
            <Text className='mt-6 mb-5 text-neutral-400 text-center px-4'>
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
          <Button className='mt-auto' color='purple' onPress={onClose}>
            {showCode ? t("login.got_it") : t("common.close")}
          </Button>
        </View>
      </BottomSheetScrollView>
    </BottomSheetModal>
  );
};

import { t } from "i18next";
import { useAtom } from "jotai";
import { useCallback, useEffect, useRef } from "react";
import { TVFocusGuideView, View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import { Text } from "@/components/common/Text";
import { TVButton } from "@/components/tv/TVButton";
import { useScaledTVTypography } from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import { useTVBackPress } from "@/hooks/useTVBackPress";
import { tvPasswordResetUrlAtom } from "@/utils/atoms/tvPasswordReset";
import { scaleSize } from "@/utils/scaleSize";
import { createSubmission } from "@/utils/submission";

// Spec: components/login/TVPasswordReset.test.tsx
export default function TVPasswordReset() {
  const [resetUrl, setResetUrl] = useAtom(tvPasswordResetUrlAtom);
  const { back, canGoBack, replace } = useRouter();
  const typography = useScaledTVTypography();
  const submission = useRef(createSubmission()).current;

  const close = useCallback(() => {
    if (!submission.dismiss()) return true;
    if (canGoBack()) back();
    else replace("/login");
    return true;
  }, [back, canGoBack, replace, submission]);

  useEffect(() => {
    submission.show();
    return () => {
      submission.dismiss();
      setResetUrl(null);
    };
  }, [setResetUrl, submission]);

  useTVBackPress(close, [close]);

  return (
    <TVFocusGuideView
      trapFocusUp
      trapFocusDown
      trapFocusLeft
      trapFocusRight
      accessibilityViewIsModal
      style={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: "rgba(0, 0, 0, 0.75)",
      }}
    >
      <View
        style={{
          width: scaleSize(720),
          maxWidth: "90%",
          alignItems: "center",
          padding: scaleSize(40),
          gap: scaleSize(24),
          borderRadius: scaleSize(24),
          backgroundColor: "#171717",
        }}
      >
        <Text
          accessibilityRole='header'
          style={{ fontSize: typography.heading, textAlign: "center" }}
        >
          {t("login.forgot_password")}
        </Text>
        {resetUrl && (
          <>
            <Text style={{ fontSize: typography.callout, textAlign: "center" }}>
              {t("login.forgot_password_scan")}
            </Text>
            <View style={{ backgroundColor: "white", padding: scaleSize(16) }}>
              <QRCode value={resetUrl} size={scaleSize(280)} />
            </View>
          </>
        )}
        <TVButton hasTVPreferredFocus variant='secondary' onPress={close}>
          <Text style={{ fontSize: typography.callout }}>
            {t("common.close")}
          </Text>
        </TVButton>
      </View>
    </TVFocusGuideView>
  );
}

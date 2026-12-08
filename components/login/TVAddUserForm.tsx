import { useFocusEffect, useNavigation } from "expo-router";
import { t } from "i18next";
import { useSetAtom } from "jotai";
import React, { useCallback, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import { toast } from "sonner-native";
import { Button } from "@/components/Button";
import { Text } from "@/components/common/Text";
import { useScaledTVTypography } from "@/constants/TVTypography";
import useRouter from "@/hooks/useAppRouter";
import { useTVBackPress } from "@/hooks/useTVBackPress";
import { tvPasswordResetUrlAtom } from "@/utils/atoms/tvPasswordReset";
import { scaleSize } from "@/utils/scaleSize";
import { createSubmission } from "@/utils/submission";
import { TVInput } from "./TVInput";
import { TVSaveAccountToggle } from "./TVSaveAccountToggle";

interface TVAddUserFormProps {
  serverName: string;
  serverAddress: string;
  onLogin: (
    username: string,
    password: string,
    saveAccount: boolean,
  ) => Promise<void>;
  /** Gets the "save account" switch, so the account can be saved once signed in. */
  onQuickConnect: (saveAccount: boolean) => Promise<void>;
  onForgotPassword?: () => Promise<string>;
  onBack: () => void;
  loading?: boolean;
  disabled?: boolean;
}

export const TVAddUserForm: React.FC<TVAddUserFormProps> = ({
  serverName,
  serverAddress,
  onLogin,
  onQuickConnect,
  onForgotPassword,
  onBack,
  loading = false,
  disabled = false,
}) => {
  const typography = useScaledTVTypography();
  const [credentials, setCredentials] = useState({
    username: "",
    password: "",
  });
  const [saveAccount, setSaveAccount] = useState(false);
  const router = useRouter();
  const navigation = useNavigation();
  const setResetUrl = useSetAtom(tvPasswordResetUrlAtom);
  const [loadingResetUrl, setLoadingResetUrl] = useState(false);
  const submission = useRef(createSubmission()).current;
  const restoreResetFocus = useRef(false);
  const [resetFocusKey, setResetFocusKey] = useState(0);

  useFocusEffect(
    useCallback(() => {
      submission.show();
      if (restoreResetFocus.current) {
        restoreResetFocus.current = false;
        // Android TV may come back from a transparent modal with no focus.
        setResetFocusKey((key) => key + 1);
      }
      return () => {
        submission.dismiss();
      };
    }, [submission]),
  );

  const openPasswordReset = async () => {
    if (!onForgotPassword || !submission.start()) return;
    setLoadingResetUrl(true);
    let url: string | undefined;
    try {
      url = await onForgotPassword();
    } catch {
      // An unsuccessful lookup leaves the form open.
    } finally {
      setLoadingResetUrl(false);
    }
    if (!submission.finish() || navigation.isFocused?.() === false) return;
    if (!url) {
      toast.error(t("custom_links.could_not_open_link"));
      return;
    }
    restoreResetFocus.current = true;
    setResetUrl(url);
    router.push("/tv-password-reset");
  };

  const handleLogin = async () => {
    if (credentials.username.trim()) {
      await onLogin(credentials.username, credentials.password, saveAccount);
    }
  };

  const isDisabled = disabled || loading;

  const handleBack = useCallback(() => {
    if (isDisabled || navigation.isFocused?.() === false) return false;
    onBack();
    return true;
  }, [isDisabled, navigation, onBack]);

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
            fontSize: typography.title,
            fontWeight: "bold",
            color: "#FFFFFF",
            marginBottom: scaleSize(8),
          }}
        >
          {serverName ? (
            <>
              {`${t("login.login_to_title")} `}
              <Text style={{ color: "#fff" }}>{serverName}</Text>
            </>
          ) : (
            t("login.login_title")
          )}
        </Text>
        <Text
          style={{
            fontSize: typography.callout,
            color: "#9CA3AF",
            marginBottom: scaleSize(40),
          }}
        >
          {serverAddress}
        </Text>

        {/* Username Input */}
        <View
          style={{
            marginBottom: scaleSize(24),
            paddingHorizontal: scaleSize(8),
          }}
        >
          <TVInput
            placeholder={t("login.username_placeholder")}
            value={credentials.username}
            onChangeText={(text) =>
              setCredentials((prev) => ({ ...prev, username: text }))
            }
            autoCapitalize='none'
            autoCorrect={false}
            textContentType='username'
            returnKeyType='next'
            disabled={isDisabled}
          />
        </View>

        {/* Password Input */}
        <View
          style={{
            marginBottom: scaleSize(32),
            paddingHorizontal: scaleSize(8),
          }}
        >
          <TVInput
            placeholder={t("login.password_placeholder")}
            value={credentials.password}
            onChangeText={(text) =>
              setCredentials((prev) => ({ ...prev, password: text }))
            }
            secureTextEntry
            autoCapitalize='none'
            textContentType='password'
            returnKeyType='done'
            disabled={isDisabled}
          />
        </View>

        {/* Save Account Toggle */}
        <View
          style={{
            marginBottom: scaleSize(40),
            paddingHorizontal: scaleSize(8),
          }}
        >
          <TVSaveAccountToggle
            value={saveAccount}
            onValueChange={setSaveAccount}
            label={t("save_account.save_for_later")}
            disabled={isDisabled}
          />
        </View>

        {/* Login Button */}
        <View style={{ marginBottom: scaleSize(16) }}>
          <Button
            onPress={handleLogin}
            loading={loading}
            disabled={!credentials.username.trim() || loading}
            color='white'
          >
            {t("login.login_button")}
          </Button>
        </View>

        {/* Quick Connect Button */}
        <Button
          onPress={() => onQuickConnect(saveAccount)}
          color='black'
          className='bg-neutral-800 border border-neutral-700'
        >
          {t("login.quick_connect")}
        </Button>
        {onForgotPassword && (
          <View style={{ marginTop: scaleSize(16) }}>
            <Button
              key={resetFocusKey}
              hasTVPreferredFocus={resetFocusKey > 0}
              accessibilityRole='button'
              onPress={openPasswordReset}
              disabled={isDisabled}
              loading={loadingResetUrl}
              color='black'
              className='bg-neutral-800 border border-neutral-700'
            >
              {t("login.forgot_password")}
            </Button>
          </View>
        )}
      </View>
    </ScrollView>
  );
};

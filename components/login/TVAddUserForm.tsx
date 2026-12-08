import { t } from "i18next";
import React, { useCallback, useState } from "react";
import { ScrollView, View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import { toast } from "sonner-native";
import { Button } from "@/components/Button";
import { Text } from "@/components/common/Text";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { useTVBackPress } from "@/hooks/useTVBackPress";
import { scaleSize } from "@/utils/scaleSize";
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
  const [resetUrl, setResetUrl] = useState<string>();
  const [loadingResetUrl, setLoadingResetUrl] = useState(false);

  const togglePasswordReset = async () => {
    if (!onForgotPassword || loadingResetUrl) return;
    if (resetUrl) {
      setResetUrl(undefined);
      return;
    }
    setLoadingResetUrl(true);
    try {
      setResetUrl(await onForgotPassword());
    } catch {
      toast.error(t("custom_links.could_not_open_link"));
    } finally {
      setLoadingResetUrl(false);
    }
  };

  const handleLogin = async () => {
    if (credentials.username.trim()) {
      await onLogin(credentials.username, credentials.password, saveAccount);
    }
  };

  const isDisabled = disabled || loading;

  const handleBack = useCallback(() => {
    if (isDisabled) return false;
    onBack();
    return true;
  }, [isDisabled, onBack]);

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
          <View style={{ marginTop: scaleSize(16), gap: scaleSize(16) }}>
            {resetUrl && (
              <View style={{ alignItems: "center", gap: scaleSize(16) }}>
                <Text
                  style={{ fontSize: typography.callout, textAlign: "center" }}
                >
                  {t("login.forgot_password_scan")}
                </Text>
                <View
                  style={{ backgroundColor: "white", padding: scaleSize(16) }}
                >
                  <QRCode value={resetUrl} size={scaleSize(280)} />
                </View>
              </View>
            )}
            <Button
              accessibilityRole='button'
              accessibilityState={{ expanded: !!resetUrl }}
              onPress={togglePasswordReset}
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

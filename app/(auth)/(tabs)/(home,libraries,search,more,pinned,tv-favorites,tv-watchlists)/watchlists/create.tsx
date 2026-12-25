import { Ionicons } from "@expo/vector-icons";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Button } from "@/components/Button";
import { SettingSwitch } from "@/components/common/SettingSwitch";
import { Text } from "@/components/common/Text";
import {
  watchlistItemTypes,
  watchlistSortOptions,
} from "@/components/watchlists/watchlistOptions";
import { Colors } from "@/constants/Colors";
import useRouter from "@/hooks/useAppRouter";
import { useDismissKeyboardOnLeave } from "@/hooks/useDismissKeyboardOnLeave";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useCreateWatchlist } from "@/hooks/useWatchlistMutations";
import type {
  StreamystatsWatchlistAllowedItemType,
  StreamystatsWatchlistSortOrder,
} from "@/utils/streamystats/types";

export default function CreateWatchlistScreen() {
  useDismissKeyboardOnLeave();
  const { t } = useTranslation();
  const itemTypes = watchlistItemTypes(t);
  const sortOptions = watchlistSortOptions(t);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const createWatchlist = useCreateWatchlist();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isPublic, setIsPublic] = useState(false);
  const [allowedItemType, setAllowedItemType] =
    useState<StreamystatsWatchlistAllowedItemType>(null);
  const [defaultSortOrder, setDefaultSortOrder] =
    useState<StreamystatsWatchlistSortOrder>("custom");

  const handleCreate = useCallback(async () => {
    if (!name.trim()) return;

    try {
      await createWatchlist.mutateAsync({
        name: name.trim(),
        description: description.trim() || undefined,
        isPublic,
        allowedItemType,
        defaultSortOrder,
      });
      router.back();
    } catch {
      // Error handled by mutation
    }
  }, [
    name,
    description,
    isPublic,
    allowedItemType,
    defaultSortOrder,
    createWatchlist,
    router,
  ]);

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : "height"}
      className='flex-1'
      style={{ backgroundColor: Colors.surface }}
    >
      <ScrollView
        className='flex-1'
        contentContainerStyle={{
          paddingBottom: insets.bottom + 20,
        }}
        keyboardShouldPersistTaps='handled'
      >
        {/* Name */}
        <View className='px-4 py-4'>
          <Text className='text-sm font-medium text-foreground-muted mb-2'>
            {t("watchlists.name_label")} *
          </Text>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder={t("watchlists.name_placeholder")}
            placeholderTextColor={Colors.foregroundDisabled}
            className='bg-surface-raised text-foreground px-4 py-3 rounded-lg text-base'
            autoFocus
          />
        </View>

        {/* Description */}
        <View className='px-4 py-4'>
          <Text className='text-sm font-medium text-foreground-muted mb-2'>
            {t("watchlists.description_label")}
          </Text>
          <TextInput
            value={description}
            onChangeText={setDescription}
            placeholder={t("watchlists.description_placeholder")}
            placeholderTextColor={Colors.foregroundDisabled}
            className='bg-surface-raised text-foreground px-4 py-3 rounded-lg text-base'
            multiline
            numberOfLines={3}
            textAlignVertical='top'
            style={{ minHeight: 80 }}
          />
        </View>

        {/* Public Toggle */}
        <View className='px-4 py-4 flex-row items-center justify-between'>
          <View className='flex-1 mr-4'>
            <Text className='text-base font-medium text-foreground'>
              {t("watchlists.is_public_label")}
            </Text>
            <Text className='text-sm text-foreground-muted mt-1'>
              {t("watchlists.is_public_description")}
            </Text>
          </View>
          <SettingSwitch value={isPublic} onValueChange={setIsPublic} />
        </View>

        {/* Content Type */}
        <View className='px-4 py-4'>
          <Text className='text-sm font-medium text-foreground-muted mb-2'>
            {t("watchlists.allowed_type_label")}
          </Text>
          <View className='flex-row flex-wrap gap-2'>
            {itemTypes.map((type) => (
              <TouchableOpacity
                key={type.value ?? "all"}
                onPress={() => setAllowedItemType(type.value)}
                className={`px-4 py-2 rounded-lg ${allowedItemType === type.value ? "bg-primary" : "bg-surface-raised"}`}
              >
                <Text
                  className={
                    allowedItemType === type.value
                      ? "text-foreground font-medium"
                      : "text-white/80"
                  }
                >
                  {type.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        {/* Sort Order */}
        <View className='px-4 py-4'>
          <Text className='text-sm font-medium text-foreground-muted mb-2'>
            {t("watchlists.sort_order_label")}
          </Text>
          <View className='flex-row flex-wrap gap-2'>
            {sortOptions.map((sort) => (
              <TouchableOpacity
                key={sort.value}
                onPress={() => setDefaultSortOrder(sort.value)}
                className={`px-4 py-2 rounded-lg ${defaultSortOrder === sort.value ? "bg-primary" : "bg-surface-raised"}`}
              >
                <Text
                  className={
                    defaultSortOrder === sort.value
                      ? "text-foreground font-medium"
                      : "text-white/80"
                  }
                >
                  {sort.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        {/* Create Button */}
        <View className='px-4 pt-4'>
          <Button
            onPress={handleCreate}
            disabled={!name.trim() || createWatchlist.isPending}
            className={`py-3 ${!name.trim() ? "opacity-50" : ""}`}
          >
            {createWatchlist.isPending ? (
              <ActivityIndicator color={Colors.foreground} />
            ) : (
              <View className='flex-row items-center'>
                <Ionicons name='add' size={20} color={Colors.foreground} />
                <Text className='text-foreground font-semibold text-base'>
                  {t("watchlists.create_button")}
                </Text>
              </View>
            )}
          </Button>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

import { Ionicons } from "@expo/vector-icons";
import { type Ref, useImperativeHandle, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  StyleSheet,
  TextInput,
  type TextInputInstance,
  useWindowDimensions,
  View,
} from "react-native";
import { Colors } from "@/constants/Colors";
import { HEADER_FILL, HEADER_SEARCH_WIDTH } from "@/constants/Header";

export interface HeaderSearchFieldRef {
  focus: () => void;
  setText: (text: string) => void;
}

interface Props {
  ref?: Ref<HeaderSearchFieldRef>;
  onChangeText: (text: string) => void;
}

/**
 * The search field in Android's clear header: Material's search app bar. The
 * Toolbar's own search opens from a bare icon, and neither it nor the text
 * typed in it can have a fill. iOS keeps its system search bar.
 */
export const HeaderSearchField: React.FC<Props> = ({ ref, onChangeText }) => {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const input = useRef<TextInputInstance>(null);
  const [text, setText] = useState("");

  const change = (value: string) => {
    setText(value);
    onChangeText(value);
  };

  useImperativeHandle(
    ref,
    () => ({ focus: () => input.current?.focus(), setText }),
    [],
  );

  return (
    <View
      style={[
        styles.field,
        width >= HEADER_SEARCH_WIDTH.fillsBelow && styles.wideWindow,
      ]}
    >
      <Ionicons name='search' size={20} color={Colors.foregroundMuted} />
      <TextInput
        ref={input}
        testID='search-field'
        value={text}
        onChangeText={change}
        placeholder={t("search.search")}
        placeholderTextColor={Colors.foregroundMuted}
        accessibilityLabel={t("search.search")}
        autoCapitalize='none'
        autoCorrect={false}
        returnKeyType='search'
        style={styles.input}
      />
      {text ? (
        <Pressable
          onPress={() => change("")}
          hitSlop={12}
          accessibilityRole='button'
          accessibilityLabel={t("home.settings.search.clear")}
        >
          <Ionicons
            name='close-circle'
            size={20}
            color={Colors.foregroundMuted}
          />
        </Pressable>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  field: {
    height: HEADER_FILL.height,
    paddingHorizontal: HEADER_FILL.textInset,
    gap: 8,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: HEADER_FILL.height / 2,
    backgroundColor: Colors.surfaceRaised,
  },
  wideWindow: {
    width: HEADER_SEARCH_WIDTH.share,
    minWidth: HEADER_SEARCH_WIDTH.min,
    alignSelf: "center",
  },
  input: {
    flex: 1,
    height: "100%",
    padding: 0,
    fontSize: 16,
    color: Colors.foreground,
  },
});

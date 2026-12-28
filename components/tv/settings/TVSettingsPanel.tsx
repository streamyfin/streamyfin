import { Ionicons } from "@expo/vector-icons";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useState,
} from "react";
import { StyleSheet, TVFocusGuideView, View } from "react-native";
import { Text } from "@/components/common/Text";
import type { RowNotice } from "@/components/settings/rows/RowFrame";
import {
  TVBelowTabBar,
  useTVBelowTabBarContentTop,
} from "@/components/tv/TVBelowTabBar";
import {
  TV_SETTINGS_CONTENT_TOP,
  TV_SETTINGS_PANEL_WIDTH,
} from "@/constants/Settings";
import { TVPadding } from "@/constants/TVSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { scaleSize } from "@/utils/scaleSize";
import { useTVUnderFieldTop } from "./useTVRowsList";

/** What the left of the screen says about the row under the focus. */
export interface TVPanelContent {
  readonly title: string;
  readonly description?: string;
  /** Why the row cannot be changed. */
  readonly notice?: RowNotice;
  /** What the row's group says of all its rows. */
  readonly about?: string;
  /** What the remote does on it. */
  readonly hint?: string;
  /** Another way to do it. */
  readonly tip?: string;
}

const PanelContext = createContext<(content: TVPanelContent) => void>(() => {});

/** Shows a row in the panel while it has the focus. The last one stays until the next. */
export const useTVPanel = (
  focused: boolean,
  { title, description, notice, about, hint, tip }: TVPanelContent,
) => {
  const show = useContext(PanelContext);
  const reason = notice?.text;
  const locked = notice?.locked === true;
  useLayoutEffect(() => {
    if (!focused) return;
    show({
      title,
      description,
      notice: reason === undefined ? undefined : { text: reason, locked },
      about,
      hint,
      tip,
    });
  }, [focused, show, title, description, reason, locked, about, hint, tip]);
};

const GREY = "#B9B9C6";
const DIM_GREY = "#8F8F9C";

const Panel = ({
  content,
  place,
  top,
}: {
  readonly content: TVPanelContent | null;
  readonly place?: string;
  readonly top: number;
}) => {
  const typography = useScaledTVTypography();
  const insets = useSafeAreaInsets();
  const small = { fontSize: typography.callout, color: GREY };
  return (
    <View
      testID='tv-settings-panel'
      style={[
        styles.panel,
        {
          paddingTop: top,
          paddingBottom: insets.bottom + scaleSize(TVPadding.vertical),
          paddingLeft: insets.left + scaleSize(TVPadding.horizontal),
          gap: scaleSize(16),
        },
      ]}
    >
      {content ? (
        <>
          <Text style={[styles.title, { fontSize: typography.title }]}>
            {content.title}
          </Text>
          {content.description ? (
            <Text style={small}>{content.description}</Text>
          ) : null}
          {content.notice ? (
            <View style={[styles.notice, { padding: scaleSize(16) }]}>
              {content.notice.locked ? (
                <Ionicons
                  name='lock-closed'
                  size={typography.callout}
                  color='white'
                />
              ) : null}
              <Text style={[styles.noticeText, small, styles.white]}>
                {content.notice.text}
              </Text>
            </View>
          ) : null}
          {content.about ? (
            <Text style={[small, { color: DIM_GREY }]}>{content.about}</Text>
          ) : null}
          {content.hint ? (
            <Text style={[small, styles.white]}>{content.hint}</Text>
          ) : null}
          {content.tip ? <Text style={small}>{content.tip}</Text> : null}
        </>
      ) : null}
      {place ? (
        <Text style={[styles.place, small, { color: DIM_GREY }]}>{place}</Text>
      ) : null}
    </View>
  );
};

/**
 * A settings page of the TV: the rows on the right, and on the left what the
 * one under the focus is about. The panel takes no focus, so the page has one
 * column to move in. Left and right stay in it: a number changes with them,
 * and the tab bar would otherwise catch the press
 * (.claude/learned-facts/tv-nav-tab-catches-short-grid-edge-press.md).
 */
export const TVSettingsSplit = ({
  place,
  initial = null,
  field,
  children,
}: {
  /** Where the page is, under the panel. */
  readonly place?: string;
  /** What the panel says before a row has the focus. */
  readonly initial?: TVPanelContent | null;
  /** Above the panel and the rows, the whole width: a search field. */
  readonly field?: ReactNode;
  /** The rows. Built above, they do not render again as the panel changes. */
  readonly children: ReactNode;
}) => {
  const [content, setContent] = useState<TVPanelContent | null>(null);
  const top = useTVBelowTabBarContentTop(TV_SETTINGS_CONTENT_TOP);
  const underFieldTop = useTVUnderFieldTop();
  return (
    <TVBelowTabBar>
      {field ? (
        <View style={[styles.field, { paddingTop: top }]}>{field}</View>
      ) : null}
      <View style={styles.split}>
        <Panel
          content={content ?? initial}
          place={place}
          top={field ? underFieldTop : top}
        />
        <TVFocusGuideView trapFocusLeft trapFocusRight style={styles.rows}>
          <PanelContext.Provider value={setContent}>
            {children}
          </PanelContext.Provider>
        </TVFocusGuideView>
      </View>
    </TVBelowTabBar>
  );
};

const styles = StyleSheet.create({
  split: { flex: 1, flexDirection: "row", backgroundColor: "#000000" },
  field: { backgroundColor: "#000000" },
  panel: { width: TV_SETTINGS_PANEL_WIDTH },
  rows: { flex: 1 },
  title: { fontWeight: "bold" },
  white: { color: "white" },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 8,
    backgroundColor: "rgba(255, 255, 255, 0.1)",
  },
  noticeText: { flexShrink: 1 },
  place: { marginTop: "auto" },
});

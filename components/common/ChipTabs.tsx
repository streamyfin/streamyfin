import { BlurTargetView } from "expo-blur";
import type { MaterialTopTabBarProps } from "expo-router/js-top-tabs";
import { atom, type PrimitiveAtom, useAtomValue, useSetAtom } from "jotai";
import {
  type ComponentRef,
  type ReactElement,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Platform, View } from "react-native";
import { ChipTabBar } from "@/components/common/ChipTabBar";

type TabBarAtom = PrimitiveAtom<MaterialTopTabBarProps | null>;
type PagesRef = RefObject<ComponentRef<typeof View> | null>;

/** Android can blur what is behind a view since 12. On iOS the chips are glass. */
const BLURS_PAGES =
  Platform.OS === "android" && !Platform.isTV && Platform.Version >= 31;

interface Props {
  /** The top tabs layout, given the `tabBar` it has to use. */
  children: (
    tabBar: (props: MaterialTopTabBarProps) => ReactElement,
  ) => ReactElement;
}

/**
 * A top tabs layout with its tabs as chips that float over the pages.
 *
 * The navigator draws its bar among its pages. The chips have to stand outside
 * them: Android cannot blur a view that holds the blurred one, and iOS blurs
 * under the header the first scroll view it finds, which has to be the pager
 * (patches/react-native-pager-view.test.ts). So the navigator's bar draws
 * nothing, and hands what it was given to the chips.
 */
export const ChipTabs = ({ children }: Props) => {
  const pages: PagesRef = useRef(null);
  const [tabBarAtom] = useState<TabBarAtom>(() => atom(null) as TabBarAtom);
  const layout = (
    <View className='flex-1 bg-black'>
      {children((props) => (
        <HandOver tabBarAtom={tabBarAtom} tabBar={props} />
      ))}
    </View>
  );

  return (
    <View className='flex-1'>
      {BLURS_PAGES ? (
        <BlurTargetView ref={pages} style={{ flex: 1 }}>
          {layout}
        </BlurTargetView>
      ) : (
        layout
      )}
      <Chips tabBarAtom={tabBarAtom} pages={pages} />
    </View>
  );
};

const HandOver = ({
  tabBarAtom,
  tabBar,
}: {
  tabBarAtom: TabBarAtom;
  tabBar: MaterialTopTabBarProps;
}) => {
  const setTabBar = useSetAtom(tabBarAtom);
  useLayoutEffect(() => setTabBar(tabBar), [setTabBar, tabBar]);
  return null;
};

const Chips = ({
  tabBarAtom,
  pages,
}: {
  tabBarAtom: TabBarAtom;
  pages: PagesRef;
}) => {
  const tabBar = useAtomValue(tabBarAtom);
  if (!tabBar) return null;
  return (
    <ChipTabBar {...tabBar} blurTarget={BLURS_PAGES ? pages : undefined} />
  );
};

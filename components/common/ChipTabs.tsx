import type { BlurViewProps } from "expo-blur";
import type { MaterialTopTabBarProps } from "expo-router/js-top-tabs";
import { atom, type PrimitiveAtom, useAtomValue, useSetAtom } from "jotai";
import { type ReactElement, useLayoutEffect, useState } from "react";
import { ChipTabBar } from "@/components/common/ChipTabBar";
import { FloatingChips } from "@/components/common/FloatingChips";

type TabBarAtom = PrimitiveAtom<MaterialTopTabBarProps | null>;

interface Props {
  /** The top tabs layout, given the `tabBar` it has to use. */
  children: (
    tabBar: (props: MaterialTopTabBarProps) => ReactElement,
  ) => ReactElement;
}

/**
 * A top tabs layout with its tabs as chips that float over the pages.
 *
 * The navigator draws its bar among its pages, and the chips have to stand
 * outside them (FloatingChips, patches/react-native-pager-view.test.ts). So
 * the navigator's bar draws nothing, and hands what it was given to the chips.
 */
export const ChipTabs = ({ children }: Props) => {
  const [tabBarAtom] = useState<TabBarAtom>(() => atom(null) as TabBarAtom);

  return (
    <FloatingChips
      row={(blurTarget) => (
        <Chips tabBarAtom={tabBarAtom} blurTarget={blurTarget} />
      )}
    >
      {children((props) => (
        <HandOver tabBarAtom={tabBarAtom} tabBar={props} />
      ))}
    </FloatingChips>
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
  blurTarget,
}: {
  tabBarAtom: TabBarAtom;
  blurTarget: BlurViewProps["blurTarget"];
}) => {
  const tabBar = useAtomValue(tabBarAtom);
  return tabBar && <ChipTabBar {...tabBar} blurTarget={blurTarget} />;
};

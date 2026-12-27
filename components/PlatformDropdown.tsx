import { Ionicons } from "@expo/vector-icons";
import { type Atom, atom, useAtomValue, useSetAtom } from "jotai";
import React, { useEffect, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type AccessibilityRole,
  Keyboard,
  Platform,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import { FixedOrderMenu } from "@/components/common/FixedOrderMenu";
import { SettingSwitch } from "@/components/common/SettingSwitch";
import { SheetScrollView } from "@/components/common/SheetContent";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { useGlobalModal } from "@/providers/GlobalModalProvider";

// @expo/ui's SwiftUI native module (ExpoUI) does not exist in tvOS builds.
// A static top-level import evaluates requireNativeModule('ExpoUI') at module
// load and crashes the entire route tree on tvOS (expo-router requires every
// route file). Load it lazily and only off-TV; TV never renders these.
const { Button, Host } = Platform.isTV
  ? ({} as typeof import("@expo/ui/swift-ui"))
  : require("@expo/ui/swift-ui");
const {
  accessibilityLabel: menuAccessibilityLabel,
  accessibilityValue: menuAccessibilityValue,
  disabled,
} = Platform.isTV
  ? ({} as typeof import("@expo/ui/swift-ui/modifiers"))
  : require("@expo/ui/swift-ui/modifiers");

// Option types
export type RadioOption<T = any> = {
  type: "radio";
  label: string;
  value: T;
  selected: boolean;
  onPress: () => void;
  disabled?: boolean;
};

export type ToggleOption = {
  type: "toggle";
  label: string;
  value: boolean;
  onToggle: () => void;
  disabled?: boolean;
};

export type ActionOption = {
  type: "action";
  label: string;
  onPress: () => void;
  disabled?: boolean;
};

export type Option = RadioOption | ToggleOption | ActionOption;

// Option group structure
export type OptionGroup = {
  title?: string;
  options: Option[];
};

interface PlatformDropdownProps {
  trigger?: React.ReactNode;
  /**
   * iOS: a SwiftUI view from @expo/ui to label the menu with, in place of the
   * trigger. A React Native trigger inside the Menu is hosted in a view whose
   * frame both layout engines set; a SwiftUI label has nothing to host. The
   * trigger still sizes the dropdown, unseen.
   */
  nativeLabel?: React.ReactNode;
  title?: string;
  groups: OptionGroup[];
  disabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onOptionSelect?: (value?: any) => void;
  expoUIConfig?: {
    hostStyle?: any;
  };
  bottomSheetConfig?: {
    enableDynamicSizing?: boolean;
    enablePanDownToClose?: boolean;
  };
  /**
   * What screen readers call the control, and what it is set to. On iOS the
   * trigger's text never reaches VoiceOver through the SwiftUI Menu, which
   * announces a bare pop-up button without them.
   */
  accessibilityLabel?: string;
  accessibilityValue?: string;
  /** Android: what the trigger is to screen readers. iOS's Menu names itself. */
  accessibilityRole?: AccessibilityRole;
}

/** Keeps Android's keyboard focus off the drawn switch, as in SwitchRow. */
const NO_FOCUS_INSIDE = { tvFocusable: false };

/**
 * The switch a toggle row draws. The row is the one press and the one thing
 * screen readers find. The parent drops the touches: a Switch ignores its own
 * pointerEvents on Android (.claude/learned-facts/switch-pointerevents-ignored.md).
 */
const DrawnSwitch: React.FC<{ value: boolean; disabled?: boolean }> = ({
  value,
  disabled: isDisabled,
}) => (
  <View
    pointerEvents='none'
    {...NO_FOCUS_INSIDE}
    accessibilityElementsHidden
    importantForAccessibility='no-hide-descendants'
  >
    <SettingSwitch testID='option-switch' value={value} disabled={isDisabled} />
  </View>
);

const OptionItem: React.FC<{ option: Option; isLast?: boolean }> = ({
  option,
  isLast,
}) => {
  const isToggle = option.type === "toggle";
  const isAction = option.type === "action";
  const handlePress = isToggle
    ? option.onToggle
    : (option as RadioOption | ActionOption).onPress;

  return (
    <>
      <TouchableOpacity
        onPress={handlePress}
        disabled={option.disabled}
        {...(isToggle && {
          accessibilityRole: "switch",
          accessibilityLabel: option.label,
          accessibilityState: { checked: option.value },
        })}
        className={`px-4 py-3 flex flex-row items-center justify-between ${option.disabled ? "opacity-50" : ""}`}
      >
        <Text className='flex-1 text-white'>{option.label}</Text>
        {isToggle ? (
          <DrawnSwitch value={option.value} disabled={option.disabled} />
        ) : isAction ? null : (option as RadioOption).selected ? (
          <Ionicons name='checkmark-circle' size={24} color={Colors.primary} />
        ) : (
          <Ionicons name='ellipse-outline' size={24} color='#6b7280' />
        )}
      </TouchableOpacity>
      {!isLast && (
        <View
          style={{
            height: StyleSheet.hairlineWidth,
          }}
          className='bg-neutral-700 mx-4'
        />
      )}
    </>
  );
};

const OptionGroupComponent: React.FC<{ group: OptionGroup }> = ({ group }) => (
  <View className='mb-6'>
    {group.title && (
      <Text className='text-lg font-semibold mb-3 text-neutral-300'>
        {group.title}
      </Text>
    )}
    <View
      style={{
        borderRadius: 12,
        overflow: "hidden",
      }}
      className='bg-neutral-800 rounded-xl overflow-hidden'
    >
      {group.options.map((option, index) => (
        <OptionItem
          key={index}
          option={option}
          isLast={index === group.options.length - 1}
        />
      ))}
    </View>
  </View>
);

const BottomSheetContent: React.FC<{
  title?: string;
  groupsAtom: Atom<OptionGroup[]>;
  onOptionSelect?: (value?: any) => void;
  onClose?: () => void;
}> = ({ title, groupsAtom, onOptionSelect, onClose }) => {
  const groups = useAtomValue(groupsAtom);
  // Wrap the groups to call onOptionSelect when an option is pressed
  const wrappedGroups = groups.map((group) => ({
    ...group,
    options: group.options.map((option) => {
      if (option.type === "radio") {
        return {
          ...option,
          onPress: () => {
            option.onPress();
            onOptionSelect?.(option.value);
            onClose?.();
          },
        };
      }
      if (option.type === "toggle") {
        return {
          ...option,
          onToggle: () => {
            option.onToggle();
            onOptionSelect?.(option.value);
          },
        };
      }
      if (option.type === "action") {
        return {
          ...option,
          onPress: () => {
            option.onPress();
            onClose?.();
          },
        };
      }
      return option;
    }),
  }));

  return (
    <SheetScrollView>
      {title && <Text className='font-bold text-2xl mb-6'>{title}</Text>}
      {wrappedGroups.map((group, index) => (
        <OptionGroupComponent key={index} group={group} />
      ))}
    </SheetScrollView>
  );
};

const PlatformDropdownComponent = ({
  trigger,
  nativeLabel,
  title,
  groups,
  disabled: isDisabled,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  onOptionSelect,
  expoUIConfig,
  bottomSheetConfig,
  accessibilityLabel,
  accessibilityValue,
  accessibilityRole,
}: PlatformDropdownProps) => {
  const { t } = useTranslation();
  const { showModal, hideModal, isVisible } = useGlobalModal();

  // Android's sheet keeps the element it was opened with, and stays open after
  // a toggle: it reads the options from here, as the last render gave them.
  const [groupsAtom] = useState(() => atom(groups));
  const publishGroups = useSetAtom(groupsAtom);
  useLayoutEffect(() => {
    publishGroups(groups);
  }, [groups, publishGroups]);

  // Handle controlled open state for Android
  useEffect(() => {
    if (Platform.OS === "android" && controlledOpen === true && !isDisabled) {
      showModal(
        <BottomSheetContent
          title={title}
          groupsAtom={groupsAtom}
          onOptionSelect={onOptionSelect}
          onClose={() => {
            hideModal();
            controlledOnOpenChange?.(false);
          }}
        />,
        {
          // No snap points: sized to its options, so a two-entry dropdown
          // opens small and a long one stops at the shared ceiling.
          enablePanDownToClose: bottomSheetConfig?.enablePanDownToClose ?? true,
        },
      );
    }
  }, [controlledOpen, isDisabled]);

  // Watch for modal dismissal on Android (e.g., swipe down, backdrop tap)
  // and sync the controlled open state
  useEffect(() => {
    if (Platform.OS === "android" && controlledOpen === true && !isVisible) {
      controlledOnOpenChange?.(false);
    }
  }, [isVisible, controlledOpen, controlledOnOpenChange]);

  if (Platform.OS === "ios" && !Platform.isTV) {
    const menuModifiers = [
      ...(accessibilityLabel !== undefined
        ? [
            menuAccessibilityLabel(accessibilityLabel),
            menuAccessibilityValue(accessibilityValue ?? ""),
          ]
        : []),
      // pointerEvents='none' on the wrapper stops the touch, but SwiftUI still
      // shows the menu as enabled; the modifier dims it.
      ...(isDisabled ? [disabled(true)] : []),
    ];
    // @expo/ui's <Host> can't size to content, so an in-flow invisible copy of
    // the trigger sizes the wrapper while the Host overlays the real Menu.
    return (
      <View pointerEvents={isDisabled ? "none" : "auto"}>
        <View pointerEvents='none' aria-hidden style={{ opacity: 0 }}>
          {trigger}
        </View>
        <Host
          style={[StyleSheet.absoluteFill, expoUIConfig?.hostStyle as any]}
          // SwiftUI would otherwise keep the Menu clear of the keyboard, and
          // in a Host this small that leaves it nothing to be tapped on: a
          // dropdown next to a focused input drew and never opened. Under a
          // bar it was pushed down the same way, off its trigger's place.
          ignoreSafeArea='all'
        >
          <FixedOrderMenu
            label={nativeLabel ?? trigger}
            modifiers={menuModifiers.length > 0 ? menuModifiers : undefined}
          >
            {groups.flatMap((group, groupIndex) => {
              // Check if this group has radio options
              const radioOptions = group.options.filter(
                (opt) => opt.type === "radio",
              ) as RadioOption[];
              const toggleOptions = group.options.filter(
                (opt) => opt.type === "toggle",
              ) as ToggleOption[];
              const actionOptions = group.options.filter(
                (opt) => opt.type === "action",
              ) as ActionOption[];

              const items = [];

              // Group radio options under a submenu ONLY if there's a title
              // Otherwise render as individual buttons
              if (radioOptions.length > 0) {
                if (group.title) {
                  // Use a nested Menu as a submenu for grouped options. This
                  // reads as "Title: Selected" and expands to the choices on
                  // tap, keeping the nested look while staying a dropdown.
                  // (Menu opens on a single tap and nests cleanly; ContextMenu
                  // would require a long-press and read as a context menu.)
                  const selectedOption = radioOptions.find(
                    (opt) => opt.selected,
                  );
                  const displayTitle = selectedOption
                    ? `${group.title}: ${selectedOption.label}`
                    : group.title;
                  items.push(
                    <FixedOrderMenu
                      key={`submenu-${groupIndex}`}
                      label={displayTitle}
                    >
                      {radioOptions.map((option, optionIndex) => (
                        <Button
                          key={`radio-${groupIndex}-${optionIndex}`}
                          label={option.label}
                          systemImage={
                            option.selected ? "checkmark.circle.fill" : "circle"
                          }
                          modifiers={
                            option.disabled ? [disabled(true)] : undefined
                          }
                          onPress={() => {
                            option.onPress();
                            onOptionSelect?.(option.value);
                          }}
                        />
                      ))}
                    </FixedOrderMenu>,
                  );
                } else {
                  // Render radio options as direct buttons
                  radioOptions.forEach((option, optionIndex) => {
                    items.push(
                      <Button
                        key={`radio-${groupIndex}-${optionIndex}`}
                        label={option.label}
                        systemImage={
                          option.selected ? "checkmark.circle.fill" : "circle"
                        }
                        modifiers={
                          option.disabled ? [disabled(true)] : undefined
                        }
                        onPress={() => {
                          option.onPress();
                          onOptionSelect?.(option.value);
                        }}
                      />,
                    );
                  });
                }
              }

              // Add Buttons for toggle options
              toggleOptions.forEach((option, optionIndex) => {
                items.push(
                  <Button
                    key={`toggle-${groupIndex}-${optionIndex}`}
                    label={option.label}
                    systemImage={
                      option.value ? "checkmark.circle.fill" : "circle"
                    }
                    modifiers={option.disabled ? [disabled(true)] : undefined}
                    onPress={() => {
                      option.onToggle();
                      onOptionSelect?.(option.value);
                    }}
                  />,
                );
              });

              // Add Buttons for action options (no icon)
              actionOptions.forEach((option, optionIndex) => {
                items.push(
                  <Button
                    key={`action-${groupIndex}-${optionIndex}`}
                    label={option.label}
                    modifiers={option.disabled ? [disabled(true)] : undefined}
                    onPress={() => {
                      option.onPress();
                    }}
                  />,
                );
              });

              return items;
            })}
          </FixedOrderMenu>
        </Host>
      </View>
    );
  }

  // Android: Direct modal trigger
  const handlePress = () => {
    // Up for a field on the same page, it would cover the sheet.
    Keyboard.dismiss();
    showModal(
      <BottomSheetContent
        title={title}
        groupsAtom={groupsAtom}
        onOptionSelect={onOptionSelect}
        onClose={hideModal}
      />,
      {
        // No snap points: sized to its options, so a two-entry dropdown opens
        // small and a long one stops at the shared ceiling.
        enablePanDownToClose: bottomSheetConfig?.enablePanDownToClose ?? true,
      },
    );
  };

  return (
    <TouchableOpacity
      onPress={handlePress}
      activeOpacity={0.7}
      disabled={isDisabled}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      // Always an object once named: Android drops the whole description, label included, when it turns undefined.
      accessibilityValue={
        accessibilityLabel === undefined
          ? undefined
          : { text: accessibilityValue ?? "" }
      }
    >
      {trigger || <Text className='text-white'>{t("common.open_menu")}</Text>}
    </TouchableOpacity>
  );
};

// Memoize to prevent unnecessary re-renders when parent re-renders
export const PlatformDropdown = React.memo(
  PlatformDropdownComponent,
  (prevProps, nextProps) => {
    // Custom comparison - only re-render if these props actually change
    return (
      prevProps.title === nextProps.title &&
      prevProps.open === nextProps.open &&
      prevProps.disabled === nextProps.disabled &&
      prevProps.groups === nextProps.groups && // Reference equality (works because we memoize groups in caller)
      prevProps.trigger === nextProps.trigger && // Reference equality
      prevProps.accessibilityLabel === nextProps.accessibilityLabel &&
      prevProps.accessibilityValue === nextProps.accessibilityValue &&
      prevProps.accessibilityRole === nextProps.accessibilityRole &&
      prevProps.nativeLabel === nextProps.nativeLabel
    );
  },
);

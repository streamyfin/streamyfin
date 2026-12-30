import React, {
  Children,
  cloneElement,
  isValidElement,
  type PropsWithChildren,
  type ReactElement,
} from "react";
import { StyleSheet, type ViewProps, type ViewStyle } from "react-native";
import { View } from "react-native-css/components";
import { Colors } from "@/constants/Colors";
import { withClassName } from "@/utils/withClassName";
import { Text } from "../common/Text";

interface Props extends ViewProps {
  title?: string | null | undefined;
  description?: ReactElement;
}

const BaseListGroup: React.FC<PropsWithChildren<Props>> = ({
  title,
  children,
  description,
  ...props
}) => {
  const childrenArray = Children.toArray(children);

  return (
    <View {...props}>
      {title ? (
        <Text className='ml-4 mb-1 uppercase text-foreground-muted text-xs'>
          {title}
        </Text>
      ) : null}
      <View
        style={[]}
        className='flex flex-col rounded-xl overflow-hidden pl-0 bg-surface'
      >
        {Children.map(childrenArray, (child, index) => {
          if (isValidElement<{ style?: ViewStyle }>(child)) {
            return cloneElement(child as any, {
              style: StyleSheet.compose<ViewStyle, ViewStyle, ViewStyle>(
                child.props.style,
                index < childrenArray.length - 1
                  ? styles.borderBottom
                  : undefined,
              ),
            });
          }
          return child;
        })}
      </View>
      {description && <View className='pl-4 mt-1'>{description}</View>}
    </View>
  );
};

export const ListGroup = withClassName(BaseListGroup);

const styles = StyleSheet.create({
  borderBottom: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: Colors.outline,
  },
});

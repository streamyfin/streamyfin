import React from "react";
import { TouchableOpacity, View } from "react-native";
import { Text } from "@/components/common/Text";

interface StepperProps {
  value: number;
  disabled?: boolean;
  step: number;
  min: number;
  max: number;
  onUpdate: (value: number) => void;
  appendValue?: string;
  formatValue?: (value: number) => string;
}

export const Stepper: React.FC<StepperProps> = ({
  value,
  disabled,
  step,
  min,
  max,
  onUpdate,
  appendValue,
  formatValue,
}) => {
  const isDisabled = disabled === true;

  return (
    <View
      pointerEvents={isDisabled ? "none" : "auto"}
      style={{ opacity: isDisabled ? 0.5 : 1 }}
      className='flex flex-row items-center'
    >
      <TouchableOpacity
        disabled={isDisabled}
        accessibilityState={{ disabled: isDisabled }}
        onPress={() => {
          if (!isDisabled) onUpdate(Math.max(min, value - step));
        }}
        className='w-8 h-8 bg-surface-raised rounded-l-lg flex items-center justify-center'
      >
        <Text>-</Text>
      </TouchableOpacity>
      <Text
        className={`w-auto h-8 bg-surface-raised py-2 px-1 flex items-center justify-center${appendValue ? "first-letter:px-2" : ""}`}
      >
        {formatValue ? formatValue(value) : value}
        {appendValue}
      </Text>
      <TouchableOpacity
        disabled={isDisabled}
        accessibilityState={{ disabled: isDisabled }}
        className='w-8 h-8 bg-surface-raised rounded-r-lg flex items-center justify-center'
        onPress={() => {
          if (!isDisabled) onUpdate(Math.min(max, value + step));
        }}
      >
        <Text>+</Text>
      </TouchableOpacity>
    </View>
  );
};

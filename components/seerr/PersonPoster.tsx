import { useSegments } from "expo-router";
import type React from "react";
import { TouchableOpacity, type ViewProps } from "react-native";
import { View } from "react-native-css/components";
import { Text } from "@/components/common/Text";
import Poster from "@/components/posters/Poster";
import useRouter from "@/hooks/useAppRouter";
import { useSeerr } from "@/hooks/useSeerr";
import { seerrTabGroup } from "@/utils/seerr/navigation";
import { withClassName } from "@/utils/withClassName";

interface Props {
  id: string;
  posterPath?: string | null;
  name: string;
  subName?: string;
}

const PersonPoster: React.FC<Props & ViewProps> = ({
  id,
  posterPath,
  name,
  subName,
  ...props
}) => {
  const { seerrApi } = useSeerr();
  const router = useRouter();
  const segments = useSegments();
  const from = seerrTabGroup(segments as string[]);
  if (!from) return null;

  return (
    <TouchableOpacity
      onPress={() => router.push(`/(auth)/(tabs)/${from}/seerr/person/${id}`)}
    >
      <View className='flex flex-col w-28' {...props}>
        <Poster
          id={id}
          url={seerrApi?.imageProxy(posterPath, "w600_and_h900_bestv2")}
        />
        <Text className='mt-2'>{name}</Text>
        {subName && <Text className='text-xs opacity-50'>{subName}</Text>}
      </View>
    </TouchableOpacity>
  );
};

export default withClassName(PersonPoster);

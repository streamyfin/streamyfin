import {
  type ComponentProps,
  type ComponentType,
  type Ref,
  useLayoutEffect,
  useRef,
} from "react";
import { TVFocusGuideView } from "react-native";

type Props = Omit<ComponentProps<typeof TVFocusGuideView>, "destinations">;
type Guide = { setDestinations: (destinations: never[]) => void };

// The component takes a ref, but its types leave it out.
const FocusGuide = TVFocusGuideView as ComponentType<
  Props & { ref: Ref<Guide> }
>;

/**
 * A grid row whose `autoFocus` can change while it is mounted. On Apple TV,
 * react-native-tvos builds or removes the focus guide only when the row's
 * layout changes. A row that keeps its size would take the focus itself or
 * block its posters, so an empty destination list applies the new value.
 */
export function TVGridRow({ autoFocus, ...props }: Props) {
  const guide = useRef<Guide>(null);
  const applied = useRef(autoFocus);

  useLayoutEffect(() => {
    if (applied.current === autoFocus) return;
    applied.current = autoFocus;
    guide.current?.setDestinations([]);
  }, [autoFocus]);

  return <FocusGuide {...props} ref={guide} autoFocus={autoFocus} />;
}

import type { TVRowPlacement } from "./settingRowProps";
import { TVRow } from "./TVRow";

const nothing = () => {};

/**
 * A row that only says something. It takes the focus all the same: the list
 * scrolls with it, so a row out of its way could stay out of sight.
 */
export const TVInfoRow = ({
  id,
  title,
  value,
  about,
  preferred,
}: TVRowPlacement & {
  readonly id: string;
  readonly title: string;
  readonly value: string;
}) => (
  <TVRow
    rowTestID={`setting-row-${id}`}
    testID={`setting-${id}`}
    title={title}
    value={value}
    panel={{ title, about }}
    preferred={preferred}
    accessibilityRole='text'
    onPress={nothing}
  />
);

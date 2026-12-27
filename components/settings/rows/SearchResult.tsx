import { type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";
import useRouter from "@/hooks/useAppRouter";
import { settingsPageRoute } from "@/utils/settings/routes";
import type { RowState } from "@/utils/settings/rowModel";
import type { SearchEntry } from "@/utils/settings/search";
import type { SettingKey } from "@/utils/settings/types";
import { LinkRow } from "./LinkRow";
import { RowPlaceContext } from "./RowFrame";

/** A setting's own row among the results: it says where it lives, and its title goes there. */
export const ResultRow = ({
  entry,
  children,
}: {
  readonly entry: SearchEntry;
  readonly children: ReactNode;
}) => {
  const { t } = useTranslation();
  const router = useRouter();
  const place = useMemo(
    () => ({
      name: entry.place,
      openLabel: t("home.settings.search.open_page", { page: entry.pageTitle }),
      open: () => router.push(settingsPageRoute(entry.page)),
    }),
    [entry, router, t],
  );
  return (
    <RowPlaceContext.Provider value={place}>
      {children}
    </RowPlaceContext.Provider>
  );
};

/** A result drawn by hand on its page, or without a setting: it leads there. */
export const ResultLink = ({
  entry,
  state,
}: {
  readonly entry: SearchEntry;
  /** What the row model says of its setting, when it has one. */
  readonly state?: Pick<RowState<SettingKey>, "disabledReason" | "locked">;
}) => {
  const { t } = useTranslation();
  return (
    <LinkRow
      id={entry.row}
      title={entry.title}
      description={entry.place}
      notice={
        state?.disabledReason
          ? { text: t(state.disabledReason), locked: state.locked }
          : undefined
      }
      href={settingsPageRoute(entry.page)}
    />
  );
};

/** The custom headers a server or an integration is sent, in rows of the TV's pages. */
import { Fragment, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ViewInstance } from "react-native";
import type { RowLook } from "@/components/settings/rows/look";
import { useCustomHeaderRows } from "@/hooks/useCustomHeaderRows";
import { useHeldBackHeaders } from "@/hooks/useHeldBackHeaders";
import { useJellyfinHeaderNames } from "@/hooks/useJellyfinHeaderNames";
import { useTVHeaderFocus } from "@/hooks/useTVHeaderFocus";
import { useTVOptionModal } from "@/hooks/useTVOptionModal";
import {
  type CustomHeader,
  getIntegrationHeaderConfig,
  HEADER_PRESETS,
  type HeaderConfig,
  type HeaderSource,
  type IntegrationKey,
  presetRows,
  updateIntegrationHeaderConfig,
} from "@/utils/customHeaders";
import { storage } from "@/utils/mmkv";
import { requestTVFocus } from "@/utils/requestTVFocus";
import {
  getServerCustomHeaders,
  updateServerCustomHeaders,
} from "@/utils/secureCredentials";
import type { TVRowPlacement } from "./rows/settingRowProps";
import { TVActionRow } from "./rows/TVActionRow";
import { TVChoiceRow } from "./rows/TVChoiceRow";
import { TVGroupHeader } from "./rows/TVGroupHeader";
import { TVInfoRow } from "./rows/TVInfoRow";
import type { TVRowProps } from "./rows/TVRow";
import { TVSwitchRow } from "./rows/TVSwitchRow";
import { TVTextRow } from "./rows/TVTextRow";

/** The look of a row that no setting stands behind: nothing locks it. */
const freeLook = (id: string, title: string): RowLook => ({
  rowTestID: `setting-row-${id}`,
  testID: `setting-${id}`,
  title,
  dimmed: false,
  canOpen: true,
});

/** Four rows a header, on or off, its name, its value and a way out, then what adds one. */
const HeaderRows = ({
  id,
  about,
  headers,
  onChange,
  onCommit,
}: Pick<TVRowPlacement, "about"> & {
  readonly id: string;
  readonly headers: CustomHeader[];
  readonly onChange: (headers: CustomHeader[]) => void;
  readonly onCommit: (headers: CustomHeader[]) => void;
}) => {
  const { t } = useTranslation();
  const { showOptions } = useTVOptionModal();
  const { updateRow, removeRow, appendRows, replaceRows, problemOf } =
    useCustomHeaderRows({ headers, onChange, onCommit });
  const { addRef, headerRef, leaveHeader } = useTVHeaderFocus(headers.length);

  const action = (
    name: string,
    title: string,
    onPress: () => void,
    focusRef?: TVRowProps["focusRef"],
  ) => (
    <TVActionRow
      id={`${id}-${name}`}
      title={title}
      panel={{ title, about }}
      focusRef={focusRef}
      onPress={onPress}
    />
  );
  const addPreset = () =>
    showOptions({
      title: t("custom_headers.presets_title"),
      options: HEADER_PRESETS.map((preset) => ({
        label: preset.label,
        value: preset.id,
        selected: false,
      })),
      onSelect: (chosen) => {
        const preset = HEADER_PRESETS.find((each) => each.id === chosen);
        if (preset) appendRows(presetRows(preset));
      },
    });

  return (
    <>
      {headers.length === 0 ? (
        <TVInfoRow
          id={`${id}-no-headers`}
          title={t("custom_headers.no_headers")}
          value=''
          about={about}
        />
      ) : null}
      {headers.map((header, index) => {
        const row = `${id}-header-${index}`;
        const removes = t("common.remove");
        return (
          // Keyed by its place, see useTVHeaderFocus.
          <Fragment key={index}>
            <TVSwitchRow
              look={freeLook(row, header.key || t("custom_headers.header_key"))}
              about={about}
              focusRef={headerRef(index)}
              value={header.enabled}
              onChange={(enabled) => updateRow(index, { enabled }, true)}
            />
            <TVTextRow
              look={freeLook(`${row}-name`, t("custom_headers.header_key"))}
              about={about}
              value={header.key}
              problem={problemOf(index, "key")}
              secret={false}
              placeholder={t("custom_headers.header_name_placeholder")}
              onChange={(key) => updateRow(index, { key }, true)}
            />
            <TVTextRow
              look={freeLook(`${row}-value`, t("custom_headers.header_value"))}
              about={t("custom_headers.security_note")}
              value={header.value}
              problem={problemOf(index, "value")}
              secret
              placeholder={t("custom_headers.header_value_placeholder")}
              onChange={(value) => updateRow(index, { value }, true)}
            />
            <TVActionRow
              id={`${row}-remove`}
              title={removes}
              panel={{ title: removes, description: header.key }}
              onPress={() => {
                leaveHeader(index);
                removeRow(index);
              }}
            />
          </Fragment>
        );
      })}
      {action("add-preset", t("custom_headers.add_preset"), addPreset, addRef)}
      {action("add-header", t("custom_headers.add_custom"), () =>
        appendRows([{ key: "", value: "", enabled: true }]),
      )}
      {headers.length > 0
        ? action("clear-headers", t("custom_headers.clear_headers"), () => {
            leaveHeader();
            replaceRows([]);
          })
        : null}
    </>
  );
};

/**
 * What the Jellyfin server is sent. Kept under its remote address: a local one
 * reaches the server without its gateway.
 */
export const JellyfinHeaders = () => {
  const { t } = useTranslation();
  const [serverUrl] = useState(() => storage.getString("serverUrl"));
  const [headers, setHeaders] = useState<CustomHeader[]>(() =>
    serverUrl ? getServerCustomHeaders(serverUrl) : [],
  );
  if (!serverUrl) return null;
  return (
    <>
      <TVGroupHeader text={t("custom_headers.title")} />
      <HeaderRows
        id='jellyfin'
        about={t("custom_headers.description")}
        headers={headers}
        onChange={setHeaders}
        onCommit={(next) => updateServerCustomHeaders(serverUrl, next)}
      />
    </>
  );
};

const SOURCES: readonly HeaderSource[] = ["none", "jellyfin", "custom"];

/**
 * What an integration is sent: nothing, the headers of Jellyfin when both sit
 * behind one gateway, or its own, which stay kept while another source is in use.
 */
export const IntegrationHeaders = ({
  integration,
  preferred,
}: Pick<TVRowPlacement, "preferred"> & {
  readonly integration: IntegrationKey;
}) => {
  const { t } = useTranslation();
  const { showOptions } = useTVOptionModal();
  const { address, heldBack, send } = useHeldBackHeaders(integration);
  const sourceRef = useRef<ViewInstance>(null);
  const [config, setConfig] = useState<HeaderConfig>(() =>
    getIntegrationHeaderConfig(integration),
  );
  const { sent, notSent } = useJellyfinHeaderNames();

  const save = (next: HeaderConfig) => {
    setConfig(next);
    updateIntegrationHeaderConfig(integration, next, address);
  };
  const title = t("custom_headers.title");
  const about = t("custom_headers.integration_description");
  const labels: Record<HeaderSource, string> = {
    none: t("custom_headers.source_none"),
    jellyfin: t("custom_headers.source_jellyfin"),
    custom: t("custom_headers.source_custom"),
  };
  const says: Partial<Record<HeaderSource, string>> = {
    none: t("custom_headers.integration_none"),
    jellyfin: t("custom_headers.using_jellyfin_headers"),
  };
  // In the panel, not a row of its own: the focus keeps its way.
  const reused =
    notSent.length > 0
      ? notSent.map((name) => t("custom_headers.not_sent", { name })).join("\n")
      : sent.length === 0 && t("custom_headers.no_jellyfin_headers");

  return (
    <>
      <TVChoiceRow
        look={{
          ...freeLook(`${integration}-headers`, title),
          description: says[config.source],
          notice:
            config.source === "jellyfin" && reused
              ? { text: reused, locked: false }
              : undefined,
        }}
        about={about}
        preferred={preferred}
        focusRef={sourceRef}
        valueLabel={labels[config.source]}
        onOpen={() =>
          showOptions<HeaderSource>({
            title,
            options: SOURCES.map((source) => ({
              label: labels[source],
              value: source,
              selected: source === config.source,
            })),
            onSelect: (source) => save({ ...config, source }),
          })
        }
      />
      {heldBack ? (
        <TVActionRow
          id={`${integration}-send-headers`}
          title={t("custom_headers.send_to", { address: heldBack })}
          panel={{
            title,
            description: t("custom_headers.held_back", { address: heldBack }),
          }}
          onPress={() => {
            // This row goes: the focus engine would pick one far up the page.
            requestTVFocus(sourceRef.current);
            send();
          }}
        />
      ) : null}
      {config.source === "custom" ? (
        <HeaderRows
          id={integration}
          about={about}
          headers={config.customHeaders}
          onChange={(customHeaders) =>
            setConfig((before) => ({ ...before, customHeaders }))
          }
          onCommit={(customHeaders) => save({ ...config, customHeaders })}
        />
      ) : null}
    </>
  );
};

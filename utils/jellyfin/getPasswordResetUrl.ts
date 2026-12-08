import type { Api } from "@jellyfin/sdk";
import { getSystemApi } from "@jellyfin/sdk/lib/utils/api";
import axios from "axios";
import {
  SEERR_PASSWORD_RESET_LOOKUP_TIMEOUT_MS,
  SEERR_PUBLIC_SETTINGS_PATH,
} from "@/constants/Seerr";
import { PROBE_TIMEOUT_MS } from "@/utils/jellyfin/checkServer";
import { stripUrlCredentials } from "@/utils/quickConnectPairing";
import type { PublicSettings } from "@/utils/seerr/types";

const readWebUrl = (value: unknown) => {
  if (typeof value !== "string") return undefined;
  const address = value.trim();
  if (!/^https?:\/\/[^/?#\s]+/i.test(address) || /[\s\\]/.test(address)) {
    return undefined;
  }
  if (stripUrlCredentials(address) !== address) return undefined;
  try {
    const url = new URL(address);
    if (url.hostname) return { address, url };
  } catch {
    return undefined;
  }
};

const baseOf = (value: unknown) => {
  const web = readWebUrl(value);
  if (!web || /[?#]/.test(web.address)) return undefined;
  const { url } = web;
  // React Native's URL does not always omit explicit default ports.
  const origin = url.origin.toLowerCase();
  const defaultPort =
    url.protocol.toLowerCase() === "https:" ? /:443$/ : /:80$/;
  return `${origin.replace(defaultPort, "")}${url.pathname.replace(/\/+$/, "")}`;
};

const seerrPasswordResetUrl = async (
  seerrBase: string,
  jellyfinBase: string,
) => {
  try {
    // This is a public endpoint. Do not send Jellyfin or Seerr credentials.
    const { data } = await axios.get<PublicSettings>(
      `${seerrBase}${SEERR_PUBLIC_SETTINGS_PATH}`,
      {
        timeout: SEERR_PASSWORD_RESET_LOOKUP_TIMEOUT_MS,
        withCredentials: false,
      },
    );
    // The local setting is device-wide; only Seerr's declared Jellyfin address
    // can tie its reset page to the server selected on this login screen.
    if (baseOf(data?.jellyfinExternalHost) === jellyfinBase) {
      return readWebUrl(data?.jellyfinForgotPasswordUrl)?.address;
    }
  } catch {
    // An unavailable Seerr must not prevent a Jellyfin password reset.
  }
};

export const getPasswordResetUrl = async (api: Api, seerrUrl?: string) => {
  const base = stripUrlCredentials(api.basePath).replace(/\/+$/, "");
  const seerrBase = baseOf(seerrUrl);
  const jellyfinBase = baseOf(base);
  if (seerrBase && jellyfinBase) {
    const resetUrl = await seerrPasswordResetUrl(seerrBase, jellyfinBase);
    if (resetUrl) return resetUrl;
  }
  const { data } = await getSystemApi(api).getPublicSystemInfo({
    timeout: PROBE_TIMEOUT_MS,
  });
  // Jellyfin Web 10.11 dropped the .html suffix from the reset route.
  const legacy = /^10\.10(?:\.|$)/.test(data.Version ?? "");
  return `${base}/web/#/forgotpassword${legacy ? ".html" : ""}`;
};

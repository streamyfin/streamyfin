import { atom } from "jotai";
import type { SettingKey } from "@/utils/settings/types";

/**
 * The last save of each integration's address, by its setting. Kept outside
 * the field: a page left while its address resolves, then opened again, has
 * another field, and the address saved there wins over the one still on its
 * way. A reset takes the save out: the address on its way is then dropped.
 */
export const addressSavesAtom = atom<Partial<Record<SettingKey, symbol>>>({});

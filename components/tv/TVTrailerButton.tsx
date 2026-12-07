import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { useAtomValue } from "jotai";
import React, { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { ViewInstance } from "react-native";
import { TV_MODAL_FOCUS_RESTORE_MS } from "@/constants/Values";
import { useTrailers } from "@/hooks/useTrailers";
import { useTVOptionModal } from "@/hooks/useTVOptionModal";
import { tvOptionModalAtom } from "@/utils/atoms/tvOptionModal";
import { type Trailer, trailerLabels } from "@/utils/jellyfin/media/trailers";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { scaleSize } from "@/utils/scaleSize";
import { TVButton } from "./TVButton";

export interface TVTrailerButtonProps {
  item: BaseItemDto;
  disabled?: boolean;
}

/** Press plays the preferred trailer, holding select lists every one. */
export const TVTrailerButton: React.FC<TVTrailerButtonProps> = ({
  item,
  disabled,
}) => {
  const { t } = useTranslation();
  const { trailers, playTrailer, isDiscovering } = useTrailers(item);
  const { showOptions } = useTVOptionModal();
  const modalState = useAtomValue(tvOptionModalAtom);
  const buttonRef = useRef<ViewInstance | null>(null);
  const pickerOpenRef = useRef(false);
  const pickedRef = useRef<Trailer | null>(null);
  const pendingChooseRef = useRef(false);
  // A new playTrailer must not cancel the pending play below.
  const playTrailerRef = useRef(playTrailer);
  playTrailerRef.current = playTrailer;

  // Once the list's route has left the screen: play what was picked (the
  // player pushed from under a modal route is swallowed), or, dismissed,
  // hand the focus back, as Android TV focuses nothing after a modal closes.
  useEffect(() => {
    if (modalState || !pickerOpenRef.current) return;
    pickerOpenRef.current = false;
    const timer = setTimeout(() => {
      const picked = pickedRef.current;
      pickedRef.current = null;
      if (picked) playTrailerRef.current(picked);
      else requestTVFocus(buttonRef.current);
    }, TV_MODAL_FOCUS_RESTORE_MS);
    return () => clearTimeout(timer);
  }, [modalState]);

  const chooseTrailer = useCallback(() => {
    // The modal's options are a one-shot snapshot: open it once discovery
    // settles, rather than before the library trailer has had a chance to
    // join the list.
    if (isDiscovering) {
      pendingChooseRef.current = true;
      return;
    }
    // A trailer can vanish from under the deferred open, e.g. a metadata
    // refresh dropping it while the library lookup was pending; the button
    // is gone too by then, so a focus restore would have nothing to land on.
    if (trailers.length === 0) return;
    pickerOpenRef.current = true;
    pickedRef.current = null;
    const labels = trailerLabels(t, trailers);
    showOptions<Trailer>({
      title: t("item_card.choose_trailer"),
      options: trailers.map((trailer, i) => ({
        label: labels[i],
        value: trailer,
        selected: false,
      })),
      onSelect: (trailer) => {
        pickedRef.current = trailer;
      },
    });
  }, [trailers, showOptions, t, isDiscovering]);

  // Another modal taking over (the season list, shuffle's options) cancels a
  // long press still waiting on discovery, or the list would open over it.
  useEffect(() => {
    if (disabled || modalState) pendingChooseRef.current = false;
  }, [disabled, modalState]);

  useEffect(() => {
    if (!isDiscovering && pendingChooseRef.current) {
      pendingChooseRef.current = false;
      chooseTrailer();
    }
  }, [isDiscovering, chooseTrailer]);

  if (trailers.length === 0) return null;

  return (
    <TVButton
      onPress={() => playTrailer(trailers[0])}
      onLongPress={chooseTrailer}
      variant='glass'
      square
      disabled={disabled}
      accessibilityLabel={t("item_card.trailer_count", {
        count: trailers.length,
      })}
      refSetter={(ref) => {
        buttonRef.current = ref;
      }}
    >
      <Ionicons name='film-outline' size={scaleSize(28)} color='#FFFFFF' />
    </TVButton>
  );
};

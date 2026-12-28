import { useSetAtom } from "jotai";
import useRouter from "@/hooks/useAppRouter";
import { type TVConfirm, tvConfirmAtom } from "@/utils/atoms/tvConfirm";
import { TV_CONFIRM_ROUTE } from "@/utils/settings/routes";
import { armPressedOpener } from "@/utils/tvModalOpener";

/** Opens the question from a row's press, which takes the focus back after it. */
export const useTVConfirm = () => {
  const router = useRouter();
  const setConfirm = useSetAtom(tvConfirmAtom);
  return (confirm: TVConfirm) => {
    setConfirm(confirm);
    armPressedOpener();
    router.push(TV_CONFIRM_ROUTE);
  };
};

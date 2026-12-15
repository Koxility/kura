import { useQuery } from "@tanstack/react-query";
import { accountQuery, KURA_SCENE, statusQuery } from "../api";

/** Which background the person has: Kura's own ASCII scene, a scene from ascii.rest, or
 *  none. With none, every ASCII touch goes with it: the kanji, the pointer's dot, the text
 *  that writes itself in, the block progress bars. Before login, Kura's own. */
export type Scene = "kura" | "piece" | "off";

export function useScene(): Scene {
  const status = useQuery(statusQuery);
  const loggedIn = Boolean(status.data?.user);
  const account = useQuery({ ...accountQuery, enabled: loggedIn });
  const theme = account.data?.theme;
  if (!loggedIn || !theme) return "kura";
  if (!theme.ascii) return "off";
  return theme.ascii_piece === KURA_SCENE ? "kura" : "piece";
}

/** Whether ASCII touches show at all. */
export function useAscii(): boolean {
  return useScene() !== "off";
}

import { names, type PieceName } from "ascii.rest";

/** Whether ascii.rest has a piece of this name; every piece ships with Kura, each loaded
 *  only when it is shown. */
export const isPieceName = (name: string): name is PieceName =>
  (names as readonly string[]).includes(name);

/** The piece name in an ascii.rest link (`https://ascii.rest/aurora-fjord/`), or a bare
 *  name. `null` when it names no piece. */
export function pieceFromLink(text: string): PieceName | null {
  const trimmed = text.trim().toLowerCase();
  const path = trimmed.replace(/^https?:\/\//, "").replace(/^(www\.)?ascii\.rest/, "");
  const name = path.replace(/^[/#]+/, "").split(/[/?#]/)[0];
  return isPieceName(name) ? name : null;
}

/** "aurora-fjord" as "Aurora fjord". */
export const pieceTitle = (name: string) => {
  const words = name.replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

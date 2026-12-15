import { KURA_GLYPH } from "./glyph";

/** The kanji 蔵 as a small solid mark, in the current text colour. */
export function KuraMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="10 -870 986 986"
      aria-hidden="true"
      focusable="false"
    >
      <path d={KURA_GLYPH} transform="scale(1 -1)" fill="currentColor" />
    </svg>
  );
}

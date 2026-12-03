import { useLayoutEffect } from "react";
import { FONT_DEFAULT, fontScale, normalizeFontSize } from "../lib/font";
import { useStored } from "./useBoard";

// Layout effect so a saved size is in place before the first paint.
export function useFontSize() {
  const [fontSize, setFontSize] = useStored<number>("rgb.fontSize", FONT_DEFAULT, normalizeFontSize);
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--fs", String(fontScale(fontSize)));
  }, [fontSize]);
  return [fontSize, setFontSize] as const;
}

import { useEffect, useState, type ReactNode } from "react";
import { Theme } from "@astryxdesign/core/theme";
import { InternationalizationProvider } from "@astryxdesign/core";
import zhCN from "@astryxdesign/core/locales/zh-CN.generated.js";
import { evimedTheme } from "@/app/theme/generated/evimed";
import { useUiStore } from "@/lib/store";

const DARK_QUERY = "(prefers-color-scheme: dark)";

/** Applies the current theme to the document root. The "system" preference
 *  tracks the OS color scheme live, so an OS light/dark flip repaints the app
 *  without a reload. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const theme = useUiStore((s) => s.theme);
  const [systemMode, setSystemMode] = useState<"light" | "dark">(() =>
    theme === "system" && window.matchMedia(DARK_QUERY).matches ? "dark" : "light",
  );
  const mode = theme === "system" ? systemMode : theme;
  useEffect(() => {
    if (theme !== "system") {
      document.documentElement.dataset.theme = theme;
      return;
    }
    const media = window.matchMedia(DARK_QUERY);
    const apply = () => {
      const resolved = media.matches ? "dark" : "light";
      document.documentElement.dataset.theme = resolved;
      setSystemMode(resolved);
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);
  return (
    <InternationalizationProvider locale="zh-CN" messages={{ "zh-CN": zhCN }}>
      <Theme theme={evimedTheme} mode={mode}>{children}</Theme>
    </InternationalizationProvider>
  );
}

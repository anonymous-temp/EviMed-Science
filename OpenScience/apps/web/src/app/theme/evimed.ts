import { defineTheme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral";
import { astryxThemeTokens } from "@evimed/design-tokens/astryx";
import { FONT_STACKS } from "@evimed/design-tokens";

function fontRole(stack: string) {
  const comma = stack.indexOf(",");
  return { family: stack.slice(0, comma).trim().replace(/^"|"$/g, ""), fallbacks: stack.slice(comma + 1).trim() };
}

// The public upstream theme compiler derives the runtime and stylesheet from
// the same product table as Tailwind, the native conversation and the charts.
export const evimedTheme = defineTheme({
  name: "evimed",
  extends: neutralTheme,
  // Upstream's touch adaptation regenerates typography from these roles.
  // Declare the product fonts here too, so a phone cannot fall back to Figtree.
  typography: {
    body: fontRole(FONT_STACKS.sans),
    heading: fontRole(FONT_STACKS.sans),
    code: fontRole(FONT_STACKS.mono),
  },
  tokens: astryxThemeTokens(),
});

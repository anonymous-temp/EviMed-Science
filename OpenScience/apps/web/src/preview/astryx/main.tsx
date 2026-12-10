import React from "react";
import ReactDOM from "react-dom/client";
import { InternationalizationProvider } from "@astryxdesign/core";
import zhCN from "@astryxdesign/core/locales/zh-CN.generated.js";
import "@fontsource/inter/400.css";
import "@fontsource/inter/600.css";
import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
import "@astryxdesign/theme-neutral/theme.css";
import "@astryxdesign/theme-butter/theme.css";
import "@astryxdesign/theme-chocolate/theme.css";
import "@astryxdesign/theme-matcha/theme.css";
import "@astryxdesign/theme-stone/theme.css";
import "@astryxdesign/theme-gothic/theme.css";
import "@astryxdesign/theme-y2k/theme.css";
import { AstryxPreview } from "./AstryxPreview";
import "./preview.css";

// This independent document owns its reset and theme. The production app does
// not import this entry, so trying upstream styles cannot change its cascade.
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <InternationalizationProvider locale="zh-CN" messages={{ "zh-CN": zhCN }}>
      <AstryxPreview />
    </InternationalizationProvider>
  </React.StrictMode>,
);

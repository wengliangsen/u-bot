import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import { initPalette } from "@/lib/palette";
/* Self-hosted fonts, no CDN (console must render identically offline):
   Space Grotesk display Latin/digits, JetBrains Mono code, and Noto
   Sans SC Variable (思源黑体, OFL-1.1) for Chinese — unicode-range
   slices load on demand, font-display: swap, weight 100-900. */
import "@fontsource/space-grotesk/600.css";
import "@fontsource/space-grotesk/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
import "./styles/noto-sans-sc.css";
import "./styles/index.css";
import "./styles.css";

initPalette();

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}

createRoot(rootEl).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);

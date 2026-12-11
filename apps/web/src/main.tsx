import { createRoot } from "react-dom/client";
import { App } from "./App";

const root = document.getElementById("root");
if (!root) throw new Error("Talus shell is missing #root");
createRoot(root).render(<App />);

if (typeof window !== "undefined" && "serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      // Non-HTTPS LAN or restricted headless test environments skip registration quietly.
    });
  });
}

import { QueryClientProvider } from "@tanstack/react-query";
import { Provider as JotaiProvider } from "jotai";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { createTalusQueryClient } from "./lib/queries";

const queryClient = createTalusQueryClient();
const root = document.getElementById("root");
if (!root) throw new Error("Talus shell is missing #root");

createRoot(root).render(
  <QueryClientProvider client={queryClient}>
    <JotaiProvider>
      <App />
    </JotaiProvider>
  </QueryClientProvider>,
);

if (typeof window !== "undefined" && "serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      // Non-HTTPS LAN or restricted headless test environments skip registration quietly.
    });
  });
}

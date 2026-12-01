import { createRoot } from "react-dom/client";
import { App } from "./App";

const root = document.getElementById("root");
if (!root) throw new Error("Talus shell is missing #root");
createRoot(root).render(<App />);

import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./App.css";

// Serve Excalidraw fonts from the bundled public/fonts/ instead of its
// esm.sh CDN fallback, so the app works fully offline.
(window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = "/";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";

// A static mode check: production builds drop the branch and the QA mock chunk with it.
const ready = import.meta.env.MODE === "qa" ? import("./qa/install").then((m) => m.installQaMocks()) : Promise.resolve();

ready.then(() => {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
});

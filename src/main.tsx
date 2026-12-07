import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { AppCrash, ErrorBoundary } from "./components/ErrorBoundary";

// WebKit before Safari 17.5 ignores @starting-style; styles.css gives it keyframe enters instead.
if (!("CSSStartingStyleRule" in window)) document.documentElement.classList.add("no-starting-style");

// A static mode check: production builds drop the branch and the QA mock chunk with it.
const ready = import.meta.env.MODE === "qa" ? import("./qa/install").then((m) => m.installQaMocks()) : Promise.resolve();

ready.then(() => {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <ErrorBoundary fallback={(error, retry) => <AppCrash error={error} retry={retry} />}>
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  );
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { createHandlers, dispatch } from "./handlers";

// What each imported Tauri API calls under the hood. A new import fails the test until it is mapped and mocked.
const API_COMMANDS: Record<string, Record<string, string | null>> = {
  "@tauri-apps/api/core": { invoke: null, Channel: null },
  "@tauri-apps/api/event": { listen: null },
  "@tauri-apps/api/app": { getVersion: "plugin:app|version" },
  "@tauri-apps/api/webview": { getCurrentWebview: "plugin:webview|set_webview_zoom" },
  "@tauri-apps/plugin-dialog": { open: "plugin:dialog|open" },
  "@tauri-apps/plugin-opener": { openUrl: "plugin:opener|open_url" },
};

// Every app source except tests and this mock folder, as text.
const files = Object.values(
  import.meta.glob<string>(["../**/*.{ts,tsx}", "!../**/*.test.{ts,tsx}", "!./**"], { query: "?raw", import: "default", eager: true }),
);
const handlers = createHandlers({ kind: "synthetic", root: "/r", repos: [], unwatched: [] });

describe("QA mock commands", () => {
  afterEach(() => vi.restoreAllMocks());

  it("handles every invoke command the app sends", () => {
    const used = new Set(files.flatMap((src) => [...src.matchAll(/invoke(?:<[^(]*>)?\(\s*"([^"]+)"/g)].map((m) => m[1])));
    expect(used.size).toBeGreaterThan(10);
    for (const cmd of used) expect(handlers, cmd).toHaveProperty([cmd]);
  });

  it("handles the commands behind every Tauri API the app imports", () => {
    for (const src of files) {
      for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*"(@tauri-apps\/[^"]+)"/g)) {
        const names = m[1].split(",").map((s) => s.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]).filter(Boolean);
        for (const name of names) {
          if (/^[A-Z]/.test(name) && !(name in (API_COMMANDS[m[2]] ?? {})) && m[1].includes(`type ${name}`)) continue;
          expect(API_COMMANDS[m[2]], `${m[2]} ${name}`).toHaveProperty([name]);
          const cmd = API_COMMANDS[m[2]][name];
          if (cmd) expect(handlers, cmd).toHaveProperty([cmd]);
        }
      }
    }
  });

  it("logs a console error and rejects an unknown command", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(dispatch(handlers, "no_such_command", {})).rejects.toMatch("no_such_command");
    expect(err).toHaveBeenCalled();
  });
});

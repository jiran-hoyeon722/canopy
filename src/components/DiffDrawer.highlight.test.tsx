// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HighlightRequest } from "../lib/highlight";
import { packTokens } from "../lib/tokens";

const calls = vi.hoisted(() => ({ sides: [] as unknown[][], tokenize: [] as HighlightRequest[], signals: [] as (AbortSignal | undefined)[], hold: false }));

vi.mock("../lib/git", async (orig) => ({
  ...(await orig<typeof import("../lib/git")>()),
  diffSides: (...args: unknown[]) => {
    calls.sides.push(args);
    return Promise.resolve({ old: "const a = 1;\n", new: "const a = 2;\n" });
  },
  editorTheme: (app: string) =>
    Promise.resolve({ app, installed: app === "code", setting: "Dark Modern", label: "Dark Modern", theme: app === "code" ? { name: "x", tokenColors: [] } : null, problem: null, fontFamily: "D2Coding", fontSize: 14, fontLigatures: true }),
}));

vi.mock("../lib/highlight", async (orig) => ({
  ...(await orig<typeof import("../lib/highlight")>()),
  tokenize: (req: Omit<HighlightRequest, "id">, signal?: AbortSignal) => {
    calls.tokenize.push(req as HighlightRequest);
    calls.signals.push(signal);
    if (calls.hold) return new Promise(() => {});
    return Promise.resolve({ id: 1, ok: true, fg: "#cccccc", docs: req.docs.map((d) => d && packTokens(d.want.map(() => [{ length: 5, color: "#569cd6", style: 0 }, { length: 5, color: "#cccccc", style: 0 }, { length: 2, color: "#b5cea8", style: 2 }]))) });
  },
}));

const { DiffDrawer } = await import("./DiffDrawer");

const req = {
  repoName: "sample", range: "aaa", path: "src/a.ts",
  source: { repo: "/r", sha: "abcd1234", compareTo: null },
  files: [{ path: "src/a.ts", oldPath: null, status: "M", additions: 1, deletions: 1, binary: false, truncated: false, missing: false, patch: "@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\n" }],
};

afterEach(cleanup);

describe("DiffDrawer highlighting", () => {
  it("shows plain text first, then the theme's tokens from the full file", async () => {
    const { container } = render(<DiffDrawer req={req} onClose={() => {}} />);
    expect(screen.getByText("const a = 2;")).toBeTruthy();
    expect(container.querySelector(".diff.holding"), "laid out but hidden until the editor font is known").toBeTruthy();
    await waitFor(() => expect(container.querySelector(".diff.hl")).toBeTruthy());
    expect(container.querySelector(".diff.holding")).toBeNull();
    expect(calls.sides[0]).toEqual(["/r", "abcd1234", null, "src/a.ts", null]);
    const sent = calls.tokenize[0];
    expect(sent.lang).toBe("typescript");
    expect(sent.docs.map((d) => d?.code)).toEqual(["const a = 1;", "const a = 2;"]);
    const spans = [...container.querySelectorAll<HTMLElement>(".ln.add .code span")];
    expect(spans.map((s) => s.textContent).join("")).toBe("const a = 2;");
    expect(spans[0].style.color).toBe("rgb(86, 156, 214)");
    expect(spans[2].style.fontWeight).toBe("bold");

    const diff = container.querySelector<HTMLElement>(".diff")!;
    expect(diff.classList.contains("editor-font")).toBe(true);
    expect(diff.style.getPropertyValue("--code-font")).toBe("D2Coding, var(--mono)");
    expect(diff.style.getPropertyValue("--code-size")).toBe("14px");
  });

  it("cancels the job of a file the user has left", async () => {
    calls.hold = true;
    const files = [{ ...req.files[0], path: "src/big.ts" }, { ...req.files[0], path: "src/next.ts" }];
    render(<DiffDrawer req={{ ...req, path: "src/big.ts", files }} onClose={() => {}} />);
    await waitFor(() => expect(calls.tokenize[calls.tokenize.length - 1]?.docs[0]).toBeTruthy());
    const first = calls.signals[calls.signals.length - 1]!;
    expect(first.aborted).toBe(false);
    fireEvent.click(screen.getByTitle("src/next.ts"));
    expect(first.aborted).toBe(true);
    calls.hold = false;
  });

  it("stays plain for files it has no grammar for", async () => {
    const { container } = render(<DiffDrawer req={{ ...req, path: "LICENSE", files: [{ ...req.files[0], path: "LICENSE" }] }} onClose={() => {}} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.querySelector(".diff.hl")).toBeNull();
    expect(screen.getByText("const a = 2;")).toBeTruthy();
  });
});

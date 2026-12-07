import { describe, expect, it, vi } from "vitest";

const opened = vi.hoisted(() => [] as string[]);
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async (u: string) => void opened.push(u)) }));

import { commitLink, compareLabel, compareLink, branchCompareLink, hostLabel, isSafeWebLink, openRepoLabel, openWebLink, webBranch, webHost } from "./weblinks";

const GH = "https://github.com/me/repo";
const GL = "https://gitlab.com/group/sub/repo";
const BB = "https://bitbucket.org/team/repo";
const OTHER = "https://git.example.com:8443/team/repo";

describe("web links", () => {
  it("names the host the remote lives on", () => {
    expect([GH, GL, BB, OTHER, "https://github.example.com/a/b", "https://gitlab.corp.io/a/b"].map(webHost))
      .toEqual(["github", "gitlab", "bitbucket", "other", "github", "gitlab"]);
    expect([GH, GL, BB, OTHER].map(hostLabel)).toEqual(["GitHub", "GitLab", "Bitbucket", "웹"]);
    expect(openRepoLabel(GH)).toBe("GitHub에서 열기");
    expect(openRepoLabel(OTHER)).toBe("웹에서 열기");
    expect(compareLabel(GH)).toBe("브랜치 비교·PR 만들기");
    expect(compareLabel(GL)).toBe("브랜치 비교·MR 만들기");
  });

  it("builds each host's commit page", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    expect(commitLink(GH, sha)).toBe(`${GH}/commit/${sha}`);
    expect(commitLink(GL, sha)).toBe(`${GL}/-/commit/${sha}`);
    expect(commitLink(BB, sha)).toBe(`${BB}/commits/${sha}`);
    expect(commitLink(`${OTHER}/`, sha)).toBe(`${OTHER}/commit/${sha}`);
  });

  it("builds each host's compare page and hides it for an unknown host", () => {
    expect(compareLink(GH, "feat/x y#1")).toBe(`${GH}/compare/feat/x%20y%231?expand=1`);
    expect(compareLink(GL, "feat/x")).toBe(`${GL}/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat%2Fx`);
    expect(compareLink(BB, "feat/x")).toBe(`${BB}/pull-requests/new?source=feat%2Fx&t=1`);
    expect(compareLink(OTHER, "feat/x")).toBeNull();
    expect(compareLink(GH, "HEAD")).toBeNull();
  });

  it("maps a pill to the branch the remote knows", () => {
    expect(webBranch("feat/x", "branch")).toBe("feat/x");
    expect(webBranch("origin/feat/x", "remote")).toBe("feat/x");
    expect(webBranch("upstream/feat/x", "remote")).toBeNull();
    expect(webBranch("origin/HEAD", "remote")).toBeNull();
    expect(webBranch("v1.0", "tag")).toBeNull();
    expect(webBranch("upstream/feat/x", "remote", "upstream")).toBe("feat/x");
    expect(webBranch("origin/feat/x", "remote", "upstream")).toBeNull();
    expect(webBranch("upstream/HEAD", "remote", "upstream")).toBeNull();
  });

  it("offers no compare page for the default branch", () => {
    expect(branchCompareLink(GH, "main")).toBeNull();
    expect(branchCompareLink(GH, "master")).toBeNull();
    expect(branchCompareLink(GH, "feat/x")).toBe(`${GH}/compare/feat/x?expand=1`);
    expect(branchCompareLink(GL, "develop", "develop")).toBeNull();
    expect(branchCompareLink(GH, "main", "develop")).toBe(`${GH}/compare/main?expand=1`);
  });

  it("opens only https pages on a known host or the remote's own host", async () => {
    expect(isSafeWebLink(`${GH}/commit/abc`, GH)).toBe(true);
    expect(isSafeWebLink(`${OTHER}/commit/abc`, OTHER)).toBe(true);
    expect(isSafeWebLink("https://git.example.com/team/repo", OTHER)).toBe(false);
    expect(isSafeWebLink("http://github.com/me/repo", GH)).toBe(false);
    expect(isSafeWebLink("https://evil.example.com/x", GH)).toBe(false);
    expect(isSafeWebLink("https://u:p@github.com/me/repo", GH)).toBe(false);
    expect(isSafeWebLink("javascript:alert(1)", GH)).toBe(false);
    expect(isSafeWebLink("file:///etc/passwd", "file:///etc")).toBe(false);
    await expect(openWebLink("https://evil.example.com/x", GH)).rejects.toThrow();
    await openWebLink(`${GH}/compare/main?expand=1`, GH);
    expect(opened).toEqual([`${GH}/compare/main?expand=1`]);
  });
});

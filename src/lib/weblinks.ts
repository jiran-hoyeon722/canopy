import { openUrl } from "@tauri-apps/plugin-opener";

export type WebHost = "github" | "gitlab" | "bitbucket" | "other";

const KNOWN_HOSTS = ["github.com", "gitlab.com", "bitbucket.org"];

const parse = (url: string) => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};

// Self-hosted GitHub Enterprise and GitLab usually live on a github.* / gitlab.* host and keep the same paths.
export function webHost(webUrl: string): WebHost {
  const host = parse(webUrl)?.hostname ?? "";
  if (host === "github.com" || host.startsWith("github.")) return "github";
  if (host === "gitlab.com" || host.startsWith("gitlab.")) return "gitlab";
  if (host === "bitbucket.org") return "bitbucket";
  return "other";
}

export const hostLabel = (webUrl: string) => ({ github: "GitHub", gitlab: "GitLab", bitbucket: "Bitbucket", other: "웹" })[webHost(webUrl)];

export const openRepoLabel = (webUrl: string) => `${hostLabel(webUrl)}에서 열기`;

export function compareLabel(webUrl: string) {
  const host = webHost(webUrl);
  return host === "gitlab" ? "브랜치 비교·MR 만들기" : "브랜치 비교·PR 만들기";
}

const base = (webUrl: string) => webUrl.replace(/\/+$/, "");
// A branch's slashes stay path separators; everything else in each segment is escaped.
const branchPath = (branch: string) => branch.split("/").map(encodeURIComponent).join("/");

export function commitLink(webUrl: string, sha: string) {
  const path = { github: "commit", gitlab: "-/commit", bitbucket: "commits", other: "commit" }[webHost(webUrl)];
  return `${base(webUrl)}/${path}/${encodeURIComponent(sha)}`;
}

// The page that compares a branch with the default branch and offers to open a pull (merge) request from it.
// Unknown hosts have no path that is known to work, so they get none.
export function compareLink(webUrl: string, branch: string): string | null {
  if (!branch || branch === "HEAD") return null;
  const b = base(webUrl);
  switch (webHost(webUrl)) {
    case "github":
      return `${b}/compare/${branchPath(branch)}?expand=1`;
    case "gitlab":
      return `${b}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(branch)}`;
    case "bitbucket":
      return `${b}/pull-requests/new?source=${encodeURIComponent(branch)}&t=1`;
    default:
      return null;
  }
}

// The branch a pill names on the remote web links point at: a local branch as is, that remote's branch without `<remote>/`.
export function webBranch(name: string, kind: "branch" | "remote" | "tag", remote = "origin"): string | null {
  if (kind === "branch") return name;
  const prefix = `${remote}/`;
  if (kind === "remote" && name.startsWith(prefix) && name !== `${prefix}HEAD`) return name.slice(prefix.length);
  return null;
}

// Comparing the default branch with itself is an empty page (GitHub) or a request from a branch into itself (GitLab,
// Bitbucket). Without the remote's HEAD the usual default names stand in.
export const isDefaultBranch = (branch: string, defaultBranch?: string) =>
  defaultBranch ? branch === defaultBranch : branch === "main" || branch === "master";

export function branchCompareLink(webUrl: string, branch: string, defaultBranch?: string): string | null {
  return isDefaultBranch(branch, defaultBranch) ? null : compareLink(webUrl, branch);
}

// Only https pages on a known host or on the repo's own remote host are opened; the url comes from a repo's config.
export function isSafeWebLink(url: string, webUrl: string): boolean {
  const u = parse(url);
  const own = parse(webUrl);
  if (!u || !own || u.protocol !== "https:" || own.protocol !== "https:" || u.username || u.password) return false;
  return KNOWN_HOSTS.includes(u.hostname) || u.host === own.host;
}

export async function openWebLink(url: string, webUrl: string) {
  if (!isSafeWebLink(url, webUrl)) throw new Error("열 수 없는 주소입니다");
  await openUrl(url);
}

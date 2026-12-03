#!/usr/bin/env node
// Reads real repos READ-ONLY into .qa/fixtures.json for `pnpm dev:mock`. Mirrors src-tauri/src/git.rs (scan, status, log) and
// never runs fetch or anything that writes; GIT_OPTIONAL_LOCKS=0 keeps status from refreshing the index.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SKIP_DIRS = ["node_modules", "target", "dist", "build", "Library", "vendor"];
const FORMAT = "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%D%x1e";
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function usage(msg) {
  if (msg) console.error(msg);
  console.error("사용법: node scripts/snapshot-fixtures.mjs <폴더> [--out .qa/fixtures.json] [--limit 200] [--depth 2]");
  process.exit(1);
}

const args = process.argv.slice(2);
const opts = { out: join(projectRoot, ".qa", "fixtures.json"), limit: 200, depth: 2 };
let root;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--out") opts.out = resolve(args[++i] ?? usage("--out 값이 없습니다"));
  else if (a === "--limit") opts.limit = Number(args[++i]);
  else if (a === "--depth") opts.depth = Number(args[++i]);
  else if (a === "-h" || a === "--help") usage();
  else if (!root) root = resolve(a.replace(/^~(?=$|\/)/, process.env.HOME ?? "~"));
  else usage(`알 수 없는 인자: ${a}`);
}
if (!root) usage("폴더를 지정하세요.");
if (!existsSync(root) || !statSync(root).isDirectory()) usage(`폴더가 없습니다: ${root}`);
if (!(opts.limit >= 1 && opts.limit <= 5000) || !(opts.depth >= 0)) usage("--limit은 1~5000, --depth는 0 이상이어야 합니다.");

function git(repo, args) {
  return execFileSync("git", [
    "-C", repo,
    "-c", "core.quotepath=false", "-c", "color.ui=false", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
    ...args,
  ], { env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

function walk(dir, depth, found) {
  if (existsSync(join(dir, ".git"))) found.push({ path: dir, name: dir.split("/").pop() ?? dir });
  if (depth === 0) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith(".") || SKIP_DIRS.includes(e.name) || !e.isDirectory()) continue;
    walk(join(dir, e.name), depth - 1, found);
  }
}

function parseStatus(out) {
  const st = { head: null, branch: null, ab: null, uncommitted: 0 };
  for (const line of out.split("\n").filter(Boolean)) {
    if (!line.startsWith("# ")) {
      st.uncommitted++;
      continue;
    }
    const h = line.slice(2);
    if (h.startsWith("branch.oid ")) st.head = h.slice(11) === "(initial)" ? null : h.slice(11);
    else if (h.startsWith("branch.head ")) st.branch = h.slice(12) === "(detached)" ? null : h.slice(12);
    else if (h.startsWith("branch.ab ")) {
      const [a, b] = h.slice(10).split(" ");
      st.ab = [Number(a.slice(1)), Number(b.slice(1))];
    }
  }
  return st;
}

function parseRefs(decoration, branch) {
  const refs = [];
  for (let part of decoration.split(", ").map((s) => s.trim()).filter(Boolean)) {
    part = part.replace(/^HEAD -> /, "");
    let name, kind;
    if (part.startsWith("tag: refs/tags/")) [name, kind] = [part.slice(15), "tag"];
    else if (part.startsWith("refs/heads/")) [name, kind] = [part.slice(11), "local"];
    else if (part.startsWith("refs/remotes/")) {
      if (part.endsWith("/HEAD")) continue;
      [name, kind] = [part.slice(13), "remote"];
    } else continue;
    refs.push({ name, kind, isHead: kind === "local" && name === branch });
  }
  return refs;
}

function readRepo(path) {
  let st;
  try {
    st = parseStatus(git(path, ["status", "--porcelain=v2", "--branch", "--ahead-behind"]));
  } catch {
    const read = (a) => { try { return git(path, a).trim() || null; } catch { return null; } };
    st = { head: read(["rev-parse", "--verify", "-q", "HEAD"]), branch: read(["symbolic-ref", "--short", "-q", "HEAD"]), ab: null, uncommitted: 0 };
  }
  const args = ["log", "--branches", "--remotes", "--tags", "--date-order", "--decorate=full", `-n${opts.limit}`, FORMAT];
  if (st.head) args.push("HEAD");
  let raw = "";
  try {
    raw = git(path, args);
  } catch {
    raw = "";
  }
  const commits = raw.split("\x1e").map((r) => r.replace(/^\n+/, "")).filter(Boolean).flatMap((r) => {
    const f = r.split("\x1f");
    if (f.length < 7) return [];
    return [{ sha: f[0], parents: f[1].split(/\s+/).filter(Boolean), author: f[2], email: f[3], time: Number(f[4]) || 0, subject: f[5], refs: parseRefs(f[6].trimEnd(), st.branch) }];
  });
  return { head: st.head, branch: st.branch, uncommitted: st.uncommitted, fingerprint: "", ahead: st.ab?.[0] ?? null, behind: st.ab?.[1] ?? null, commits };
}

const found = [];
walk(root, opts.depth, found);
found.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
const repos = found.map((r) => {
  try {
    return { ...r, log: readRepo(r.path) };
  } catch (e) {
    return { ...r, log: null, error: String(e.stderr || e.message || e).trim() };
  }
});
mkdirSync(dirname(opts.out), { recursive: true });
writeFileSync(opts.out, JSON.stringify({ version: 1, root, createdAt: new Date().toISOString(), repos }));
const commits = repos.reduce((n, r) => n + (r.log?.commits.length ?? 0), 0);
console.log(`레포 ${repos.length}개, 커밋 ${commits}개를 ${opts.out} 에 저장했습니다.`);

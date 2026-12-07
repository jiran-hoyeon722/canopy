import { describe, expect, it } from "vitest";
import { DETACHED, diffLogs, hasChange, logKey } from "./logdiff";
import { commit, repoLog } from "./fixtures";

const main = { name: "main", kind: "local" as const, isHead: true };
const originMain = { name: "origin/main", kind: "remote" as const, isHead: false };

describe("logKey", () => {
  it("is equal for logs that render the same", () => {
    const a = repoLog([commit("b", ["a"], 2, [main]), commit("a", [], 1)]);
    const b = repoLog([commit("b", ["a"], 2, [main]), commit("a", [], 1)]);
    expect(logKey(a)).toBe(logKey(b));
  });

  it("changes with the uncommitted count, a moved ref or a new tip", () => {
    const base = repoLog([commit("b", ["a"], 2, [main]), commit("a", [], 1, [originMain])]);
    expect(logKey({ ...base, uncommitted: 3 })).not.toBe(logKey(base));
    const moved = repoLog([commit("b", ["a"], 2, [main, originMain]), commit("a", [], 1)], { fingerprint: base.fingerprint });
    expect(logKey(moved)).not.toBe(logKey(base));
    expect(logKey(repoLog([commit("c", ["b"], 3), ...base.commits]))).not.toBe(logKey(base));
  });

  it("changes when only the remote's web page does (`git remote set-url` moves no ref)", () => {
    const base = repoLog([commit("a", [], 1, [main])]);
    const web = { ...base, webUrl: "https://github.com/me/repo" };
    expect(logKey(web)).not.toBe(logKey(base));
    expect(logKey({ ...web, webUrl: "https://gitlab.com/me/repo" })).not.toBe(logKey(web));
    expect(logKey({ ...web, defaultBranch: "main" })).not.toBe(logKey(web));
  });
});

describe("diffLogs", () => {
  const prev = repoLog([commit("b", ["a"], 2, [main, originMain]), commit("a", [], 1)]);

  it("lists commits that are new", () => {
    const next = repoLog([commit("d", ["c"], 4, [main]), commit("c", ["b"], 3), commit("b", ["a"], 2, [originMain]), commit("a", [], 1)]);
    const ch = diffLogs(prev, next);
    expect(ch.added).toEqual(["d", "c"]);
    expect(ch.rewritten).toBe(false);
    expect(ch.branchFrom).toBeNull();
    expect(ch.movedRefs).toEqual(["main"]);
    expect(hasChange(ch)).toBe(true);
  });

  it("reports a checkout as a branch change, detached HEAD included", () => {
    const next = repoLog(prev.commits, { branch: "feat" });
    expect(diffLogs(prev, next).branchFrom).toBe("main");
    expect(diffLogs(repoLog(prev.commits, { branch: null }), prev).branchFrom).toBe(DETACHED);
  });

  it("flags a rewrite when the old HEAD left the history", () => {
    const amended = repoLog([commit("b2", ["a"], 3, [main]), commit("a", [], 1)]);
    expect(diffLogs(prev, amended).rewritten).toBe(true);
    const forward = repoLog([commit("c", ["b"], 3, [main]), ...prev.commits]);
    expect(diffLogs(prev, forward).rewritten).toBe(false);
  });

  it("flags a rewrite of a pushed commit even though origin/<branch> keeps the old tip in the log", () => {
    const amended = repoLog([commit("b2", ["a"], 3, [main]), commit("b", ["a"], 2, [originMain]), commit("a", [], 1)], { head: "b2" });
    expect(diffLogs(prev, amended).rewritten).toBe(true);
    const ahead = repoLog([commit("c", ["b"], 3, [main]), commit("b", ["a"], 2, [originMain]), commit("a", [], 1)], { head: "c" });
    expect(diffLogs(prev, ahead).rewritten).toBe(false);
  });

  it("does not flag a rewrite when a path filter hides the new HEAD", () => {
    // `git log -- <path>`: an ordinary commit y that touches other files is not in the log, so it cannot be walked.
    const filtered = repoLog([commit("x", ["a"], 2, [main, originMain]), commit("a", [], 1)], { head: "x" });
    const next = repoLog([commit("x", ["a"], 2, [originMain]), commit("a", [], 1)], { head: "y" });
    expect(diffLogs(filtered, next).rewritten).toBe(false);
    // Still a rewrite when the old HEAD left the filtered log as well.
    const gone = repoLog([commit("a", [], 1, [originMain])], { head: "y" });
    expect(diffLogs(filtered, gone).rewritten).toBe(true);
  });

  it("flags a rewrite when a fetch force-moves a remote branch while HEAD stays put", () => {
    const base = repoLog([commit("x", ["a"], 3, [originMain]), commit("b", ["a"], 2, [main]), commit("a", [], 1)], { head: "b" });
    const forced = repoLog([commit("y", ["a"], 4, [originMain]), commit("b", ["a"], 2, [main]), commit("a", [], 1)], { head: "b" });
    const ch = diffLogs(base, forced);
    expect(ch.rewritten).toBe(true);
    expect(ch.movedRefs).toEqual(["origin/main"]);
  });

  it("does not call a deleted branch or a fast-forwarded remote a rewrite", () => {
    const feat = { name: "feat", kind: "local" as const, isHead: false };
    const base = repoLog([commit("f", ["b"], 3, [feat]), commit("b", ["a"], 2, [main, originMain]), commit("a", [], 1)], { head: "b" });
    const deleted = repoLog([commit("b", ["a"], 2, [main, originMain]), commit("a", [], 1)], { head: "b" });
    expect(diffLogs(base, deleted).rewritten).toBe(false);
    const ff = repoLog([commit("c", ["b"], 4, [originMain]), commit("b", ["a"], 2, [main]), commit("a", [], 1)], { head: "b" });
    expect(diffLogs(prev, ff).rewritten).toBe(false);
  });

  it("does not call a checkout away from a detached HEAD outside the new window a rewrite", () => {
    // HEAD sat on an old tag; the log after `checkout main` is a window of newer commits that no longer holds it.
    const tag = { name: "v0.1", kind: "tag" as const, isHead: false };
    const detached = repoLog([commit("old", [], 1, [tag])], { branch: null, head: "old" });
    const back = repoLog([commit("n2", ["n1"], 10, [main]), commit("n1", ["x"], 9)]);
    const ch = diffLogs(detached, back);
    expect(ch.branchFrom).toBe(DETACHED);
    expect(ch.rewritten).toBe(false);
  });

  it("does not call checkout plus deleting the old branch in one batch a rewrite", () => {
    const feat = { name: "feat", kind: "local" as const, isHead: true };
    const onFeat = repoLog([commit("f", ["b"], 3, [feat]), commit("b", ["a"], 2, [{ ...main, isHead: false }]), commit("a", [], 1)], { branch: "feat", head: "f" });
    const onMain = repoLog([commit("b", ["a"], 2, [main]), commit("a", [], 1)], { head: "b" });
    expect(diffLogs(onFeat, onMain).rewritten).toBe(false);
  });

  it("does not call a remote fast-forwarded past the window a rewrite", () => {
    const base = repoLog([commit("b", ["a"], 2, [main, originMain]), commit("a", [], 1)], { head: "b" });
    // origin/main jumped so far ahead that b and a dropped out of the window; HEAD (b) is outside it too.
    const far = repoLog([commit("z2", ["z1"], 500, [originMain]), commit("z1", ["y"], 499)], { head: "b" });
    expect(diffLogs(base, far).rewritten).toBe(false);
  });

  it("finds nothing when nothing moved", () => {
    expect(hasChange(diffLogs(prev, repoLog(prev.commits)))).toBe(false);
  });
});

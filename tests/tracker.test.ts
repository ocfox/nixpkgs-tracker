import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ALL_BRANCHES,
  DEFAULT_BRANCHES,
  HttpError,
  buildCompareUrl,
  errorMessage,
  getReleaseBranches,
  parsePrInput,
  parseSavedBranches,
  resolveBranches,
} from "../src/tracker.ts";

describe("parsePrInput", () => {
  it("accepts bare numbers and #number", () => {
    assert.equal(parsePrInput("512987"), "512987");
    assert.equal(parsePrInput("  #512987 "), "512987");
  });

  it("extracts PR number from GitHub URLs", () => {
    assert.equal(
      parsePrInput("https://github.com/NixOS/nixpkgs/pull/512987"),
      "512987",
    );
    assert.equal(
      parsePrInput("https://github.com/NixOS/nixpkgs/pull/512987/files#diff"),
      "512987",
    );
  });

  it("rejects empty or invalid input", () => {
    assert.equal(parsePrInput(""), null);
    assert.equal(parsePrInput("   "), null);
    assert.equal(parsePrInput("abc"), null);
    assert.equal(parsePrInput("https://github.com/NixOS/nixpkgs/issues/123"), null);
  });
});

describe("parseSavedBranches", () => {
  it("falls back to default branches when empty or invalid", () => {
    assert.deepEqual([...parseSavedBranches(null)], [...DEFAULT_BRANCHES]);
    assert.deepEqual([...parseSavedBranches("not-json")], [...DEFAULT_BRANCHES]);
    assert.deepEqual([...parseSavedBranches("{}")], [...DEFAULT_BRANCHES]);
    assert.deepEqual([...parseSavedBranches("[]")], [...DEFAULT_BRANCHES]);
  });

  it("filters out retired or unknown branches", () => {
    const activeRelease = ALL_BRANCHES.find((b) => /^nixos-\d{2}\.\d{2}$/.test(b));
    assert.ok(activeRelease, "ALL_BRANCHES should contain at least one release branch");

    assert.deepEqual(
      [...parseSavedBranches('["nixos-20.09"]')],
      [...DEFAULT_BRANCHES],
    );
    assert.deepEqual(
      [...parseSavedBranches(JSON.stringify(["nixos-20.09", activeRelease, "master"]))],
      [activeRelease, "master"],
    );
  });

  it("includes at least one nixos-XX.YY release branch and pairs the latest with -small", () => {
    const releases = ALL_BRANCHES.filter((b) => /^nixos-\d{2}\.\d{2}$/.test(b));
    assert.ok(releases.length > 0);
    const latest = releases.at(-1)!;
    assert.ok((ALL_BRANCHES as readonly string[]).includes(`${latest}-small`));
    assert.ok(!ALL_BRANCHES.includes("nixos-20.09" as never));
  });
});

describe("getReleaseBranches", () => {
  it("expands release-XX.YY to release + channel branches", () => {
    assert.deepEqual(getReleaseBranches("release-26.11"), [
      "release-26.11",
      "nixos-26.11-small",
      "nixpkgs-26.11",
      "nixos-26.11",
    ]);
  });

  it("expands staging-next-XX.YY and staging-XX.YY", () => {
    assert.deepEqual(getReleaseBranches("staging-next-26.11"), [
      "staging-next-26.11",
      "release-26.11",
      "nixos-26.11-small",
      "nixpkgs-26.11",
      "nixos-26.11",
    ]);
    assert.deepEqual(getReleaseBranches("staging-26.11"), [
      "staging-26.11",
      "staging-next-26.11",
      "release-26.11",
      "nixos-26.11-small",
      "nixpkgs-26.11",
      "nixos-26.11",
    ]);
  });

  it("handles non-numeric release-* branches and non-release bases", () => {
    assert.deepEqual(getReleaseBranches("release-custom"), ["release-custom"]);
    assert.equal(getReleaseBranches("master"), null);
    assert.equal(getReleaseBranches("staging-next"), null);
  });
});

describe("resolveBranches", () => {
  it("uses selected branches in ALL_BRANCHES order for master PRs", () => {
    const selected = new Set(["nixos-unstable", "master"]);
    assert.deepEqual(resolveBranches("master", selected), [
      "master",
      "nixos-unstable",
    ]);
  });

  it("does not inject rebased topic branches like python-updates", () => {
    const selected = new Set(["staging", "nixos-unstable"]);
    assert.deepEqual(resolveBranches("python-updates", selected), [
      "staging",
      "nixos-unstable",
    ]);
  });

  it("expands staging and staging-next base branches in propagation order", () => {
    const selected = new Set(["nixos-unstable"]);
    assert.deepEqual(resolveBranches("staging", selected), [
      "staging",
      "staging-next",
      "master",
      "nixos-unstable",
    ]);
    assert.deepEqual(resolveBranches("staging-next", selected), [
      "staging-next",
      "master",
      "nixos-unstable",
    ]);
  });

  it("delegates release pipeline branches to getReleaseBranches", () => {
    const selected = new Set(["nixos-unstable"]);
    assert.deepEqual(resolveBranches("release-26.11", selected), [
      "release-26.11",
      "nixos-26.11-small",
      "nixpkgs-26.11",
      "nixos-26.11",
    ]);
  });

  for (const branch of ALL_BRANCHES.filter((b) => /^nixpkgs-\d{2}\.\d{2}$/.test(b))) {
    it(`checks ${branch} when selected or when tracking its release pipeline`, () => {
      const selected = parseSavedBranches(JSON.stringify([branch]));
      const version = branch.slice("nixpkgs-".length);
      assert.deepEqual(resolveBranches("master", selected), [branch]);
      assert.deepEqual(resolveBranches(`release-${version}`, new Set()), [
        `release-${version}`,
        `nixos-${version}-small`,
        branch,
        `nixos-${version}`,
      ]);
    });
  }
});

describe("buildCompareUrl", () => {
  it("uses per_page=1&page=2 and URL-encodes parameters", () => {
    const url = buildCompareUrl("nixos-26.11", "abc123");
    assert.equal(
      url,
      "https://api.github.com/repos/NixOS/nixpkgs/compare/nixos-26.11...abc123?per_page=1&page=2",
    );
  });
});

describe("errorMessage", () => {
  it("maps HTTP errors and ignores AbortError", () => {
    assert.match(errorMessage(new HttpError(403, "Forbidden")), /rate limit/);
    assert.match(errorMessage(new HttpError(429, "Too Many")), /rate limit/);
    assert.equal(errorMessage(new HttpError(404, "Not Found")), "PR not found");
    assert.equal(
      errorMessage(new HttpError(401, "Unauthorized")),
      "Invalid GitHub token",
    );
    assert.match(errorMessage(new HttpError(0, "Net")), /Network error/);
    assert.equal(errorMessage(new HttpError(500, "Err")), "Request failed (HTTP 500)");
    assert.equal(errorMessage(new DOMException("aborted", "AbortError")), "");
  });
});

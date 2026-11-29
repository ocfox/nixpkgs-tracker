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
    assert.deepEqual(
      [...parseSavedBranches('["nixos-26.05"]')],
      [...DEFAULT_BRANCHES],
    );
    assert.deepEqual(
      [...parseSavedBranches('["nixos-26.05","nixos-26.11","master"]')],
      ["nixos-26.11", "master"],
    );
  });

  it("includes nixos-26.11 in ALL_BRANCHES", () => {
    assert.ok(ALL_BRANCHES.includes("nixos-26.11"));
    assert.ok(!ALL_BRANCHES.includes("nixos-26.05" as never));
  });
});

describe("getReleaseBranches", () => {
  it("expands release-XX.YY to release + channel branches", () => {
    assert.deepEqual(getReleaseBranches("release-26.11"), [
      "release-26.11",
      "nixos-26.11-small",
      "nixos-26.11",
    ]);
  });

  it("expands staging-next-XX.YY and staging-XX.YY", () => {
    assert.deepEqual(getReleaseBranches("staging-next-26.11"), [
      "staging-next-26.11",
      "release-26.11",
      "nixos-26.11-small",
      "nixos-26.11",
    ]);
    assert.deepEqual(getReleaseBranches("staging-26.11"), [
      "staging-26.11",
      "staging-next-26.11",
      "release-26.11",
      "nixos-26.11-small",
      "nixos-26.11",
    ]);
  });

  it("handles non-numeric release-* branches and non-release bases", () => {
    assert.deepEqual(getReleaseBranches("release-custom"), ["release-custom"]);
    assert.equal(getReleaseBranches("master"), null);
    assert.equal(getReleaseBranches("staging-next"), null);
  });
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

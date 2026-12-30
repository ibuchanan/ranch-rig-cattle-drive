import { describe, expect, test } from "bun:test";

import {
  firstHeading,
  lineOf,
  unreleasedSectionError,
} from "../src/changelog.ts";

describe("firstHeading", () => {
  test("skips blank lines before the heading", () => {
    expect(firstHeading("\n\n## [unreleased]\n\n### Features\n")).toBe(
      "## [unreleased]",
    );
  });

  test("trims trailing space", () => {
    expect(firstHeading("## Unreleased  \n")).toBe("## Unreleased");
  });

  test("is undefined when the template renders no heading", () => {
    expect(firstHeading("- Add a corral\n")).toBeUndefined();
    expect(firstHeading("")).toBeUndefined();
  });

  test("needs a space after the hashes", () => {
    expect(firstHeading("#hashtag\n## [unreleased]\n")).toBe("## [unreleased]");
  });
});

describe("lineOf", () => {
  const changelog = [
    "# Changelog",
    "",
    "## [0.1.1] - 2026-12-30",
    "",
    "- Mend the fence",
    "",
    "## [unreleased] ",
    "",
  ].join("\n");

  test("finds a whole-line heading, ignoring trailing space", () => {
    expect(lineOf(changelog, "## [unreleased]")).toBe(7);
  });

  test("doesn't match a heading inside other text", () => {
    expect(lineOf("See ## [unreleased] below\n", "## [unreleased]")).toBe(
      undefined,
    );
  });

  test("is undefined when the heading is absent", () => {
    expect(lineOf(changelog, "## Unreleased")).toBeUndefined();
  });
});

test("the error names the heading, its line and the fix", () => {
  const message = unreleasedSectionError("## [unreleased]", 35);
  expect(message).toContain(
    'CHANGELOG.md has an unreleased section, "## [unreleased]", at line 35.',
  );
  expect(message).toContain("Remove the section");
});

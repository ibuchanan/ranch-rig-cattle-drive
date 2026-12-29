import { describe, expect, test } from "bun:test";

import * as fc from "fast-check";

import {
  compareVersions,
  decideVersion,
  formatVersion,
  parseVersion,
  VersionError,
} from "../src/version.ts";

describe("parseVersion", () => {
  test("accepts prefixed and unprefixed versions", () => {
    expect(parseVersion("v1.2.3")).toEqual([1, 2, 3]);
    expect(parseVersion("1.2.3\n")).toEqual([1, 2, 3]);
  });

  test("rejects prereleases, leading zeros and partial versions", () => {
    for (const text of [
      "1.2.3-rc.1",
      "01.2.3",
      "1.2",
      "vv1.2.3",
      "latest",
      "",
    ]) {
      expect(parseVersion(text)).toBeUndefined();
    }
  });

  test("round-trips through formatVersion", () => {
    const part = fc.nat({ max: 10_000 });
    fc.assert(
      fc.property(fc.tuple(part, part, part), (version) => {
        expect(parseVersion(formatVersion(version))).toEqual(version);
      }),
    );
  });

  test("compares numerically, not lexically", () => {
    expect(compareVersions([0, 10, 0], [0, 9, 9])).toBeGreaterThan(0);
    expect(compareVersions([1, 0, 0], [1, 0, 0])).toBe(0);
  });
});

describe("decideVersion", () => {
  test("first release uses the package.json version", () => {
    expect(
      decideVersion({ candidate: "0.0.1", tags: [], packageVersion: "0.1.0" }),
    ).toEqual({ releasable: true, version: "0.1.0" });
  });

  test("first release without package metadata uses git-cliff's candidate", () => {
    expect(decideVersion({ candidate: "v0.0.1", tags: [] })).toEqual({
      releasable: true,
      version: "0.0.1",
    });
  });

  test("tags that are not versions don't count as releases", () => {
    expect(
      decideVersion({
        candidate: "0.0.1",
        tags: ["nightly"],
        packageVersion: "0.1.0",
      }),
    ).toEqual({ releasable: true, version: "0.1.0" });
  });

  test("nothing to release when the candidate's tag exists", () => {
    const decision = decideVersion({
      candidate: "v0.2.0",
      tags: ["v0.1.0", "v0.2.0"],
      packageVersion: "0.2.0",
    });
    expect(decision).toEqual({
      releasable: false,
      reason: "Nothing to release: v0.2.0 already exists",
    });
  });

  test("historical unprefixed tags count as existing versions", () => {
    expect(
      decideVersion({ candidate: "0.6.0", tags: ["0.5.0", "0.6.0"] })
        .releasable,
    ).toBe(false);
    expect(
      decideVersion({ candidate: "0.6.1", tags: ["0.5.0", "0.6.0"] }),
    ).toEqual({ releasable: true, version: "0.6.1" });
  });

  test("a candidate above the highest tag is releasable", () => {
    expect(
      decideVersion({
        candidate: "0.3.0",
        tags: ["v0.1.0", "v0.2.0"],
        packageVersion: "0.2.0",
      }),
    ).toEqual({ releasable: true, version: "0.3.0" });
  });

  test("a candidate below the highest tag fails with both versions", () => {
    expect(() =>
      decideVersion({ candidate: "0.2.1", tags: ["v0.2.0", "v0.3.0"] }),
    ).toThrow(
      new VersionError(
        "Candidate 0.2.1 is not greater than the highest release tag 0.3.0",
      ),
    );
  });

  test("a candidate below a hand-edited package.json version fails", () => {
    expect(() =>
      decideVersion({
        candidate: "0.3.0",
        tags: ["v0.2.0"],
        packageVersion: "1.0.0",
      }),
    ).toThrow("Candidate 0.3.0 is less than the package.json version 1.0.0");
  });

  test("rejects an unparseable candidate or package version", () => {
    expect(() => decideVersion({ candidate: "", tags: [] })).toThrow(
      VersionError,
    );
    expect(() =>
      decideVersion({ candidate: "0.1.0", tags: [], packageVersion: "v0.1.0" }),
    ).toThrow(VersionError);
  });

  test("a releasable version is always above every existing tag", () => {
    const version = fc.tuple(
      fc.nat({ max: 20 }),
      fc.nat({ max: 20 }),
      fc.nat({ max: 20 }),
    );
    fc.assert(
      fc.property(
        version,
        fc.array(version, { minLength: 1 }),
        (candidate, tags) => {
          let decision: ReturnType<typeof decideVersion>;
          try {
            decision = decideVersion({
              candidate: formatVersion(candidate),
              tags: tags.map((tag) => `v${formatVersion(tag)}`),
            });
          } catch {
            return;
          }
          if (!decision.releasable) return;
          const released = parseVersion(decision.version);
          for (const tag of tags) {
            expect(compareVersions(released ?? [0, 0, 0], tag)).toBeGreaterThan(
              0,
            );
          }
        },
      ),
    );
  });
});

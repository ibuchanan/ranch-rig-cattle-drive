import { describe, expect, test } from "bun:test";

import * as fc from "fast-check";

import {
  createReleaseBody,
  isAlreadyExists,
  parseRelease,
  planAssets,
  publishReport,
  ReleaseError,
} from "../src/release.ts";

describe("parseRelease", () => {
  test("keeps the id, URL and asset names", () => {
    const body = JSON.stringify({
      id: 7,
      html_url: "https://github.com/o/r/releases/tag/v1.0.0",
      assets: [{ name: "r-1.0.0.tgz", id: 1 }, { id: 2 }],
    });
    expect(parseRelease(body)).toEqual({
      id: 7,
      htmlUrl: "https://github.com/o/r/releases/tag/v1.0.0",
      assetNames: ["r-1.0.0.tgz"],
    });
  });

  test("rejects responses that are not releases", () => {
    expect(() => parseRelease("<html>")).toThrow(ReleaseError);
    expect(() => parseRelease('{"message":"Not Found"}')).toThrow(ReleaseError);
  });
});

describe("planAssets", () => {
  test("uploads what's missing and keeps what exists", () => {
    expect(planAssets(["a.tgz"], ["a.tgz", "b.tgz"])).toEqual({
      upload: ["b.tgz"],
      keep: ["a.tgz"],
    });
  });

  test("refuses two assets with the same name", () => {
    expect(() => planAssets([], ["a.tgz", "a.tgz"])).toThrow(ReleaseError);
  });

  test("is idempotent: after uploading the plan, nothing is left to upload", () => {
    const names = fc.uniqueArray(fc.stringMatching(/^[a-z]{1,6}\.tgz$/), {
      maxLength: 6,
    });
    fc.assert(
      fc.property(names, names, (existing, requested) => {
        const first = planAssets(existing, requested);
        const second = planAssets([...existing, ...first.upload], requested);
        expect(second.upload).toEqual([]);
        expect(second.keep).toEqual(requested);
      }),
    );
  });
});

describe("GitHub requests and responses", () => {
  test("a release is named after its tag, with the notes as its body", () => {
    expect(JSON.parse(createReleaseBody("v1.0.0", "## Features\n"))).toEqual({
      tag_name: "v1.0.0",
      name: "v1.0.0",
      body: "## Features\n",
    });
  });

  test("recognizes already_exists validation errors only", () => {
    const exists = JSON.stringify({
      message: "Validation Failed",
      errors: [
        { resource: "ReleaseAsset", code: "already_exists", field: "name" },
      ],
    });
    expect(isAlreadyExists(422, exists)).toBe(true);
    expect(isAlreadyExists(422, '{"errors":[{"code":"invalid"}]}')).toBe(false);
    expect(isAlreadyExists(500, exists)).toBe(false);
    expect(isAlreadyExists(422, "not json")).toBe(false);
  });

  test("the report leads with the URL and names kept assets", () => {
    expect(publishReport("https://example/r", [])).toBe("https://example/r");
    expect(publishReport("https://example/r", ["a.tgz"])).toBe(
      "https://example/r\nKept existing asset a.tgz",
    );
  });
});

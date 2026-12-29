import { describe, expect, test } from "bun:test";

import {
  declaredFiles,
  MetadataError,
  porcelainPaths,
  readPackageVersion,
  undeclaredChanges,
  writeLockfileVersion,
  writePackageVersion,
} from "../src/metadata.ts";

const pkg = `{
  "name": "example",
  "version": "0.1.0",
  "private": true,
  "scripts": { "build": "tsc" },
  "dependencies": { "zod": "^3.0.0", "@a/b": "1.0.0" }
}
`;

describe("declared files", () => {
  test("npm declares both npm files", () => {
    expect(declaredFiles("npm")).toEqual([
      "CHANGELOG.md",
      "package.json",
      "package-lock.json",
    ]);
  });

  test("bun leaves bun.lock out, so its bytes stay unchanged", () => {
    expect(declaredFiles("bun")).toEqual(["CHANGELOG.md", "package.json"]);
  });

  test("none declares only the changelog", () => {
    expect(declaredFiles("none")).toEqual(["CHANGELOG.md"]);
  });
});

describe("package.json", () => {
  test("reads the version", () => {
    expect(readPackageVersion(pkg)).toBe("0.1.0");
    expect(readPackageVersion('{"name":"x"}')).toBeUndefined();
  });

  test("writes only the version and keeps key order", () => {
    const written = writePackageVersion(pkg, "0.2.0");
    expect(JSON.parse(written)).toEqual({
      ...JSON.parse(pkg),
      version: "0.2.0",
    });
    expect(Object.keys(JSON.parse(written))).toEqual(
      Object.keys(JSON.parse(pkg)),
    );
    expect(written.endsWith("}\n")).toBe(true);
  });

  test("adds a missing version at the end", () => {
    expect(writePackageVersion('{"name":"x"}', "0.1.0")).toBe(
      '{\n  "name": "x",\n  "version": "0.1.0"\n}',
    );
  });

  test("keeps tab indentation", () => {
    const tabbed = '{\n\t"name": "x",\n\t"version": "0.1.0"\n}\n';
    expect(writePackageVersion(tabbed, "0.2.0")).toBe(
      '{\n\t"name": "x",\n\t"version": "0.2.0"\n}\n',
    );
  });

  test("rejects files that are not JSON objects", () => {
    expect(() => writePackageVersion("not json", "1.0.0")).toThrow(
      MetadataError,
    );
    expect(() => writePackageVersion("[]", "1.0.0")).toThrow(MetadataError);
    expect(() => readPackageVersion('{"version":1}')).toThrow(MetadataError);
  });
});

describe("package-lock.json", () => {
  test("writes both version fields", () => {
    const lock = `{
  "name": "example",
  "version": "0.1.0",
  "lockfileVersion": 3,
  "requires": true,
  "packages": {
    "": { "name": "example", "version": "0.1.0" },
    "node_modules/zod": { "version": "3.0.0" }
  }
}
`;
    const written = JSON.parse(writeLockfileVersion(lock, "0.2.0"));
    expect(written.version).toBe("0.2.0");
    expect(written.packages[""].version).toBe("0.2.0");
    expect(written.packages["node_modules/zod"].version).toBe("3.0.0");
    expect(Object.keys(written.packages)).toEqual(["", "node_modules/zod"]);
  });

  test("handles a lockfile without a packages section", () => {
    const written = JSON.parse(
      writeLockfileVersion(
        '{"name":"x","version":"0.1.0","lockfileVersion":1}',
        "0.2.0",
      ),
    );
    expect(written).toEqual({
      name: "x",
      version: "0.2.0",
      lockfileVersion: 1,
    });
  });
});

describe("git status", () => {
  test("parses modified, untracked and renamed paths", () => {
    const output = " M CHANGELOG.md\0?? dist/index.js\0R  new.ts\0old.ts\0";
    expect(porcelainPaths(output)).toEqual([
      "CHANGELOG.md",
      "dist/index.js",
      "new.ts",
      "old.ts",
    ]);
  });

  test("keeps spaces in paths", () => {
    expect(porcelainPaths(" M docs/a file.md\0")).toEqual(["docs/a file.md"]);
  });

  test("reports only changes outside the declared files", () => {
    const output =
      " M CHANGELOG.md\0 M package.json\0 M bun.lock\0 M src/index.ts\0";
    expect(undeclaredChanges(output, declaredFiles("bun"))).toEqual([
      "bun.lock",
      "src/index.ts",
    ]);
  });

  test("a clean or declared-only status has no undeclared changes", () => {
    expect(undeclaredChanges("", declaredFiles("npm"))).toEqual([]);
    expect(
      undeclaredChanges("?? CHANGELOG.md\0", declaredFiles("none")),
    ).toEqual([]);
  });
});

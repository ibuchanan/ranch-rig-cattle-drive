# Release a Bun repository

By default, Cattle Drive writes the version to `package.json` and
`package-lock.json`. For a Bun repository, tell it to write only
`package.json` and to leave `bun.lock` alone.

## Choose Bun metadata

Import `CattleDrivePackageMetadata` from the generated client, and pass
`metadata: CattleDrivePackageMetadata.Bun`.

Once you pass any constructor option, the generated client requires every
option that has a scalar default. So pass the defaults for the others too:

```ts
import {
  type CattleDrive,
  cattleDrive,
  CattleDrivePackageMetadata,
} from "@dagger.io/cattle-drive";

function drive(repository: string, githubToken: Secret): CattleDrive {
  return cattleDrive(repository, githubToken, {
    branch: "main",
    metadata: CattleDrivePackageMetadata.Bun,
    authorName: "github-actions[bot]",
    authorEmail: "41898282+github-actions[bot]@users.noreply.github.com",
    apiUrl: "https://api.github.com",
    uploadsUrl: "https://uploads.github.com",
  });
}
```

## Use a Bun toolchain

Use a Debian-based Bun image. git-cliff and some other npm-distributed tools
ship glibc binaries, which don't run on Alpine. Pin the image by digest:

```ts
const BUN =
  "oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8";
const INSTALL = ["bun", "install", "--frozen-lockfile"];
const FORMAT = ["bun", "run", "format"];

function toolchain(): Container {
  return dag.container().from(BUN);
}
```

## Prepare with Bun commands

Pass the install command, and your formatter if you have one. Once you pass
`format`, the client requires `gitCliff` as well:

```ts
const prepared = drive(this.repository, githubToken).prepare(
  toolchain(),
  INSTALL,
  { format: FORMAT, gitCliff: "node_modules/.bin/git-cliff" },
);
```

Install git-cliff as a devDependency with `bun add --dev git-cliff`, so
`node_modules/.bin/git-cliff` exists after `bun install`.

## Check the result

[Rehearse a release](rehearse-a-release.md). The release commit contains
`CHANGELOG.md` and, when the version changed, `package.json`. It never
contains `bun.lock`.

Cattle Drive releases itself this way. See its
[`ci` module](../../.dagger/modules/ci/src/index.ts) for a complete example.

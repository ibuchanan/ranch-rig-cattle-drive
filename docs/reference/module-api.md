# Module API

Cattle Drive is the Dagger module `cattle-drive`, at
`github.com/ibuchanan/ranch-rig-cattle-drive`. From a TypeScript module, add it
as a client:

```sh
dagger module client add github.com/ibuchanan/ranch-rig-cattle-drive@v0.1.1
```

Then import from `@dagger.io/cattle-drive`:

```ts
import {
  type CattleDrive,
  cattleDrive,
  type CattleDriveDrive,
  CattleDrivePackageMetadata,
} from "@dagger.io/cattle-drive";
```

## `cattleDrive(repository, githubToken, opts?)`

Returns a `CattleDrive` for one repository.

| Parameter     | Type              | Default                                                   | Description                                                                        |
| ------------- | ----------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `repository`  | `string`          | required                                                  | HTTPS clone URL of the repository to release.                                      |
| `githubToken` | `Secret`          | required                                                  | Token that can read the repository, push the branch and tags, and create releases. |
| `branch`      | `string`          | `"main"`                                                  | The branch to release from.                                                        |
| `metadata`    | `PackageMetadata` | `Npm`                                                     | Which package metadata carries the version.                                        |
| `authorName`  | `string`          | `"github-actions[bot]"`                                   | Author and committer of the release commit, and tagger of its tag.                 |
| `authorEmail` | `string`          | `"41898282+github-actions[bot]@users.noreply.github.com"` | Email of the release commit's author, committer and tagger.                        |
| `apiUrl`      | `string`          | `"https://api.github.com"`                                | GitHub REST API base URL.                                                          |
| `uploadsUrl`  | `string`          | `"https://uploads.github.com"`                            | GitHub uploads base URL.                                                           |

## `CattleDrive`

### `checkout(ref, toolchain, install): Container`

The repository at a ref, with its full history, in the toolchain.

| Parameter   | Type        | Description                                                   |
| ----------- | ----------- | ------------------------------------------------------------- |
| `ref`       | `string`    | A branch, a tag, or a full commit SHA.                        |
| `toolchain` | `Container` | Your toolchain image.                                         |
| `install`   | `string[]`  | The install command, such as `["npm", "ci"]`; empty for none. |

Returns `toolchain` with the repository, including `.git`, at `/src`, the
working directory set to `/src`, and `install` run. Cached for the session.
Fails if the repository has no branch or tag named `ref`.

### `prepare(toolchain, install, opts?): Drive`

Prepares the next release from the head of the remote branch.

| Parameter   | Type        | Default                         | Description                                                             |
| ----------- | ----------- | ------------------------------- | ----------------------------------------------------------------------- |
| `toolchain` | `Container` | required                        | Your toolchain image. It needs no Git, curl or credentials.             |
| `install`   | `string[]`  | required                        | The install command; empty for none.                                    |
| `format`    | `string[]`  | `[]`                            | The format command, run after the changelog is written; empty for none. |
| `gitCliff`  | `string`    | `"node_modules/.bin/git-cliff"` | The git-cliff executable, relative to `/src` or absolute.               |

Cached for the session: every call on the returned `Drive` in one Dagger
session sees the same snapshot. See
[Release behavior](release-behavior.md#prepare) for the steps.

### `publish(tag, opts?): Promise<string>`

Creates, or completes, the GitHub Release for a tag that's already pushed.

| Parameter | Type     | Default  | Description                                                              |
| --------- | -------- | -------- | ------------------------------------------------------------------------ |
| `tag`     | `string` | required | The pushed tag, such as `v1.2.3`.                                        |
| `assets`  | `File[]` | `[]`     | Files to attach, each uploaded under its file name.                      |
| `notes`   | `string` | `""`     | Release notes. Used only when the tag is lightweight and has no message. |

Returns the release URL, then one `Kept existing asset <name>` line for each
asset that was already attached. Never cached.

## `Drive`

The result of `prepare`. In the generated client, its type is
`CattleDriveDrive`.

| Field        | Type      | Description                                              |
| ------------ | --------- | -------------------------------------------------------- |
| `commit`     | `string`  | The remote branch head that the release is cut from.     |
| `releasable` | `boolean` | Whether there is a version to release.                   |
| `reason`     | `string`  | Why not, when `releasable` is false. Otherwise empty.    |
| `version`    | `string`  | The version, such as `1.2.3`. Empty when not releasable. |
| `tag`        | `string`  | The tag, such as `v1.2.3`. Empty when not releasable.    |

### `container(): Container`

The prepared tree in your toolchain at `/src`, with its `.git`, for your
checks and builds. Changes you make in containers derived from it never reach
the release commit.

### `ship(opts?): Promise<string>`

Commits, tags, pushes and publishes.

| Parameter | Type      | Default | Description                                                      |
| --------- | --------- | ------- | ---------------------------------------------------------------- |
| `assets`  | `File[]`  | `[]`    | Files to attach, each uploaded under its file name.              |
| `dryRun`  | `boolean` | `false` | Commit and tag in a container, and report them, without pushing. |

Fails with `Nothing to ship: <reason>` when the drive isn't releasable. Never
cached. See [Release behavior](release-behavior.md#results-and-errors) for its
results.

## `PackageMetadata`

In the generated client, this enum is `CattleDrivePackageMetadata`.

| Value  | Files that carry the version                            |
| ------ | ------------------------------------------------------- |
| `Npm`  | `package.json`, `package-lock.json`                     |
| `Bun`  | `package.json`; `bun.lock` is never changed             |
| `None` | none; the version lives only in tags and `CHANGELOG.md` |

## Generated client options

The client (TypeScript SDK v1.10.0) collects a call's parameters that have
defaults into one optional `opts` object:

- You can leave `opts` out entirely.
- Once you pass `opts`, every option with a scalar default is required:
  `branch`, `metadata`, `authorName`, `authorEmail`, `apiUrl` and
  `uploadsUrl` on `cattleDrive`, `gitCliff` on `prepare`, `notes` on
  `publish`, and `dryRun` on `ship`.
- Options with an array default stay optional: `format`, and `assets` on both
  `publish` and `ship`.

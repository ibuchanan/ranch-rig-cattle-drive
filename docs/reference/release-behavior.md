# Release behavior

## Prepare

`prepare` runs these steps, in order:

1. Read the remote refs with `git ls-remote`. The branch head becomes
   `Drive.commit`.
2. Clone the repository with full history and tags, and check out
   `Drive.commit`, detached. The clone is cached by the commit and a hash of
   the remote's tags.
3. Put the clone at `/src` in the toolchain, and run `install`.
4. Run `<gitCliff> --offline --bumped-version` for the candidate version, and
   strip any `v` prefix.
5. Apply the [version rules](#version-rules). If the candidate isn't
   releasable, return a `Drive` with `releasable: false` and a `reason`.
6. If `CHANGELOG.md` exists, render the unreleased heading with
   `<gitCliff> --offline --unreleased --strip header`, and fail if the file
   already has that heading as a whole line. The new release would be
   prepended above it, leaving the unreleased section below a release.
7. Write the version to the [metadata files](#files-written).
8. Run `<gitCliff> --offline --tag v<version> --unreleased --prepend CHANGELOG.md`.
   If `CHANGELOG.md` doesn't exist, git-cliff creates it with `--output`
   instead.
9. Render the release notes with
   `<gitCliff> --offline --unreleased --tag v<version> --strip header`.
10. Run `format`, if given.
11. Fail if any file outside the declared files changed. `node_modules`
    directories are ignored.

## Version rules

Release tags are `vMAJOR.MINOR.PATCH`. Historical unprefixed tags, such as
`1.2.3`, count as existing versions. Prerelease versions aren't supported.

| Situation                                                                              | Outcome                                                           |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| No release tag exists                                                                  | Release the `package.json` version; with `None`, the candidate    |
| `v<candidate>` or `<candidate>` already exists                                         | Not releasable: `Nothing to release: v<candidate> already exists` |
| The candidate is greater than the highest tag, and at least the `package.json` version | Release the candidate                                             |
| The candidate isn't greater than the highest tag                                       | Error                                                             |
| The candidate is less than the `package.json` version                                  | Error                                                             |
| git-cliff returns something other than `X.Y.Z` or `vX.Y.Z`                             | Error                                                             |

## Files written

| Metadata | Declared files                                      | Fields written                                                 |
| -------- | --------------------------------------------------- | -------------------------------------------------------------- |
| `Npm`    | `CHANGELOG.md`, `package.json`, `package-lock.json` | `version`; the lockfile's `version` and `packages[""].version` |
| `Bun`    | `CHANGELOG.md`, `package.json`                      | `version`                                                      |
| `None`   | `CHANGELOG.md`                                      | none                                                           |

With `Npm`, Cattle Drive writes `package-lock.json` only if the repository has
one. It edits the JSON itself and keeps key order, indentation and the
trailing newline. It never runs a package manager to change the version.

## Ship

1. Copy the declared files from the prepared tree into a fresh clone at
   `Drive.commit`. Nothing else from the prepared tree is copied.
2. Stage the declared files, and commit `chore(release): v<version>` as the
   configured author and committer.
3. Create the annotated tag `v<version>`, with the release notes as its
   message. The tag is created with `--cleanup=verbatim`, so Markdown headings
   survive.
4. With `dryRun`, return the [dry-run result](#results-and-errors) and stop.
5. Push with
   `git -c push.followTags=false push --atomic origin HEAD:refs/heads/<branch> refs/tags/v<version>`.
6. If the push fails, read the remote refs again and classify the failure.
7. [Publish](#publish) with the assets.

## Publish

1. `GET {apiUrl}/repos/{owner}/{name}/releases/tags/{tag}`.
2. If the release doesn't exist, read the tag's message from the remote. For a
   lightweight tag, use `notes`, or fail if `notes` is empty. Create the
   release with `tag_name`, `name` and `body`. If GitHub answers that it
   already exists, read it again.
3. For each asset, upload it to
   `{uploadsUrl}/repos/{owner}/{name}/releases/{id}/assets?name={file name}`,
   unless an asset with that name is already attached. Existing assets are
   never deleted or replaced.
4. Return the release URL.

`{owner}/{name}` is the last two path segments of `repository`, without
`.git`.

## Results and errors

| Stage   | Result                                                                                           | Meaning                                              |
| ------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| ship    | `Released vX.Y.Z at <release sha>, cut from <commit>.` then the publish result                   | Success                                              |
| ship    | `Dry run: nothing was pushed.` then `git show --stat`, then `Tag vX.Y.Z:` and the notes          | Dry run                                              |
| ship    | `Not released: <branch> moved to <sha> while vX.Y.Z was being prepared from <commit>. …`         | Success; nothing pushed; the newer run releases both |
| prepare | `reason`: `Nothing to release: vX.Y.Z already exists`                                            | Not releasable                                       |
| ship    | Error: `Nothing to ship: <reason>`                                                               | `ship` called on a drive that isn't releasable       |
| ship    | Error: `Push of vX.Y.Z (<sha>) was rejected and no ref changed: …`                               | Token or branch protection; nothing changed          |
| ship    | Error: `Push of vX.Y.Z (<sha>) failed and the remote refs disagree: …`                           | A person must resolve it                             |
| ship    | Error: `vX.Y.Z was pushed at <sha>, but publishing failed: … Recover with publish --tag=vX.Y.Z.` | Pushed; run `publish`                                |
| prepare | Error: `Preparing the release changed files outside <files>: <changed>. …`                       | The branch isn't formatted                           |
| prepare | Error: `Candidate X is not greater than the highest release tag Y`                               | See the version rules                                |
| prepare | Error: `Candidate X is less than the package.json version Y`                                     | See the version rules                                |
| publish | Error: `vX.Y.Z is a lightweight tag, which carries no release notes. …`                          | Pass `notes`                                         |
| publish | Error: `Two assets are named <name>`                                                             | Asset names must be unique                           |

When a push fails but the remote branch and tag both point at the release
commit, the push succeeded despite the error. Cattle Drive continues to
publish.

Errors never contain the token. Cattle Drive removes URL credentials,
`Authorization` header values, and `ghp_…` and `github_pat_…` tokens from any
output it includes in an error.

## Requirements for your repository

`cliff.toml` must:

- parse Conventional Commits: `conventional_commits = true`
- skip release commits: `{ message = "^chore\\(release\\)", skip = true }` in
  `commit_parsers`

The toolchain must:

- run your `install` command
- provide a git-cliff for its own platform at `gitCliff`. Installing the
  `git-cliff` npm package does this.
- run your `format` command, if you give one

The toolchain doesn't need Git, curl or credentials.

## Token

| Use                 | Needs                                                               |
| ------------------- | ------------------------------------------------------------------- |
| Dry run, `checkout` | Read access to the repository                                       |
| Release             | Push to the branch and tags, and create releases: `contents: write` |
| `publish`           | Create releases and upload assets: `contents: write`                |

The token reaches Git only through a credential helper that reads it from a
secret variable, and reaches curl only through a header file. It never appears
in command arguments, URLs, Git configuration or logs.

## Images

Cattle Drive runs Git and HTTP in its own containers, pinned by digest:

| Use  | Image                    |
| ---- | ------------------------ |
| Git  | `alpine/git:v2.56.1`     |
| HTTP | `curlimages/curl:8.24.0` |

# Rehearse a release

Use a dry run to see what the next release would commit and tag, without
pushing anything. This guide assumes your `ci` module's `release` function
passes `dryRun` through to `drive.ship`, as in the
[tutorial](../tutorials/release-your-first-package.md).

A dry run prepares from the head of the remote `main`, not from your working
directory. Push the commits you want to rehearse first.

## Run the dry run

Your repository's `secretspec.toml` declares `GITHUB_TOKEN`. Run:

```sh
secretspec run --reason "Rehearse the next release" -- dagger call ci release --github-token=env://GITHUB_TOKEN --dry-run
```

SecretSpec asks for `--reason` when a coding agent runs the command. Keeping it
in the command means the same line works for people and agents.

A rehearsal only reads from GitHub, so a token with read access to the
repository is enough. If the secret isn't stored yet, store it first:

```sh
secretspec set GITHUB_TOKEN
```

## Read the result

The result is one of these:

- **`Nothing to release: vX.Y.Z already exists`.** No commit since the last
  release counts toward a new version.
- **`Dry run: nothing was pushed.`** This is followed by `git show --stat` for
  the release commit, then `Tag vX.Y.Z:` and the release notes. Check the
  version, the files in the commit, and the notes.
- **An error.** The real release would fail the same way. See
  [Recover from a failed release](recover-from-a-failed-release.md).

A dry run doesn't attach assets or publish a release, but it does run your
checks on the prepared tree if your `release` function does that before calling
`ship`.

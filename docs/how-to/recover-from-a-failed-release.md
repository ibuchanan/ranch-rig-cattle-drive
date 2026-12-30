# Recover from a failed release

Find the message from the failed `release` job below, and follow its steps.
Recovery never moves a tag or rewrites history.

To run a local command in this guide, your repository needs a
`secretspec.toml` that declares `GITHUB_TOKEN`, and a stored token that can
push to `main` and create releases.

## `vX.Y.Z was pushed at <sha>, but publishing failed`

The release commit and tag are on GitHub, but the GitHub Release is missing or
incomplete. Run your `ci` module's `publish` for that tag:

```sh
secretspec run --reason "Finish publishing vX.Y.Z" -- dagger call ci publish --github-token=env://GITHUB_TOKEN --tag=vX.Y.Z
```

It creates the release if it's missing, and uploads only the assets that
aren't there yet. It's safe to run more than once. When the release is
complete, it returns the release URL.

If your `ci` module has no `publish` function, add one. It's a single call
when you attach no assets:

```ts
@func({ cache: "never" })
async publish(githubToken: Secret, tag: string, notes = ""): Promise<string> {
  return cattleDrive(this.repository, githubToken).publish(tag, {
    assets: [],
    notes,
  });
}
```

To attach assets, rebuild them from the tag first. See
[Attach build artifacts](attach-build-artifacts.md#rebuild-the-artifacts-for-recovery).

## `vX.Y.Z is a lightweight tag, which carries no release notes`

Tags made before Cattle Drive may be lightweight, so they carry no release
notes. Render the notes from the tag, and pass them with `--notes`:

```sh
git checkout vX.Y.Z
NOTES="$(node_modules/.bin/git-cliff --current --strip header)"
git checkout main
secretspec run --reason "Publish vX.Y.Z" -- dagger call ci publish --github-token=env://GITHUB_TOKEN --tag=vX.Y.Z --notes="$NOTES"
```

## `Not released: main moved to <sha> while vX.Y.Z was being prepared`

This isn't a failure, and the job succeeds. Someone pushed to `main` during the
release, so Cattle Drive pushed nothing. The workflow run for the newer push
releases both sets of changes. You don't need to do anything.

## `Push of vX.Y.Z (<sha>) was rejected and no ref changed`

GitHub refused the push, and nothing changed on the remote. Usually the
token can't write to the repository, or branch protection blocks it.

1. Check that the workflow grants `contents: write` to the job that releases.
2. Check whether a branch protection rule or ruleset covers `main`. The token
   that GitHub Actions provides can't push to a protected branch.
3. Rerun the workflow, from the Actions tab or with:

   ```sh
   gh workflow run main.yml
   ```

## `Push of vX.Y.Z (<sha>) failed and the remote refs disagree`

The branch and the tag don't both point at the release commit. An atomic push
shouldn't leave this state, so a person must look at it. Compare the refs:

```sh
git ls-remote origin refs/heads/main refs/tags/vX.Y.Z
```

Don't move or delete the tag. If the tag exists, the version is spent: push a
new commit and let the next release take the next version.

## `Preparing the release changed files outside …`

Your formatter changed files other than `CHANGELOG.md` and the package metadata.
That means `main` isn't formatted. Your checks would fail on it too. Format
the repository, commit, and push:

```sh
npm run format
git commit -am "style: Format the repository"
git push
```

## `CHANGELOG.md has an unreleased section, "<heading>", at line N`

Nothing was written or pushed. `CHANGELOG.md` on `main` has a section for
unreleased work, and the release would have been prepended above it, leaving it
under a release. Usually a `changelog` script wrote it, such as
`git cliff --unreleased -o CHANGELOG.md` from the Drop Calf template.

1. Move any hand-written notes from the section into commit messages, where
   git-cliff will find them for the next release.
2. Delete the section from `CHANGELOG.md`.
3. Stop running any script that writes it. Cattle Drive writes the changelog.
   To preview the next release's notes, run git-cliff without `-o`:
   `git cliff --unreleased --strip header`.
4. Commit and push. The next run releases.

## `Candidate X is not greater than the highest release tag Y`

git-cliff proposed a version that's already behind the latest release. Check
the `[bump]` section of `cliff.toml`, and whether someone pushed a tag by hand.
Fix the configuration, commit, and push.

## `Candidate X is less than the package.json version Y`

Someone edited the `version` in `package.json` by hand, ahead of the commits.
Set it back to the latest released version, or push commits that bump past it.
For example, push a `feat:` commit to reach the next minor version.

## Any other error during prepare, checks or build

Nothing outside the job's containers changed. Fix the cause, then push again
or rerun the workflow.

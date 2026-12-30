# How a release works

A Cattle Drive release has three acts: prepare, verify and ship. Cattle Drive
does the first and the last. Your `ci` module does the middle. That split is
the core of the design.

## Prepare: decide, and write down the decision

Preparing starts from GitHub, not from a working directory. Cattle Drive reads
the remote branch head, clones the repository at exactly that commit, and puts
the clone into your toolchain. Then it asks your installed git-cliff what the
next version should be.

The version comes from commit messages alone. A `fix:` bumps the patch
version, a `feat:` bumps the minor version, and a breaking change bumps the
major version. Before 1.0.0, a breaking change bumps the minor version
instead. No one picks the number by hand, so there's nothing to forget and
nothing to argue about. Cattle Drive checks git-cliff's answer against the tags
that already exist. If the version is already released, there's nothing to do.
If it would go backwards, something is misconfigured, and Cattle Drive stops.

When there is something to release, Cattle Drive writes it down: the version
into the package metadata, and a new section into `CHANGELOG.md`. It renders
the release notes and runs your formatter. Then it checks that nothing else
changed. A formatter that rewrites other files means `main` wasn't formatted,
and a release shouldn't quietly fix that.

The result is a `Drive`: one prepared release, held as a snapshot. Within a
Dagger session, every call on the drive sees the same commit, the same version
and the same tree. That matters because a Dagger client sends the whole call
chain again for each call. Without the snapshot, checking `releasable()` and
then calling `ship()` could each read a different remote head.

## Verify: your checks, on the exact tree that ships

Between preparing and shipping, Cattle Drive hands control back. Your module
gets `drive.container()`, which is the prepared tree with the new version and
changelog in place. It runs whatever proves the tree is good: tests, lint, a
build. If you attach artifacts, you build them here, from the same tree.

Cattle Drive doesn't know or care what's in your toolchain. It only runs the
three commands you name: install, format and git-cliff. That's how one module
can release an npm library, a Bun tool, or a repository with no package
manifest at all.

Your checks can't change what ships. Whatever they write stays in the
containers they ran in. When it ships, Cattle Drive goes back to its own copy
of the prepared tree and takes only the declared files. A stray `dist/`
directory can't end up in a release commit.

## Ship: one push, then the announcement

Shipping happens in Cattle Drive's own Git container. It commits the declared
files as `chore(release): vX.Y.Z` and creates an annotated tag whose message is
the release notes. Then it pushes the branch and the tag together, in one
atomic push. Either both refs move, or neither does.

The push is the moment of commitment, so a failure there gets a careful look.
Cattle Drive doesn't guess from Git's error message. It reads the remote refs
again and decides from what it sees:

- **The branch moved on.** Someone pushed while the release was being prepared.
  Nothing was released, and that's fine: the workflow run for the newer push
  will release both.
- **Both refs point at the release.** The push worked, and the error came
  after. Carry on.
- **Nothing changed.** The token or branch protection refused the push. Fix it
  and rerun.
- **The refs disagree.** An atomic push shouldn't allow this, so a person needs
  to look.

Only after the refs are confirmed does Cattle Drive publish the GitHub Release.
Publishing reads everything it needs from the tag: the release notes are the
tag's message. So publishing can be repeated on its own, at any later time. It
creates the release if it's missing, and uploads only the assets that aren't
there yet. If it fails after a successful push, the version is already
released in Git, and running `publish` for the tag finishes the job.

## Around the release: the workflow

The [delivery workflow](../reference/delivery-workflow.md) runs `release` after
every push to `main` that passes `dagger check`. Two rules stop it from
tripping over itself.

First, it skips runs whose head commit is a release commit. The release commit
is the output of a release, and releasing it again would only report that
there's nothing to release. The `cliff.toml` rule that skips
`chore(release)` commits backs this up: a release commit never counts toward
the next version.

Second, runs queue instead of cancelling each other. If two pushes land close
together, the first run releases, and the second finds either nothing new or
the next version. The "main moved" outcome is what makes this safe when the
runs do overlap.

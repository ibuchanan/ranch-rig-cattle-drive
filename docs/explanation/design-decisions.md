# Why Cattle Drive is built this way

## Where it came from

Before Cattle Drive, two repositories released on every passing push to `main`,
each from its own Dagger `ci` module. When they were compared file by file,
every function that touched Git or GitHub was identical. That was more than
half of each module. Only repository facts were different: the base image, the
extra tools, the checks, and whether to build before packing.

The shared code was release code, so that's what Cattle Drive extracts. The
checks stay in each repository, because they're what makes each repository
different. Cattle Drive is the second rig in the ranch: Drop Calf starts a
repository, and Cattle Drive drives each verified version to market.

## Who owns what

The dividing line is simple. Cattle Drive owns everything that touches Git
history, remote refs or the GitHub API. Your repository owns everything only it
knows: its toolchain, its checks, how to build its artifacts, and its
`cliff.toml`.

Holding that line has consequences:

- **Cattle Drive runs Git and HTTP in its own pinned containers.** Your
  toolchain needs no Git, no curl and no credentials. Upgrading your Node image
  can't break releasing, and releasing can't depend on what your image happens
  to contain.
- **It runs your git-cliff, not its own.** `cliff.toml` belongs to you, and so
  does the git-cliff version that reads it. Your `changelog` script and your
  releases agree because they run the same binary.
- **It doesn't run checks, build, or publish to registries.** Those vary by
  repository. Cattle Drive gives you the prepared tree and gets out of the way.

## Why release from the remote, not a laptop

A release cut from a laptop can include work that was never pushed, or never
checked. So you have to audit the working tree first: is `main` checked out, is
it clean, is it up to date? Cutting from the remote branch head makes all of
that unnecessary. What gets released is exactly what's on GitHub, verified by
the same checks that `dagger check` runs.

Locally, you can still rehearse with a dry run. It reads from the same remote
and shows exactly what CI would commit and tag. But real releases happen in CI.

## Why the tag carries the release notes

The tag is annotated, and its message is the release notes. This has a cost:
GitHub shows the notes twice, once on the tag and once on the release. In
return, publishing needs nothing but Git. Recovering a failed publish doesn't
need your toolchain, your git-cliff or your `cliff.toml`. It doesn't even need
the same version of any of them. The notes are already written down, in the
one place that can't change after the push.

That's also why tags are created with `--cleanup=verbatim`. Git's default
cleanup treats lines that start with `#` as comments and removes them, and
those are the notes' Markdown headings.

## Why recovery never moves a tag

A pushed tag is a public promise: this version is this commit. Someone may
already have fetched it, installed it, or pinned it. Moving the tag would make
that promise false without telling anyone. So every failure in Cattle Drive
leaves a state that can be explained and finished without moving a tag. A
failed prepare leaves nothing behind. A failed publish leaves a tag that
`publish` can complete. The one state that needs a person is refs that
disagree, which an atomic push shouldn't allow.

## Why a version that goes backwards is an error

"Nothing to release" is normal. It happens whenever no commit since the last
release counts toward a version. But a candidate that's below the latest tag,
or below `package.json`, means something is wrong. Someone edited the version
by hand, pushed a tag by hand, or changed `cliff.toml`. Cattle Drive stops and
names both versions, rather than guessing which one is right.

## Why the drive is a snapshot

A Dagger client sends the whole call chain again for every call. If `prepare`
weren't cached, each call on a `Drive` would prepare again. It could read a
newer head between `releasable()` and `ship()`, and ship something different
from what you checked. Caching `prepare` for the session makes one drive one
decision. A new session, such as the next workflow run, reads the remote again.

The clone is keyed on the commit and on a hash of the remote's tags. A tag
pushed or deleted without a new commit still changes the version decision, so
the cache mustn't hide it.

## Why the token is handled so carefully

A release token can push to `main`. Cattle Drive passes it only as a Dagger
`Secret`. It reaches Git through a credential helper that reads a secret
variable, and reaches curl through a header file written inside the
container. It never appears in command arguments, URLs, Git configuration or
logs. Any error text from Git or GitHub is scrubbed before Cattle Drive includes
it in an error. The end-to-end tests check this with a canary token that must
never appear in any output.

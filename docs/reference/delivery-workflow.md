# Delivery workflow

`.github/workflows/delivery.yml` is a reusable GitHub Actions workflow. It
checks every push and pull request, and releases every push to the release
branch that passes its checks.

## Calling it

```yaml
name: Main

on:
  push:
    branches: [main]
  pull_request:
  workflow_dispatch:

permissions:
  contents: read

jobs:
  delivery:
    uses: ibuchanan/ranch-rig-cattle-drive/.github/workflows/delivery.yml@v0.1.1
    permissions:
      contents: write
```

A called workflow can only narrow the caller's permissions. So the caller
grants `contents: write`, and the workflow narrows the `check` job back to
`contents: read`.

## Inputs

| Input            | Type     | Default  | Description                    |
| ---------------- | -------- | -------- | ------------------------------ |
| `dagger-version` | `string` | `v1.0.0` | The Dagger CLI version to run. |
| `branch`         | `string` | `main`   | The branch that releases.      |

`branch` only decides when the `release` job runs. The branch that Cattle Drive
releases from is the `branch` option your `ci` module passes to
`cattleDrive`.

## Jobs

| Job       | Needs   | Permissions       | Runs                                                                                                              |
| --------- | ------- | ----------------- | ----------------------------------------------------------------------------------------------------------------- |
| `check`   |         | `contents: read`  | `dagger check`                                                                                                    |
| `release` | `check` | `contents: write` | `dagger api call ci release --github-token=env://GITHUB_TOKEN`, with `GITHUB_TOKEN` set to `secrets.GITHUB_TOKEN` |

`release` runs only when all of these are true:

- the event isn't `pull_request`
- the ref is `refs/heads/<branch>`
- the head commit's message doesn't start with `chore(release):`

A `workflow_dispatch` run has no head commit message, so it always releases
whatever is unreleased on the branch.

`dagger api call` and `dagger call` call the same functions. Locally,
`dagger call ci release` does the same as the `release` job.

## Concurrency

```yaml
concurrency:
  group: delivery-${{ github.ref }}
  cancel-in-progress: false
```

Runs for the same ref queue instead of overlapping or cancelling each other.
So releases happen one at a time, and a queued run releases what the run
before it didn't.

## What your repository must provide

- A Dagger workspace with a module named `ci`.
- A `release` function on `ci` that takes a `githubToken: Secret` argument.
- Checks that `dagger check` can run without secrets.

The pinned actions are `actions/checkout` v7.0.1 and
`dagger/dagger-for-github` v8.4.1, both referenced by commit SHA.

/**
 * A disposable world per scenario: a seeded repository behind a Git server, a
 * fake GitHub API, and Cattle Drive pointed at both. Nothing touches GitHub.
 */
import { randomUUID } from "node:crypto";

import {
  type CattleDrive,
  cattleDrive,
  CattleDrivePackageMetadata,
} from "@dagger.io/cattle-drive";
import {
  type Container,
  dag,
  type Directory,
  type File,
  type Secret,
  type Service,
} from "@dagger.io/core";

import { GIT_SERVER, GITHUB_SERVER } from "./servers.ts";

/** oven/bun 1.5.0-alpine */
const BUN =
  "oven/bun:1.5.0-alpine@sha256:7e147893b5d516a55e86dddb9e2613c9ff255533f43d88ae870f5fc86e897645";
/** alpine/git v2.56.1 */
const GIT =
  "alpine/git:v2.56.1@sha256:6b1d697616ee661cada7b2eb3e46202087ccb6aa14cdee2b316b3cf0f2930d06";
/** curlimages/curl 8.24.0 */
const CURL =
  "curlimages/curl:8.24.0@sha256:7e4453d5b75226300a567e6b7b865d8c0da503d1550bbf5cd57849d69c8d9d4c";
/** orhunp/git-cliff 2.14.2: the toolchain, with git-cliff on PATH and nothing to install. */
const GIT_CLIFF =
  "orhunp/git-cliff:2.14.2@sha256:1e696a381a1b0366bb6ccbb6bd4e50e73473fda88eab3a757b95e0d0d66c9531";

/** A token-shaped canary. It must never appear in any output Cattle Drive returns. */
export const CANARY = "ghp_cattleDriveCanary0000000000000000000"; // gitleaks:allow
const SLUG = "rancher/herd";
const DATE = "2026-01-01T00:00:00Z";
const HELPER =
  '!f() { test "$1" = get || exit 0; echo username=x-access-token; echo "password=$GITHUB_TOKEN"; }; f';

/** The policy both consumers share, with the two rules section 9 requires. */
export const CLIFF_TOML = `[changelog]
header = """
# Changelog
"""
body = """
{% if version %}## [{{ version | trim_start_matches(pat="v") }}]{% else %}## [unreleased]{% endif %}
{% for group, commits in commits | group_by(attribute="group") %}
### {{ group | upper_first }}
{% for commit in commits %}
- {% if commit.breaking %}[**breaking**] {% endif %}{{ commit.message | upper_first }}\\
{% endfor %}
{% endfor %}
"""
trim = true

[git]
conventional_commits = true
filter_unconventional = true
commit_parsers = [
  { message = "^chore\\\\(release\\\\)", skip = true },
  { message = "^feat", group = "Features" },
  { message = "^fix", group = "Bug Fixes" },
  { message = ".*", group = "Other" },
]

[bump]
breaking_always_bump_major = false
`;

export const PACKAGE_JSON = (version: string) =>
  `${JSON.stringify({ name: "herd", version, private: true, scripts: { test: "true" } }, null, 2)}\n`;

export const PACKAGE_LOCK = (version: string) =>
  `${JSON.stringify(
    {
      name: "herd",
      version,
      lockfileVersion: 3,
      requires: true,
      packages: { "": { name: "herd", version } },
    },
    null,
    2,
  )}\n`;

/** Hand-written, so a byte comparison proves Cattle Drive never rewrote it. */
export const BUN_LOCK = `{
  "lockfileVersion": 1,
  "workspaces": {
    "": {
      "name": "herd",
    },
  },
  "packages": {},
}
`;

export interface Commit {
  message: string;
  files?: Record<string, string>;
  tag?: string;
  /** Tag with a message; otherwise lightweight, like the consumers' historical tags. */
  annotated?: boolean;
}

function author(container: Container): Container {
  return container
    .withEnvVariable("GIT_AUTHOR_NAME", "Rancher")
    .withEnvVariable("GIT_AUTHOR_EMAIL", "rancher@example.com")
    .withEnvVariable("GIT_COMMITTER_NAME", "Rancher")
    .withEnvVariable("GIT_COMMITTER_EMAIL", "rancher@example.com");
}

/** A bare repository with the given history, laid out for the Git server. */
function seed(commits: readonly Commit[]): Directory {
  let container = author(dag.container().from(GIT))
    .withEnvVariable("GIT_AUTHOR_DATE", DATE)
    .withEnvVariable("GIT_COMMITTER_DATE", DATE)
    .withWorkdir("/work")
    .withExec(["git", "init", "--quiet", "--initial-branch=main"]);
  for (const commit of commits) {
    for (const [path, contents] of Object.entries(commit.files ?? {})) {
      container = container.withNewFile(`/work/${path}`, contents);
    }
    container = container
      .withExec(["git", "add", "--all"])
      .withExec([
        "git",
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        commit.message,
      ]);
    if (commit.tag) {
      container = container.withExec(
        commit.annotated
          ? ["git", "tag", "--annotate", "-m", commit.tag, commit.tag]
          : ["git", "tag", commit.tag],
      );
    }
  }
  return container
    .withExec([
      "git",
      "clone",
      "--quiet",
      "--bare",
      "/work",
      `/srv/git/${SLUG}.git`,
    ])
    .directory("/srv/git");
}

function live(container: Container): Container {
  return container.withEnvVariable("E2E_NONCE", randomUUID());
}

/** The IPv4 address a started service's hostname resolves to from this module. */
async function address(hostname: string): Promise<string> {
  const script = `const [a] = await Bun.dns.lookup(${JSON.stringify(hostname)}, { family: 4 }); console.log(a.address);`;
  const ip = (
    await live(dag.container().from(BUN))
      .withExec(["bun", "-e", script])
      .stdout()
  ).trim();
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
    throw new Error(`${hostname} resolved to "${ip}", not an IPv4 address`);
  }
  return ip;
}

export interface WorldOptions {
  metadata?: CattleDrivePackageMetadata;
}

/** One scenario's services and the Cattle Drive that releases from them. */
export class World {
  readonly token: Secret;
  /** Set once the services are up: URLs by IP, which reach across modules. */
  repository = "";
  api = "";
  private readonly gitHost: string;
  private readonly githubHost: string;
  private readonly git: Service;
  private readonly github: Service;
  private readonly metadata: CattleDrivePackageMetadata;

  constructor(
    name: string,
    commits: readonly Commit[],
    options: WorldOptions = {},
  ) {
    this.token = dag.setSecret(`e2e-token-${name}`, CANARY);
    this.metadata = options.metadata ?? CattleDrivePackageMetadata.Npm;
    const gitHost = `git-${name}`;
    const githubHost = `github-${name}`;
    this.gitHost = gitHost;
    this.githubHost = githubHost;
    this.git = dag
      .container()
      .from(BUN)
      .withExec(["apk", "add", "--no-cache", "git", "git-daemon"])
      .withNewFile("/srv/server.js", GIT_SERVER)
      .withDirectory("/srv/git", seed(commits))
      .withSecretVariable("TOKEN", this.token)
      .withExposedPort(8080)
      .asService({ args: ["bun", "/srv/server.js"] })
      .withHostname(gitHost);
    this.github = dag
      .container()
      .from(BUN)
      .withNewFile("/srv/server.js", GITHUB_SERVER)
      .withSecretVariable("TOKEN", this.token)
      .withExposedPort(8080)
      .asService({ args: ["bun", "/srv/server.js"] })
      .withHostname(githubHost);
  }

  /** Run a scenario with both services up, and stop them however it ends. */
  async run(scenario: (world: World) => Promise<void>): Promise<void> {
    await this.git.start();
    await this.github.start();
    // A custom hostname resolves only within this module's DNS search domain,
    // and Cattle Drive's containers have their own. An address works for both.
    this.repository = `http://${await address(this.gitHost)}:8080/${SLUG}.git`;
    this.api = `http://${await address(this.githubHost)}:8080`;
    try {
      await scenario(this);
    } finally {
      await this.github.stop();
      await this.git.stop();
    }
  }

  cattleDrive(): CattleDrive {
    return cattleDrive(this.repository, this.token, {
      branch: "main",
      metadata: this.metadata,
      authorName: "Cattle Drive Test",
      authorEmail: "cattle-drive@example.com",
      apiUrl: this.api,
      uploadsUrl: `${this.api}/uploads`,
    });
  }

  /** A consumer's toolchain: no Git, curl or credentials, only git-cliff. */
  toolchain(): Container {
    return dag.container().from(GIT_CLIFF).withWorkdir("/src");
  }

  /** Prepare with the test toolchain, as a consumer's `release` would. */
  prepare(format: string[] = []) {
    return this.cattleDrive().prepare(this.toolchain(), [], {
      format,
      gitCliff: "git-cliff",
    });
  }

  /** Run a script in a fresh clone of the remote, with the canary as credentials. */
  async inRemote(script: string): Promise<string> {
    return live(author(dag.container().from(GIT)))
      .withSecretVariable("GITHUB_TOKEN", this.token)
      .withExec(["git", "config", "--global", "credential.helper", HELPER])
      .withExec([
        "sh",
        "-c",
        `set -eu; git clone --quiet "${this.repository}" /r; cd /r; ${script}`,
      ])
      .stdout();
  }

  /** Push a new commit to main behind Cattle Drive's back. */
  async pushConcurrentCommit(): Promise<void> {
    await this.inRemote(
      'git commit --quiet --allow-empty -m "feat: concurrent change"; git push --quiet origin HEAD:main',
    );
  }

  /** Call a fake-server control endpoint. */
  async control(
    host: "git" | "github",
    path: string,
    body?: unknown,
  ): Promise<string> {
    const base =
      host === "git" ? this.repository.replace(/\/rancher.*$/, "") : this.api;
    let container = live(dag.container().from(CURL));
    const args = [
      "curl",
      "-sS",
      "--fail-with-body",
      `${base}/_control/${path}`,
    ];
    if (body !== undefined) {
      container = container.withNewFile("/tmp/body", JSON.stringify(body));
      args.push(
        "-X",
        "POST",
        "-H",
        "Content-Type: application/json",
        "--data-binary",
        "@/tmp/body",
      );
    } else if (host === "git") {
      args.push("-X", "POST");
    }
    return container.withExec(args).stdout();
  }

  async releases(): Promise<FakeRelease[]> {
    return JSON.parse(
      await this.control("github", "releases"),
    ) as FakeRelease[];
  }

  async requests(): Promise<FakeRequest[]> {
    return JSON.parse(
      await this.control("github", "requests"),
    ) as FakeRequest[];
  }
}

export interface FakeRelease {
  id: number;
  tag_name: string;
  name: string;
  body: string;
  html_url: string;
  assets: { name: string; size: number }[];
}

export interface FakeRequest {
  method: string;
  path: string;
  authorized: boolean;
}

/** A build artifact, as a consumer's pack step would produce. */
export function tarball(name: string): File {
  return dag.directory().withNewFile(name, `contents of ${name}\n`).file(name);
}

/** The repository files every scenario starts with, for a metadata kind. */
export function baseFiles(
  metadata: CattleDrivePackageMetadata,
  version = "0.1.0",
): Record<string, string> {
  const files: Record<string, string> = {
    "cliff.toml": CLIFF_TOML,
    "README.md": "# herd\n",
  };
  if (metadata !== CattleDrivePackageMetadata.None) {
    files["package.json"] = PACKAGE_JSON(version);
  }
  if (metadata === CattleDrivePackageMetadata.Npm) {
    files["package-lock.json"] = PACKAGE_LOCK(version);
  }
  if (metadata === CattleDrivePackageMetadata.Bun) {
    files["bun.lock"] = BUN_LOCK;
  }
  return files;
}

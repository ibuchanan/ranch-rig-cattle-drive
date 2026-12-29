/**
 * Cattle Drive's own containers: Git for history and refs, curl for the GitHub
 * API. The token reaches each only as a secret variable, never as an argument,
 * a URL, Git configuration, or module-process plaintext.
 */
import { createHash, randomUUID } from "node:crypto";

import {
  type Container,
  dag,
  type Directory,
  type File,
  type Secret,
} from "@dagger.io/core";

import { parseLsRemote, redact } from "./refs.ts";

/** alpine/git v2.56.1 */
const GIT_IMAGE =
  "alpine/git:v2.56.1@sha256:6b1d697616ee661cada7b2eb3e46202087ccb6aa14cdee2b316b3cf0f2930d06";
/** curlimages/curl 8.24.0 */
const CURL_IMAGE =
  "curlimages/curl:8.24.0@sha256:7e4453d5b75226300a567e6b7b865d8c0da503d1550bbf5cd57849d69c8d9d4c";

export const SRC = "/src";

/** Answers Git's credential requests from the secret variable, and nothing else. */
const CREDENTIAL_HELPER =
  '!f() { test "$1" = get || exit 0; echo username=x-access-token; echo "password=$GITHUB_TOKEN"; }; f';

/**
 * One GitHub API request. The Authorization header goes through a file
 * written by the shell builtin printf, so the token is never in an argument.
 */
const REQUEST = `set -eu
printf 'Authorization: Bearer %s\\n' "$GITHUB_TOKEN" > /tmp/auth
: > /tmp/response
set -- -sS -X "$METHOD" -H @/tmp/auth \\
  -H 'Accept: application/vnd.github+json' \\
  -H 'X-GitHub-Api-Version: 2022-11-28' \\
  -o /tmp/response -w '%{http_code}'
if [ -f /tmp/payload ]; then
  set -- "$@" -H "Content-Type: $CONTENT_TYPE" --data-binary @/tmp/payload
fi
curl "$@" "$URL" > /tmp/status
`;

/** What every Cattle Drive container needs to reach the remote. */
export interface RemoteConfig {
  repository: string;
  githubToken: Secret;
  branch: string;
  authorName: string;
  authorEmail: string;
  apiUrl: string;
  uploadsUrl: string;
}

/** Bust the exec cache: for anything that reads or writes remote state. */
export function live(container: Container): Container {
  return container.withEnvVariable("CATTLE_DRIVE_NONCE", randomUUID());
}

export function gitContainer(remote: RemoteConfig): Container {
  return dag
    .container()
    .from(GIT_IMAGE)
    .withEnvVariable("GIT_TERMINAL_PROMPT", "0")
    .withExec([
      "git",
      "config",
      "--global",
      "credential.helper",
      CREDENTIAL_HELPER,
    ])
    .withExec(["git", "config", "--global", "advice.detachedHead", "false"])
    .withExec(["git", "config", "--global", "init.defaultBranch", "main"])
    .withSecretVariable("GITHUB_TOKEN", remote.githubToken);
}

/** The configured author as both author and committer, which also makes it the tagger. */
export function asAuthor(
  container: Container,
  remote: RemoteConfig,
): Container {
  return container
    .withEnvVariable("GIT_AUTHOR_NAME", remote.authorName)
    .withEnvVariable("GIT_AUTHOR_EMAIL", remote.authorEmail)
    .withEnvVariable("GIT_COMMITTER_NAME", remote.authorName)
    .withEnvVariable("GIT_COMMITTER_EMAIL", remote.authorEmail);
}

interface RemoteState {
  refs: Map<string, string>;
  /** Changes whenever any tag changes, so a clone keyed on it can't serve stale tags. */
  tagsKey: string;
}

/** The remote's branch heads and tags, read now. */
export async function readRemote(remote: RemoteConfig): Promise<RemoteState> {
  const output = await live(gitContainer(remote))
    .withExec(["git", "ls-remote", "--branches", "--tags", remote.repository])
    .stdout();
  const refs = parseLsRemote(output);
  const tags = [...refs]
    .filter(([name]) => name.startsWith("refs/tags/"))
    .map(([name, sha]) => `${sha} ${name}`)
    .sort();
  const tagsKey = createHash("sha256").update(tags.join("\n")).digest("hex");
  return { refs, tagsKey };
}

/** A full clone with tags, detached at a commit; cached by commit and tags. */
export function clone(
  remote: RemoteConfig,
  commit: string,
  tagsKey: string,
): Directory {
  return gitContainer(remote)
    .withEnvVariable("CATTLE_DRIVE_COMMIT", commit)
    .withEnvVariable("CATTLE_DRIVE_TAGS", tagsKey)
    .withExec([
      "git",
      "clone",
      "--quiet",
      "--no-checkout",
      remote.repository,
      SRC,
    ])
    .withWorkdir(SRC)
    .withExec(["git", "checkout", "--quiet", "--detach", commit])
    .directory(SRC);
}

interface Response {
  status: number;
  body: string;
}

interface Payload {
  file: File;
  contentType: string;
}

export function jsonPayload(json: string): Payload {
  return {
    file: dag
      .directory()
      .withNewFile("payload.json", json)
      .file("payload.json"),
    contentType: "application/json",
  };
}

/** One GitHub API request from the curl container. */
export async function request(
  remote: RemoteConfig,
  method: string,
  url: string,
  payload?: Payload,
): Promise<Response> {
  let container = live(dag.container().from(CURL_IMAGE))
    .withEnvVariable("METHOD", method)
    .withEnvVariable("URL", url);
  if (payload) {
    container = container
      .withFile("/tmp/payload", payload.file)
      .withEnvVariable("CONTENT_TYPE", payload.contentType);
  }
  const done = container
    .withSecretVariable("GITHUB_TOKEN", remote.githubToken)
    .withExec(["sh", "-c", REQUEST]);
  const status = Number((await done.file("/tmp/status").contents()).trim());
  const body = await done.file("/tmp/response").contents();
  return { status, body };
}

export function httpError(action: string, response: Response): Error {
  const detail = redact(response.body.trim().slice(0, 500));
  return new Error(
    `GitHub returned HTTP ${response.status} when trying to ${action}${detail ? `: ${detail}` : ""}`,
  );
}

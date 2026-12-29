/** Create, or complete, the GitHub Release for a pushed tag (specification section 8.5). */
import type { File } from "@dagger.io/core";

import { repositorySlug } from "./refs.ts";
import {
  createReleaseBody,
  isAlreadyExists,
  parseRelease,
  planAssets,
  publishReport,
  type Release,
} from "./release.ts";
import {
  gitContainer,
  httpError,
  jsonPayload,
  live,
  type RemoteConfig,
  request,
} from "./remote.ts";

/** The annotated tag's message from the remote, or the fallback notes for a lightweight tag. */
async function releaseNotes(
  remote: RemoteConfig,
  tag: string,
  notes: string,
): Promise<string> {
  const ref = `refs/tags/${tag}`;
  const fetched = live(gitContainer(remote))
    .withWorkdir("/repo")
    .withExec(["git", "init", "--quiet"])
    .withExec([
      "git",
      "fetch",
      "--quiet",
      "--no-tags",
      remote.repository,
      `+${ref}:${ref}`,
    ]);
  const type = (
    await fetched.withExec(["git", "cat-file", "-t", ref]).stdout()
  ).trim();
  if (type === "tag") {
    const message = await fetched
      .withExec(["git", "tag", "--list", "--format=%(contents)", tag])
      .stdout();
    return message.trimEnd();
  }
  if (notes.trim() === "") {
    throw new Error(
      `${tag} is a lightweight tag, which carries no release notes. Pass notes: render them with git-cliff --current from checkout(${tag}, …).`,
    );
  }
  return notes;
}

async function findOrCreateRelease(
  remote: RemoteConfig,
  api: string,
  tag: string,
  notes: () => Promise<string>,
): Promise<Release> {
  const byTag = `${api}/releases/tags/${encodeURIComponent(tag)}`;
  const found = await request(remote, "GET", byTag);
  if (found.status === 200) return parseRelease(found.body);
  if (found.status !== 404)
    throw httpError(`read the release for ${tag}`, found);

  const body = createReleaseBody(tag, await notes());
  const created = await request(
    remote,
    "POST",
    `${api}/releases`,
    jsonPayload(body),
  );
  if (created.status === 201) return parseRelease(created.body);
  if (isAlreadyExists(created.status, created.body)) {
    // Another run created it in between: use that one.
    const again = await request(remote, "GET", byTag);
    if (again.status === 200) return parseRelease(again.body);
    throw httpError(`read the release for ${tag}`, again);
  }
  throw httpError(`create the release for ${tag}`, created);
}

/** Publish a tag's release and attach assets missing from it. Safe to repeat. */
export async function publishTag(
  remote: RemoteConfig,
  tag: string,
  assets: readonly File[],
  notes: string,
): Promise<string> {
  const slug = repositorySlug(remote.repository);
  const api = `${remote.apiUrl.replace(/\/+$/, "")}/repos/${slug}`;
  const uploads = `${remote.uploadsUrl.replace(/\/+$/, "")}/repos/${slug}`;

  const release = await findOrCreateRelease(remote, api, tag, () =>
    releaseNotes(remote, tag, notes),
  );
  const named = await Promise.all(
    assets.map(async (file) => ({ file, name: await file.name() })),
  );
  const plan = planAssets(
    release.assetNames,
    named.map(({ name }) => name),
  );
  const kept = [...plan.keep];
  for (const { file, name } of named) {
    if (!plan.upload.includes(name)) continue;
    const url = `${uploads}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`;
    const uploaded = await request(remote, "POST", url, {
      file,
      contentType: "application/octet-stream",
    });
    if (isAlreadyExists(uploaded.status, uploaded.body)) {
      kept.push(name);
    } else if (uploaded.status !== 201) {
      throw httpError(`upload ${name} to ${tag}`, uploaded);
    }
  }
  return publishReport(release.htmlUrl, kept);
}

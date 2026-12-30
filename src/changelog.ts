/** Unreleased sections in CHANGELOG.md (specification 01, section 10.1). */

import { CHANGELOG } from "./metadata.ts";

/**
 * The first Markdown heading git-cliff rendered, trimmed of trailing space.
 * Rendered without a version, it's the consumer's own unreleased heading,
 * whatever its template calls it; undefined when the template renders none.
 */
export function firstHeading(rendered: string): string | undefined {
  return rendered
    .split("\n")
    .map((line) => line.trimEnd())
    .find((line) => /^#{1,6}\s/.test(line));
}

/** The 1-based line on which the heading appears as a whole line, if it does. */
export function lineOf(text: string, heading: string): number | undefined {
  const index = text
    .split("\n")
    .findIndex((line) => line.trimEnd() === heading);
  return index === -1 ? undefined : index + 1;
}

/** Why a release can't be written over an existing unreleased section, and the fix. */
export function unreleasedSectionError(heading: string, line: number): string {
  return [
    `${CHANGELOG} has an unreleased section, "${heading}", at line ${line}.`,
    "Releasing would leave it below the new release.",
    "Remove the section, moving any hand-written notes into commit messages, and push again.",
    "If a script writes the section, such as `git cliff --unreleased -o CHANGELOG.md`, stop running it: Cattle Drive writes the changelog.",
  ].join(" ");
}

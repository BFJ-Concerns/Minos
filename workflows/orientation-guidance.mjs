// Reads the guidance documents a run's orientation record lists, for the
// deterministic input builders. Setup wrote the record after reading each
// document once; this re-read is the builder's own fail-closed check that
// each document is still a regular, non-empty file inside its checkout
// and within the size limit.

import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

export const MAXIMUM_GUIDANCE_BYTES = 262_144;

export function guidanceFromOrientation(orientation) {
  const entries = orientation?.guidance;
  if (!Array.isArray(entries) || entries.length === 0)
    throw new Error("orientation lists no guidance");
  const workspace = orientation.repository;
  if (typeof workspace !== "string" || workspace === "")
    throw new Error("orientation names no repository checkout");
  return entries.map((entry, index) => {
    const source = entry && entry.source;
    if (
      !source || typeof source.path !== "string" || source.path === "" ||
      (source.repository !== undefined && !isRepositoryName(source.repository)) ||
      typeof entry.location !== "string" || entry.location === "" ||
      (entry.origin !== "configured" && entry.origin !== "checked-in")
    ) throw new Error(`orientation guidance entry ${index} is malformed`);
    const checkout = source.repository === undefined
      ? workspace
      : join(dirname(workspace), "guidance", source.repository);
    const root = realpathSync(checkout);
    const location = realpathSync(entry.location);
    const fromRoot = relative(root, location);
    if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot))
      throw new Error(`guidance ${entry.location} resolves outside its checkout`);
    const stat = statSync(location);
    if (!stat.isFile()) throw new Error(`guidance ${location} is not a regular file`);
    if (stat.size > MAXIMUM_GUIDANCE_BYTES)
      throw new Error(`guidance ${location} exceeds ${MAXIMUM_GUIDANCE_BYTES} bytes`);
    const content = readFileSync(location, "utf8");
    if (content.trim() === "") throw new Error(`guidance ${location} is empty`);
    return {
      repository: source.repository === undefined ? null : source.repository,
      path: source.path,
      origin: entry.origin,
      content,
    };
  });
}

function isRepositoryName(name) {
  return typeof name === "string" && /^[\w.-]+\/[\w.-]+$/.test(name)
    && name.split("/").every((part) => part !== "." && part !== "..");
}

// A workflow's check of the guidance its input builder attached from
// guidanceFromOrientation: the entries, or null when any is malformed.
export function projectGuidanceFromInput(input) {
  const guidance = input && input.guidance;
  if (!Array.isArray(guidance) || guidance.length === 0) return null;
  for (const entry of guidance) {
    if (
      !entry ||
      typeof entry.path !== "string" ||
      entry.path === "" ||
      (entry.repository !== null && (typeof entry.repository !== "string" || entry.repository === "")) ||
      (entry.origin !== "configured" && entry.origin !== "checked-in") ||
      typeof entry.content !== "string" ||
      entry.content.trim() === ""
    ) return null;
  }
  return guidance;
}

// One block per guidance document, in the configured order: the reviewed
// project's declared intent, as the repository owner names it.
export function projectGuidanceSection(guidance) {
  return guidance.map((entry) =>
    `<project-guidance origin="${entry.origin}"${entry.repository === null ? "" : ` repository="${entry.repository}"`} path="${entry.path}">\n` +
    `${entry.content}\n</project-guidance>`
  ).join("\n\n");
}

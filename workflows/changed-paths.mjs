import { execFileSync } from "node:child_process";

// By default a rename counts at both paths, so moving a file out of a
// brief's scope still engages it. A quick review divides the diff by each
// file's displayed path, which is the destination for a rename.
export function changedPaths(workspace, base, head, { includeRenameSource = true } = {}) {
  const renames = includeRenameSource ? "--no-renames" : "--find-renames";
  return execFileSync("git", ["-C", workspace, "diff", renames, "--name-only", "-z", `${base}...${head}`, "--"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: Infinity,
  }).split("\0").filter(Boolean);
}

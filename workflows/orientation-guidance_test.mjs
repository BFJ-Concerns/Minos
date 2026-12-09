import "./isolate-from-live-run.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { guidanceFromOrientation } from "./orientation-guidance.mjs";

test("orientation reads each document only within its own checkout", (t) => {
  const run = mkdtempSync(join(tmpdir(), "minos-guidance-"));
  t.after(() => rmSync(run, { recursive: true, force: true }));
  const workspace = join(run, "workspace");
  const sibling = join(run, "workspace-sibling");
  const secondary = join(run, "guidance", "owner", "plans");
  for (const checkout of [workspace, sibling, secondary]) {
    mkdirSync(checkout, { recursive: true });
    writeFileSync(join(checkout, "README.md"), checkout === secondary ? "Secondary." : "Project.");
  }
  symlinkSync("README.md", join(workspace, "AGENTS.md"));
  symlinkSync(sibling, join(workspace, "docs"));
  symlinkSync(workspace, join(secondary, "docs"));
  const orientation = (checkout, path, repository) => ({
    repository: workspace,
    guidance: [{ source: { path, repository }, location: join(checkout, path), origin: "configured" }],
  });

  assert.equal(guidanceFromOrientation(orientation(workspace, "AGENTS.md"))[0].content, "Project.");
  assert.equal(guidanceFromOrientation(orientation(secondary, "README.md", "owner/plans"))[0].content, "Secondary.");
  assert.throws(() => guidanceFromOrientation(orientation(workspace, "docs/README.md")), /resolves outside its checkout/);
  assert.throws(() => guidanceFromOrientation(orientation(secondary, "docs/README.md", "owner/plans")), /resolves outside its checkout/);
});

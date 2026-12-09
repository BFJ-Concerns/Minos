// Resolves which engine, model and effort each workflow role runs on.
// The service exports the operator's explicit choices as MINOS_ROUTING and
// the run body exports the engines whose auth it seeded as
// MINOS_PROVISIONED_ENGINES; an unset role defaults by `defaultEngine`
// below. The input builders attach the resolved table to every
// workflow's arguments, so no workflow carries an engine or model of its
// own — a workflow that received no routing fails before dispatch.

// `judgement` is the role every one-shot judgement stage of the run driver
// takes (workflows/judgements/README.md). `description` is the role of the
// one stage that serves no run, the stage that writes the description Minos
// keeps of a repository. `walkthrough` and `walkthrough-diagrams` are the
// roles of the two stages that write a pull request's walkthrough
// (workflows/walkthrough.mjs): the one that reads the change and writes it,
// and the one that traces the flows its diagrams show.
export const ROLES = [
  "exploration", "proposer", "verifier", "brief-planner", "judgement", "description",
  "walkthrough", "walkthrough-diagrams",
];
// `agy` is Google's Antigravity CLI, the one way Minos reaches Gemini: the
// runtime drives the CLI signed in on the machine, never another client.
export const ENGINES = ["claude", "codex", "agy"];
// The Ensemble runtime's canonical effort domain; the Go loader validates the
// configured value against the same list, so nothing the run receives can be
// refused at dispatch, and a test holds both to the vendored runtime's.
export const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

const DEFAULT_MODEL = { claude: "claude-opus-5-5", codex: "gpt-6.1-sol", agy: "gemini-4-neon" };
// GPT-6.2 Sol keeps proposal costs down. Claude Opus verifies the findings
// and grades their severity. Both run at medium effort by default.
const PAIRED_MODEL = { proposer: { codex: "gpt-6.2-sol" } };
const DEFAULT_EFFORT = {
  exploration: "high",
  proposer: "medium",
  verifier: "medium",
  "brief-planner": "high",
  judgement: "medium",
  description: "medium",
  walkthrough: "xhigh",
  "walkthrough-diagrams": "xhigh",
};
// The documented recommendation: every finding-proposing and planning role on
// GPT, every verifier on Claude, so a finding is checked by the family that
// did not propose it. A judgement stage decides a run's course or its
// published result and proposes nothing; it takes Claude. So does the
// description stage, whose prose is handed to the legs of both families
// and checked by none. The walkthrough is published prose checked by none
// and takes Claude as well; its diagrams are a tracing of the code, a
// read-and-report leg, which Codex takes. The project's owner chose Claude
// Opus for the first and Gemini Neon for the second, both at xhigh, so the
// tracing takes agy wherever agy is provisioned (PREFERRED_ENGINE).
const PAIRED_ENGINE = {
  exploration: "codex",
  proposer: "codex",
  verifier: "claude",
  "brief-planner": "codex",
  judgement: "claude",
  description: "claude",
  walkthrough: "claude",
  "walkthrough-diagrams": "codex",
};

// A role whose preferred engine is provisioned takes it ahead of the
// pairing.
const PREFERRED_ENGINE = { "walkthrough-diagrams": "agy" };

// The engine an unset role takes: its preferred engine where that is
// provisioned; the Claude–Codex pairing where both are; otherwise the first
// provisioned engine in ENGINES order, so agy takes a role only where
// neither Claude nor Codex is provisioned.
export function defaultEngine(role, provisioned) {
  const preferred = PREFERRED_ENGINE[role];
  if (preferred && provisioned.includes(preferred)) return preferred;
  if (provisioned.includes("claude") && provisioned.includes("codex")) return PAIRED_ENGINE[role];
  return ENGINES.find((engine) => provisioned.includes(engine));
}

// The capabilities a leg on engine is dispatched without. A leg goes
// without skills and subagents wherever its engine can withhold them. The
// runtime knows no way to withhold them from one agy session and refuses
// the request there, so a leg on agy withholds nothing; what that leg
// can reach is what the run's agy seed gives it.
export function withheldCapabilities(engine) {
  return engine === "agy" ? [] : ["skills", "agents"];
}

export function defaultModel(role, engine) {
  return (PAIRED_MODEL[role] && PAIRED_MODEL[role][engine]) || DEFAULT_MODEL[engine];
}

function assertConfiguredRole(role, entry) {
  if (entry === undefined) return;
  if (!entry || typeof entry !== "object" || Array.isArray(entry))
    throw new Error(`routing.${role} must be an object`);
  for (const key of Object.keys(entry))
    if (!["engine", "model", "effort"].includes(key)) throw new Error(`routing.${role}.${key} is not a routing field`);
  if (entry.engine !== undefined && !ENGINES.includes(entry.engine))
    throw new Error(`routing.${role}.engine must be one of ${ENGINES.join(", ")}`);
  if (entry.model !== undefined && (typeof entry.model !== "string" || entry.model === ""))
    throw new Error(`routing.${role}.model must be a non-empty string`);
  if (entry.effort !== undefined && !EFFORTS.includes(entry.effort))
    throw new Error(`routing.${role}.effort must be one of ${EFFORTS.join(", ")}`);
  if (entry.model !== undefined && entry.engine === undefined)
    throw new Error(`routing.${role}.model needs routing.${role}.engine, which names the model's family`);
}

export function resolveRouting({ configured = {}, provisioned }) {
  if (!Array.isArray(provisioned) || provisioned.length === 0 || provisioned.some((engine) => !ENGINES.includes(engine)))
    throw new Error(`provisioned engines must be a non-empty subset of ${ENGINES.join(", ")}`);
  if (!configured || typeof configured !== "object" || Array.isArray(configured))
    throw new Error("routing must be an object keyed by role");
  for (const role of Object.keys(configured))
    if (!ROLES.includes(role)) throw new Error(`routing.${role} is not a workflow role`);
  const routing = {};
  for (const role of ROLES) {
    const entry = configured[role];
    assertConfiguredRole(role, entry);
    const engine = entry && entry.engine !== undefined
      ? entry.engine
      : defaultEngine(role, provisioned);
    if (!provisioned.includes(engine))
      throw new Error(`routing.${role}.engine names ${engine}, which this deployment has not provisioned`);
    routing[role] = {
      engine,
      model: entry && entry.model !== undefined ? entry.model : defaultModel(role, engine),
      effort: entry && entry.effort !== undefined ? entry.effort : DEFAULT_EFFORT[role],
    };
  }
  return routing;
}

// The run's routing, from the environment the service and run body
// exported. MINOS_PROVISIONED_ENGINES is required; MINOS_ROUTING is
// optional and holds only the roles the operator set.
export function routingFromEnvironment(env = process.env) {
  const provisionedText = env.MINOS_PROVISIONED_ENGINES;
  if (typeof provisionedText !== "string" || provisionedText.trim() === "")
    throw new Error("MINOS_PROVISIONED_ENGINES is required");
  let configured = {};
  if (env.MINOS_ROUTING !== undefined && env.MINOS_ROUTING !== "") {
    try {
      configured = JSON.parse(env.MINOS_ROUTING);
    } catch (error) {
      throw new Error(`MINOS_ROUTING is not valid JSON (${error.message})`);
    }
  }
  return resolveRouting({ configured, provisioned: provisionedText.trim().split(/\s+/) });
}

// A workflow's check of the resolved routing its input builder attached: every role's engine,
// model and effort, already defaulted for what the deployment provisioned.
// Nothing here is fixed in source; a missing or malformed table fails the
// workflow before any dispatch.
export function routingFromInput(input) {
  const routing = input && input.routing;
  if (!routing || typeof routing !== "object" || Array.isArray(routing)) return null;
  for (const role of ROLES) {
    const entry = routing[role];
    if (
      !entry ||
      !ENGINES.includes(entry.engine) ||
      typeof entry.model !== "string" || entry.model === "" ||
      typeof entry.effort !== "string" || entry.effort === ""
    ) return null;
  }
  return routing;
}

---
description: Install, configure and operate a Minos deployment, from host prerequisites and forge credentials to run liveness, the operator's web page, status serving and review briefs
---
# Deployment

Minos runs on Linux under a functioning systemd user manager (systemd 250 or
later), because each review runs as a transient user unit, started with
`ExitType=main`, a property systemd added in version 250; in a container,
use an image that runs systemd as its init. The host needs Claude Code or the
Codex CLI (at least one), Node.js, Git, Bash, curl, jq, openssl, OpenSSH
client utilities, ssh-keygen, tar, zstd, sha256sum, GNU find and `ps`
(procps) installed (openssl signs the GitHub App token; `ps` lets a run's
stop find its processes), plus Go wherever the service binary is built.
Node must be 24.14.0 or later: the vendored review runtime refuses to
start under an older one, and the runtime installer stops on it. Runs
take `node` from the user manager's PATH (step 2 below), so that PATH has
to reach a Node of that version too. `scripts/expected-tool-versions`
records recommended minimum version ranges, Node 26.12.0 among them.
Newer stable versions satisfy those ranges without a warning. The
default routing uses both engines: `claude-opus-5-5` on Claude Code, and
`gpt-6.2-sol` and `gpt-6.1-sol` on Codex. That takes a Claude Code
subscription or gateway credential for the Claude engine, and a Codex
(ChatGPT) account or a model provider Codex can reach, such as a gateway,
for the Codex engine. A host with only one engine
provisioned runs every role on it, and so checks no finding with a family
other than the one that proposed it. The default pairs the families
because a verifier from the proposer's own family measurably prefers that
family's proposals. A single-engine host gives that check up, so its
verifier's lean towards its own family's findings goes uncorrected.
Reviews never build or test the
reviewed repository, so no repository toolchains are needed.

Minos adds no sandbox of its own: a run holds the engine and forge
credentials while its agents read untrusted pull-request content, with
nothing between them and the host. Isolating the deployment — a dedicated
container or VM — is recommended so that a misbehaving run can reach only
what Minos itself needs; it is not required.

Every model provider that a run's routing sends work to receives the
source of the enrolled repositories, and so does the provider of the
`description` role wherever [repository descriptions](#repository-descriptions)
are enabled, since that stage clones and reads the default branch outside
any run. With the default routing and both engines provisioned, that is
both: the review agents and judgement stages read the diff and the repository's files through their
engine, and the description stage reads the default branch's files, so Anthropic, OpenAI or a gateway
in between sees that source. The run archives carry it too. Each archive
holds the run's Claude transcripts, Codex rollouts and Ensemble records, and
those hold the source the agents read, so the archive host and its
destination keep copies for as long as the archives are kept. The failure
record carries it as well: the digest the sweep records for a crashed run
holds the tails of its transcripts, and goes to `runs.failure-log` or, with
`runs.failures-repo` set, is committed to that repository and pushed, which
may sit on another forge or be more widely readable than the repository
reviewed (see *How runs and the sweep behave* below). Enrol a private repository only where
its owner accepts all three.

## Check the release binary

In the directory containing the downloaded `minos-linux-amd64`, set `tag`
to the release's exact tag and run the check below. It compares the local
file with the SHA-256 digest GitHub records for that release asset. Install
the file only if the command prints `minos-linux-amd64: OK`.

```sh
tag=vX.Y.Z
digest=$(curl -fsSL "https://api.github.com/repos/BFJ-Concerns/Minos/releases/tags/$tag" |
  jq -er '.assets[] | select(.name == "minos-linux-amd64")
    | .digest | strings | select(test("^sha256:[0-9a-f]{64}$"))') &&
  printf '%s  minos-linux-amd64\n' "${digest#sha256:}" | sha256sum --check --strict
```

[releases]: https://github.com/BFJ-Concerns/Minos/releases

## Install and configure

1. On Linux amd64, download `minos-linux-amd64` from the
   [GitHub releases page][releases]. [Check its SHA-256 digest](#check-the-release-binary)
   and install it with `sudo install -m 0755 minos-linux-amd64 /usr/local/bin/minos`.
   Use the source files for the same tag for the remaining steps. For a
   release without a binary asset or for another architecture, run
   `go build -o minos ./cmd/minos` from the source tree with Go 1.27.2 or
   later. Install it with `sudo install -m 0755 ./minos /usr/local/bin/minos`.
2. Install the whole of `scripts/adaptations/` under
   `/opt/minos/adaptations` — one directory per forge (`forgejo`, `github`),
   each keeping its basenames and modes; install the whole of `scripts/run-body/`
   under `/opt/minos/run-body`, each file keeping its basename and mode. Copy
   the directory rather than a named list: the scripts source their shared
   pieces — `cgroup-memory.sh`, `archive-transport.sh` — from beside
   themselves, and a run-body missing one fails at the step that needed it.
   Install `scripts/provision-archive-transport` and
   `scripts/provision-failure-checkout` under `/opt/minos`, with executable
   mode; they are used only with an archive host and a failure-ledger
   repository respectively. Only where runs are archived
   ([the whole procedure](#set-up-run-archiving)): on the archive
   host, install `scripts/archive-receiver` where the
   archive account can run it and provision the account with
   `provision-archive-transport destination PUBLIC_KEY DESTINATION
   AUTHORIZED_KEYS BOX_ADDRESS RECEIVER_PATH`: the box's key lands in the
   account's `authorized_keys` as one `restrict,from=…,command=…` line, so
   the key opens no shell and works only from the box's address. The command
   accepts an archive artefact under `DESTINATION`, commits it once the box's
   pipeline succeeds, and lists timing sidecars or stored bundles.
   Re-running provisioning replaces an earlier line for the same key. When
   you upgrade Minos, install that release's `archive-receiver` on the
   archive host too: an older copy refuses the bundle listing the web page's
   **Archives** screen asks for. Copy
   `docs/` to `/opt/minos/docs` so the installed systemd units can link to the
   guide. Install
   `deploy/environment.d/50-minos-path.conf` as
   `~/.config/environment.d/50-minos-path.conf` — the shipped file already
   uses `${HOME}` for the per-user bin directories, so it is portable
   without edits. After installing, run `systemctl --user daemon-reload`
   and re-login (or `systemctl --user import-environment PATH` to apply
   an existing shell PATH immediately). Transient run units inherit PATH
   from the user manager; the manager's default PATH omits per-user
   directories like `~/.local/bin` and `~/.cargo/bin`, where the agent
   CLIs are commonly installed.
3. Run `scripts/install-review-runtime /opt/minos`. Before installing
   anything it checks the host's tools against
   `scripts/expected-tool-versions`: it stops, naming every gap, when a
   required tool check fails, neither engine CLI is installed, or the review
   runtime refuses to start under the installed Node. For tools with a
   recommended minimum, it warns about older or unrecognised versions.
   It then installs the complete test-free
   review runtime under `/opt/minos`: the vendored Ensemble launcher and
   its provenance files, the adjudication wrapper and adapter, and every
   non-test workflow file. It also verifies the launcher against
   `ensemble.mjs.sha256`.
4. Copy `deploy/etc/minos` to `/etc/minos`, replace the placeholder values,
   and add one repository TOML file per opted-in repository under
   `repos/`. The service discovers repositories by globbing `repos/*.toml`:
   the shipped `owner--repository.toml.example` is a template, not a loaded
   file — copy and rename it to end in `.toml`. The filename itself carries
   no identity; `forge`, `owner` and `repo` inside the file do.

   `service.toml` and every repository file are read strictly: a key Minos
   does not know stops the load with `unknown TOML keys:` and the file and
   keys it found. The receiver reloads service and repository settings for
   each webhook delivery and each request to its status routes and web
   page, but reads `[listener]` — `bind`, `status-token-file` and
   `page-credential-file` — only when it starts: restart it after changing
   any of them. The token and credential files' contents are read at each
   use.

   The `.env` files (`run-body.env`, `archive.env`) are sourced as shell
   programs with `set -a` (automatic export), not parsed as generic dotenv
   files. Shell expansion and commands execute during loading; values must
   obey shell quoting rules.

   In `run-body.env`:

   - the run body starts `/opt/minos/workflows/run-driver.mjs` in the
     standard install. Set `MINOS_RUN_DRIVER` if the driver is installed
     elsewhere. Review workers and judgement stages resolve `claude`
     and `codex` through the inherited PATH (the `environment.d` file
     from step 2), which must reach every engine the deployment runs;
   - set `MINOS_CLAUDE_CONFIG_SEED` to a directory containing known-good,
     non-interactive Claude configuration to provision Claude. Install
     Claude Code natively. A deployment needs at least one provisioned
     engine;
   - set `MINOS_CODEX_CONFIG_SEED` to a directory containing known-good,
     non-interactive Codex configuration — ChatGPT sign-in state, or a
     `config.toml` naming a model provider (below) — or leave it unset
     to run without the Codex engine: an engine is provisioned exactly
     when its seed is named, and the workflows route every role by what is
     provisioned (`[routing]` in `service.toml` names any role the operator
     pins; unset roles pair the families when both are provisioned and
     run on the one engine otherwise); and
   - check that `MINOS_REVIEW_WORKFLOW`, `MINOS_SETUP_WORKSPACE`,
   `MINOS_ARCHIVE_RUN` and the
   other installed paths match the deployment. Configure `archive.env` with
   the archive SSH host, identity and pinned known-hosts file
   ([setting up run archiving](#set-up-run-archiving)); the
   destination lives on the archive host, bound into the key's forced
   command below, so the box never names it.

   The shipped configuration archives runs and pushes crash digests to a
   failure-ledger repository. A deployment without an archive host turns
   archiving off in three places: remove `MINOS_ARCHIVE_RUN` and
   `MINOS_ARCHIVE_CONFIG` from `run-body.env`, delete
   `/etc/minos/archive.env` (`run-body` falls back to `archive-run`
   whenever `archive.env` in the configuration root is readable), and
   remove `archive-command` from `[runs]` in `service.toml`. Left on with
   no host, every run's directory is kept for an archive retry. A run
   directory under `runs.dir` that already holds `.archive-pending` when
   `archive-command` is removed is refused on every later sweep pass
   (`archive pending but runs.archive-command is unset`) and never
   removed: archive those directories or delete them by hand first. A
   deployment without a ledger repository removes `failures-repo` and
   `failures-credential-file` from `[runs]`; the sweep then appends crash
   digests to `runs.failure-log`.

   Per-repository knobs — admission rules, review threshold, review depth,
   whether a head gets the specialist or the quick review or has the
   choice made for it, whether
   safeguard requests are filed, the outcomes push inspection may choose,
   work-in-progress branch
   prefixes, the guidance sources a review is grounded on, the filing
   destination for advisory material and configuration diagnostics,
   and the markers Minos writes on a pull request — are set once under
   `[repositories]` in `service.toml` and overridden by any repository's
   own file that sets them. A repository's `admission`, `markers`,
   `filing-destination`, `guidance-sources` and
   `work-in-progress-branch-prefixes` replace the service's whole; under
   `[review]`, `[push-inspection]`, `[description]`, `[walkthrough]` and
   `[output]` each key it sets replaces the service's key alone, and
   `[routing]` follows the rule given below for it. The shipped `service.toml` documents each knob
   and the defaults a repository gets when neither level sets it. A
   guidance source in a secondary repository is cloned read-only beside
   the workspace at setup.

   The filing destination controls where confirmed advisory findings,
   unverified material — observations from outside the change and findings
   a verifier left unsettled, filed as open questions — and
   configuration diagnostics — brief misconfigurations and unreadable guidance
   sources — are delivered: `kind` is one of `file`
   (path required; repository optional, defaulting to the reviewed
   repository's default branch), `issue` (repository required — the
   owner/name that takes the issues; no path), `pull-request-comment`, or
   `none`. Unset at both levels, it defaults to `pull-request-comment`.
   The `pull-request-comment` kind deduplicates against the service
   account's existing review bodies on the pull request, then posts one
   comment-review with the remaining advisory entries; when none remain,
   nothing is posted — there is no all-clear comment. This kind never posts
   unverified material: observations and unsettled findings reach no
   surface on a repository whose destination is `pull-request-comment`.
   An entry files once, known by its marker; a confirmed finding below the
   threshold that restates an entry already at the destination is not
   filed again; and unverified material files
   only at a place — a path, a line, and whether the line is one the
   change removed — that no confirmed finding, still-standing earlier
   blocking finding or existing entry holds, and only where it
   repeats no problem already on file;
   [Filing deduplication](#filing-deduplication) gives the rules.
   The `none` kind discards everything it is given. A
   file-kind destination is a separate write path committed as
   `service.commit-author-name` (default: the bot login) and
   `service.commit-author-email` (default: the bot login at
   `minos.invalid`), as are the failure ledger's commits. If delivery is
   unavailable, the run report records the failure without posting a
   fallback comment.

   Markers define the form of each marker Minos writes on a pull request:
   `in-flight` while a run is active, `clean` on a clean outcome, and
   `attention` on a request-changes outcome. Each is a reaction or a
   label. Unset, `in-flight` defaults to the eyes reaction and `clean` to
   the +1 reaction; no attention marker is written unless configured. A
   label must already be defined: on Forgejo, on the repository or its
   organisation; on GitHub, on the repository itself, since an
   organisation-level label does not count there. Minos never creates
   labels, and refuses the marker write when the
   label is missing. A repository's own `[markers]` table replaces the
   service-level one whole.

   Commit statuses are off unless enabled. To enable them, set
   `commit-status = true` under `[review]` in the repository's file or set
   the service-wide value under `[repositories.review]` in `service.toml`.
   A repository can override the service-wide setting. A branch protection
   rule that requires this status waits on a repository that writes none,
   so remove the requirement. When the setting is off, admission and the
   search for an earlier head ignore the statuses already on the forge.

   Every enabled commit status carries `service.status-context`
   (default `Minos`). A status's Details link lands on the review Minos
   posted for the reviewed head, or on the pull request itself when it
   posted none. On either forge, `[forges.<key>] web-base` sets the link's
   host and optional path prefix as an absolute HTTP(S) URL; set it on a
   GitHub forge whose web host is not the one Minos derives. When unset,
   the link's host comes from `api-base`: Forgejo strips a trailing
   `/api/v1`, and GitHub uses `https://github.com` for
   `https://api.github.com` and strips a trailing `/api/v3` from any other
   API base, which gives the web host of a GitHub Enterprise Server.

   The status is review information, not a merge gate: do not make this
   context a required status check in branch protection. It can be missing
   or stale on a head. A run that fails during setup writes no status,
   and a status write Minos cannot read back is reported as uncertain and
   may or may not have replaced the previous status. When a continuation
   makes no progress, admission stops it: it records the stall in
   `runs.failure-log` (`stage=continuation-progress`), and the summary
   comment says the head is stopped, which holds it until the head moves
   or a review command asks again. Admission then consumes the
   continuation handoff, writes an attention status when statuses are
   enabled and removes the in-flight marker. A stop interrupted once its
   summary is written is finished by a later pass. An attention status
   that cannot be written is logged in `runs.failure-log`
   (`stage=stop-status`) and tried again on a later pass while no run of
   the pull request is live; it holds back neither the marker's removal
   nor a run a review command asks for.

   `review.request-changes-rounds` sets when a review body starts suggesting
   that the author reconsider the approach. The default is three. A
   positive integer under `[repositories.review]` sets a service-wide
   value, and a repository can override it under `[review]`. Each distinct
   head with a submitted request for changes by the review account counts
   once on that pull request. The review still publishes all new blocking
   findings.

   `runs.max-concurrent` caps how many run units may be live at once, and
   defaults to one when unset; it must not exceed `runs.memory-envelope-gib`.
   That service-only knob defaults to 8 GiB. Run units share the configured
   whole-box memory envelope live, through the `minos-runs.slice` unit.
   The shipped slice holds `MemoryHigh=6G` and `MemoryMax=8G`, so no run feels any pressure
   until the runs *together* approach the envelope — a lone run may use all
   of it — reclaim then pushes them back, and only combined demand the
   envelope cannot hold reaches the kernel's out-of-memory handling inside
   the slice. Each unit also
   carries its own `MemoryMax` at the whole envelope as the backstop for a
   box missing the slice unit. Size the cap against the machine's memory
   and cores. `minos install-units` (step 5) renders the installed slice
   from this knob — `MemoryMax` at the envelope, `MemoryHigh` two GiB below
   it but never under 1 GiB — so after changing the envelope re-run it and reload the user
   manager. At startup the receiver logs a warning when the installed
   slice's `MemoryMax` differs from the configured envelope.
   `runs.duration-ceiling` sets each run's hard
   duration limit (a Go duration of at least `1us`, default `12h`).
   `runs.pressure-threshold-percent` sets the continuation threshold as a
   percentage of the run ceiling (1–100, default 85); the watch signals after
   two consecutive samples of anonymous memory plus swap at that threshold.
   With a higher concurrency cap, raise the envelope toward the runs'
   combined peak, measured as below. Each run paces `ensemble.concurrency-claude` and
   `concurrency-codex` workers of its own (the loader defaults each one left
   unset to 2; the shipped example comments both at 2).
   `ensemble.agent-ceiling` optionally caps a workflow's agents across
   both engines together; unset, the runtime applies no combined cap (the
   shipped example comments an illustrative value of 4).

   `[routing]` maps each workflow role — `exploration`, `proposer`,
   `verifier`, `brief-planner`, `judgement`, `description`,
   `walkthrough`, `walkthrough-diagrams` — to an
   engine, model and effort. A role left unset defaults at run time: with
   both engines provisioned, proposing and planning roles (`exploration`,
   `proposer`, `brief-planner`) and `walkthrough-diagrams` run on Codex,
   and the `verifier`, `judgement`, `description` and `walkthrough` on
   Claude. With one engine provisioned, every
   role runs on it. A role on
   Claude defaults to `claude-opus-5-5`; on Codex the `proposer` defaults to
   `gpt-6.2-sol` and every other role to `gpt-6.1-sol`. Default effort is
   `high` for `exploration` and `brief-planner`, `xhigh` for `walkthrough` and
   `walkthrough-diagrams`, and `medium` for `proposer`,
   `verifier`, `judgement` and `description`. `judgement` is the role
   of the run driver's one-shot judgement stages
   (`workflows/judgements/`), `description` the role of the stage
   that writes the description Minos keeps of a repository, and
   `walkthrough` and `walkthrough-diagrams` the roles of the two stages
   that write a pull request's [walkthrough](#walkthroughs). An effort is one of the Ensemble
   runtime's levels: `none`, `minimal`, `low`, `medium`, `high`, `xhigh`
   or `max`. The verifier's routing also carries
   the leg that merges findings one fix would resolve before they are
   verified. A finding a verifier raises while checking another is
   verified on the `proposer`'s routing when that runs on the other engine,
   so it too is checked by the family that did not raise it. A configured
   role overrides only the fields it sets, and a role that sets `model` must
   also set `engine`, the model's family: a model alone stops the
   configuration from loading.

   `[routing.concerns.<concern>]` gives one specialist concern — `failure`,
   `fit`, `logic`, `security` or `tests` — routing of its own. A concern
   left unset proposes on the `proposer`'s routing; a set concern starts
   from it, replaces the fields it sets, and takes the `proposer`'s default
   model for an engine it moves to without naming a model. Each finding is
   verified on the `verifier`'s routing unless the `verifier` runs on the
   engine that proposed it, in which case the `proposer`'s routing verifies
   it when that runs on the other engine; so a concern moved to Claude
   beside a Claude verifier still has its findings checked by Codex. A name
   outside the shipped concerns stops the configuration from loading.

   `[routing]` in `service.toml` is the service-wide routing. A
   repository's own file may carry `[routing]` too, and each role and each
   concern it sets replaces the service's whole: the fields it leaves out
   take the defaults above, not the service's values. Every role and
   concern the repository leaves out keeps the service's routing.
   `[routing]` holds only the roles above and `concerns`: any other table
   under it, such as an `engagement-gate` left from an older
   configuration, stops the load. Push inspection runs on the `judgement`
   role.

   Size every capacity decision — this cap, the slice envelope, the box
   itself — by **anonymous memory plus swap peak, never the journal's cgroup
   memory peak**. The journal's figure includes reclaimable page cache, so
   it can sit at `MemoryMax` well above the memory the run actually needs.
   Measure anonymous demand from the unit cgroup's
   `memory.stat` (`anon`) plus `memory.swap.current` at peak — the same
   metric the run's pressure watch reads.

   `MINOS_RUN_SILENCE_TIMEOUT` overrides the supervisor's 3600-second
   backstop, in whole seconds up to 604800 (a week); any other value stops
   the run as a configuration failure. The timer measures changes to files
   in the run directory outside the private home and excludes the supervisor's memory signals.
   When the timer expires, the supervisor stops the stage the driver is
   waiting on. The driver can then close the run as incomplete. A driver
   still running one more timeout later is stopped whole. The supervisor
   stops the driver and its descendants. It also stops processes that
   carry the run's directory in `MINOS_RUN_DIR`, including workers left
   after the driver exits. These processes stop before archiving begins.
   The run unit stops any remaining processes when it ends.
   `MINOS_RUN_POLL_SECONDS` sets the supervisory polling interval, three
   seconds by default. It accepts non-negative decimal seconds.

   Choose one Claude authentication mode in `run-body.env`:

   - For direct subscription authentication, leave
     `MINOS_ANTHROPIC_CREDENTIAL_FILE` unset. The Claude seed must contain the
     subscription state. Before loading `run-body.env`, `run-body` removes ambient
     `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`,
     `ANTHROPIC_DEFAULT_HAIKU_MODEL`,
     `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY`,
     `CLAUDE_CODE_MAX_CONTEXT_TOKENS`, `CLAUDE_CODE_AUTO_COMPACT_WINDOW` and
     `MINOS_ANTHROPIC_CREDENTIAL_FILE`.
   - For gateway authentication, set `MINOS_ANTHROPIC_CREDENTIAL_FILE` to a
     readable file whose first line is the gateway token, and set
     `ANTHROPIC_BASE_URL` to the gateway URL. Keep any gateway-specific Claude
     settings, such as `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY`, in
     `run-body.env`. `run-body` exports the file token as
     `ANTHROPIC_AUTH_TOKEN`; a missing base URL or missing, unreadable or empty
     credential file stops the run before Claude launches.

   Provision a seed directory for each engine the deployment uses. Each
   run copies the seeds into its private `HOME`: Claude state goes to
   `$HOME/.claude` and Codex state to `$HOME/.codex`. Workers launch with
   their skill surfaces stripped. For a provisioned Claude engine,
   Minos writes `$HOME/.claude/.claude.json` with onboarding consent,
   bypass-permissions consent and trust for the resolved repository clone.
   Ensemble's Claude background workers launch from that clone. Store seed
   configuration in other files in the seed directory. Each
   run gets a private disk-backed `TMPDIR` beneath the storage root's
   `tmp/` directory, alongside `runs/`. The run body removes it on exit.
   Workers inherit the configured authentication from the private homes.
   Gateway settings reach Claude through the same inherited environment,
   and Codex uses its own `CODEX_HOME` authentication.

   Each seed directory must contain only seed content readable by the run user.

   A run copies the Claude seed whole into the directory it gives Claude
   Code as `CLAUDE_CONFIG_DIR`, and the Codex seed into the directory it
   gives Codex as `CODEX_HOME`. A seed is therefore the configuration
   directory of an engine that is already signed in. To make one, sign
   each engine in as the deployment user with its configuration directory
   pointed at the seed path the shipped `run-body.env` names, then check
   the sign-in without starting a session:

   ```sh
   sudo install -d -m 700 -o "$USER" /etc/minos/claude-config-seed /etc/minos/codex-config-seed
   CLAUDE_CONFIG_DIR=/etc/minos/claude-config-seed claude auth login
   CLAUDE_CONFIG_DIR=/etc/minos/claude-config-seed claude auth status --text
   CODEX_HOME=/etc/minos/codex-config-seed codex login --device-auth
   CODEX_HOME=/etc/minos/codex-config-seed codex login status
   ```

   Make only the seeds for the engines the deployment runs. With gateway
   authentication, the Claude seed needs no sign-in: the gateway settings
   above authenticate, and the seed holds only any other Claude
   configuration.

   A Codex seed for a gateway or another model provider needs no Codex
   sign-in. Set `model_provider` to your provider id in the seed's
   `config.toml`, and give the provider a non-empty display `name` under
   `[model_providers.<id>]`. Set `base_url` to the provider's API base URL
   and set `wire_api = "responses"`: Codex refuses `"chat"` when it loads
   the file (checked with Codex 0.172.0).

   ```toml
   model_provider = "gateway"

   [model_providers.gateway]
   name = "My gateway"
   base_url = "https://gateway.example.com/v1"
   wire_api = "responses"
   env_key = "MINOS_GATEWAY_API_KEY"
   ```

   Set the variable named by `env_key` in `run-body.env`. The run body
   exports that file's settings and leaves the Codex provider's ambient
   variables in place. To obtain the key from a command instead, omit
   `env_key` and set `command` and any `args` under
   `[model_providers.gateway.auth]`. The command prints the key and runs
   as the run user, who needs read access to any key file it uses. The
   [Codex configuration reference](https://developers.openai.com/codex/config-reference)
   lists the provider's other keys.

   Before the first run, use the same check as above, as the deployment
   user:

   ```sh
   CODEX_HOME=/etc/minos/codex-config-seed codex login status
   ```

   Fix any `Error loading configuration` before starting Minos. For a
   gateway seed without a Codex sign-in, `Not logged in` is expected
   after the file loads. This checks the local configuration only. The
   run reads the same configuration from its private copy of the seed.

   Create the webhook secret and forge credential files separately. For a
   Forgejo forge the credential file holds the service account's access
   token. The token needs these Forgejo scopes: `read:user` (identity
   verification), `write:repository` (cloning, branch reads, commit
   statuses, requested reviewers, and reviews), and `write:issue`
   (reactions, labels, dependency lookups, and issue filing), as Forgejo's
   [token scope reference](https://forgejo.org/docs/latest/user/token-scope/)
   assigns those API routes. The account
   Minos uses for this forge — the forge table's `bot-login` where it is
   set, otherwise `service.bot-login` — must match the token's
   authenticated identity; the claim adapter rejects a mismatch.

   A token's scopes only narrow what its account may do: they grant no
   access to a repository the account itself lacks. Give the service
   account write access to each repository Minos reviews, as a
   collaborator with write permission or through an organisation team.
   On a private repository, an account with no access cannot clone or
   read the pull request at all. On every repository, Minos writes through
   the account: the claim requests a review from it and confirms the
   request, and runs post reviews and comments and write reactions,
   labels and commit statuses. For collaborators other than a user-owned
   repository's owner to steer Minos from comments, make the account an
   administrator instead ([Comment commands](#comment-commands)).

   The Forgejo instance must expose the
   issue-dependencies API (`/api/v1/repos/.../issues/.../dependencies`); a
   missing or disabled endpoint produces "dependency state unavailable" and
   defers review until the next sweep pass.

   For a GitHub forge, register a GitHub App. Grant read and write access to
   pull requests, and to commit statuses where `review.commit-status` is
   enabled. Grant read access to contents, with write access where a
   `file` filing destination or the failure ledger pushes to the repository.
   Grant read and write access to issues where the filing destination
   requires it. Subscribe to pull request, pull request review and issue
   comment events. Point the webhook at `/hooks/github` with the secret,
   install the App on each repository Minos reviews, and write the
   credential file as JSON:
   `{"app-id": "<App id>", "private-key-file": "/etc/minos/github-app.pem"}`
   beside the downloaded private key. The adaptation asks GitHub which
   installation serves each repository and caches its token until it nears
   expiry. One forge entry can serve repositories under several installation
   owners. The adaptation reads only `app-id` and `private-key-file`, and
   ignores any other field, such as an `installation-id`. The box needs `openssl` to sign the App JWT. GitHub shows the App's
   slug with the `[bot]` suffix (`minos-review[bot]`) on every write the
   App makes. Minos checks writes against that login. Set it as
   `service.bot-login` when GitHub is the only forge; when another forge's
   account holds `service.bot-login`, set it as `bot-login` in
   `[forges.<key>]` instead, which overrides the service's login on that
   forge alone. A GitHub App cannot be a requested reviewer, so the claim on
   GitHub is the in-flight marker alone.
5. Install the systemd user units. Run
   `minos install-units --config /etc/minos ~/.config/systemd/user` as the
   deployment user, then `systemctl --user daemon-reload` and enable
   `minos-receiver.service` and `minos-sweep.timer`. The units are embedded
   in the binary (the sources are `deploy/systemd/user`); the command
   writes every service whose Exec line runs the binary with the
   configuration root it was given, `minos-runs.slice` with the configured
   memory envelope, so runs share that envelope rather than a copied
   default. It installs the timer, sweep request path and
   `minos-sweep-after-run@.service` template verbatim.

   To check the first review, open a pull request on an enrolled
   repository that the [admission rules](#pull-request-admission) accept,
   and run a sweep pass at once:

   ```sh
   systemctl --user start minos-sweep.service
   systemctl --user list-units 'minos-run-*'
   ```

   A run unit appears, and Minos posts its summary comment and the
   in-flight marker on the pull request when it claims it. Where no run
   starts, the sweep's reason for leaving the pull request is on the web
   page's **Queue** and in `.sweep-deferrals.json` under `runs.dir`
   ([deferrals](#serving-run-status-to-an-operator-surface)), and
   `journalctl --user -u minos-sweep.service` shows the pass.

   The claim shows only that a run started: push inspection, the review
   and publication are still to come, and any of them can fail. Follow
   the review on the summary comment, which shows inspecting or reviewing
   while it is in hand, while **Live runs** on the
   [web page](#the-web-page) shows the stage a live run has reached
   ([reading run liveness](#reading-run-liveness)). The review of the
   head is over when the comment shows clean, changes requested or
   stopped. Incomplete ends only that attempt: the head stays eligible,
   and a later sweep pass can claim it again and set the comment back to
   inspecting. An incomplete comment names the part of the run that
   stopped where it has wording for that part, and otherwise says the
   review stopped before recording a result; the run's line in
   `MINOS_FAILURE_LOG` names the failed step and its cause either way.
   A run that hands off to a continuation leaves the comment at
   inspecting or reviewing, whichever it had reached, and exits; its exit
   requests a sweep pass, which starts a fresh run unit to carry the
   review on unless admission finds the handoff made no progress and
   stops the head instead, so for a moment no `minos-run-*` unit is
   listed while the review is still in hand. Where the comment stays at
   inspecting or reviewing and sweep passes start no run for the pull
   request, the **Queue** gives the reason it waits, and
   `MINOS_FAILURE_LOG` is the first place to look for a run that ended
   without recording a result. A clean result need not come with a
   review: a first head has no earlier one to compare with, so push
   inspection may judge it needs no review, and the run then ends clean
   with no review posted and no section table in the comment.
6. Optionally, configure a forge webhook so a review starts as soon as a
   pull request changes rather than on the sweep's next pass; the sweep
   finds every pull request needing review without one. Point it at `/hooks/<forge key>` —
   `/hooks/forgejo` for the shipped Forgejo table, `/hooks/github` for a
   GitHub App — using the matching secret. The path suffix after `/hooks/`
   must match the key used in `[forges.<key>]` in `service.toml`; a
   mismatch returns "unknown forge".

   On Forgejo, create a Forgejo-type webhook with the JSON content type
   and the secret, and trigger it on custom events. These are the events
   the receiver acts on, by the identifiers Forgejo's webhook API uses for
   them:

   | Event | Delivers |
   |-------|----------|
   | `pull_request` | A pull request opened, reopened, edited (a `WIP:` title included) or closed |
   | `pull_request_sync` | A push to the pull request's branch |
   | `pull_request_label` | A change to the pull request's labels, clearing every label at once included |
   | `pull_request_review_approved`, `pull_request_review_rejected` | A review that approves or requests changes |
   | `pull_request_comment` | A conversation comment on the pull request, which may carry a [comment command](#comment-commands) |

   Each of these makes the receiver reconcile the pull request against
   current forge state at once. The receiver answers any other delivery
   `ignored`, a comment on a plain issue included, so a wider
   subscription costs only the deliveries.

## Set up run archiving

Archiving sends each finished run's bundle and timing sidecar to an account
on another host over SSH. The box holds its own SSH key, and the archive
account accepts that key only from the box's address and only to run
`archive-receiver` over one destination directory. In order:

1. On the box, put the archive host's public host key in a file in
   `known_hosts` form, and check it against the host before trusting it.
2. On the box, as root or as the user the Minos units run as, run:

   ```sh
   /opt/minos/provision-archive-transport client KNOWN_HOSTS_SOURCE CONFIG_DIR OWNER
   ```

   It creates `CONFIG_DIR` (mode 0700), copies the host key there as
   `known_hosts`, creates the key pair `id_ed25519` and `id_ed25519.pub`
   with no passphrase unless one is already there, and gives the directory
   to `OWNER`, the user the Minos units run as.
3. Copy `CONFIG_DIR/id_ed25519.pub` to the archive host. There, install
   `scripts/archive-receiver` where the archive account can run it, and as
   that account run:

   ```sh
   provision-archive-transport destination PUBLIC_KEY DESTINATION AUTHORIZED_KEYS BOX_ADDRESS RECEIVER_PATH
   ```

   It writes one restricted line for the key into `AUTHORIZED_KEYS` (the
   account's `~/.ssh/authorized_keys`), replacing any earlier line for the
   same key, and creates `DESTINATION` (mode 0700). `BOX_ADDRESS` is the
   box's address as the archive host sees it, and `RECEIVER_PATH` the
   installed `archive-receiver`.
4. On the box, set the three values in `/etc/minos/archive.env`:

   ```sh
   MINOS_ARCHIVE_HOST="ACCOUNT@ARCHIVE_HOST"
   MINOS_ARCHIVE_IDENTITY_FILE="CONFIG_DIR/id_ed25519"
   MINOS_ARCHIVE_KNOWN_HOSTS="CONFIG_DIR/known_hosts"
   ```

5. Check the connection as the user the Minos units run as. These list
   what the destination holds and change nothing:

   ```sh
   /opt/minos/run-body/list-recent-timings 20000101T000000Z 5
   /opt/minos/run-body/list-recent-timings latest 5 inventory
   ```

   The first prints up to five timing sidecars, or nothing on an empty
   destination. The second prints `minos-archive-inventory-v1` and up to
   five bundles; a refusal there means the host's `archive-receiver` is
   older than the box's scripts. Where the transport fails, each exits
   non-zero with `minos: could not list archived records:` and the reason.
   The first run's bundle appears in both once a run has finished.

## Pull request admission

Set fleet defaults in `[repositories.admission]` in `service.toml`. A
repository's `[admission]` table replaces the entire fleet table. Use an
empty table to restore the shipped defaults for one repository.

| Key | Default | Rule |
| --- | --- | --- |
| `labels` | `[]` | If set, require at least one of these labels. |
| `exclude-labels` | `[]` | Any of these labels excludes the pull request, even if an admission label matches. |
| `authors` | `[]` | If set, require a listed forge login. |
| `base-branches` | `[]` | If set, require an exact target branch name. |
| `drafts` | `"ready"` | Review ready pull requests (`ready`), both ready and draft (`any`), or only drafts (`only`). Forgejo's `WIP:` titles count as drafts. |
| `title-pattern` | `""` | If set, require a Go regular expression match anywhere in the title. Use anchors for a whole-title match. |
| `paths` | `[]` | If set, require at least one touched path to match. |
| `allow-forks` | `false` | Allow a source repository different from the enrolled repository. Minos always requires the source repository's identity. |

Empty lists impose no filter. All configured filters must pass. Author
logins are matched case-insensitively. Labels, branches and paths are
case-sensitive. Use separate labels for admission and Minos markers so
marker updates do not change admission.

In `paths`, a trailing slash specifies a literal directory prefix, such
as `internal/`, including nested files. Other entries use Go
`path.Match` syntax. For example, `docs/*.md` matches Markdown files
directly in `docs/`. A rename can match either its old or new path, and
a deletion can match the deleted path. Minos reads the pull request's
file list from the forge only when a path filter is needed, and on either
forge compares its length with the forge's own count of the pull request's
files. A list that is unavailable or does not match that count leaves the
pull request unstarted, and the sweep names it in the deferral list.
This holds on either forge.

Webhook deliveries and the periodic sweep both use current forge facts.
A pull request excluded by the rules gets no new run or forge write.
A run admitted earlier can still be in flight when the rules or pull
request change.

## Comment commands

A conversation comment on an admitted pull request can ask for a review
(`@<login> review`), a full review (`@<login> full review`) or that the pull
request be skipped (`@<login> skip`). The mention is the forge's bot login,
or on GitHub the App's slug without `[bot]`; it opens the comment's first
non-empty line, and the command is the rest of that line. Only a user the
forge shows with write access commands. GitHub reports that access
directly. Forgejo answers a permission query about another user only to a
repository administrator: make the service account an administrator of
each repository whose collaborators should command. Where it is not one,
only the owner of a user-owned repository commands, and the receiver's log
says why another user's command was ignored.

Webhook deliveries and the sweep read the commands on every pass, once the
admission rules pass, and react with `eyes` on every command, a superseded
one included:

- The newest command decides between skip and review. While a skip is the
  newest, the pull request is deferred as `skipped by comment command`,
  whatever its head.
- A review command keeps asking for a review until a run started for it
  finishes with a result. While it waits, it spends the current head's
  completion marker, so the next pass starts a run, and every run started
  while it waits is started for it. Once answered, a command stays
  answered. What answers it:
  - a terminal Minos result: the summary comment written clean, changes
    requested or stopped, an approving or request-changes review, or,
    when commit statuses are enabled, a clean or attention status;
  - on a head a run was started on for the command;
  - that the forge did not yet show when Minos read it back just after
    that run started.

  So a run already under way when the command arrived never answers it,
  since its scope was fixed before the command, and nor does a result
  Minos left before the command on an older head, such as one the author
  resets the branch to. For example, a command posted while a run reviews
  the head is not answered by that run's summary: once that run ends, the
  next pass starts another run for the command, and that run's result
  answers it.
- The run it starts may not choose `no-review`. It is given a full review
  alone where the command asked for one or a run already judged the head,
  over which an increment would be empty; a head admission stopped
  unjudged is not one. Otherwise the
  repository's `push-inspection.outcomes` apply without `no-review`.

Minos keeps, in `.commands/` under `runs.dir`, one file per pull request:
for each review command, the heads runs were started on for it and the
results the forge showed at those starts, the commands answered, and the
commands it has acknowledged. The sweep deletes it with the `.reviewed/`
record below. It is a cache: losing it costs one more review of each
command already answered and a repeated acknowledgement check. The Forgejo token's
`write:issue` scope covers the reactions; a GitHub App needs no permission
beyond those listed above.

## How runs and the sweep behave

Run units, run directories and continuation handoffs include the configured
forge key in their names (for example `minos-run-forgejo-owner-repo-pr1`), so
the same owner and repository on different forges have separate run
names. Long repository prefixes keep a digest of the full identity so the
run unit, its exit hook and its archive have room for their suffixes.

A run that exits cleanly requests a sweep pass so the freed slot can refill
before the periodic timer fires. Its `OnSuccess=` hook starts an instance of
`minos-sweep-after-run@.service`. The instance leaves a request file under
the user's runtime directory, starts the path watcher and exits so the user
manager can collect the run unit. The watcher starts `minos-sweep.service`
when the file exists. The sweep clears the file before reading the forge.
If a run exits while a sweep is already active, the request stays pending
and the watcher starts a fresh pass once the active sweep exits.

A successful run exits after recording a clean or changes-requested
outcome, or handing off to a continuation. Any other run exits non-zero
and waits for the timer: 75 where the driver ended it incomplete or
superseded, or exited cleanly without recording an ending or a salvage
record, and otherwise the status of the step that failed, workspace
setup included. Where an archive command is configured and the run cannot
write the `.archive-pending` marker into its directory (a full filesystem,
for one), it exits 74 whatever status it had reached, a recorded clean or
changes-requested outcome included, and keeps the directory; like any
other non-zero exit, it requests no sweep and waits for the timer. The exit status does
not say whether the head is eligible again; the forge does, as below. An operator's
`systemctl --user stop` of a run unit also requests a sweep.

The scripted driver carries the run from claim to close and launches a
one-shot judgement stage
(`workflows/judgements/`) wherever a decision needs the change read: push
inspection, the review mode under `automatic`, the verdict, whether each
earlier blocking finding still stands, which unverified entries repeat a
problem already on file, and the walkthrough and its diagrams. Before
starting the driver, `run-body` checks that those stages are installed
in `judgements/` beside the driver, following a symbolic link in the
driver's path to the file it names. If a required file is missing, the
failure log names its path (`stage=configuration`). The run
body and the driver write their failure records to the file
`MINOS_FAILURE_LOG` in `run-body.env` names, not to `runs.failure-log`;
the shipped files set both to `/var/lib/minos/failures.log`, so move them
together or the log splits in two.

A run ends one of five ways:

| Ending | Meaning | The head | Written to `lead-complete` |
|--------|---------|----------|----------------------------|
| `clean` | Judged, and nothing blocks it; the forge holds the result | Spent | Always |
| `changes-requested` | Judged, and a blocking finding stands, this run's or an earlier one's; the forge holds the result | Spent | Always |
| `incomplete` | A step failed, so the head was not judged | Eligible again | Only where recording the failure and withdrawing the marker both succeeded |
| `superseded` | The pull request's head moved during the run | The new head is eligible | Only where recording the failure and withdrawing the marker both succeeded |
| `continuation` | Memory pressure handed the run to a successor at a stage boundary | Carried on by the successor | Always, since it records and withdraws nothing |

The closing duties then run for every ending: recording in
`MINOS_FAILURE_LOG` an ending other than `clean` or `continuation`, with
its cause; withdrawing the in-flight marker, and for an incomplete run
writing the incomplete summary and status; writing the walkthrough; and
writing the run report. A continuation withdraws nothing, since its
successor inherits the marker, and a superseded run withdraws the marker
from the pull request's new head. A failed duty is reported and the rest still run.
The driver writes the ending to the run directory's `lead-complete` file
after recording the failure and withdrawing the marker and before the
walkthrough, under the condition the table's last column gives. A
run stopped after that write keeps a `clean` or `changes-requested`
verdict and, in the usual case, exits as a successful run, and a run whose
ending was never written exits as unfinished; `on_exit` in
`scripts/run-body/run-body` decides the exit and the failure-log entry in
every case, archiving included.

An unfinished run's head is eligible again unless the forge already shows it finished by the completion marker
described below: a finished summary, a terminal Minos review of the head,
or, with commit statuses on, a clean or attention status. Publication
posts a request-changes review where this run's own findings block, and
the last step writes the summary, first approving a clean head only where
Minos's latest verdict on the pull request requested changes; all of this
comes before the ending is written. A run stopped part-way therefore
leaves its head finished only where that evidence already reached the
forge: a summary written clean or changes requested, or a request-changes
or approving review of the head. A comment review carrying advisory
findings finishes nothing. Two kinds of head have nothing terminal on the
forge until the summary is written, so a run stopped before then leaves
them eligible again: a clean head that takes no approval, as on a pull
request Minos has never asked to change, and a head blocked only by
earlier findings that still stand, which gets no new request-changes
review.

Minos keeps the pull request's summary comment current. A clean or
changes-requested summary records the result for the head it names.
The reaction or label and any enabled commit status provide additional
signals. An incomplete summary names the stage that stopped where the
driver has a diagnostic for it. The run report holds the details.

The review and repository-brief workflows run through `adjudicated-review`.
The wrapper finds the launcher in the sibling `runtime/` directory. It
checks the run record for completion of every required leg and a verdict
on every finding. When a leg fails, the scripted driver's failure reason
includes the engine's recorded message when available. The reason appears
in the run's journal, the failure log and the Recent runs page. The transient
systemd unit bounds the run at `runs.duration-ceiling`.

A failure during setup, such as an unreadable configuration or a missing
driver, leaves the forge status untouched. The run body tries to append
the failure to `MINOS_FAILURE_LOG`. If the path is unset or unwritable,
stderr carries the diagnostic. A driver that exits without recording an
ending or a failure is logged at `run-driver`.

When the forge
no longer advertises the admitted target SHA (typically because the base
branch moved), workspace setup re-pins to the target's current tip from its
own snapshot, and the run reviews against that commit. The forge write
guards bind the head alone, so a re-pinned target refuses no write; the
record appended to each review body names the re-pinned target. Setup
fails where the target cannot be fetched for any other reason, where the
current tip is the refused SHA, or where the current tip is refused too.
A refusal is named in the failure cause; any other fetch failure leaves
the generic setup cause, with Git's output in the run's `setup.stderr`.
Either way the next sweep pass re-derives from current forge state.
Workspace setup resolves clone URLs and credentials through the forge-neutral
`minos forge repository-metadata OWNER REPO` and
`minos forge clone-credential OWNER REPO` operations. Git reads the
repository's authorisation header from an owner-only temporary configuration
file. Uninstalled public GitHub forks can be cloned anonymously.

After the run has finished its forge writes, `run-body` streams its report,
Claude transcripts, Codex rollout JSONLs and Ensemble run records as a zstd tar
archive to the configured destination. Before building the tarball it runs
`collect-timings`, which assembles the structured per-run timing record —
every timed command span from the run's `timings.ndjson` event log plus every
dispatched worker's timings from the Ensemble records — and after the tarball
is promoted it delivers that record a second time as a sidecar beside it —
the tarball's name with `.tar.zst` replaced by `.timings.json` — readable
without extracting anything. This presentation archive and its sidecar are
best-effort and cannot change the run result. Until the archive command
succeeds, the run directory carries a `.archive-pending` file and is kept for
the sweep to archive again; a run that cannot write that file exits with
status 74 and keeps its directory. Before each reconciliation pass,
the sweep records a digest for each dead run with crash evidence and removes its
scratch directory once the configured archive destination accepts its evidence.
A dead run already marked `.archive-pending` is archived again without a
second digest. Without an archive command, the sweep removes the directory
after recording the digest.
With `runs.failures-repo` configured, the sweep appends to the checkout's
existing regular `FAILURES.md` and attempts to commit and push it.
`FAILURES.md` must already exist in the repository. Create the checkout with
`provision-failure-checkout HTTPS_CLONE_URL DESTINATION CREDENTIAL_FILE`: it
clones the repository and checks with a dry-run push that it can push to
`main`. Its credential file is a plain access token on the first line, sent as
`Authorization: token …`. That is the Forgejo token file as it stands; a
GitHub App credential file does not work here, so give it a token that can
clone and push the ledger repository. Later pushes authenticate through the
forge adaptation as described below. Without
`runs.failures-repo`, the sweep appends to `runs.failure-log` and limits access to the file's owner
because a digest can contain transcript excerpts. Both destinations must be outside
`runs.dir`. A failed append or archive leaves the run directory for retry.
`runs.failures-forge` selects the forge whose credential authenticates
the ledger push; it defaults to the sole configured forge and is required
when several forges are configured. Active units
and directories named by valid pending continuation handoffs are preserved.
Each digest is limited to 256 KiB and reads only the run-local report and
failure log, Claude transcripts, Codex rollouts and exact Ensemble record tree.
The sweep fetches and rebases its append-only commit onto `origin/main` before
pushing. The push authenticates through the selected forge adaptation's
`clone-credential` operation using the separate
`runs.failures-credential-file`. For GitHub, Minos resolves the installation
for the repository in the ledger checkout's HTTP(S) push URL for `origin`.
Git reads the authorisation header from an owner-only temporary
configuration file.

The receiver handles new events immediately. The sweep periodically starts
eligible open pull requests whose current head carries no completion marker.
The completion marker is read from the forge, the summary comment first: a
summary record that names the current head clean, changes requested or
stopped completes it, and one that names it inspecting, reviewing or
incomplete keeps it unfinished. Where the record names another head, or
there is none, or the evidence came after the record's last edit, a
terminal Minos review of the head completes it, or else the latest Minos
status written on it for this pull request when that status is clean or
attention and commit statuses are enabled. Any head movement spends the
marker, since each names the head it covers. Once the admission rules
pass, reconciliation strips stale Minos clean or
attention markers left on a head the author has replaced. Reviews and
statuses identify the head they cover. Reactions and labels apply to the
whole pull request. A label marker must already exist on the repository
or, on Forgejo, its organisation. If the label is missing, Minos refuses
the write and names the label and repository.

When a run writes the summary comment clean or changes requested, Minos
records which files the pull request changed and how, in `.reviewed/`
under `runs.dir`, one file per pull request. A later run compares the new head with that record to
decide how much to review again. A file the target has changed since
counts as unchanged where the author's recorded change to it, replayed
onto the target's new version of the file, gives the file as the new head
has it; a change the author made to their own part of the file, or the
same lines moved elsewhere in it, counts as a change.

### Comparing a later head

Push inspection can review a later head as an increment only where the head
Minos last finished on is still an ancestor of it and Minos knows which
files changed since that head. Where a rebase or rewrite takes that head
out of the new head's history, as rewriting that head's own commits does,
the change is reviewed in full, or skipped where a skip is open to it. A
rebase or rewrite of only the commits made after that head leaves it an
ancestor, so an increment stays possible, subject to the repository's
`push-inspection.outcomes` and any full-review command.

Push inspection is shown the blocking findings Minos raised on earlier
heads of the pull request, read from Minos's review threads and review
bodies on the forge. Where what the author
changed since the earlier head is small, it checks the change itself and
skips the review when it finds nothing a reviewer would raise. A skipped
head is still marked clean only when no earlier blocking finding stands.

Minos finds that earlier head from the record above. The record is a cache. Without it, Minos
takes the last finished head the summary comment's record names, and
compares against it where the commit is still in the clone. Where the
summary comment's record names no earlier finished head, Minos looks among
the newest 20 commits of the pull request's current history, other than
the head. It takes the newest such commit with a terminal Minos review
(approving or requesting changes) or, when statuses are enabled, a clean
Minos status. When none of those commits qualifies, because the earlier
head was rewritten away or lies further back, push inspection has no
earlier head to compare with and reviews the pull request in full, or
skips it where nothing closes the skip: no `.review/` brief engages the
change, the repository's `push-inspection.outcomes` allows `no-review`
and no review command asks for a review. The
sweep deletes the `.reviewed/` and `.commands/` records of a pull request
that has closed, merged or gone from the forge, and the records of a
repository that no longer has a file under `repos/`.

## Reading run liveness

The obvious liveness signals invert while a run waits on a review
workflow, so a correctly behaving run can look dead. During review the run
tree may change only between phases, many minutes apart. The run tree's
scratch mtimes go stale, no process is doing visible work, and the journal
prints nothing — exactly the picture a dead run would show. Do not judge
liveness from scratch mtime, process activity, or journal silence.

Find the run first. Its unit is named for the forge key, repository and pull
request, and its directory under `runs.dir` is the unit name with a random
suffix:

```sh
systemctl --user list-units 'minos-run-*'
ls -d /var/lib/minos/runs/minos-run-forgejo-owner-repo-pr1-*   # runs.dir as shipped
```

A unit that is neither `activating` nor `active` is not a live run,
whatever its files say; Minos itself counts both states as live.

`run-body` waits on the driver's `node` process and ends the run when it
exits. A stage the silence backstop stopped leaves a `stage-stopped` file
in the run directory naming the silence.

To see what a live run is doing, open **Live runs** on the
[web page](#the-web-page), which shows the stage the run has reached and
the workers it has dispatched, or read
[`/status`](#serving-run-status-to-an-operator-surface). There each run's
`stages` lists every stage with a `state` of `running`, `passed` or
`failed`, and `stage` names the latest stage still running or, where none
is, the latest one finished, so a run between stages or archiving shows
where it just was. A stage whose `state` stays `running` is one the run is
waiting on, which is expected during review. The supervisor's silence backstop
(`MINOS_RUN_SILENCE_TIMEOUT`) bounds a stage that has stopped making
progress: once it fires, the `stage-stopped` file above appears and the
driver can close the run as incomplete, and a driver still running one
more timeout later is stopped whole. Leave a quiet run to the backstop
rather than stopping it by hand.

## The web page

The receiver serves a web page for the operator at the root of its listener
(`http://BOX:8919/` with the shipped `bind`), behind one sign-in. It shows
what needs the operator's attention, the runs in progress and those that
have finished, what the sweep left waiting and why, the failures and
crash evidence the service recorded, and each repository's findings,
walkthroughs and description; and it shows and changes the configuration.
Nothing Minos does depends on the page: a deployment that never opens it
reviews exactly the same.

### Turning the page on

The page is served once the deployment holds an operator credential. Create
one, or write a passphrase of your own into the file:

```sh
umask 077 && head -c 24 /dev/urandom | base64 > /etc/minos/page.credential
```

The shipped `service.toml` already names that file; restart the receiver
after adding the key to a configuration that lacks it:

```toml
[listener]
bind = ":8919"
page-credential-file = "/etc/minos/page.credential"
```

Open the listener's address in a browser and sign in with the file's content.
The credential is the whole gate, so keep it as you would the forge token: it
opens every screen and every enrolled repository's settings. The sidebar's
**Owner access** entry only says that sign-in for individual repository
owners is not yet available.

- A browser stays signed in for 30 days, and each visit in the second half
  of that time renews it. **Sign out** ends the session in that browser.
- Replacing the file's content changes the credential at once, with no
  restart, and signs every browser out. That is also how to end a session
  on a browser you no longer hold.
- The receiver checks at most one sign-in attempt a second, however many
  arrive.
- The listener speaks plain HTTP, so the credential crosses the network in
  the clear at sign-in. Keep the listener to a network you trust, or put a
  TLS-terminating proxy in front of it; behind a proxy that sends
  `X-Forwarded-Proto: https`, the session cookie is marked for TLS only.
- The page shares the listener with the webhook route. Where a forge reaches
  the listener from the internet, have the proxy forward `/hooks/` alone
  unless you mean the sign-in page to be public too.

Without the key the receiver serves no page, and its root answers 404.

### The screens

The sidebar groups the screens under **Monitor**, **History & Insights**,
**Reliability** and **Configuration**. A screen holds no state of its own:
it reads what it shows each time it is opened, from the configuration, the
runs directory, the archive host or the forge, so it shows what those say
at that moment. Several screens have nothing to show until the deployment
sets the setting or reaches the host they read:

| Screen | Address | What it reads | What it needs to show anything |
|---|---|---|---|
| Overview | `/` | The configuration, the live runs, the sweep's record, the recent-runs listing | Nothing; its check of recent runs needs `runs.recent-timings-command` |
| Live runs | `/live` | The `minos-run-*` units of the receiver's systemd user manager and their directories under `runs.dir` | A run in progress; `runs.timings-command` for its dispatched workers |
| Queue | `/queue` | `.sweep-deferrals.json` under `runs.dir` | One completed sweep pass |
| Repositories | `/repositories` | The files under `repos/` and the kept descriptions | An enrolled repository |
| Recent runs | `/recent` | The timing sidecars on the archive host | `runs.recent-timings-command` and an archive host |
| Walkthroughs | `/walkthroughs` | The walkthrough records under `<runs.dir>/.walkthroughs/` | A repository with `walkthrough.enabled` on |
| Archives | `/archives` | The bundles on the archive host, and `runs.dir` for retries | `runs.recent-timings-command`, an archive host and a current `archive-receiver` on it |
| Timings | `/timings` | The timing sidecars on the archive host | `runs.recent-timings-command` and an archive host |
| Failure ledger | `/failures` | `runs.failure-log` and `FAILURES.md` in the `runs.failures-repo` checkout | Either of those set |
| Crash salvage | `/salvage` | `runs.dir`, the run units, and the same two failure records | Nothing |
| Settings | `/settings` | `service.toml` and `repos/` | Nothing; changes need write access |

The shipped `service.toml` sets neither `runs.timings-command` nor
`runs.recent-timings-command`; [serving run
status](#serving-run-status-to-an-operator-surface) shows how to set both.
The listing behind **Recent runs**, **Timings** and **Archives** reaches the
archive host over SSH through the command `runs.recent-timings-command`
names, and [the archive listing command](#the-archive-listing-command) says
what that command is called with and must print.

When a screen cannot read what it is built on, it shows the page's failure
screen in its place, with the error as the service reported it: **Live
runs** when the live runs cannot be read, **Recent runs** and **Timings**
when the archive listing fails, and **Queue**, **Repositories**,
**Walkthroughs** and a repository's **Findings** when the configuration
cannot be loaded. Where the error is the configuration's, the failure
screen links to **Settings**. A
screen built on several readings keeps the ones it has and says which one
failed.

**Overview**, **Live runs** and **Queue** keep themselves current while the
browser tab is visible: **Live runs** every 15 seconds, the other two every
30 seconds. A control in the page header pauses the updates or asks for
one at once, and a failed update leaves the last reading on the screen. A
reading still unanswered after two minutes counts as failed. Without
scripts, the browser reloads those screens at the same intervals.

#### Overview

The page opens here. **Needs attention** lists what the operator should
act on, each item with a link to the screen that has the detail:

- a repository file that cannot be read;
- live runs that could not be read, or that the service read with a
  warning;
- a sweep record with no completion time, or a last completed sweep more
  than 15 minutes old, which is overdue against the shipped timer;
- a repository the last sweep could not read;
- a pull request whose head admission stopped, or whose state the sweep
  could not read;
- a run archived in the last 24 hours that failed, ended incomplete or
  ended non-clean. Six are listed and the rest are counted.

With nothing to list, the overview says so and names which runs that
covers: every run archived in the last 24 hours, or only the newest 60
where the listing stopped at its limit. Where a check could not be made
it does not say all is clear: a notice lists what went unchecked, such as
no completed sweep record yet, a partial sweep, no archive listing
configured, or recent runs whose outcome is unknown.

Below that are the run slots in use against `runs.max-concurrent`, how
many pull requests wait for a slot and when the sweep last completed, the
receiver's last recorded event, the reviews in progress, and the enrolled
repositories.

#### Live runs

One card for each run in progress: its pull request, the head it reviews,
how long it has run, every stage with its state, and the workers it has
dispatched with their engine, model, status and time taken. A running
worker's time counts up. Each card links to the run in detail.

The workers come from the run's timing record, which `runs.timings-command`
assembles. Without that setting the card says live worker timings are
disabled. Where a run's record cannot be read, or the service cannot
settle which directory is the run's, its card says so and the screen's
worker total says how many runs it could not count. With no run in
progress the screen says every slot is idle.

#### Queue

What the last completed sweep pass decided about each open pull request it
did not start, and when it completed. The screen lists the repositories
the sweep could not read, the pull requests that need the operator (a
stopped head, or a pull request whose state could not be read), those
waiting for a run slot, and every other deferral with its reason: already
reviewed, a draft, a work-in-progress branch, an admission rule, open
dependencies, or a run already in flight. A search box filters the lists.
Until a pass completes, the screen says the queue will appear then; a
sweep record that is unreadable or malformed reads the same way.

#### Repositories and a repository's screens

**Repositories** lists every enrolled repository with its review mode,
depth, threshold and filing destination, whether walkthroughs and commit
statuses are on, and the state of its description: off, awaiting the
sweep, written at a commit, failed or unreadable. Each has four tabs:

- **Findings**: the inline review threads Minos opened on each pull
  request, open, closed and merged alike, ten pull requests to a page, each
  counted as open, resolved, or rejected by the author. A reply counts as
  a rejection by the rule in the [README](../README.md#how-a-review-runs).
  Findings carried in a review body have no thread and are not counted.
  The screen asks the forge on each visit, through the repository's
  adaptation, and marks a pull request whose threads it could not read.
- **Description**: the [description](#repository-descriptions) Minos keeps
  of the repository, with the default-branch commit it describes and when
  it was recorded. It says where `description.enabled` is off, where no
  description has been written yet, where the last attempt failed, and
  where the kept record cannot be read.
- **Walkthroughs**: the repository's part of the **Walkthroughs** screen.
- **Settings**: the repository's settings, as under
  [Changing settings](#changing-settings).

#### Recent runs

Every run archived in the last 24 hours, up to 60, newest first, with its
outcome, how long it took and, where the run recorded one, why its review
was skipped or why it failed, with an excerpt of its report. Buttons filter
by outcome: clean, changes requested, failed or incomplete, superseded or
other, and review skipped. A run whose review push inspection skipped
counts as skipped whether it ended clean or with changes requested. A
sidecar written without a duration shows the span of the activity it
recorded instead. The screen says when the archive host was last listed:
the listing is cached as `/runs/recent`'s is. Without
`runs.recent-timings-command`, the screen says archived run listings are
disabled.

#### Run detail

Reached from a live or recent run, at `/runs/<unit or archive name>`. It
shows the run's stages, every worker it dispatched with engine and model,
a waterfall of those across the run, the phases the workers fall into,
and, for a finished run, how it ended and its report. It finds a run only
while it is live or among the newest 60 archived in the last 24 hours; an
older one is out of view, and the screen says so. Where one of the two
readings failed, it says the run could not be located and why; where both
failed, the failure screen shows both errors.

#### Kept walkthroughs

The walkthrough kept for each pull request of every enrolled repository,
the newest first: its overview, the groups of what changed with the files
each touched, the range the review read, and its sequence diagrams as
steps. A walkthrough is kept only while the pull request is open (see
[Walkthroughs](#walkthroughs)). With none kept, the screen says how many
enrolled repositories have `walkthrough.enabled` on. A repository whose
records cannot be read is named and the rest are shown.

#### Archives

The run bundles the archive host holds, 100 to a page, newest first, each
with its pull request where the timing sidecar names it, its outcome,
whether its sidecar is there, when it was archived and its size; older
pages follow. Beside them, whether an archive command is configured and
how many run directories under `runs.dir` wait for an archive retry.

The bundles are listed by the `inventory` request of
`scripts/archive-receiver` on the archive host. A host holding an
`archive-receiver` older than the one in this release refuses that
request, and the screen then says the bundle listing could not be read;
[install the current one](#install-and-configure) on the host. Its
`inventory` request uses GNU `find -printf` and `stat -c`. Without
`runs.recent-timings-command`, the screen says the archive listing is
disabled.

#### Timings

The timing records of the runs **Recent runs** lists, compared: the median
and 95th-percentile run length (of runs that recorded one), each phase's
median and longest wall time and how often it straggled, each engine and
model's worker count, median and longest time and failures, and each
run's slowest worker with a link to its waterfall. It reads the same
listing as **Recent runs** and says the same when it is disabled.

#### Failure ledger

The failure entries recorded as `timestamp=… pull_request=… head=…
stage=… cause=…` lines in `runs.failure-log` and in `FAILURES.md` of the
`runs.failures-repo` checkout, newest first, with counts for the last day
and week and the stage that failed most this week. Filters narrow by stage
and a search box by text. The run body writes its entries to the file
`MINOS_FAILURE_LOG` names, so the screen shows them only while that and
`runs.failure-log` are the same file, as shipped. With neither setting,
the screen says no failure ledger is configured.

#### Crash salvage

The run directories under `runs.dir` that no live unit or pending
continuation holds, which the next sweep will pick up: each with its pull
request and whether it waits for an archive retry, for salvage, or for
cleanup after salvage. A pull request read from the unit's name is marked
so. Below them, the 20 newest crash digests the sweep recorded in the
failure log or the ledger checkout, including any not yet pushed. The
reading can be out of date as soon as a sweep starts.

### Changing settings

**Settings** lists every setting of `service.toml`, with the value that
applies and where it comes from: the file, or the documented default. Each
enrolled repository has a settings page of its own, reached from
**Repositories** or from the list of repository overrides on **Settings**,
where each per-repository setting shows whether the repository's file, the
service-wide value in `service.toml` or the default sets it. Open a setting
to change it, or to remove it from that file so the next level out applies
again; a list or table is typed as the file would hold it after the key's
equals sign.

- A change is written to the same file you would edit by hand, `service.toml`
  or the repository's file under `repos/`. The surrounding comments and
  layout stay where they are. Replacing or removing a multiline value can
  discard comments inside it. The receiver needs write access to the
  configuration directory and `repos/` and reports a refusal if it lacks access.
- The service's loader validates the edited file before saving it. The
  setting stays open with the reason if the loader refuses the change.
  A fault the loader finds in another file does not block the change, so
  a file the loader refuses for a value its page shows can be repaired on
  that page. The settings index shows where the loader stopped if the
  current configuration fails to load. Some faults have to be mended by
  editing the file:
  - a key the loader does not know, outside a table the page edits whole,
    which no page lists, so the page cannot remove it and every change to
    that file is refused while it stands;
  - a `service.toml` that is not valid TOML: until it is mended, no
    settings page shows anything;
  - a repository file that is not valid TOML, or that lacks `forge`,
    `owner` or `repo`, which has no settings page and is listed on the
    index as unavailable.

  An unknown key inside a table the page edits whole, such as `admission`,
  can be removed on the page: the table's form opens holding the whole
  table as the file has it, the unknown key included, so delete that key
  from the value and save, and the table is written without it.
- A change takes effect from the next run, since the sweep, each webhook
  and each run read the files afresh. The page says where a setting is read
  only when the receiver starts, or sizes the runs slice and needs
  `minos install-units` again.

## Serving run status to an operator surface

The receiver can serve a read-only projection of what is live: for each active
run, the pull request it serves, the head it is bound to, the lifecycle stage
it has reached, and the timing record `collect-timings` assembles from the
run's own residue. It is presentation only — nothing writes to it and no
decision reads it — and it exists so a dashboard can show a run's progress
without a shell on the box.

The route is mounted only when a token is configured for it, so a deployment
that wants no such surface simply leaves the keys out. To turn it on:

```sh
umask 077 && head -c 32 /dev/urandom | base64 > /etc/minos/status.token
```

then add both keys to `/etc/minos/service.toml` and restart the receiver:

```toml
[listener]
bind = ":8919"
status-token-file = "/etc/minos/status.token"

[runs]
timings-command = "/opt/minos/run-body/collect-timings"
```

`timings-command` is optional; without it each run reports a null timing block
and its stage ladder alone. Read the projection with the token as a bearer
credential:

```sh
curl -H "Authorization: Bearer $(cat /etc/minos/status.token)" \
  http://localhost:8919/status | jq
```

The token is the whole gate, and the projection names repositories, pull
requests and heads — keep it to the LAN and treat it as a credential.

The projection's `sweep` field carries the sweep-deferral document. At the
end of each completed pass the sweep writes `.sweep-deferrals.json` atomically
into the runs directory with a `completed_at` timestamp. The document records:

- **`deferrals`** — pull requests the pass deliberately left unstarted, each
  with a `reason` (the precedence-selected one) and `reasons` (the
  reasons observed on that pass), including admission rules,
  work-in-progress branch prefixes, completed review markers and unresolved
  dependencies. Path eligibility is checked when the metadata rules pass.
- **`suppressed`** — pull requests eligible for a run but blocked by the
  concurrency cap or their own active unit, with the blocking unit and detail.
- **`terminal`** — pull requests whose current head already carries a terminal
  outcome (`clean` or `attention`; a head admission stopped reads as
  `attention`).
- **`readied`** — pull requests a run was started or continued for this pass.
- **`partial`** — true when one or more repositories could not be listed;
  `skipped_repositories` maps each `forge/owner/repo` to its reason.

Publication is best-effort: a failed write logs the error and leaves the
previous whole document in place. The status endpoint reads the file on each
request and serves it as `sweep`; a deployment with no completed pass yet
returns no `sweep` field.

The projection's `receiver` field carries a heartbeat the receiver publishes
on each webhook delivery and at startup. Each document carries `recorded_at`
(the timestamp of the event) and `activity` (`delivery` or `listening`).
A delivery heartbeat includes `forge` (the forge that sent the event); a
startup heartbeat includes `bind` (the listener address). Publication
replaces the whole document, so only the most recent event's fields are
present. The heartbeat grants no lease and is never read by admission — it
exists so an operator surface can tell whether the receiver is alive and how
recently it processed an event.

To include finished runs, point the same `[runs]` block at the archive listing
script and install it beside the others:

```toml
[runs]
recent-timings-command = "/opt/minos/run-body/list-recent-timings"
```

`GET /runs/recent?hours=24` then reports the timing sidecars `archive-run` has
delivered within the window — the same per-step and per-agent detail a live run
shows, for runs whose directories have already been swept. Without the key the
route answers with no runs rather than failing.

The web page's **Recent runs**, **Timings** and **Archives** screens use
the same command; **Archives** also lists bundles that have no timing
sidecar ([the archive listing command](#the-archive-listing-command)).

A response carries at most `limit` runs: 60 unless the query sets `limit`,
which is held at 500. The window, `hours`, is 24 unless the query sets it,
and is held at 168 (a week). A value that is not a positive whole number
takes the default. A surface that needs every run of a busy window asks
for a larger `limit`; the document's `window_hours` and `limit` say what
was applied.

Listing the sidecars means reaching the archive host over SSH, so the route
holds each window's answer in memory and asks again only once it has aged out.
Two minutes is the default; `recent-timings-cache-seconds` in the same `[runs]`
block sets it. A listing that failed is held as long, so the route and the
web page show the same error until it ages out. A cancelled request leaves
the cached listing alone. The document's `generated_at` is when the archive host was last
listed, not when the response was built, so a reader can see how old the answer
is. Runs end minutes to hours apart, so an operator surface can poll this route
as often as it likes without the archive host hearing about it.

The calls that do reach the archive host share a connection where they can.
`archive-transport.sh` puts an SSH control socket in `$XDG_RUNTIME_DIR`, or in
`MINOS_ARCHIVE_CONTROL_DIR` when set, so a run's four delivery calls cost one
login between them and a steady listing caller holds one session open rather
than authenticating on each poll. Neither directory being available costs only
the sharing: each call falls back to its own connection.

### The archive listing command

The shipped `list-recent-timings` lists through `archive-receiver` on the
archive host. A command of your own in `runs.recent-timings-command` takes
its place; the receiver runs it as its own user, with
`MINOS_ARCHIVE_CONFIG` set to `archive.env` in the configuration directory
unless the receiver's environment already sets that variable. The command
is called in two ways.

To list timing sidecars, for `/runs/recent`, **Recent runs** and
**Timings**, it is called with two arguments:

```sh
list-recent-timings CUTOFF LIMIT
```

- `CUTOFF` is the start of the window in UTC, as `YYYYMMDDTHHMMSSZ`
  (`20261203T182202Z`).
- `LIMIT` is the most records to print.

It prints one line per sidecar archived at or after the cutoff, newest
first: the sidecar's filename, a tab, and the sidecar's content
base64-encoded on one line. The filename has the form
`<UTC stamp>-<name>.timings.json`, with the stamp in the same form as the
cutoff. The run's unit is the part of the name from `minos-run-` up to its
last `-`, which drops the random suffix a run directory's name ends in, so
a name must keep that suffix (`…-minos-run-forgejo-owner-repo-pr12-3141592653`)
or it loses `-pr12` instead. The pull request is read from the sidecar's
own record. Lines without a tab, with a filename of another form or
with content that does not decode to JSON are skipped. A non-zero exit
fails the listing, and the error carries what the command printed.

To list stored bundles, for **Archives**, it is called with three:

```sh
list-recent-timings BEFORE LIMIT inventory
```

- `BEFORE` is `latest` for the first page, or the name of the last bundle
  on the page before.
- `LIMIT` is 101: a page of 100 and one more to show whether an older page
  exists.

Its first line must be exactly `minos-archive-inventory-v1`. Each line after
it is one bundle older than `BEFORE`, newest first: the bundle's filename,
a tab, its size in bytes, a tab, and its timing sidecar base64-encoded on
one line, or nothing where the bundle has none. A bundle's filename has the
form `<UTC stamp>-<name>.tar.zst`, where the name holds only letters,
digits, `_`, `.` and `-`. Output without that first line, a line with
fewer than three fields, a bundle name of another form or a size that is
not a whole number fails the whole listing. Anything after the second tab
is read as the sidecar, so a line with extra fields lists its bundle with
an unreadable sidecar. The call is stopped after 30
seconds.

## Repository review briefs

A reviewed repository can carry `.review/` briefs — Markdown files that tell
the review what to look for. The discovery rules and frontmatter syntax are
specific to Minos.

### Discovery

Briefs are regular files ending in lowercase `.md` under the `.review/`
directory, discovered recursively in deterministic path order. Symlinks and
files with uppercase extensions (`.MD`, `.Md`) are not discovered. A brief's
containing directory relative to `.review/` becomes its path scope: for
example, `.review/internal/security.md` scopes to `internal/`. A brief at
the root of `.review/` (such as `.review/prose.md`) has no path scope.

### Frontmatter

A brief may open with a frontmatter block delimited by `---` fences:

```markdown
---
title: Session handling
relevance: Changes to authentication or session handling
---
Review body starts here.
```

The opening `---` must be the first line of the file, followed by
LF-delimited `key: value` pairs and a closing `---`. Lines outside the
fences are body text. The parser is not a general YAML parser; it reads
scalar pairs only. Familiar YAML features — lists, quoted values, CRLF
line endings — produce different or default dispositions rather than an
error. Omitting the fences causes all fields to take their defaults.

Recognised fields:

- `title` — a display title for the brief.
- `relevance` — a prose description of when the brief applies; the review
  uses it as a trigger alongside path scope.
- `occasion` — a comma-separated list of occasion tags (for example
  `occasion: release, security-audit`). When declared, the brief runs only
  on a run that names a matching occasion. The runs Minos starts name no
  occasion, so in a Minos deployment a brief that declares `occasion` is
  always skipped, and the review reports it as skipped.
- `extent` — `diff` (the default) or `full`. A full-extent brief grounds the
  review on all tracked files within the brief's directory scope, not just
  the changed files; it does not escape the scope to the whole tree.
- `sweep` — `per-file` (the default) or `whole-tree`. It matters only for a
  full-extent brief. With `per-file`, a planning leg divides the files in
  the brief's scope into review units and each unit gets its own reviewer;
  with `whole-tree`, one reviewer reads the whole scope. `extent` decides
  what is read, `sweep` how many reviewers share it. Choose `whole-tree`
  when the brief's concern can only be judged across the scope at once.

### Engagement rules

A root brief with no `relevance`, no `occasion`, and no path scope is
deterministically skipped — it has no trigger to engage on. Add at least one
of those to make it run.

A brief engages when any of its triggers is satisfied: changed files within
its path scope, a matched `occasion`, or a `relevance` the change matches.
Declaring `relevance` is not enough on its own: when neither of the other
triggers fires, a planning leg judges whether the change meets the
relevance description, and the brief is skipped when it does not. A scoped
brief whose scope is untouched still engages when its relevance or occasion
matches — path scope limits the files the review reads, not whether the
brief runs at all.

When a brief declares `occasion`, the occasion acts as a veto: a brief that
names occasions runs only when the run's own occasion matches one of them;
a brief naming no occasion is unrestricted by occasion. A matched occasion
is itself a satisfied trigger.

A brief whose path scope names a directory that does not exist in the
workspace is reported as a misconfiguration rather than silently skipped.

## Guidance sources

The review is grounded on the guidance sources configured per repository:
a `[[guidance-sources]]` array in the repository's TOML file, each entry
naming a `path` and an optional `repository` (owner/name on the same forge).
When no sources are configured, the fallback reads the first non-empty file
from `AGENTS.md`, `CLAUDE.md`, `README.md` in the reviewed repository — the
first hit wins and later candidates are not combined. Each guidance document
must be at most 256 KiB (262,144 bytes): a larger one passes setup but stops
the review workflows' input from being built, so the run cannot review. A
configured source in a
secondary repository is cloned read-only beside the workspace; the clone's
push URL is disabled. A configured source that is missing or empty is recorded
as a misconfiguration and reported with the run's configuration
diagnostics, never silently skipped; when
every configured source fails, setup stops the run.

## Repository descriptions

With `enabled = true` under `[repositories.description]` in
`service.toml`, or under `[description]` in a repository's own file
(`description.enabled`), Minos keeps a description of the repository: an
account of its layout, its components and how they connect, written by a
model from the default branch. It is off until enabled. A run shows it
beside the guidance sources, as a map of the code made from another
commit and never as the project's intent, to the legs that plan, propose
and verify in the specialist, quick and repository-brief reviews. Push
inspection, the review-mode choice, verdict classification and the
walkthrough stages are shown it as well. The leg that merges
findings and the earlier-findings and filing-repeats stages are shown none.

Each sweep pass reads the commit each enabled repository's default branch
stands at (the adaptation's `default-branch-tip` operation) and, when the
description kept was made from another commit or none is kept, starts a
`minos-describe-<forge>-<owner>-<repo>` unit. The unit runs `minos
describe`, which runs `describe-body` from the directory of the
repository's `adaptation.run-body`: it clones the default branch at that
commit, provisions the engines `run-body.env` names as a run does, and asks
the `repository-description` stage (routing role `description`) to revise
the kept description against the change. A description unit is not a run:
it takes no place under `runs.max-concurrent`, runs at most once per
repository at a time, and shares the runs slice, memory ceiling and
duration ceiling of a run. A failed description is reported in the unit's
journal with the end of the stage's log, and the same commit is not tried
again for an hour; a default branch that has moved is described at once.

The description is kept as one record per repository under
`<runs.dir>/.descriptions/`, with the commit it was made from. A run copies
it into its own directory at setup, so every leg of one run that is shown
a description is shown the same one. The record is a cache: removing it
costs one new
description. The sweep removes the record of a repository whose
description is switched off or that is no longer enrolled, and a run of
such a repository is shown none.

## Walkthroughs

With `enabled = true` under `[repositories.walkthrough]` in `service.toml`,
or under `[walkthrough]` in a repository's own file
(`walkthrough.enabled`), each head
the scripted driver reviews and finishes clean or with changes requested
gets a walkthrough in its summary comment: an overview of the whole pull
request, grouped by what changed with the files each group touched, that
says which range the review read and which models wrote it. With
`walkthrough.diagrams = true` as well, it carries sequence diagrams of the
flows the change touches, drawn by both forges from Mermaid source Minos
renders. Each is off until enabled, and diagrams apply only where the
walkthrough is on.

Before either walkthrough stage starts, the summary comment holds the
verdict and Minos records the run's completion. A refused status or marker
write is reported and the walkthrough still proceeds. The run holds its
place while the stages read. The `walkthrough` stage reads the change, and
`walkthrough-diagrams` traces the flows it names. For an incremental review,
the walkthrough still covers the whole pull request and says what range
the review read. Minos revises any walkthrough kept for that pull request.
A head that needed no review, or whose run stopped short, shows the last
walkthrough under the head it describes.

The run report lists failed stages, invalid rendered diagrams, oversized
walkthroughs and unconfirmed writes as presentation anomalies. A flow the
diagrams stage leaves undrawn is omitted. If the diagrams stage fails, the
walkthrough can still be published without diagrams. Walkthrough anomalies
do not change the run's outcome.

Minos keeps the last published walkthrough in a private record under
`<runs.dir>/.walkthroughs/`. The record and any partial write are removed
when the pull request is closed or its repository is no longer enrolled.
Starting a run with the walkthrough off also removes both files. The
record is a cache. Removing it costs the display of the earlier
walkthrough until the next reviewed head.

## Output settings

A repository's `[output]` settings, or `[repositories.output]` in
`service.toml`, choose how what a run posts is laid out. A repository's
own file overrides each key the service sets, and a key set at neither
level takes its default: the shipped templates, with every part shown.

`output.templates` names a directory, read from the configuration
directory where it is relative. A `summary-comment.md`, `review-body.md` or
`finding-comment.md` there lays that text out in place of the shipped
template of the same name; a text with no file there keeps the shipped
one. A template is Markdown with `{{name}}` slots, one per part of the text.
[`workflows/publication-templates/README.md`](../workflows/publication-templates/README.md)
lists each template's slots, the parts every layout must place outside
HTML comments, and the faults that set a template aside. A template set
aside is not used: the run posts that text in the shipped layout and its
report says why. A templates directory that does not exist is reported
the same way.

Each toggle controls one part of one text. Every part is shown unless its
toggle is set to `false`, which hides it:

| Setting | Part it shows or hides |
|---------|-------|
| `output.summary-sections` | The summary comment's table of the review's sections |
| `output.review-briefs` | The review body's line naming the repository briefs applied |

The other things a run posts have settings of their own: the walkthrough
and its diagrams (`walkthrough.enabled`, `walkthrough.diagrams`), the
commit status (`review.commit-status`), the reactions or labels
(`markers`), and where advice is filed (`filing-destination`, whose `none`
kind files nothing). The sentence that suggests stepping back from the
configured round on (`review.request-changes-rounds`) is added by the
service as it posts the review, below the template's text.

Some lines are not laid out by any template, because later runs read them
back: the summary comment's first line, the record binding its state to a
head, and each finding comment's first line, which says whether the finding
blocks, its severity and its title. A summary comment too long for the forge
gives way until it fits: its walkthrough, then its sections table, then a
repository's own template for the shipped one, then the listing of
outstanding findings, which keeps their count and lists as many as fit.
The run report names each step.

## Filing deduplication

Each filed entry — whether to a file, an issue, or a pull-request comment —
carries a hidden HTML comment marker (`<!-- minos:… -->`). The marker's
identity depends on the entry kind: a review finding keys on kind, reviewed
repository, path, line, and title, the title compared without regard to
case or runs of whitespace. Where a round confirms more than one advisory
finding, or more than one safeguard request, at one path and line under
one title, the second and later also key on their place among them, so
each is filed. The first carries no such place, so it matches an entry of
its identity already on file. The marker of an entry about a line the
change removed also ends with `removed`, so it and an entry about the
head's line of the same path, number and title are two entries; the
marker of an entry about a line of the head carries no such part. A
review-brief misconfiguration keys on
kind, reviewed repository, brief path, and title; a guidance-source
misconfiguration keys on kind, reviewed repository, source repository, path,
and reason — so changing a misconfiguration's reason changes its marker,
while changing its title does not. Deduplication checks the destination for
an existing marker before filing. Removing these markers during editing
removes the deduplication history: subsequent reviews can then file the same
finding again.

A confirmed finding is not held back by its marker alone. The verdict
classification stage is shown what the destination holds: the review
bodies Minos has filed on the pull request, the file's text on the default
branch, or the title and body of every open issue on the tracker. A
finding below the threshold that restates an entry there takes the
`already-raised` class: it stays in the run record and is filed nowhere.
A finding at or above the threshold never takes the class on that ground,
because a filed entry has never been put to the author as blocking the
pull request. Where the destination cannot be read, the stage classifies
without it, and a repository whose destination is `none` has nothing on
file.

Unverified material — observations from outside the change and unsettled
findings — is also held back by place, and then by what it says, because
reviewers word one problem differently from round to round and a changed
title would otherwise file it again. A place is a path, a line and
whether the line is one the change removed, compared exactly, so a
removed line and the head's line of the same number are two places. A
removed place is written `path:line (removed)` wherever a finding lists
its other sites; a place written without the mark is a line of the head.
A round files at most
one unverified entry for each place, an unsettled finding ahead of an
observation, and files none at a place where any of these stands:

- a finding the round confirmed, at each place it names: one fix's merged
  finding stands at every site it was raised at;
- an earlier blocking finding that still stands, at the place its defect is
  at on the current head, as given by the `earlier-findings` stage. Two
  kinds of site keep the place they were raised at: one whose code the
  stage could not trace to the current head, and removed code that is
  still gone, at its removed place. A finding raised on the current head
  stands where it was published;
- an entry the destination already holds for the reviewed repository, at
  its marker's place, removed or not, and, for a merged finding, at each
  other place its text lists after "also at". A configuration diagnostic holds no place.

For a `file` destination, the held entries are those in the file. For an
`issue` destination, they are the open issues the service account filed
that carry a marker; a closed issue holds back only its own marker, so once
the project has closed it, a new entry may file at its place. Where the
round has unverified material to file and the open issues cannot be read,
the round's issue delivery fails and the run report records it. Removing
a marker frees its places as well.

Place does not tell every repeat. A change above a defect moves its lines,
so the line an entry on file names goes stale, and two reviewers of one
round name one defect a line apart. The `filing-repeats` judgement stage reads the unverified entries
that the rules of place leave, before the run publishes anything. It is
shown those entries in the order they would be filed, with what the
destination holds: the file's text on the default branch, lines people
wrote by hand included, or the title and body of every open issue on the
tracker, whoever wrote it. It reads the code where it must to tell what an
entry is about, and names each entry that describes a problem already on
file, or one an entry before it in the round describes. Those entries are
held back: they stay in the run record and are filed nowhere. Of the
entries the rules of place leave, one that describes a different problem
is filed, whatever line it names, and where the stage cannot tell whether two entries
describe one problem it treats them as two. An entry is called a repeat
only of one listed before it, so the first entry on a problem is the one
filed. The stage is not asked where it has nothing to judge: the
destination holds nothing and the round has a single such entry.

The run report lists each entry the stage read with its answer and the
reason. Where the run could not read what the destination holds, or the
stage gave no usable answer, the round files none of its unverified
entries, since it cannot tell which are repeats, and the report records
the reason. The verdict, the review and the verified entries are
unaffected. A stage the supervisor stops is another matter: the run ends
incomplete with no review published, or ends superseded where the head
moved.

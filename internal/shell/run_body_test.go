package shell

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// The run contract carries no skill provisioning: a deployment sets no
// MINOS_SKILLS_DIR and the run body has no vendored-skills stage to fail at.
func TestRunBodyCarriesNoSkillProvisioningStage(t *testing.T) {
	script, err := os.ReadFile(filepath.Join("..", "..", "scripts", "run-body", "run-body"))
	if err != nil {
		t.Fatal(err)
	}
	for _, retired := range []string{"MINOS_SKILLS_DIR", "vendored-skills"} {
		if strings.Contains(string(script), retired) {
			t.Fatalf("run body still carries %q; skill provisioning was retired from the run contract", retired)
		}
	}
}

func TestRunBodyGivesTheDriverAnIsolatedEngineEnvironment(t *testing.T) {
	fixture := newRunBodyFixture(t)
	fixture.run(t, nil)

	homeDir := filepath.Join(fixture.runDir, "home")
	configDir := filepath.Join(homeDir, ".claude")
	codexConfigDir := filepath.Join(homeDir, ".codex")
	projectsDir := filepath.Join(homeDir, ".claude", "projects")
	stateDir := filepath.Join(fixture.runDir, "state")
	info, err := os.Stat(configDir)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o700 {
		t.Fatalf("CLAUDE_CONFIG_DIR mode = %o, want 700", info.Mode().Perm())
	}
	// Review workers launch with their skill surfaces stripped.
	for _, skills := range []string{filepath.Join(configDir, "skills"), filepath.Join(codexConfigDir, "skills")} {
		if _, err := os.Stat(skills); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("run body created %s (err=%v); no skills belong in a run-private home", skills, err)
		}
	}
	assertClaudeWorkerWorkspaceTrust(t, configDir, filepath.Join(fixture.runDir, "workspace"))
	assertRegularFile(t, filepath.Join(configDir, ".credentials.json"))
	assertRegularFile(t, filepath.Join(codexConfigDir, "auth.json"))
	if info, err := os.Stat(projectsDir); err != nil || !info.IsDir() {
		t.Fatalf("control-plane transcript directory = %s: %v", projectsDir, err)
	}
	if filepath.Dir(projectsDir) != configDir {
		t.Fatalf("control-plane transcript directory %q is not inside seeded Claude config %q", projectsDir, configDir)
	}
	stateInfo, err := os.Stat(stateDir)
	if err != nil {
		t.Fatal(err)
	}
	if stateInfo.Mode().Perm() != 0o700 {
		t.Fatalf("XDG_STATE_HOME mode = %o, want 700", stateInfo.Mode().Perm())
	}
	assertContainsFile(t, filepath.Join(stateDir, "worker-state"), "worker wrote state")
	assertContainsFile(t, fixture.record+".worker-tool", filepath.Join(homeDir, ".local", "bin", "minos-worker-probe"))
	assertContainsFile(t, fixture.record+".worker-env", "XDG_STATE_HOME="+stateDir)
	tempDir := environmentValue(t, fixture.record+".worker-env", "TMPDIR")
	if filepath.Dir(tempDir) != filepath.Join(fixture.root, "tmp") {
		t.Fatalf("TMPDIR = %q, want child of disk-backed Minos temp root %q", tempDir, filepath.Join(fixture.root, "tmp"))
	}
	assertContainsFile(t, fixture.record+".worker-temp", "mode=700")
	assertContainsFile(t, fixture.record+".worker-temp", "worker wrote temp")
	if _, err := os.Stat(tempDir); !os.IsNotExist(err) {
		t.Fatalf("TMPDIR survived run-body exit: %v", err)
	}
	assertContainsFile(t, fixture.record+".setup", "setup invoked")

	for _, value := range []string{
		"HOME=" + homeDir,
		"CLAUDE_CONFIG_DIR=" + configDir,
		"CODEX_HOME=" + codexConfigDir,
		"FORCE_COLOR=0",
		"PWD=" + fixture.runDir,
		"MINOS_RUN_DIR=" + fixture.runDir,
		"MINOS_CONFIG=" + fixture.configRoot,
		"MINOS_FORGE=forgejo",
		"MINOS_WORKSPACE=" + filepath.Join(fixture.runDir, "workspace"),
		"MINOS_ORIENTATION=" + filepath.Join(fixture.runDir, "orientation.json"),
		"MINOS_OWNER=owner",
		"MINOS_REPO_NAME=repository",
		"MINOS_PR=17",
		"MINOS_REVIEW_WORKFLOW=/opt/minos/workflows/adjudicated-review",
		"MINOS_BIN=/usr/local/bin/minos",
		"MINOS_HEAD_SHA=head-sha",
		"MINOS_TARGET_SHA=target-sha",
		"MINOS_BASE_REF=main",
		"MINOS_HEAD_BRANCH=feature",
		"MINOS_API_BASE=http://forge.test",
		"MINOS_CREDENTIAL_FILE=/etc/minos/forge.token",
	} {
		assertContainsFile(t, fixture.record+".env", value)
	}

	assertFileOmitsEnvironmentNames(t, fixture.record+".env", []string{
		"ANTHROPIC_AUTH_TOKEN",
		"ANTHROPIC_BASE_URL",
		"ANTHROPIC_DEFAULT_HAIKU_MODEL",
		"CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY",
		"CLAUDE_CODE_MAX_CONTEXT_TOKENS",
		"CLAUDE_CODE_AUTO_COMPACT_WINDOW",
		"MINOS_ANTHROPIC_CREDENTIAL_FILE",
		"MINOS_GIT_AUTHOR_NAME",
		"MINOS_GIT_AUTHOR_EMAIL",
		"GIT_AUTHOR_NAME",
		"GIT_AUTHOR_EMAIL",
		"GIT_COMMITTER_NAME",
		"GIT_COMMITTER_EMAIL",
	})
	if after := snapshotDirectory(t, fixture.ambientHome); !reflect.DeepEqual(after, fixture.ambientHomeBefore) {
		t.Fatalf("ambient home changed\nbefore: %#v\nafter:  %#v", fixture.ambientHomeBefore, after)
	}
	stdin, err := os.ReadFile(fixture.record + ".stdin")
	if err != nil {
		t.Fatal(err)
	}
	if len(stdin) != 0 {
		t.Fatalf("driver stdin = %q, want empty", stdin)
	}
	assertFileEmpty(t, fixture.failureLog)

}

func assertClaudeWorkerWorkspaceTrust(t *testing.T, configDir, workspace string) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(configDir, ".claude.json"))
	if err != nil {
		t.Fatal(err)
	}
	var state struct {
		HasCompletedOnboarding        bool
		BypassPermissionsModeAccepted bool
		Projects                      map[string]struct{ HasTrustDialogAccepted bool }
	}
	if err := json.Unmarshal(data, &state); err != nil {
		t.Fatal(err)
	}
	if !state.HasCompletedOnboarding || !state.BypassPermissionsModeAccepted ||
		len(state.Projects) != 1 || !state.Projects[resolvedPath(workspace)].HasTrustDialogAccepted {
		t.Fatalf("Claude state for %q = %+v, want consent and trust for only the worker workspace", workspace, state)
	}
}

func TestRunBodyExportsSocketSafeTempDirectoryForLongRunName(t *testing.T) {
	fixture := newRunBodyFixtureWithShortRoot(t).withRun(
		"minos-run-Example-Corp-Gizmo-pr85-123456789",
		"socket-safe-temp-record",
	)
	fixture.run(t, nil)

	tempDir := environmentValue(t, fixture.record+".worker-env", "TMPDIR")
	relativeTempDir, err := filepath.Rel(fixture.root, tempDir)
	if err != nil {
		t.Fatal(err)
	}
	const deployedStorageRoot = "/var/lib/minos"
	runBodyContribution := 1 + len(relativeTempDir)
	deployedTempDirLength := len(deployedStorageRoot) + runBodyContribution
	if got := deployedTempDirLength + 1 + 50; got > 108 {
		t.Fatalf("deployed TMPDIR plus separator and 50-byte socket filename uses %d bytes, want at most 108 (storage-root-relative TMPDIR=%q)", got, relativeTempDir)
	}
	if _, err := os.Stat(tempDir); !os.IsNotExist(err) {
		t.Fatalf("TMPDIR survived run-body exit: %v", err)
	}
}

func TestRunBodyCarriesThePushInspectionOutcomesToTheDriver(t *testing.T) {
	fixture := newRunBodyFixture(t)
	fixture.run(t, map[string]string{"MINOS_PUSH_INSPECTION_OUTCOMES": `["increment","full"]`})
	if got := environmentValue(t, fixture.record+".worker-env", "MINOS_PUSH_INSPECTION_OUTCOMES"); got != `["increment","full"]` {
		t.Fatalf("driver's MINOS_PUSH_INSPECTION_OUTCOMES = %q, want the exported list", got)
	}
}

func TestRunBodyExportsTheProvisionedEnginesFromTheSeedsItNames(t *testing.T) {
	both := newRunBodyFixture(t)
	both.run(t, nil)
	assertContainsFile(t, both.record+".worker-env", "MINOS_PROVISIONED_ENGINES=claude codex")

	for _, engine := range []string{"claude", "codex"} {
		t.Run(engine+" only", func(t *testing.T) {
			fixture := newRunBodyFixture(t)
			other := "codex"
			if engine == "codex" {
				other = "claude"
			}
			fixture.appendConfig(t, map[string]string{"MINOS_" + strings.ToUpper(other) + "_CONFIG_SEED": ""})
			fixture.run(t, nil)
			assertContainsFile(t, fixture.record+".worker-env", "MINOS_PROVISIONED_ENGINES="+engine+"\n")
			seedFile := map[string]string{"claude": ".credentials.json", "codex": "auth.json"}[other]
			if _, err := os.Stat(filepath.Join(fixture.runDir, "home", "."+other, seedFile)); !os.IsNotExist(err) {
				t.Fatalf("unprovisioned engine's seed state: %v", err)
			}
		})
	}
}

func TestRunBodyProvisionsAgyFromItsSeedInTheRunsOwnGeminiDirectory(t *testing.T) {
	fixture := newRunBodyFixture(t)
	seed := filepath.Join(fixture.root, "agy-seed", ".gemini")
	if err := os.MkdirAll(filepath.Join(seed, "antigravity-cli"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(seed, "antigravity-cli", "antigravity-oauth-token"), []byte("agy-sign-in\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	fixture.appendConfig(t, map[string]string{"MINOS_AGY_CONFIG_SEED": seed})
	fixture.run(t, nil)
	assertContainsFile(t, fixture.record+".worker-env", "MINOS_PROVISIONED_ENGINES=claude codex agy\n")
	token := filepath.Join(fixture.runDir, "home", ".gemini", "antigravity-cli", "antigravity-oauth-token")
	info, err := os.Stat(token)
	if err != nil {
		t.Fatalf("agy sign-in in the run's home: %v", err)
	}
	if info.Mode().Perm()&0o077 != 0 {
		t.Fatalf("agy sign-in mode = %v, want no group or other access", info.Mode().Perm())
	}

	unprovisioned := newRunBodyFixture(t)
	unprovisioned.run(t, nil)
	entries, err := os.ReadDir(filepath.Join(unprovisioned.runDir, "home", ".gemini"))
	if err != nil || len(entries) != 0 {
		t.Fatalf("unprovisioned agy home = %v (%v), want an empty directory", entries, err)
	}
}

func TestRunBodyUsesConfiguredGatewayCredentials(t *testing.T) {
	fixture := newRunBodyFixture(t)
	credentialFile := filepath.Join(fixture.root, "gateway.token")
	if err := os.WriteFile(credentialFile, []byte("gateway-token-from-configured-file\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	fixture.appendConfig(t, map[string]string{
		"MINOS_ANTHROPIC_CREDENTIAL_FILE":            credentialFile,
		"ANTHROPIC_BASE_URL":                         "http://configured-gateway.test:8317",
		"ANTHROPIC_DEFAULT_HAIKU_MODEL":              "configured-haiku-model",
		"CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY": "1",
		"CLAUDE_CODE_MAX_CONTEXT_TOKENS":             "196000",
		"CLAUDE_CODE_AUTO_COMPACT_WINDOW":            "180000",
	})

	fixture.run(t, nil)

	assertEnvironmentValues(t, fixture.record+".env", map[string]string{
		"MINOS_ANTHROPIC_CREDENTIAL_FILE":            credentialFile,
		"ANTHROPIC_AUTH_TOKEN":                       "gateway-token-from-configured-file",
		"ANTHROPIC_BASE_URL":                         "http://configured-gateway.test:8317",
		"ANTHROPIC_DEFAULT_HAIKU_MODEL":              "configured-haiku-model",
		"CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY": "1",
		"CLAUDE_CODE_MAX_CONTEXT_TOKENS":             "196000",
		"CLAUDE_CODE_AUTO_COMPACT_WINDOW":            "180000",
	})
}

func TestRunBodyRejectsInvalidGatewayConfigurationBeforeLaunchingTheDriver(t *testing.T) {
	tests := []struct {
		name             string
		createCredential bool
		credential       string
		includeBaseURL   bool
		wantError        string
	}{
		{
			name:           "missing credential file",
			includeBaseURL: true,
			wantError:      "is missing or unreadable",
		},
		{
			name:             "empty credential file",
			createCredential: true,
			includeBaseURL:   true,
			wantError:        "is empty",
		},
		{
			name:             "missing base URL",
			createCredential: true,
			credential:       "configured-token\n",
			wantError:        "ANTHROPIC_BASE_URL is required in gateway mode",
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fixture := newRunBodyFixture(t)
			credentialFile := filepath.Join(fixture.root, "gateway.token")
			if test.createCredential {
				if err := os.WriteFile(credentialFile, []byte(test.credential), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			config := map[string]string{
				"MINOS_ANTHROPIC_CREDENTIAL_FILE": credentialFile,
			}
			if test.includeBaseURL {
				config["ANTHROPIC_BASE_URL"] = "http://configured-gateway.test:8317"
			}
			fixture.appendConfig(t, config)

			output, err := fixture.execute(nil)
			if err == nil {
				t.Fatalf("run-body succeeded with invalid gateway configuration\n%s", output)
			}
			if !strings.Contains(string(output), test.wantError) {
				t.Fatalf("run-body error does not contain %q\n%s", test.wantError, output)
			}
			if _, err := os.Stat(fixture.record + ".env"); !os.IsNotExist(err) {
				t.Fatalf("driver launch record exists after gateway configuration failure: %v", err)
			}
			assertFailureLine(t, fixture.failureLog, "stage=configuration", "cause=", test.wantError)
		})
	}
}

func TestRunBodyReportsPrelaunchFailures(t *testing.T) {
	tests := []struct {
		name      string
		configure func(*testing.T, runBodyFixture) map[string]string
		wantStage string
		wantCause string
	}{
		{
			name: "missing bootstrap variable with known failure log",
			configure: func(_ *testing.T, fixture runBodyFixture) map[string]string {
				return map[string]string{
					"MINOS_CONFIG":      "",
					"MINOS_FAILURE_LOG": fixture.failureLog,
				}
			},
			wantStage: "configuration",
			wantCause: "MINOS_CONFIG is required",
		},
		{
			name: "run-body configuration source",
			configure: func(_ *testing.T, fixture runBodyFixture) map[string]string {
				return map[string]string{
					"MINOS_CONFIG":      filepath.Join(fixture.root, "missing-config"),
					"MINOS_FAILURE_LOG": fixture.failureLog,
				}
			},
			wantStage: "configuration",
			wantCause: "could not load",
		},
		{
			name: "missing required variable",
			configure: func(t *testing.T, fixture runBodyFixture) map[string]string {
				fixture.appendConfig(t, map[string]string{"MINOS_CLAUDE_CONFIG_SEED": "", "MINOS_CODEX_CONFIG_SEED": ""})
				return nil
			},
			wantStage: "configuration",
			wantCause: "the scripted driver requires at least one provisioned engine",
		},
		{
			name: "missing driver",
			configure: func(t *testing.T, fixture runBodyFixture) map[string]string {
				fixture.appendConfig(t, map[string]string{"MINOS_RUN_DRIVER": filepath.Join(fixture.root, "missing-driver.mjs")})
				return nil
			},
			wantStage: "configuration",
			wantCause: "scripted driver",
		},
		{
			name: "Claude seed copy",
			configure: func(t *testing.T, fixture runBodyFixture) map[string]string {
				fixture.appendConfig(t, map[string]string{
					"MINOS_CLAUDE_CONFIG_SEED": filepath.Join(fixture.root, "missing-claude-seed"),
				})
				return nil
			},
			wantStage: "claude-seed",
			wantCause: "could not copy Claude configuration seed",
		},
		{
			name: "Codex seed copy",
			configure: func(t *testing.T, fixture runBodyFixture) map[string]string {
				fixture.appendConfig(t, map[string]string{
					"MINOS_CODEX_CONFIG_SEED": filepath.Join(fixture.root, "missing-codex-seed"),
				})
				return nil
			},
			wantStage: "codex-seed",
			wantCause: "could not copy Codex configuration seed",
		},
		{
			name: "runtime state directory",
			configure: func(t *testing.T, fixture runBodyFixture) map[string]string {
				if err := os.MkdirAll(fixture.runDir, 0o700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(fixture.runDir, "state"), []byte("not a directory\n"), 0o600); err != nil {
					t.Fatal(err)
				}
				return nil
			},
			wantStage: "runtime-home",
			wantCause: "could not create isolated runtime home and state directories",
		},
		{
			name: "workspace setup",
			configure: func(t *testing.T, fixture runBodyFixture) map[string]string {
				failingSetup := filepath.Join(fixture.root, "failing-setup")
				writeScript(t, failingSetup, "#!/usr/bin/env sh\nexit 19\n")
				fixture.appendConfig(t, map[string]string{"MINOS_SETUP_WORKSPACE": failingSetup})
				return nil
			},
			wantStage: "workspace-setup",
			wantCause: "workspace setup failed",
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			fixture := newRunBodyFixture(t)
			output, err := fixture.execute(test.configure(t, fixture))
			if err == nil {
				t.Fatalf("run-body succeeded despite pre-launch failure\n%s", output)
			}
			assertFailureLine(t, fixture.failureLog, "stage="+test.wantStage, "cause="+test.wantCause)
		})
	}
}

func TestRunBodyRecordsRealSetupTargetRefusal(t *testing.T) {
	server, head, target, environment := refusedTargetForge(t)
	fixture := realSetupRunBodyFixture(t, server.Bin, head, target, environment)
	output, err := fixture.execute(environment)
	if exit, ok := err.(*exec.ExitError); !ok || exit.ExitCode() != 1 {
		t.Fatalf("run-body exit = %v, want refused fetch exit 1; output = %s", err, output)
	}
	for _, want := range []string{"stage=workspace-setup", "head=" + head, "cause=target fetch refused: the forge would not serve target sha " + target, "likely because the base branch moved", "the next sweep re-derives"} {
		assertContainsFile(t, fixture.failureLog, want)
	}
	if _, err := os.Stat(fixture.record + ".env"); !os.IsNotExist(err) {
		t.Fatalf("driver launch record exists or stat failed after setup refusal: %v", err)
	}
}

func TestRunBodyRecordsProtocolV2TargetRefusal(t *testing.T) {
	server, head, target, environment := missingTargetForge(t)
	fixture := realSetupRunBodyFixture(t, server.Bin, head, target, environment)
	output, err := fixture.execute(environment)
	if exit, ok := err.(*exec.ExitError); !ok || exit.ExitCode() != 128 {
		t.Fatalf("run-body exit = %v, want protocol v2 refusal exit 128; output = %s", err, output)
	}
	if !strings.Contains(string(output), "upload-pack: not our ref "+target) {
		t.Fatalf("real upload-pack refusal missing from stderr: %s", output)
	}
	for _, want := range []string{"stage=workspace-setup", "head=" + head, "cause=target fetch refused: the forge would not serve target sha " + target, "likely because the base branch moved", "the next sweep re-derives"} {
		assertContainsFile(t, fixture.failureLog, want)
	}
	if _, err := os.Stat(fixture.record + ".env"); !os.IsNotExist(err) {
		t.Fatalf("driver launch record exists or stat failed after protocol v2 refusal: %v", err)
	}
}

func TestRunBodyStreamsSetupStderrBeforeSetupExits(t *testing.T) {
	fixture := newRunBodyFixture(t)
	release := filepath.Join(fixture.root, "release-setup")
	const progress = "MINOS_SETUP_PROGRESS_BEFORE_EXIT"
	writeScript(t, fixture.setupStub, `#!/usr/bin/env sh
set -eu
printf '%s\n' 'MINOS_SETUP_PROGRESS_BEFORE_EXIT' >&2
while [ ! -f "$MINOS_TEST_RELEASE_SETUP" ]; do sleep 0.01; done
exit 19
`)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := fixture.command(ctx, map[string]string{"MINOS_TEST_RELEASE_SETUP": release})
	stderr, err := cmd.StderrPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	waited := false
	defer func() {
		if !waited {
			_ = os.WriteFile(release, nil, 0o600)
			_ = cmd.Wait()
		}
	}()
	observed := make(chan struct{}, 1)
	go func() {
		scanner := bufio.NewScanner(stderr)
		for scanner.Scan() {
			if scanner.Text() == progress {
				observed <- struct{}{}
			}
		}
	}()
	select {
	case <-observed:
		// Setup cannot exit until this test releases it, so receipt proves
		// forwarding during setup rather than replay after its exit.
	case <-time.After(2 * time.Second):
		t.Fatal("setup stderr was not forwarded while setup was waiting for release")
	}
	if err := os.WriteFile(release, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	err = cmd.Wait()
	waited = true
	if exit, ok := err.(*exec.ExitError); !ok || exit.ExitCode() != 19 {
		t.Fatalf("run-body exit = %v, want setup exit 19", err)
	}
	assertContainsFile(t, filepath.Join(fixture.runDir, "setup.stderr"), progress)
	assertFailureLine(t, fixture.failureLog, "stage=workspace-setup", "cause=workspace setup failed")
}

func TestRunBodyKeepsGenericCauseForTargetTransportFailure(t *testing.T) {
	server, head, target, environment := refusedTargetForge(t)
	// A missing server repository fails the actual Git transport, without
	// refusing a particular unadvertised object.
	writeScript(t, environment["GIT_SSH_COMMAND"], "#!/usr/bin/env sh\nexec git upload-pack '"+filepath.Join(t.TempDir(), "missing-repository")+"'\n")
	fixture := realSetupRunBodyFixture(t, server.Bin, head, target, environment)
	output, err := fixture.execute(environment)
	if exit, ok := err.(*exec.ExitError); !ok || exit.ExitCode() != 128 {
		t.Fatalf("run-body exit = %v, want transport failure exit 128; output = %s", err, output)
	}
	assertContainsFile(t, fixture.failureLog, "stage=workspace-setup cause=workspace setup failed\n")
	if strings.Contains(string(output), "target fetch refused:") {
		t.Fatalf("unrelated transport failure reported as target refusal: %s", output)
	}
}

func realSetupRunBodyFixture(t *testing.T, minosBin string, head, target string, environment map[string]string) runBodyFixture {
	t.Helper()
	fixture := newRunBodyFixture(t)
	setup, err := filepath.Abs(filepath.Join("..", "..", "scripts", "run-body", "setup-workspace"))
	if err != nil {
		t.Fatal(err)
	}
	fixture.appendConfig(t, map[string]string{"MINOS_SETUP_WORKSPACE": setup, "MINOS_BIN": minosBin})
	for key, value := range map[string]string{
		"MINOS_HEAD_SHA": head, "MINOS_TARGET_SHA": target, "MINOS_HEAD_BRANCH": "feature",
		"MINOS_GUIDANCE_SOURCES": "[]",
	} {
		environment[key] = value
	}
	return fixture
}

func TestRunBodyFailsLoudlyWhenFailureLogIsUnwritable(t *testing.T) {
	fixture := newRunBodyFixture(t)
	fixture.appendConfig(t, map[string]string{"MINOS_FAILURE_LOG": fixture.root})

	output, err := fixture.execute(nil)
	if err == nil {
		t.Fatalf("run-body succeeded with an unwritable failure log\n%s", output)
	}
	if !strings.Contains(string(output), "MINOS_FAILURE_LOG ("+fixture.root+") is not writable") {
		t.Fatalf("run-body did not report the unwritable failure log\n%s", output)
	}
}

// The unit's exit status says whether the head is spent: only a clean or
// attention outcome (or a continuation) may succeed and so trigger the
// sweep pass; an incomplete outcome or a stop without a recorded status
// exits 75 and waits for the timer, so a head that keeps ending incomplete
// never re-runs at run pace.
func TestRunBodyCarriesANoReviewHeadThroughTheScriptedDriver(t *testing.T) {
	fixture := newRunBodyFixture(t)
	driver, err := filepath.Abs(filepath.Join("..", "..", "workflows", "run-driver.mjs"))
	if err != nil {
		t.Fatal(err)
	}
	writeScript(t, fixture.setupStub, `#!/usr/bin/env sh
set -eu
mkdir -p "$MINOS_WORKSPACE"
printf '%s\n' 'Fixture repository guidance.' >"$MINOS_WORKSPACE/AGENTS.md"
jq -n --arg repository "$MINOS_WORKSPACE" '{
  repository: $repository,
  guidance: [{source: {path: "AGENTS.md"}, origin: "checked-in", location: ($repository + "/AGENTS.md")}]
}' >"$MINOS_ORIENTATION"
`)
	writeScript(t, filepath.Join(filepath.Dir(fixture.setupStub), "dispatch-stage"), `#!/usr/bin/env sh
set -eu
test "$*" = "push-inspection judgement.js run-judgement"
jq -e '.input.outcomes | index("no-review")' "$MINOS_RUN_DIR/$1-args.json" >/dev/null
printf '%s\n' '{"stage":"push-inspection","answer":{"outcome":"no-review","reason":"No file changed."}}' >"$MINOS_RUN_DIR/$1-result.json"
`)
	forge := filepath.Join(fixture.root, "fixture-forge")
	writeScript(t, forge, `#!/usr/bin/env sh
set -eu
test "$1" = forge
shift
printf '%s\n' "$*" >>"$MINOS_RUN_DIR/forge-calls"
case "$1" in
  snapshot) printf '%s\n' '{"head_sha":"head-sha","target_sha":"target-sha","authenticated_user":"minos","reviews":[]}' ;;
  earlier) printf '%s\n' '{"head":"old-sha","outcome":"clean","ancestor":true,"changed_paths":[]}' ;;
  threads) printf '%s\n' '[]' ;;
  approve) printf '%s\n' '{"outcome":"not-needed"}' ;;
  claim|status|marker|summary) printf '%s\n' '{"outcome":"applied"}' ;;
  *) exit 2 ;;
esac
`)
	timings, err := filepath.Abs(filepath.Join("..", "..", "scripts", "run-body", "collect-timings"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(timings, filepath.Join(filepath.Dir(fixture.setupStub), "collect-timings")); err != nil {
		t.Fatal(err)
	}
	linkedDirectory := filepath.Join(fixture.root, "current")
	if err := os.Symlink(filepath.Dir(driver), linkedDirectory); err != nil {
		t.Fatal(err)
	}
	linkFolder := filepath.Join(fixture.root, "entry point")
	if err := os.Mkdir(linkFolder, 0o755); err != nil {
		t.Fatal(err)
	}
	linkedDriver := filepath.Join(linkFolder, "driver.mjs")
	if err := os.Symlink(filepath.Join("..", "current", filepath.Base(driver)), linkedDriver); err != nil {
		t.Fatal(err)
	}
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	relativeDriver, err := filepath.Rel(cwd, driver)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ name, path string }{
		{"absolute", driver},
		{"relative", relativeDriver},
		{"directory symlink", filepath.Join(linkedDirectory, filepath.Base(driver))},
		{"file symlink", linkedDriver},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fixture := fixture.withRun(strings.ReplaceAll(tc.name, " ", "-"), "driver-record")
			fixture.appendConfig(t, map[string]string{"MINOS_RUN_DRIVER": tc.path, "MINOS_BIN": forge})
			output, err := fixture.execute(map[string]string{
				"MINOS_PUSH_INSPECTION_OUTCOMES": `["no-review","increment","full"]`,
				"MINOS_ROUTING":                  "{}",
			})
			if err != nil {
				t.Fatalf("scripted run: %v\n%s", err, output)
			}
			assertContainsFile(t, filepath.Join(fixture.runDir, "lead-complete"), "clean")
			assertContainsFile(t, filepath.Join(fixture.runDir, "report.md"), "No file changed.")
			assertContainsFile(t, filepath.Join(fixture.runDir, "forge-calls"), "summary head-sha target-sha inspecting")
			assertContainsFile(t, filepath.Join(fixture.runDir, "forge-calls"), "summary head-sha target-sha clean")
			assertContainsFile(t, filepath.Join(fixture.runDir, "summary-comment.md"), "No blocking findings.")
			assertContainsFile(t, filepath.Join(fixture.runDir, "forge-calls"), "status head-sha target-sha clean")
			assertContainsFile(t, filepath.Join(fixture.runDir, "forge-calls"), "marker head-sha target-sha clean add")
			assertContainsFile(t, filepath.Join(fixture.runDir, "forge-calls"), "marker head-sha target-sha in-flight remove")
			assertFileEmpty(t, fixture.failureLog)
			if _, err := os.Stat(fixture.record + ".env"); !os.IsNotExist(err) {
				t.Fatalf("unexpected driver launch record: %v", err)
			}
		})
	}
}

// Follow the driver's imports of course steps and closing duties to find
// the judgement modules it needs to load.
func scriptedJudgementModules(t *testing.T) []string {
	t.Helper()
	workflows := filepath.Join("..", "..", "workflows")
	read := func(name string) []byte {
		t.Helper()
		source, err := os.ReadFile(filepath.Join(workflows, name))
		if err != nil {
			t.Fatal(err)
		}
		return source
	}
	imports := regexp.MustCompile(`(?m)^import\s+[^"']*?\bfrom\s+["'](\.{1,2}/(?:run-steps|judgements)/[^"']+\.mjs)["']`)
	driver := read("run-driver.mjs")
	modules := map[string]bool{}
	for _, match := range imports.FindAllSubmatch(driver, -1) {
		path := string(match[1])
		if strings.HasPrefix(path, "./run-steps/") {
			for _, stepImport := range imports.FindAllSubmatch(read(path), -1) {
				if strings.HasPrefix(string(stepImport[1]), "../judgements/") {
					modules[filepath.Base(string(stepImport[1]))] = true
				}
			}
		} else if strings.HasPrefix(path, "./judgements/") {
			modules[filepath.Base(path)] = true
		}
	}
	if len(modules) == 0 {
		t.Fatal("found no judgement modules imported by the scripted driver")
	}
	stages := make([]string, 0, len(modules))
	for module := range modules {
		stages = append(stages, module)
	}
	slices.Sort(stages)
	return stages
}

func TestRunBodyStopsWhenAScriptedJudgementStageIsMissing(t *testing.T) {
	stages := scriptedJudgementModules(t)
	for _, missing := range stages {
		t.Run(missing, func(t *testing.T) {
			fixture := newRunBodyFixture(t)
			judgements := filepath.Join(fixture.root, "judgements")
			if err := os.Remove(filepath.Join(judgements, missing)); err != nil {
				t.Fatal(err)
			}
			output, err := fixture.execute(nil)
			var exitErr *exec.ExitError
			if !errors.As(err, &exitErr) || exitErr.ExitCode() != 1 {
				t.Fatalf("run-body exit = %v, want 1\n%s", err, output)
			}
			cause := "scripted judgement stage " + filepath.Join(judgements, missing) + " is missing"
			if !strings.Contains(string(output), cause) {
				t.Fatalf("missing diagnostic %q:\n%s", cause, output)
			}
			assertContainsFile(t, fixture.failureLog, "stage=configuration cause="+cause)
			if _, err := os.Stat(fixture.record + ".env"); !os.IsNotExist(err) {
				t.Fatalf("unexpected driver launch record: %v", err)
			}
		})
	}
}

func TestRunBodyUsesTheInstalledDriverWhenThePathIsEmptyOrUnset(t *testing.T) {
	for _, state := range []string{"empty", "unset"} {
		t.Run(state, func(t *testing.T) {
			fixture := newRunBodyFixture(t)
			installedBody := filepath.Join(fixture.root, "run-body", "run-body")
			if err := os.Mkdir(filepath.Dir(installedBody), 0o755); err != nil {
				t.Fatal(err)
			}
			for _, name := range []string{"run-body", "cgroup-memory.sh", "engine-home.sh", "memory-telemetry"} {
				copyFixtureFile(t, filepath.Join("..", "..", "scripts", "run-body", name), filepath.Join(fixture.root, "run-body", name), 0o755)
			}
			workflows := filepath.Join(fixture.root, "workflows")
			installTestDriver(t, workflows, `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
writeFileSync(join(process.env.MINOS_RUN_DIR, "lead-complete"), "incomplete\n");
process.exitCode = 75;
`)
			assignment := "unset MINOS_RUN_DRIVER"
			if state == "empty" {
				assignment = "MINOS_RUN_DRIVER="
			}
			config := filepath.Join(fixture.configRoot, "run-body.env")
			content, err := os.ReadFile(config)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(config, append(content, []byte(assignment+"\n")...), 0o644); err != nil {
				t.Fatal(err)
			}
			cmd := fixture.command(t.Context(), nil)
			cmd.Path = installedBody
			cmd.Args[0] = installedBody
			output, err := cmd.CombinedOutput()
			var exitErr *exec.ExitError
			if !errors.As(err, &exitErr) || exitErr.ExitCode() != 75 {
				t.Fatalf("installed driver exit = %v, want 75\n%s", err, output)
			}
			assertContainsFile(t, filepath.Join(fixture.runDir, "lead-complete"), "incomplete")
			assertFileEmpty(t, fixture.failureLog)
		})
	}
}

// scriptedDriverFixture installs a driver with the given body beside the
// judgement modules a scripted install needs.
func scriptedDriverFixture(t *testing.T, body string) runBodyFixture {
	t.Helper()
	fixture := newRunBodyFixture(t)
	driver := installTestDriver(t, fixture.root, body)
	fixture.appendConfig(t, map[string]string{"MINOS_RUN_DRIVER": driver})
	return fixture
}

func installTestDriver(t *testing.T, workflows, body string) string {
	t.Helper()
	judgements := filepath.Join(workflows, "judgements")
	if err := os.MkdirAll(judgements, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range scriptedJudgementModules(t) {
		if err := os.WriteFile(filepath.Join(judgements, name), nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	driver := filepath.Join(workflows, "run-driver.mjs")
	if err := os.WriteFile(driver, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return driver
}

// silentStageDriver starts a stage that never writes, in a session of its
// own, and a worker whose launcher exits at once, leaving it re-parented
// outside the driver's tree. It records the driver's, the stage's and the
// worker's process ids.
const silentStageDriver = `
import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const runDir = process.env.MINOS_RUN_DIR;
const stage = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });
const worker = execFileSync("sh", ["-c", "sleep 300 </dev/null >/dev/null 2>&1 & echo $!"], { encoding: "utf8" }).trim();
writeFileSync(join(runDir, "driver-pids"), ` + "`${process.pid} ${stage.pid} ${worker}\n`" + `);
`

func TestRunBodyStopsAScriptedDriversSilentStageAndLetsTheDriverClose(t *testing.T) {
	for _, activity := range []string{"none", "home", "memory-peak"} {
		t.Run(activity, func(t *testing.T) {
			testSilentStageClosing(t, activity)
		})
	}
}

func testSilentStageClosing(t *testing.T, activity string) {
	t.Helper()
	fixture := scriptedDriverFixture(t, silentStageDriver+`
stage.once("close", () => {
  writeFileSync(join(runDir, "closing-ran"), "yes\n");
  writeFileSync(join(runDir, "lead-complete"), "incomplete\n");
  process.exitCode = 75;
});
writeFileSync(join(runDir, "stage-ready"), "yes\n");
`)
	pidFile := filepath.Join(fixture.runDir, "driver-pids")
	t.Cleanup(func() { killRecordedProcesses(pidFile) })
	output, err := fixture.runWithSampleClock(t, map[string]string{"MINOS_TEST_ACTIVITY": activity})
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() != 75 {
		t.Fatalf("scripted run exit = %v, want 75 from the driver's own ending\n%s", err, output)
	}
	if !strings.Contains(string(output), "no run activity for 2 seconds; stopping the driver's stage") {
		t.Fatalf("missing stage-stop diagnostic:\n%s", output)
	}
	assertContainsFile(t, filepath.Join(fixture.runDir, "closing-ran"), "yes")
	assertContainsFile(t, filepath.Join(fixture.runDir, "stage-stopped"), "no run activity for 2 seconds")
	pids := recordedPIDs(t, pidFile)
	if len(pids) != 3 {
		t.Fatalf("recorded processes = %v, want the driver, stage and orphan", pids)
	}
	assertProcessesGone(t, pids)
}

func (f runBodyFixture) runWithSampleClock(t *testing.T, env map[string]string) ([]byte, error) {
	t.Helper()
	f.appendConfigScript(t, `
# Advance after the stage has started and its readiness write has been seen.
# Closing fixtures hold the clock at the stage stop. Escalation fixtures
# keep ticking until the supervisor terminates the driver.
date() {
  if [ "$*" != +%s ]; then command date "$@"; return; fi
  if [ ! -f "$MINOS_RUN_DIR/stage-ready" ]; then echo 0; return; fi
  clock_file="$MINOS_TEST_RECORD.clock"
  now=0
  if [ -f "$clock_file" ]; then read -r now <"$clock_file"; fi
  if [ "${MINOS_TEST_ESCALATE:-}" = yes ] || [ ! -f "$MINOS_RUN_DIR/stage-stopped" ]; then
    now=$((now + 1))
  fi
  printf '%s\n' "$now" >"$clock_file"
  case "${MINOS_TEST_ACTIVITY:-}" in
    home) touch -m -d "@$((4102444800 + now))" "$HOME/activity" ;;
    memory-peak) touch -m -d "@$((4102444800 + now))" "$MINOS_RUN_DIR/memory-peak" ;;
    stage-progress)
      printf '%s\n' "$now" >"$MINOS_TEST_RECORD.progress"
      touch -m -d "@$((4102444800 + now))" "$MINOS_TEST_RECORD.progress"
      mv "$MINOS_TEST_RECORD.progress" "$MINOS_RUN_DIR/stage-progress"
      ;;
  esac
  echo "$now"
}
`)
	env["MINOS_RUN_SILENCE_TIMEOUT"] = "2"
	env["MINOS_RUN_POLL_SECONDS"] = "0.05"
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	cmd := f.command(ctx, env)
	cmd.WaitDelay = time.Second
	return cmd.CombinedOutput()
}

// An orphan may still appear in the process table after it has stopped.
const archiveChecksScriptedProcesses = `#!/usr/bin/env sh
pids="$(cat "$1/driver-pids")" || exit 1
[ -n "$pids" ] || exit 1
for _ in 1 2 3 4 5 6 7 8 9 10; do
  alive=""
  for pid in $pids; do
    state="$(ps -p "$pid" -o stat=)"
    case "$state" in
      ""|Z*) ;;
      *) alive="$alive $pid" ;;
    esac
  done
  [ -n "$alive" ] || break
  sleep 0.1
done
printf '%s\n' "${alive:-none}" >"$1/alive-at-archive"
`

func TestRunBodyStopsEverythingADriverStartedWhenTheDriverOutlivesItsStoppedStage(t *testing.T) {
	fixture := scriptedDriverFixture(t, silentStageDriver+`
import { appendFileSync } from "node:fs";
process.on("SIGTERM", () => {});
const helper = spawn("/bin/sh", ["-c", 'sleep 300 & echo "$!"; wait'], {
  env: { PATH: process.env.PATH }, stdio: ["ignore", "pipe", "ignore"],
});
helper.stdout.once("data", (pid) => {
  appendFileSync(join(runDir, "driver-pids"), helper.pid + " " + pid.toString());
  writeFileSync(join(runDir, "stage-ready"), "yes\n");
});
setInterval(() => {}, 1000);
`)
	pidFile := filepath.Join(fixture.runDir, "driver-pids")
	t.Cleanup(func() { killRecordedProcesses(pidFile) })
	archive := filepath.Join(fixture.root, "archive-run")
	writeScript(t, archive, archiveChecksScriptedProcesses)

	other := exec.CommandContext(t.Context(), "sleep", "300")
	other.Env = append(os.Environ(), "MINOS_RUN_DIR="+filepath.Join(fixture.root, "another-run"))
	if err := other.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = other.Process.Kill()
		_ = other.Wait()
	})

	output, err := fixture.runWithSampleClock(t, map[string]string{"MINOS_TEST_ESCALATE": "yes", "MINOS_ARCHIVE_RUN": archive})
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() != 1 {
		t.Fatalf("scripted run exit = %v, want 1\n%s", err, output)
	}
	assertContainsFile(t, filepath.Join(fixture.runDir, "alive-at-archive"), "none")
	assertFailureLine(t, fixture.failureLog, "stage=run-driver",
		"cause=scripted driver did not end within 2 seconds of its silent stage being stopped")
	pids := recordedPIDs(t, pidFile)
	if len(pids) != 5 {
		t.Fatalf("recorded processes = %v, want the driver, stage, orphan, helper and untagged grandchild", pids)
	}
	assertProcessesGone(t, pids)
	if !processExists(other.Process.Pid) {
		t.Fatal("the run stopped another run's worker")
	}
}

func TestRunBodyStopsARunsStrayWorkersWhenTheDriverEndsByItself(t *testing.T) {
	for _, ending := range []struct {
		name, body string
		code       int
	}{
		{"failing", "process.exit(1);", 1},
		{"completing", `writeFileSync(join(process.env.MINOS_RUN_DIR, "lead-complete"), "clean\n");`, 0},
	} {
		t.Run(ending.name, func(t *testing.T) {
			fixture := scriptedDriverFixture(t, `
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const worker = Number(execFileSync("sh", ["-c", "sleep 300 </dev/null >/dev/null 2>&1 & echo $!"], { encoding: "utf8" }));
if (!Number.isSafeInteger(worker) || worker <= 1) throw new Error("worker did not start");
process.kill(worker, 0);
writeFileSync(join(process.env.MINOS_RUN_DIR, "driver-pids"), worker + "\n");
`+ending.body+"\n")
			pidFile := filepath.Join(fixture.runDir, "driver-pids")
			t.Cleanup(func() { killRecordedProcesses(pidFile) })
			archive := filepath.Join(fixture.root, "archive-run")
			writeScript(t, archive, archiveChecksScriptedProcesses)
			output, err := fixture.execute(map[string]string{"MINOS_ARCHIVE_RUN": archive})
			var exitErr *exec.ExitError
			if ending.code == 0 && err != nil || ending.code != 0 && (!errors.As(err, &exitErr) || exitErr.ExitCode() != ending.code) {
				t.Fatalf("scripted run exit = %v, want %d\n%s", err, ending.code, output)
			}
			pids := recordedPIDs(t, pidFile)
			if len(pids) != 1 {
				t.Fatalf("recorded worker = %v, want one process", pids)
			}
			assertContainsFile(t, filepath.Join(fixture.runDir, "alive-at-archive"), "none")
			assertProcessesGone(t, pids)
		})
	}
}

func TestRunBodyMapsDriverEndingsToUnitExitAndFailureLog(t *testing.T) {
	for _, tc := range []struct {
		name, marker         string
		driverExit, wantExit int
		failure              string
	}{
		{"clean", "clean", 1, 0, ""},
		{"changes requested", "changes-requested", 1, 0, ""},
		{"continuation", "continuation", 0, 0, ""},
		{"incomplete", "incomplete", 75, 75, ""},
		{"superseded", "superseded", 75, 75, ""},
		{"successful exit without ending", "", 0, 75, "exit 75"},
		{"failed exit without ending", "", 42, 42, "exit 42"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fixture := scriptedDriverFixture(t, `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const { MINOS_RUN_DIR, MINOS_TEST_ENDING, MINOS_TEST_EXIT } = process.env;
if (MINOS_TEST_ENDING) writeFileSync(join(MINOS_RUN_DIR, "lead-complete"), MINOS_TEST_ENDING + "\n");
process.exitCode = Number(MINOS_TEST_EXIT);
`)
			cgroup := writeTestCgroup(t, fixture.root, 90_000, 100_000, 0, 90_000, 0)
			writeTestFile(t, filepath.Join(cgroup, "memory.events"), "oom_kill 3\n")
			writeTestFile(t, filepath.Join(cgroup, "memory.peak"), "98000\n")
			writeTestFile(t, filepath.Join(cgroup, "memory.pressure"), "some avg10=0.00 avg60=0.00 avg300=0.00 total=123\n")
			output, err := fixture.execute(map[string]string{
				"MINOS_TEST_ENDING": tc.marker,
				"MINOS_TEST_EXIT":   strconv.Itoa(tc.driverExit),
				"MINOS_CGROUP_DIR":  cgroup,
			})
			exit := 0
			if err != nil {
				var exitErr *exec.ExitError
				if !errors.As(err, &exitErr) {
					t.Fatalf("run-body failed to execute: %v\n%s", err, output)
				}
				exit = exitErr.ExitCode()
			}
			if exit != tc.wantExit {
				t.Fatalf("run-body exited %d, want %d\n%s", exit, tc.wantExit, output)
			}
			evidence := filepath.Join(fixture.runDir, "cgroup-death-evidence")
			if tc.failure == "" {
				assertFileEmpty(t, fixture.failureLog)
				if _, err := os.Stat(evidence); !os.IsNotExist(err) {
					t.Fatalf("unexpected cgroup death evidence: %v", err)
				}
				return
			}
			assertFailureLine(t, fixture.failureLog, "stage=run-driver",
				"cause=scripted driver exited before completing the run ("+tc.failure+")")
			for _, counter := range []string{
				"[memory.events]\noom_kill 3",
				"[memory.peak]\n98000",
				"[memory.pressure]\nsome avg10=0.00 avg60=0.00 avg300=0.00 total=123",
			} {
				assertContainsFile(t, evidence, counter)
			}
		})
	}
}

func TestRunBodyPreservesJudgedOutcomeAfterDriverIsKilled(t *testing.T) {
	for _, tc := range []struct {
		marker string
		exit   int
	}{
		{"clean", 0},
		{"changes-requested", 0},
		{"incomplete", 137},
		{"non-clean", 137},
		{"", 137},
	} {
		t.Run(fmt.Sprintf("marker=%q", tc.marker), func(t *testing.T) {
			fixture := scriptedDriverFixture(t, `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const marker = process.env.MINOS_TEST_COMPLETION_MARKER;
if (marker) writeFileSync(join(process.env.MINOS_RUN_DIR, "lead-complete"), marker + "\n");
process.kill(process.pid, "SIGKILL");
`)
			output, err := fixture.execute(map[string]string{"MINOS_TEST_COMPLETION_MARKER": tc.marker})
			var exitErr *exec.ExitError
			if tc.exit == 0 && err != nil || tc.exit != 0 && (!errors.As(err, &exitErr) || exitErr.ExitCode() != tc.exit) {
				t.Fatalf("scripted run exit = %v, want %d\n%s", err, tc.exit, output)
			}
			if tc.marker == "" || tc.marker == "non-clean" {
				assertFailureLine(t, fixture.failureLog, "stage=run-driver", "exit 137")
				assertContainsFile(t, filepath.Join(fixture.runDir, "cgroup-death-evidence"), "[memory.events]")
			} else {
				assertFileEmpty(t, fixture.failureLog)
			}
		})
	}
}

func TestRunBodyPreservesJudgedOutcomeAfterSupervisorStopsDriver(t *testing.T) {
	for _, verdict := range []string{"clean", "changes-requested"} {
		t.Run(verdict, func(t *testing.T) {
			fixture := scriptedDriverFixture(t, `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const runDir = process.env.MINOS_RUN_DIR;
writeFileSync(join(runDir, "lead-complete"), process.env.MINOS_TEST_COMPLETION_MARKER + "\n");
writeFileSync(join(runDir, "driver-pids"), process.pid + "\n");
writeFileSync(join(runDir, "stage-ready"), "yes\n");
setInterval(() => {}, 1000);
`)
			pidFile := filepath.Join(fixture.runDir, "driver-pids")
			t.Cleanup(func() { killRecordedProcesses(pidFile) })
			output, err := fixture.runWithSampleClock(t, map[string]string{
				"MINOS_TEST_COMPLETION_MARKER": verdict,
				"MINOS_TEST_ESCALATE":          "yes",
			})
			if err != nil {
				t.Fatalf("supervised run exit = %v, want 0\n%s", err, output)
			}
			assertContainsFile(t, filepath.Join(fixture.runDir, "stage-stopped"), "no run activity for 2 seconds")
			assertContainsFile(t, filepath.Join(fixture.runDir, "lead-complete"), verdict)
			assertProcessesGone(t, recordedPIDs(t, pidFile))
			assertFileEmpty(t, fixture.failureLog)
		})
	}
}

func TestRunBodyKeepsAnActiveScriptedStagePastTheSilenceTimeout(t *testing.T) {
	fixture := scriptedDriverFixture(t, `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

const runDir = process.env.MINOS_RUN_DIR;
const progress = join(runDir, "stage-progress");
const deadline = Date.now() + 15_000;
writeFileSync(join(runDir, "stage-ready"), "yes\n");
while (!existsSync(progress) || Number(readFileSync(progress, "utf8")) < 4) {
  if (Date.now() >= deadline) throw new Error("supervisor did not observe stage activity");
  await setTimeout(10);
}
writeFileSync(join(runDir, "lead-complete"), "clean\n");
`)
	output, err := fixture.runWithSampleClock(t, map[string]string{"MINOS_TEST_ACTIVITY": "stage-progress"})
	if err != nil {
		t.Fatalf("active scripted run: %v\n%s", err, output)
	}
	progress, err := os.ReadFile(filepath.Join(fixture.runDir, "stage-progress"))
	if err != nil {
		t.Fatal(err)
	}
	if samples, err := strconv.Atoi(strings.TrimSpace(string(progress))); err != nil || samples < 4 {
		t.Fatalf("progress = %q, want at least four seconds of activity", progress)
	}
	if _, err := os.Stat(filepath.Join(fixture.runDir, "stage-stopped")); !os.IsNotExist(err) {
		t.Fatalf("active stage has a stop record or unexpected stat error: %v", err)
	}
}

func TestRunBodyClearsAnEarlierAttemptsStageStopBeforeTheDriverStarts(t *testing.T) {
	fixture := scriptedDriverFixture(t, `
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const runDir = process.env.MINOS_RUN_DIR;
writeFileSync(join(runDir, "stage-stop-seen"), existsSync(join(runDir, "stage-stopped")) ? "yes\n" : "no\n");
writeFileSync(join(runDir, "lead-complete"), "clean\n");
`)
	if err := os.MkdirAll(fixture.runDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(fixture.runDir, "stage-stopped"), "no run activity for 3600 seconds\n")
	if output, err := fixture.execute(nil); err != nil {
		t.Fatalf("scripted run: %v\n%s", err, output)
	}
	assertContainsFile(t, filepath.Join(fixture.runDir, "stage-stop-seen"), "no")
}

func TestRunBodyCarriesARepinnedTargetIntoTheRun(t *testing.T) {
	repinned := strings.Repeat("c", 40)
	fixture := scriptedDriverFixture(t, `
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const runDir = process.env.MINOS_RUN_DIR;
writeFileSync(join(runDir, "driver-target"), process.env.MINOS_TARGET_SHA + "\n");
writeFileSync(join(runDir, "lead-complete"), "clean\n");
`)
	writeScript(t, fixture.setupStub, "#!/usr/bin/env sh\nset -eu\nmkdir -p \"$MINOS_WORKSPACE\"\nprintf '%s\\n' "+repinned+" >\"$MINOS_RUN_DIR/target-sha\"\n")
	output, err := fixture.execute(nil)
	if err != nil {
		t.Fatalf("scripted run: %v\n%s", err, output)
	}
	assertContainsFile(t, filepath.Join(fixture.runDir, "driver-target"), repinned)
	if !strings.Contains(string(output), "target re-pinned from target-sha to "+repinned) {
		t.Fatalf("missing re-pin line:\n%s", output)
	}
}

func TestRunBodyRefusesAMalformedRepinnedTarget(t *testing.T) {
	fixture := scriptedDriverFixture(t, "throw new Error('driver started');\n")
	writeScript(t, fixture.setupStub, "#!/usr/bin/env sh\nset -eu\nprintf 'not-a-sha\\n' >\"$MINOS_RUN_DIR/target-sha\"\n")
	output, err := fixture.execute(nil)
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() != 1 {
		t.Fatalf("run-body exit = %v, want 1\n%s", err, output)
	}
	assertFailureLine(t, fixture.failureLog, "stage=workspace-setup", "cause=setup recorded an unreadable re-pinned target")
}

func assertProcessesGone(t *testing.T, pids []int) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for processesExist(pids) && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if processesExist(pids) {
		t.Fatalf("processes the driver started still exist: %v", pids)
	}
}

// The driver stays live until the supervisor has sampled twice. The poll
// hook observes completed iterations from outside the run's activity tree.
func pressureRunBodyFixture(t *testing.T) runBodyFixture {
	t.Helper()
	fixture := scriptedDriverFixture(t, `
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

const { MINOS_RUN_DIR, MINOS_TEST_RECORD } = process.env;
const deadline = Date.now() + 15_000;
while (!existsSync(MINOS_TEST_RECORD + ".sampled")) {
  if (Date.now() >= deadline) throw new Error("supervisor did not sample twice");
  await setTimeout(10);
}
writeFileSync(join(MINOS_RUN_DIR, "lead-complete"), "clean\n");
`)
	fixture.appendConfigScript(t, `
samples=0
sleep() {
  samples=$((samples + 1))
  if [ "$samples" -eq 1 ] && [ -e "$MINOS_RUN_DIR/memory-pressure" ]; then
    echo "run-body test: pressure latched after just one sample" >&2
    exit 1
  fi
  if [ "$samples" -eq 2 ]; then : >"$MINOS_TEST_RECORD.sampled"; fi
  command sleep 0.01
}
`)
	return fixture
}

func TestRunBodySignalsSustainedMemoryPressureToTheDriver(t *testing.T) {
	fixture := pressureRunBodyFixture(t)
	cgroup := writeTestCgroup(t, fixture.root, 900_000_000, 1_000_000_000, 0, 900_000_000, 0)
	fixture.run(t, map[string]string{
		"MINOS_CGROUP_DIR": cgroup,
	})
	assertContainsFile(t, filepath.Join(fixture.runDir, "memory-pressure"), "memory approaching the run ceiling")
	assertContainsFile(t, filepath.Join(fixture.runDir, "memory-pressure"), "anonymous memory plus swap")
	assertContainsFile(t, filepath.Join(fixture.runDir, "memory-pressure"), "finish this stage and hand off")
}

func TestRunBodyDoesNotSignalReclaimablePageCache(t *testing.T) {
	fixture := pressureRunBodyFixture(t)
	cgroup := writeTestCgroup(t, fixture.root, 1_072_668_082, 1_073_741_824, 1_060_000_000, 12_000_000, 0)
	fixture.run(t, map[string]string{
		"MINOS_CGROUP_DIR": cgroup,
	})
	if _, err := os.Stat(filepath.Join(fixture.runDir, "memory-pressure")); !os.IsNotExist(err) {
		t.Fatalf("reclaimable page cache produced a pressure signal or stat failed: %v", err)
	}
}

func TestRunBodyDoesNotSignalGrossUsageAtCeilingWithLowAnonymousMemory(t *testing.T) {
	fixture := pressureRunBodyFixture(t)
	cgroup := writeTestCgroup(t, fixture.root, 1_000_000_000, 1_000_000_000, 80_000_000, 85_000_000, 0)
	fixture.run(t, map[string]string{
		"MINOS_CGROUP_DIR": cgroup,
	})
	if _, err := os.Stat(filepath.Join(fixture.runDir, "memory-pressure")); !os.IsNotExist(err) {
		t.Fatalf("gross usage with low anonymous memory produced a pressure signal or stat failed: %v", err)
	}
}

func TestRunBodySignalsWhenAnonymousMemoryPlusSwapCrossesThreshold(t *testing.T) {
	fixture := pressureRunBodyFixture(t)
	cgroup := writeTestCgroup(t, fixture.root, 900_000_000, 1_000_000_000, 100_000_000, 700_000_000, 160_000_000)
	fixture.run(t, map[string]string{
		"MINOS_CGROUP_DIR": cgroup,
	})
	assertContainsFile(t, filepath.Join(fixture.runDir, "memory-pressure"), "anonymous memory plus swap")
	assertContainsFile(t, filepath.Join(fixture.runDir, "memory-pressure"), "finish this stage and hand off")
}

func TestRunBodyDisablesMemoryPressureWatchForInvalidUnreclaimableCounters(t *testing.T) {
	tests := map[string]func(t *testing.T, cgroup string){
		"missing anon": func(t *testing.T, cgroup string) {
			if err := os.WriteFile(filepath.Join(cgroup, "memory.stat"), []byte("inactive_file 0\n"), 0o644); err != nil {
				t.Fatal(err)
			}
		},
		"malformed anon": func(t *testing.T, cgroup string) {
			if err := os.WriteFile(filepath.Join(cgroup, "memory.stat"), []byte("anon unknown\ninactive_file 0\n"), 0o644); err != nil {
				t.Fatal(err)
			}
		},
		"missing swap": func(t *testing.T, cgroup string) {
			if err := os.Remove(filepath.Join(cgroup, "memory.swap.current")); err != nil {
				t.Fatal(err)
			}
		},
		"malformed swap": func(t *testing.T, cgroup string) {
			if err := os.WriteFile(filepath.Join(cgroup, "memory.swap.current"), []byte("unknown\n"), 0o644); err != nil {
				t.Fatal(err)
			}
		},
	}

	for name, invalidate := range tests {
		t.Run(name, func(t *testing.T) {
			fixture := pressureRunBodyFixture(t)
			cgroup := writeTestCgroup(t, fixture.root, 900_000_000, 1_000_000_000, 0, 900_000_000, 0)
			invalidate(t, cgroup)
			output, err := fixture.execute(map[string]string{
				"MINOS_CGROUP_DIR": cgroup,
			})
			if err != nil {
				t.Fatalf("run-body failed after disabling the pressure watch: %v\n%s", err, output)
			}
			if !strings.Contains(string(output), "memory-pressure watch disabled: cgroup memory counters are unavailable or malformed") {
				t.Fatalf("run-body output did not report a disabled pressure watch:\n%s", output)
			}
			if _, err := os.Stat(filepath.Join(fixture.runDir, "memory-pressure")); !os.IsNotExist(err) {
				t.Fatalf("invalid unreclaimable counter produced a pressure signal or stat failed: %v", err)
			}
		})
	}
}

func TestRunBodyRejectsInvalidPollingIntervalBeforeSetup(t *testing.T) {
	for _, value := range []string{"fast", "-1", ".", "0.1.2", "--help"} {
		t.Run(value, func(t *testing.T) {
			fixture := newRunBodyFixture(t)
			output, err := fixture.execute(map[string]string{"MINOS_RUN_POLL_SECONDS": value})
			var exitErr *exec.ExitError
			if !errors.As(err, &exitErr) || exitErr.ExitCode() != 1 {
				t.Fatalf("run-body exit = %v, want 1\n%s", err, output)
			}
			const cause = "MINOS_RUN_POLL_SECONDS must be non-negative decimal seconds"
			if !strings.Contains(string(output), cause) {
				t.Fatalf("missing diagnostic %q:\n%s", cause, output)
			}
			assertFailureLine(t, fixture.failureLog, "stage=configuration", "cause="+cause)
			if _, err := os.Stat(fixture.record + ".setup"); !os.IsNotExist(err) {
				t.Fatalf("unexpected setup record: %v", err)
			}
		})
	}
}

func TestRunBodyRejectsInvalidSilenceTimeout(t *testing.T) {
	fixture := newRunBodyFixture(t)
	output, err := fixture.execute(map[string]string{"MINOS_RUN_SILENCE_TIMEOUT": "one-hour"})
	if err == nil {
		t.Fatalf("run-body accepted an invalid silence timeout\n%s", output)
	}
	if !strings.Contains(string(output), "MINOS_RUN_SILENCE_TIMEOUT must be whole seconds") {
		t.Fatalf("run-body did not report the invalid silence timeout\n%s", output)
	}
	assertFailureLine(
		t,
		fixture.failureLog,
		"stage=configuration",
		"cause=MINOS_RUN_SILENCE_TIMEOUT must be whole seconds",
	)
}

// Silence timeouts must fit shell integer arithmetic and the seven-day bound,
// so every poll can enforce the silence backstop.
func TestRunBodyRejectsOutOfRangeSilenceTimeout(t *testing.T) {
	for _, value := range []string{"99999999999999999999", "604801"} {
		t.Run(value, func(t *testing.T) {
			fixture := newRunBodyFixture(t)
			output, err := fixture.execute(map[string]string{"MINOS_RUN_SILENCE_TIMEOUT": value})
			if err == nil {
				t.Fatalf("run-body accepted an out-of-range silence timeout\n%s", output)
			}
			if !strings.Contains(string(output), "MINOS_RUN_SILENCE_TIMEOUT") {
				t.Fatalf("run-body did not report the out-of-range silence timeout\n%s", output)
			}
			assertFailureLine(t, fixture.failureLog, "stage=configuration")
		})
	}
}

func TestVendoredEnsembleBundleRunsWithoutRepositoryDependencies(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node is not installed")
	}
	bundle, err := filepath.Abs(filepath.Join("..", "..", "runtime", "ensemble.mjs"))
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	cmd := exec.Command("node", bundle, "workflows")
	cmd.Dir = root
	cmd.Env = environmentWithOverrides(map[string]string{
		"HOME":              filepath.Join(root, "home"),
		"CLAUDE_CONFIG_DIR": filepath.Join(root, "home", ".claude"),
		"CODEX_HOME":        filepath.Join(root, "home", ".codex"),
		"XDG_CONFIG_HOME":   filepath.Join(root, "home", ".config"),
		"XDG_DATA_HOME":     filepath.Join(root, "home", ".local", "share"),
	})
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("vendored Ensemble bundle is not self-contained: %v\n%s", err, output)
	}
}

func TestVendoredEnsembleResolvesConfiguredConcurrencyFromRunEnvironment(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node is not installed")
	}
	bundle, err := filepath.Abs(filepath.Join("..", "..", "runtime", "ensemble.mjs"))
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	workflow := filepath.Join(root, "workflow.mjs")
	if err := os.WriteFile(workflow, []byte("export default {};\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	recordDir := filepath.Join(root, "records")
	cmd := exec.Command("node", bundle, workflow)
	cmd.Dir = root
	cmd.Env = environmentWithOverrides(map[string]string{
		"HOME":                        filepath.Join(root, "home"),
		"XDG_CONFIG_HOME":             filepath.Join(root, "config"),
		"ENSEMBLE_CONCURRENCY_CLAUDE": "10",
		"ENSEMBLE_CONCURRENCY_CODEX":  "6",
		"ENSEMBLE_RUN_RECORD":         "on",
		"ENSEMBLE_RUN_RECORD_DIR":     recordDir,
	})
	if output, err := cmd.CombinedOutput(); err == nil {
		t.Fatalf("vendored Ensemble accepted invalid probe workflow\n%s", output)
	}
	manifests, err := filepath.Glob(filepath.Join(recordDir, "runs", "*", "*", "*", "manifest.json"))
	if err != nil || len(manifests) != 1 {
		t.Fatalf("run manifests = %v, error = %v; want one manifest", manifests, err)
	}
	data, err := os.ReadFile(manifests[0])
	if err != nil {
		t.Fatal(err)
	}
	var manifest struct {
		Concurrency struct {
			Engines map[string]struct {
				Layer string `json:"layer"`
				Value int    `json:"value"`
			} `json:"engines"`
		} `json:"concurrency"`
	}
	if err := json.Unmarshal(data, &manifest); err != nil {
		t.Fatal(err)
	}
	for engine, want := range map[string]int{"claude": 10, "codex": 6} {
		got, ok := manifest.Concurrency.Engines[engine]
		if !ok || got.Value != want || got.Layer != "env" {
			t.Fatalf("%s concurrency = %+v, present = %t; want env value %d", engine, got, ok, want)
		}
	}
}

func TestInstallReviewRuntimeVerifiesLauncherAndInstallsSiblingArtefacts(t *testing.T) {
	sourceRoot := installerSourceRoot(t)
	for _, name := range []string{
		"adjudicated-review",
		"brief-dispositions.mjs",
		"file-triage.mjs",
		"finding-presentation.mjs",
		"isolate-from-live-run.mjs",
		"filing-destination.mjs",
		"out-of-scope-observations.mjs",
		"compose-review-publication.mjs",
		"review-brief-inputs.mjs",
		"review-briefs.js",
		"review-inputs.mjs",
		"review.js",
		"run-record-adjudicator.mjs",
		"verdict-classification.mjs",
	} {
		mode := os.FileMode(0o644)
		contents := []byte("export const workflow = {};\n")
		if name == "adjudicated-review" {
			mode = 0o755
			contents = []byte("#!/usr/bin/env node\n")
		}
		if err := os.WriteFile(filepath.Join(sourceRoot, "workflows", name), contents, mode); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(sourceRoot, "workflows", "setup_test.mjs"), []byte("must not install\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	destination := filepath.Join(t.TempDir(), "opt", "minos")
	retired := filepath.Join(destination, "workflows", "review-scope-inputs.mjs")
	writeTestFile(t, retired, "left by a previous install\n")
	cmd := exec.Command(filepath.Join(sourceRoot, "scripts", "install-review-runtime"), destination)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("install review runtime: %v\n%s", err, output)
	}
	for _, path := range []string{
		filepath.Join(destination, "runtime", "ensemble.mjs"),
		filepath.Join(destination, "runtime", "ensemble.mjs.sha256"),
		filepath.Join(destination, "runtime", "ensemble.source-version"),
		filepath.Join(destination, "workflows", "adjudicated-review"),
		filepath.Join(destination, "workflows", "brief-dispositions.mjs"),
		filepath.Join(destination, "workflows", "file-triage.mjs"),
		filepath.Join(destination, "workflows", "finding-presentation.mjs"),
		filepath.Join(destination, "workflows", "isolate-from-live-run.mjs"),
		filepath.Join(destination, "workflows", "filing-destination.mjs"),
		filepath.Join(destination, "workflows", "out-of-scope-observations.mjs"),
		filepath.Join(destination, "workflows", "compose-review-publication.mjs"),
		filepath.Join(destination, "workflows", "review-brief-inputs.mjs"),
		filepath.Join(destination, "workflows", "review-briefs.js"),
		filepath.Join(destination, "workflows", "review-inputs.mjs"),
		filepath.Join(destination, "workflows", "review.js"),
		filepath.Join(destination, "workflows", "run-record-adjudicator.mjs"),
		filepath.Join(destination, "workflows", "verdict-classification.mjs"),
	} {
		assertRegularFile(t, path)
	}
	if _, err := os.Stat(filepath.Join(destination, "workflows", "setup_test.mjs")); !os.IsNotExist(err) {
		t.Fatalf("workflow test was installed or stat failed unexpectedly: %v", err)
	}
	if _, err := os.Stat(retired); !os.IsNotExist(err) {
		t.Fatalf("retired brief engagement command survived installation: %v", err)
	}
	info, err := os.Stat(filepath.Join(destination, "workflows", "adjudicated-review"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o755 {
		t.Fatalf("installed adjudication wrapper mode = %o, want 755", info.Mode().Perm())
	}
	installed, err := os.ReadFile(filepath.Join(destination, "runtime", "ensemble.mjs"))
	if err != nil {
		t.Fatal(err)
	}
	if got := fmt.Sprintf("%x", sha256.Sum256(installed)); got != "737ce45b9957710d8ab395f193fba82d213892211a87abe6b84a3dca2d9f1d15" {
		t.Fatalf("installed Ensemble digest = %s", got)
	}
}

func TestProcessStatusIsZombie(t *testing.T) {
	tests := []struct {
		name   string
		status string
		want   bool
	}{
		{name: "zombie", status: "Name:\tsleep\nState:\tZ (zombie)\n", want: true},
		{name: "running", status: "Name:\tsleep\nState:\tR (running)\n", want: false},
		{name: "missing state", status: "Name:\tsleep\n", want: false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := processStatusIsZombie([]byte(test.status)); got != test.want {
				t.Fatalf("processStatusIsZombie() = %t, want %t", got, test.want)
			}
		})
	}
}

func TestRunBodyArchiveFailureIsNonFatalAndReportedOnce(t *testing.T) {
	fixture := newRunBodyFixture(t)
	archive, err := filepath.Abs(filepath.Join("..", "..", "scripts", "run-body", "archive-run"))
	if err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(fixture.root, "archive-bin")
	destination := filepath.Join(fixture.root, "archive-destination")
	if err := os.MkdirAll(bin, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(destination, 0o700); err != nil {
		t.Fatal(err)
	}
	writeScript(t, filepath.Join(bin, "zstd"), "#!/usr/bin/env sh\ncat >/dev/null\nprintf 'partial compressed archive\\n'\nexit 3\n")
	installArchiveReceiverSSH(t, bin, destination)
	identity := filepath.Join(fixture.root, "archive-identity")
	knownHosts := filepath.Join(fixture.root, "archive-known-hosts")
	for _, path := range []string{identity, knownHosts} {
		if err := os.WriteFile(path, []byte("fixture\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	archiveConfig := filepath.Join(fixture.root, "archive.env")
	config := strings.Join([]string{
		`MINOS_ARCHIVE_HOST="fixture"`,
		`MINOS_ARCHIVE_IDENTITY_FILE="` + identity + `"`,
		`MINOS_ARCHIVE_KNOWN_HOSTS="` + knownHosts + `"`,
	}, "\n") + "\n"
	if err := os.WriteFile(archiveConfig, []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	fixture.appendConfig(t, map[string]string{
		"MINOS_ARCHIVE_RUN":    archive,
		"MINOS_ARCHIVE_CONFIG": archiveConfig,
	})
	out, err := fixture.execute(map[string]string{

		"PATH": bin + ":" + os.Getenv("PATH"),
	})
	if err != nil {
		t.Fatalf("run-body failed because archiving failed: %v\n%s", err, out)
	}
	assertRegularFile(t, filepath.Join(fixture.runDir, archivePendingFile))

	if got := strings.Count(string(out), "minos: could not archive run evidence"); got != 1 {
		t.Fatalf("archive diagnostics = %d, want one\n%s", got, out)
	}
	if matches, err := filepath.Glob(filepath.Join(destination, "*.tar.zst")); err != nil {
		t.Fatal(err)
	} else if len(matches) != 0 {
		t.Fatalf("failed archive was promoted: %v", matches)
	}
}

func TestRunBodyClearsPendingMarkerAfterSuccessfulArchive(t *testing.T) {
	fixture := newRunBodyFixture(t)
	archive := filepath.Join(fixture.root, "archive-stub")
	writeScript(t, archive, "#!/bin/sh\nset -eu\ntest -s \"$1/.archive-pending\"\ntouch \"$1/archive-called\"\n")
	fixture.appendConfig(t, map[string]string{"MINOS_ARCHIVE_RUN": archive})
	fixture.run(t, nil)

	assertRegularFile(t, filepath.Join(fixture.runDir, "archive-called"))
	if _, err := os.Stat(filepath.Join(fixture.runDir, archivePendingFile)); !os.IsNotExist(err) {
		t.Fatalf("successful archive left its pending marker: %v", err)
	}
}

func TestRunBodyExits74WhenArchiveMarkerCannotBeWritten(t *testing.T) {
	fixture := newRunBodyFixture(t)
	archive := filepath.Join(fixture.root, "archive-stub")
	writeScript(t, archive, "#!/bin/sh\ntouch \"$1/archive-called\"\n")
	fixture.appendConfig(t, map[string]string{"MINOS_ARCHIVE_RUN": archive})
	if err := os.MkdirAll(filepath.Join(fixture.runDir, archivePendingFile), 0o700); err != nil {
		t.Fatal(err)
	}

	out, err := fixture.execute(nil)
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() != 74 {
		t.Fatalf("run-body error = %v, want exit 74\n%s", err, out)
	}
	if _, err := os.Stat(filepath.Join(fixture.runDir, "archive-called")); !os.IsNotExist(err) {
		t.Fatalf("archive ran without a pending marker: %v", err)
	}
}

type runBodyFixture struct {
	root              string
	configRoot        string
	runDir            string
	record            string
	failureLog        string
	setupStub         string
	ambientHome       string
	ambientHomeBefore map[string]string
}

func newRunBodyFixture(t *testing.T) runBodyFixture {
	t.Helper()
	return newRunBodyFixtureAtRoot(t, t.TempDir())
}

func newRunBodyFixtureWithShortRoot(t *testing.T) runBodyFixture {
	t.Helper()
	root, err := os.MkdirTemp("", "minos.")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(root) })
	return newRunBodyFixtureAtRoot(t, root)
}

func newRunBodyFixtureAtRoot(t *testing.T, root string) runBodyFixture {
	t.Helper()
	fixture := runBodyFixture{
		root: root, configRoot: filepath.Join(root, "config"),
		runDir: filepath.Join(root, "runs", "run"), record: filepath.Join(root, "claude-record"),
		failureLog:  filepath.Join(root, "failures.log"),
		setupStub:   filepath.Join(root, "setup-workspace"),
		ambientHome: filepath.Join(root, "ambient-home"),
	}
	for _, path := range []string{
		filepath.Join(fixture.ambientHome, ".claude", "operator-state"),
		filepath.Join(fixture.ambientHome, ".codex", "operator-state"),
	} {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("must remain byte-unchanged\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	fixture.ambientHomeBefore = snapshotDirectory(t, fixture.ambientHome)
	claudeSeed := filepath.Join(root, "claude-seed")
	codexSeed := filepath.Join(root, "codex-seed")
	if err := os.MkdirAll(claudeSeed, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(codexSeed, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(claudeSeed, ".credentials.json"), []byte("fixture Claude subscription state\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(codexSeed, "auth.json"), []byte("fixture Codex ChatGPT state\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	workerProbeSource := filepath.Join(fixture.root, "minos-worker-probe")
	writeScript(t, workerProbeSource, `#!/usr/bin/env sh
set -eu
record="${MINOS_TEST_RECORD:?}"
env | sort >"$record.worker-env"
printf 'worker wrote state\n' >"$XDG_STATE_HOME/worker-state"
printf '%s\n' "$0" >"$record.worker-tool"
printf 'mode=%s\n' "$(stat -c '%a' "$TMPDIR")" >"$record.worker-temp"
printf 'worker wrote temp\n' >"$TMPDIR/worker-temp"
cat "$TMPDIR/worker-temp" >>"$record.worker-temp"
`)
	driver := installTestDriver(t, root, `
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const { HOME, MINOS_TEST_RECORD, MINOS_RUN_DIR } = process.env;
writeFileSync(MINOS_TEST_RECORD + ".env", Object.entries({ ...process.env, PWD: process.cwd() }).map(([key, value]) => key + "=" + value).join("\n"));
writeFileSync(MINOS_TEST_RECORD + ".stdin", readFileSync(0));
execFileSync(join(HOME, ".local", "bin", "minos-worker-probe"));
await new Promise(resolve => setTimeout(resolve, 250));
writeFileSync(join(MINOS_RUN_DIR, "lead-complete"), "clean\n");
`)
	writeScript(t, fixture.setupStub, `#!/usr/bin/env sh
set -eu
mkdir -p "$MINOS_WORKSPACE"
mkdir -p "$HOME/.local/bin"
install -m 700 "$MINOS_TEST_WORKER_PROBE_SOURCE" "$HOME/.local/bin/minos-worker-probe"
printf '%s\n' '{"guidance":[],"misconfigurations":[]}' >"$MINOS_ORIENTATION"
printf 'setup invoked\n' >"${MINOS_TEST_RECORD}.setup"
`)

	if err := os.MkdirAll(fixture.configRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	runBodyEnv := map[string]string{
		"MINOS_RUN_DRIVER":               driver,
		"MINOS_CLAUDE_CONFIG_SEED":       claudeSeed,
		"MINOS_CODEX_CONFIG_SEED":        codexSeed,
		"MINOS_REVIEW_WORKFLOW":          "/opt/minos/workflows/adjudicated-review",
		"MINOS_SETUP_WORKSPACE":          fixture.setupStub,
		"MINOS_BIN":                      "/usr/local/bin/minos",
		"MINOS_FAILURE_LOG":              fixture.failureLog,
		"MINOS_TEST_WORKER_PROBE_SOURCE": workerProbeSource,
	}
	var config strings.Builder
	for name, value := range runBodyEnv {
		fmt.Fprintf(&config, "%s=%s\n", name, strconv.Quote(value))
	}
	if err := os.WriteFile(filepath.Join(fixture.configRoot, "run-body.env"), []byte(config.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	return fixture
}

func (f runBodyFixture) withRun(name, record string) runBodyFixture {
	f.runDir = filepath.Join(f.root, "runs", name)
	f.record = filepath.Join(f.root, record)
	return f
}

func (f runBodyFixture) appendConfig(t *testing.T, values map[string]string) {
	t.Helper()
	var config strings.Builder
	for name, value := range values {
		fmt.Fprintf(&config, "%s=%s\n", name, strconv.Quote(value))
	}
	f.appendConfigScript(t, config.String())
}

func (f runBodyFixture) appendConfigScript(t *testing.T, script string) {
	t.Helper()
	configPath := filepath.Join(f.configRoot, "run-body.env")
	config, err := os.OpenFile(configPath, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, err = config.WriteString(script)
	if err := errors.Join(err, config.Close()); err != nil {
		t.Fatal(err)
	}
}

func (f runBodyFixture) run(t *testing.T, extraEnv map[string]string) {
	t.Helper()
	out, err := f.execute(extraEnv)
	if err != nil {
		t.Fatalf("run-body failed: %v\n%s", err, out)
	}
}

func (f runBodyFixture) execute(extraEnv map[string]string) ([]byte, error) {
	return f.executeContext(context.Background(), extraEnv)
}

func (f runBodyFixture) executeContext(ctx context.Context, extraEnv map[string]string) ([]byte, error) {
	return f.command(ctx, extraEnv).CombinedOutput()
}

func (f runBodyFixture) command(ctx context.Context, extraEnv map[string]string) *exec.Cmd {
	runEnv := map[string]string{
		"MINOS_PRESSURE_THRESHOLD_PERCENT": "85",
		"MINOS_RUN_DIR":                    f.runDir,
		"MINOS_CONFIG":                     f.configRoot,
		"MINOS_FORGE":                      "forgejo",
		"MINOS_WORKSPACE":                  filepath.Join(f.runDir, "workspace"),
		"MINOS_ORIENTATION":                filepath.Join(f.runDir, "orientation.json"),
		"MINOS_OWNER":                      "owner",
		"MINOS_REPO_NAME":                  "repository",
		"MINOS_PR":                         "17",
		"MINOS_HEAD_SHA":                   "head-sha",
		"MINOS_TARGET_SHA":                 "target-sha",
		"MINOS_BASE_REF":                   "main",
		"MINOS_HEAD_BRANCH":                "feature",
		"MINOS_API_BASE":                   "http://forge.test",
		"MINOS_CREDENTIAL_FILE":            "/etc/minos/forge.token",
		"MINOS_RUN_BODY":                   "/opt/minos/run-body/run-body",
		"MINOS_TEST_RECORD":                f.record,
		"MINOS_RUN_POLL_SECONDS":           "0",
		"HOME":                             f.ambientHome,
		"CLAUDE_CONFIG_DIR":                filepath.Join(f.ambientHome, ".claude"),
		"CODEX_HOME":                       filepath.Join(f.ambientHome, ".codex"),
		"ANTHROPIC_AUTH_TOKEN":             "obsolete-proxy-token",
		"ANTHROPIC_BASE_URL":               "http://obsolete-proxy.invalid",
		"ANTHROPIC_DEFAULT_HAIKU_MODEL":    "obsolete-haiku-alias",
		"CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY": "1",
		"CLAUDE_CODE_MAX_CONTEXT_TOKENS":             "265000",
		"CLAUDE_CODE_AUTO_COMPACT_WINDOW":            "265000",
		"MINOS_ANTHROPIC_CREDENTIAL_FILE":            filepath.Join(f.ambientHome, "obsolete.token"),
	}
	for name, value := range extraEnv {
		runEnv[name] = value
	}
	script := filepath.Join("..", "..", "scripts", "run-body", "run-body")
	cmd := exec.CommandContext(ctx, script)
	cmd.Env = environmentWithOverrides(runEnv)
	return cmd
}

func assertRegularFile(t *testing.T, path string) {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if !info.Mode().IsRegular() {
		t.Fatalf("%s is not a regular file", path)
	}
}

func assertFileEmpty(t *testing.T, path string) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(data) != 0 {
		t.Fatalf("%s = %q, want empty", path, data)
	}
}

func writeTestCgroup(t *testing.T, root string, current, maximum, inactiveFile, anon, swap int64) string {
	t.Helper()
	directory := filepath.Join(root, "cgroup")
	if err := os.MkdirAll(directory, 0o755); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		"memory.current":      fmt.Sprintf("%d\n", current),
		"memory.max":          fmt.Sprintf("%d\n", maximum),
		"memory.stat":         fmt.Sprintf("anon %d\ninactive_file %d\n", anon, inactiveFile),
		"memory.swap.current": fmt.Sprintf("%d\n", swap),
		"memory.events":       "low 0\nhigh 0\nmax 0\noom 0\noom_kill 0\n",
		"memory.peak":         fmt.Sprintf("%d\n", current),
		"memory.pressure":     "some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n",
	}
	for name, contents := range files {
		if err := os.WriteFile(filepath.Join(directory, name), []byte(contents), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return directory
}

func assertFailureLine(t *testing.T, path string, fragments ...string) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	line := strings.TrimSpace(string(data))
	if line == "" || strings.Contains(line, "\n") {
		t.Fatalf("%s = %q, want exactly one failure line", path, data)
	}
	for _, fragment := range append([]string{
		"timestamp=",
		"pull_request=owner/repository#17",
		"head=head-sha",
	}, fragments...) {
		if !strings.Contains(line, fragment) {
			t.Errorf("%s = %q, want fragment %q", path, line, fragment)
		}
	}
}

func copyFixtureFile(t *testing.T, source, destination string, mode os.FileMode) {
	t.Helper()
	data, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(destination, data, mode); err != nil {
		t.Fatal(err)
	}
}

func assertFileOmitsEnvironmentNames(t *testing.T, path string, names []string) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(string(data), "\n")
	for _, name := range names {
		prefix := name + "="
		for _, line := range lines {
			if strings.HasPrefix(line, prefix) {
				t.Fatalf("%s contains retired environment name %s", path, name)
			}
		}
	}
}

func assertEnvironmentValues(t *testing.T, path string, want map[string]string) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	got := make(map[string]string)
	for _, line := range strings.Split(string(data), "\n") {
		name, value, found := strings.Cut(line, "=")
		if found {
			got[name] = value
		}
	}
	for name, value := range want {
		if got[name] != value {
			t.Errorf("%s = %q, want %q", name, got[name], value)
		}
	}
}

func environmentValue(t *testing.T, path, wantedName string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range strings.Split(string(data), "\n") {
		name, value, found := strings.Cut(line, "=")
		if found && name == wantedName {
			return value
		}
	}
	t.Fatalf("%s does not contain %s", path, wantedName)
	return ""
}

func snapshotDirectory(t *testing.T, root string) map[string]string {
	t.Helper()
	snapshot := make(map[string]string)
	err := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		relative, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		entry := fmt.Sprintf("%s:%o", info.Mode().Type(), info.Mode().Perm())
		if info.Mode().IsRegular() {
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			entry += fmt.Sprintf(":%x", sha256.Sum256(data))
		}
		snapshot[relative] = entry
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return snapshot
}

func recordedPIDs(t *testing.T, path string) []int {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var pids []int
	for _, field := range strings.Fields(string(data)) {
		pid, err := strconv.Atoi(field)
		if err != nil {
			t.Fatal(err)
		}
		pids = append(pids, pid)
	}
	return pids
}

func processesExist(pids []int) bool {
	for _, pid := range pids {
		if processExists(pid) {
			return true
		}
	}
	return false
}

func processExists(pid int) bool {
	if err := syscall.Kill(pid, 0); err != nil {
		return false
	}
	status, err := os.ReadFile(fmt.Sprintf("/proc/%d/status", pid))
	if err != nil {
		return true
	}
	return !processStatusIsZombie(status)
}

func processStatusIsZombie(status []byte) bool {
	for _, line := range strings.Split(string(status), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 2 && fields[0] == "State:" {
			return fields[1] == "Z"
		}
	}
	return false
}

func killRecordedProcesses(path string) {
	data, err := os.ReadFile(path)
	if err != nil {
		return
	}
	for _, field := range strings.Fields(string(data)) {
		pid, err := strconv.Atoi(field)
		if err == nil {
			_ = syscall.Kill(pid, syscall.SIGKILL)
		}
	}
}

// The stub supplies CLI behaviour; assertions read the real run body's
// arguments, captured output, state mapping and process cleanup.
func TestRunBodyHonoursConfiguredPressureThreshold(t *testing.T) {
	for _, test := range []struct {
		name, threshold string
		anon            int64
		signal          bool
	}{
		{"lower threshold signals", "60", 700_000_000, true},
		{"higher threshold waits", "95", 900_000_000, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			fixture := pressureRunBodyFixture(t)
			cgroup := writeTestCgroup(t, fixture.root, 900_000_000, 1_000_000_000, 0, test.anon, 0)
			fixture.run(t, map[string]string{
				"MINOS_PRESSURE_THRESHOLD_PERCENT": test.threshold,
				"MINOS_CGROUP_DIR":                 cgroup,
			})
			signal := filepath.Join(fixture.runDir, "memory-pressure")
			if test.signal {
				assertContainsFile(t, signal, "anonymous memory plus swap")
			} else if _, err := os.Stat(signal); !os.IsNotExist(err) {
				t.Fatalf("footprint below configured threshold produced a pressure signal: %v", err)
			}
		})
	}
}

// The recorder observes the real exit trap, not a fixture-generated status.
func TestRunBodySetupDeathWritesNoStatus(t *testing.T) {
	for _, test := range []struct {
		name       string
		stage      string
		missing    string
		postlaunch bool
	}{
		{name: "configuration", stage: "configuration"},
		{name: "setup", stage: "workspace-setup"},
		{name: "missing service configuration", stage: "workspace-setup", missing: "service.toml"},
		{name: "missing coordinates", stage: "workspace-setup", missing: "MINOS_TARGET_SHA"},
		{name: "missing bootstrap configuration", stage: "configuration", missing: "MINOS_CONFIG"},
		{name: "postlaunch failure", postlaunch: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			fixture := newRunBodyFixture(t)
			calls := filepath.Join(fixture.root, "status-calls")
			writer := filepath.Join(fixture.root, "minos-recorder")
			writeScript(t, writer, fmt.Sprintf("#!/usr/bin/env sh\nfor argument do printf '%%s\\n' \"$argument\"; done >>%s\nexit 0\n", strconv.Quote(calls)))
			fixture.appendConfig(t, map[string]string{"MINOS_BIN": writer})
			serviceConfig := filepath.Join(fixture.configRoot, "service.toml")
			if err := os.WriteFile(serviceConfig, []byte("# readable service configuration\n"), 0o600); err != nil {
				t.Fatal(err)
			}
			extra := map[string]string{"MINOS_BIN": writer, "MINOS_FAILURE_LOG": fixture.failureLog}
			wantExit := 19
			wantCause := "workspace setup failed"
			if test.postlaunch {
				driver := installTestDriver(t, fixture.root, "process.exitCode = 19;")
				fixture.appendConfig(t, map[string]string{"MINOS_RUN_DRIVER": driver})
				wantCause = "scripted driver exited before completing the run"
			} else if test.stage == "configuration" {
				fixture.appendConfig(t, map[string]string{"MINOS_CLAUDE_CONFIG_SEED": "", "MINOS_CODEX_CONFIG_SEED": ""})
				wantExit = 1
				wantCause = "the scripted driver requires at least one provisioned engine"
			} else {
				setup := filepath.Join(fixture.root, "failing-setup")
				writeScript(t, setup, "#!/usr/bin/env sh\nexit 19\n")
				fixture.appendConfig(t, map[string]string{"MINOS_SETUP_WORKSPACE": setup})
			}
			if test.missing == "service.toml" {
				if err := os.Remove(serviceConfig); err != nil {
					t.Fatal(err)
				}
			} else if test.missing != "" {
				extra[test.missing] = ""
				if test.missing == "MINOS_CONFIG" {
					wantCause = "MINOS_CONFIG is required"
				}
			}
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			output, err := fixture.executeContext(ctx, extra)
			exit, ok := err.(*exec.ExitError)
			if !ok || exit.ExitCode() != wantExit {
				t.Fatalf("exit = %v, want %d\n%s", err, wantExit, output)
			}
			assertFailureLine(t, fixture.failureLog, "cause=", wantCause)
			if test.stage != "" {
				assertFailureLine(t, fixture.failureLog, "stage="+test.stage)
			}
			recorded, readErr := os.ReadFile(calls)
			if !os.IsNotExist(readErr) {
				t.Fatalf("unexpected status call: %q (%v)", recorded, readErr)
			}
			failure, err := os.ReadFile(fixture.failureLog)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(string(failure), "status_write=") {
				t.Fatalf("failure ledger carries retired status write: %s", failure)
			}
		})
	}
}

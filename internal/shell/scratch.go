package shell

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/forge"
)

const salvageTailBytes = 64 * 1024
const salvageRecordedFile = ".salvage-recorded"

const (
	salvageDigestBytes     = 256 * 1024
	salvageMetadataBytes   = 4 * 1024
	salvageFailureLogBytes = 32 * 1024
	salvageEnsembleBytes   = 64 * 1024
	salvageReportBytes     = 32 * 1024
	salvageTranscriptBytes = salvageDigestBytes - salvageMetadataBytes - salvageFailureLogBytes - salvageEnsembleBytes - salvageReportBytes
	archiveRunTimeout      = 30 * time.Minute
	failurePublishTimeout  = 5 * time.Minute
)

var walkEvidenceRoot = filepath.WalkDir
var failureLedgerCommand = processGroupCommandContext

func sweepRunResidue(ctx context.Context, cfg ServiceConfig, factsByUnit map[string]Facts) error {
	active, err := activeRunUnits(ctx)
	if err != nil {
		return err
	}
	preserved := validHandoffRunDirs(cfg, factsByUnit)
	entries, err := os.ReadDir(cfg.Runs.Dir)
	if err != nil {
		return fmt.Errorf("read runs directory: %w", err)
	}
	var sweepErrors []error
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "minos-run-") {
			continue
		}
		runDir := filepath.Join(cfg.Runs.Dir, entry.Name())
		if preserved[runDir] || runDirectoryHasActiveUnit(entry.Name(), active) {
			continue
		}
		dead, err := confirmRunDirDead(ctx, cfg, factsByUnit, runDir, entry.Name())
		if err != nil {
			sweepErrors = append(sweepErrors, err)
			continue
		}
		if !dead {
			continue
		}
		label, appended, err := prepareResidueArchive(cfg, runDir, entry.Name())
		if err != nil {
			sweepErrors = append(sweepErrors, fmt.Errorf("preserve %s after salvage failed: %w", entry.Name(), err))
			continue
		}
		if appended && cfg.Runs.FailuresRepo != "" {
			if err := publishFailureDigest(ctx, cfg); err != nil {
				sweepErrors = append(sweepErrors, fmt.Errorf("publish salvaged failure for %s: %w", entry.Name(), err))
			}
		}
		if cfg.Runs.ArchiveCommand != "" {
			if err := archiveRunEvidence(ctx, cfg, runDir, label); err != nil {
				sweepErrors = append(sweepErrors, fmt.Errorf("preserve %s for archive retry: %w", entry.Name(), err))
				continue
			}
		}
		_, removeErr := removeRunDirIfStillDead(ctx, cfg, factsByUnit, runDir, entry.Name())
		if removeErr != nil {
			sweepErrors = append(sweepErrors, removeErr)
		}
	}
	return errors.Join(sweepErrors...)
}

// An archive request means terminal evidence is ready to archive. For a
// deployment without archiving, a separate marker records that crash
// salvage is complete, so a failed deletion does not duplicate the digest.
func prepareResidueArchive(cfg ServiceConfig, runDir, name string) (string, bool, error) {
	// The periodic and post-run sweeps can see the same dead directory.
	// Hold its lock until the retry marker follows the durable append.
	dir, err := os.Open(runDir)
	if err != nil {
		return "", false, err
	}
	defer dir.Close()
	if err := syscall.Flock(int(dir.Fd()), syscall.LOCK_EX); err != nil {
		return "", false, fmt.Errorf("lock crash salvage: %w", err)
	}
	pending := filepath.Join(runDir, archivePendingFile)
	if _, err := os.Lstat(pending); err == nil {
		if cfg.Runs.ArchiveCommand == "" {
			return "", false, errors.New("archive pending but runs.archive-command is unset")
		}
		data, err := os.ReadFile(pending)
		if err != nil {
			return "", false, err
		}
		if label := strings.TrimSpace(string(data)); label != "" {
			return label, false, nil
		}
		return name, false, nil
	} else if !os.IsNotExist(err) {
		return "", false, err
	}

	recorded := filepath.Join(runDir, salvageRecordedFile)
	var appended bool
	if _, err := os.Lstat(recorded); os.IsNotExist(err) {
		appended, err = appendFailureDigest(runDir, cfg)
		if err != nil {
			return "", false, err
		}
		if !appended {
			log.Printf("run %s: no salvage evidence found; no failure digest appended", name)
		}
	} else if err != nil {
		return "", false, err
	} else if cfg.Runs.ArchiveCommand == "" {
		return name, false, nil
	}
	marker := recorded
	if cfg.Runs.ArchiveCommand != "" {
		marker = pending
	}
	if err := os.WriteFile(marker, []byte(name+"\n"), 0o600); err != nil {
		return "", false, err
	}
	return name, appended, nil
}

func confirmRunDirDead(ctx context.Context, cfg ServiceConfig, factsByUnit map[string]Facts, runDir, name string) (bool, error) {
	unlock, err := lockAdmission(cfg.Runs.Dir)
	if err != nil {
		return false, fmt.Errorf("lock residue inspection for %s: %w", name, err)
	}
	defer unlock()
	return runDirIsDead(ctx, cfg, factsByUnit, runDir, name)
}

func removeRunDirIfStillDead(ctx context.Context, cfg ServiceConfig, factsByUnit map[string]Facts, runDir, name string) (bool, error) {
	unlock, err := lockAdmission(cfg.Runs.Dir)
	if err != nil {
		return false, fmt.Errorf("lock residue deletion for %s: %w", name, err)
	}
	defer unlock()
	dead, err := runDirIsDead(ctx, cfg, factsByUnit, runDir, name)
	if err != nil || !dead {
		return false, err
	}
	if err := removeRunDir(runDir); err != nil {
		return false, fmt.Errorf("remove %s: %w", name, err)
	}
	return true, nil
}

func runDirIsDead(ctx context.Context, cfg ServiceConfig, factsByUnit map[string]Facts, runDir, name string) (bool, error) {
	active, err := activeRunUnits(ctx)
	if err != nil {
		return false, fmt.Errorf("recheck liveness for %s: %w", name, err)
	}
	return unownedRunDirectory(runDir, name, active, validHandoffRunDirs(cfg, factsByUnit))
}

func unownedRunDirectory(runDir, name string, active, preserved map[string]bool) (bool, error) {
	if runDirectoryHasActiveUnit(name, active) || preserved[runDir] {
		return false, nil
	}
	if _, err := os.Lstat(filepath.Join(runDir, runOwnerMarker)); err == nil {
		return false, nil
	} else if !os.IsNotExist(err) {
		return false, fmt.Errorf("inspect run owner marker for %s: %w", name, err)
	}
	return true, nil
}

func activeRunUnits(ctx context.Context) (map[string]bool, error) {
	names, err := activeRunUnitNames(ctx)
	if err != nil {
		return nil, err
	}
	units := make(map[string]bool, len(names))
	for _, name := range names {
		units[strings.TrimSuffix(name, ".service")] = true
	}
	return units, nil
}

// activeRunUnitNames lists the live run units as systemd names them, suffix
// included, sorted so that a caller reporting one of them reports the same one
// every pass.
func activeRunUnitNames(ctx context.Context) ([]string, error) {
	out, err := commandCombinedOutput(ctx, "systemctl", "--user", "list-units",
		"--type=service", "--state=activating,active", "--no-legend", "--plain", "--full", "--no-pager", "minos-run-*.service")
	if err != nil {
		return nil, fmt.Errorf("inspect active Minos units: %w: %s", err, strings.TrimSpace(string(out)))
	}
	var names []string
	scanner := bufio.NewScanner(strings.NewReader(string(out)))
	for scanner.Scan() {
		if fields := strings.Fields(scanner.Text()); len(fields) > 0 {
			names = append(names, fields[0])
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	sort.Strings(names)
	return names, nil
}

func runDirectoryHasActiveUnit(name string, active map[string]bool) bool {
	for unit := range active {
		if strings.HasPrefix(name, unit+"-") {
			return true
		}
	}
	return false
}

// validHandoffRunDirs names the run directories a valid preservation handoff
// holds, logging each handoff it rejects. The sweep calls it; a reading that
// only reports state calls handoffRunDirs with no reject, so loading a page
// does not log the same rejection again.
func validHandoffRunDirs(cfg ServiceConfig, factsByUnit map[string]Facts) map[string]bool {
	return handoffRunDirs(cfg, factsByUnit, func(path string, err error) {
		log.Printf("reject preservation handoff %s: %v", path, err)
	})
}

// handoffRunDirs names the run directories a valid preservation handoff
// holds, and passes each handoff it rejects to reject where one is given.
func handoffRunDirs(cfg ServiceConfig, factsByUnit map[string]Facts, reject func(path string, err error)) map[string]bool {
	if reject == nil {
		reject = func(string, error) {}
	}
	preserved := make(map[string]bool)
	paths, _ := filepath.Glob(filepath.Join(cfg.Runs.Dir, ".handoffs", "*.json"))
	for _, path := range paths {
		unit := strings.TrimSuffix(filepath.Base(path), ".json")
		handoff, err := readRunHandoffStructure(path)
		if err != nil {
			reject(path, err)
			continue
		}
		embeddedFacts, recognised := factsForHandoff(cfg, unit, handoff)
		if !recognised {
			continue
		}
		facts, found := factsByUnit[unit]
		if found {
			validated, err := readRunHandoff(path, facts)
			if err != nil {
				reject(path, err)
				continue
			}
			handoff = validated
		} else {
			facts = embeddedFacts
		}
		if _, valid := adoptableRunDirectory(cfg, unit, facts, handoff); valid {
			preserved[handoff.RunDir] = true
		}
	}
	return preserved
}

func appendFailureDigest(runDir string, cfg ServiceConfig) (bool, error) {
	digest, found, err := buildFailureDigest(runDir)
	if err != nil || !found {
		return false, err
	}
	// Inspect the opened file before writing. Non-blocking open lets us
	// reject a FIFO even when it has no reader.
	flags := os.O_APPEND | os.O_WRONLY | syscall.O_NONBLOCK
	var path string
	if repo := cfg.Runs.FailuresRepo; repo != "" {
		if insideDirectory(repo, cfg.Runs.Dir) {
			return false, fmt.Errorf("failures repository must be outside runs.dir")
		}
		path = filepath.Join(repo, "FAILURES.md")
	} else {
		path = cfg.Runs.FailureLog
		if path == "" {
			return false, fmt.Errorf("runs.failure-log is required for crash salvage without a failures repository")
		}
		if insideDirectory(path, cfg.Runs.Dir) {
			return false, fmt.Errorf("runs.failure-log must be outside runs.dir")
		}
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return false, fmt.Errorf("create local failure log directory: %w", err)
		}
		flags |= os.O_CREATE
	}
	file, err := os.OpenFile(path, flags, 0o600)
	if err != nil {
		return false, fmt.Errorf("open failure log %s: %w", path, err)
	}
	info, err := file.Stat()
	if err != nil {
		return false, fmt.Errorf("inspect failure log %s: %w", path, errors.Join(err, file.Close()))
	}
	if !info.Mode().IsRegular() {
		return false, errors.Join(fmt.Errorf("failure log %s is not a regular file", path), file.Close())
	}
	// A crash digest can contain transcript excerpts. A log created by
	// the run driver may have inherited broader permissions.
	if cfg.Runs.FailuresRepo == "" && info.Mode().Perm()&0o077 != 0 {
		if err := file.Chmod(info.Mode().Perm() & 0o700); err != nil {
			return false, fmt.Errorf("restrict local failure log %s: %w", path, errors.Join(err, file.Close()))
		}
	}
	_, writeErr := file.Write(digest)
	err = errors.Join(writeErr, file.Sync(), file.Close())
	if err != nil {
		return false, fmt.Errorf("persist failure digest to %s: %w", path, err)
	}
	return true, nil
}

func insideDirectory(path, directory string) bool {
	path, pathErr := filepath.Abs(path)
	directory, dirErr := filepath.Abs(directory)
	if pathErr != nil || dirErr != nil {
		return false
	}
	rel, err := filepath.Rel(directory, path)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

func buildFailureDigest(runDir string) ([]byte, bool, error) {
	paths, skipped, err := salvageEvidencePaths(runDir)
	if err != nil {
		return nil, false, err
	}
	if len(paths) == 0 && len(skipped) == 0 {
		return nil, false, nil
	}
	var metadata bytes.Buffer
	appendBudgetedDigestText(&metadata, fmt.Sprintf("\n## %s — %s\n\n", time.Now().UTC().Format(time.RFC3339), filepath.Base(runDir)), salvageMetadataBytes, "metadata")
	sort.Strings(skipped)
	for _, note := range skipped {
		if !appendBudgetedDigestText(&metadata, fmt.Sprintf("- Evidence skipped: `%s`\n", note), salvageMetadataBytes, "metadata") {
			break
		}
	}
	if len(skipped) > 0 {
		appendBudgetedDigestText(&metadata, "\n", salvageMetadataBytes, "metadata")
	}
	type sourceDigest struct {
		name   string
		budget int
		data   bytes.Buffer
	}
	sources := []*sourceDigest{
		{name: "failure-log", budget: salvageFailureLogBytes},
		{name: "ensemble", budget: salvageEnsembleBytes},
		{name: "report", budget: salvageReportBytes},
		{name: "transcript", budget: salvageTranscriptBytes},
	}
	sourceByName := make(map[string]*sourceDigest, len(sources))
	for _, source := range sources {
		sourceByName[source.name] = source
	}
	sort.Strings(paths)
	for _, path := range paths {
		data, err := readTail(path, salvageTailBytes)
		rel, relErr := filepath.Rel(runDir, path)
		if relErr != nil {
			rel = path
		}
		rel = filepath.ToSlash(rel)
		source := sourceByName[evidenceSource(rel)]
		if err != nil {
			if !errors.Is(err, fs.ErrPermission) {
				return nil, false, fmt.Errorf("read salvage evidence %s: %w", rel, err)
			}
			appendBudgetedDigestText(&source.data, fmt.Sprintf("- Evidence skipped: `%s` (%v)\n", rel, err), source.budget, source.name)
			continue
		}
		var section strings.Builder
		fmt.Fprintf(&section, "### %s\n\n", rel)
		for _, line := range strings.Split(strings.TrimSuffix(string(data), "\n"), "\n") {
			fmt.Fprintf(&section, "    %s\n", line)
		}
		section.WriteString("\n")
		appendBudgetedDigestText(&source.data, section.String(), source.budget, source.name)
	}
	var digest bytes.Buffer
	digest.Write(metadata.Bytes())
	for _, source := range sources {
		digest.Write(source.data.Bytes())
	}
	return digest.Bytes(), true, nil
}

func evidenceSource(rel string) string {
	switch {
	case rel == "failure.log" || rel == "failures.log":
		return "failure-log"
	case strings.HasPrefix(rel, "ensemble-records/"):
		return "ensemble"
	case rel == "report.md":
		return "report"
	default:
		return "transcript"
	}
}

func appendBudgetedDigestText(digest *bytes.Buffer, text string, budget int, source string) bool {
	truncated := fmt.Sprintf("\n[Digest truncated at 256 KiB. Additional %s evidence omitted.]\n", source)
	remaining := budget - digest.Len()
	if len(text) <= remaining {
		digest.WriteString(text)
		return true
	}
	contentBytes := remaining - len(truncated)
	if contentBytes > 0 {
		digest.WriteString(text[:contentBytes])
	}
	if digest.Len() < budget {
		digest.WriteString(truncated[:min(len(truncated), budget-digest.Len())])
	}
	return false
}

func salvageEvidencePaths(runDir string) ([]string, []string, error) {
	var paths []string
	var skipped []string
	for _, name := range []string{"failure.log", "failures.log", "report.md"} {
		path := filepath.Join(runDir, name)
		info, err := os.Lstat(path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			if !errors.Is(err, fs.ErrPermission) {
				return nil, nil, fmt.Errorf("inspect salvage evidence %s: %w", name, err)
			}
			skipped = append(skipped, name+": "+err.Error())
			continue
		}
		if info.Mode().IsRegular() {
			paths = append(paths, path)
		}
	}
	roots := []struct {
		path   string
		accept func(string) bool
	}{
		{path: filepath.Join(runDir, "home", ".claude", "projects"), accept: func(string) bool { return true }},
		{path: filepath.Join(runDir, "home", ".codex", "sessions"), accept: func(path string) bool { return strings.HasSuffix(strings.ToLower(path), ".jsonl") }},
		{path: filepath.Join(runDir, "ensemble-records"), accept: func(string) bool { return true }},
	}
	for _, root := range roots {
		if _, err := os.Lstat(root.path); os.IsNotExist(err) {
			continue
		} else if err != nil {
			if !errors.Is(err, fs.ErrPermission) {
				return nil, nil, fmt.Errorf("inspect salvage evidence root %s: %w", root.path, err)
			}
			rel, _ := filepath.Rel(runDir, root.path)
			skipped = append(skipped, filepath.ToSlash(rel)+": "+err.Error())
			continue
		}
		walkErr := walkEvidenceRoot(root.path, func(path string, entry fs.DirEntry, walkErr error) error {
			rel, _ := filepath.Rel(runDir, path)
			rel = filepath.ToSlash(rel)
			if walkErr != nil {
				if !errors.Is(walkErr, fs.ErrPermission) {
					return walkErr
				}
				skipped = append(skipped, rel+": "+walkErr.Error())
				return nil
			}
			if entry.Type().IsRegular() && root.accept(path) {
				paths = append(paths, path)
			}
			return nil
		})
		if walkErr != nil {
			return nil, nil, fmt.Errorf("walk salvage evidence root %s: %w", root.path, walkErr)
		}
	}
	return paths, skipped, nil
}

func readTail(path string, maximum int64) ([]byte, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	start := info.Size() - maximum
	if start < 0 {
		start = 0
	}
	if _, err := file.Seek(start, io.SeekStart); err != nil {
		return nil, err
	}
	return io.ReadAll(io.LimitReader(file, maximum))
}

// archivePullRequest reads the run's own identity, falling back to the
// enrolled repository matching its unit if it died before orientation.
func archivePullRequest(cfg ServiceConfig, runDir string) (owner, repo, pr string) {
	if orientation, err := readRunOrientation(runDir); err == nil {
		source := orientation.Source
		if validPullRequestIdentity(source.Owner, source.Repo, source.PR) {
			return source.Owner, source.Repo, source.PR
		}
	}
	repos, _ := LoadRepoConfigs(cfg)
	_, owner, repo, pr = identityFromUnit(repos, unitFromRunDirectory(filepath.Base(runDir)))
	return owner, repo, pr
}

// withArchiveConfig adds to env the archive transport configuration an
// archive command reads: archive.env under the configuration root the
// service was started on, unless the service's own environment names one.
func withArchiveConfig(cfg ServiceConfig, env []string) []string {
	if cfg.Root == "" || os.Getenv("MINOS_ARCHIVE_CONFIG") != "" {
		return env
	}
	return append(env, "MINOS_ARCHIVE_CONFIG="+filepath.Join(cfg.Root, "archive.env"))
}

func archiveRunEvidence(ctx context.Context, cfg ServiceConfig, runDir, label string) error {
	if cfg.Runs.ArchiveCommand == "" {
		return fmt.Errorf("archive command is not configured")
	}
	archiveCtx, cancel := context.WithTimeout(ctx, archiveRunTimeout)
	defer cancel()
	cmd := processGroupCommandContext(archiveCtx, cfg.Runs.ArchiveCommand, runDir, label)
	owner, repo, pr := archivePullRequest(cfg, runDir)
	cmd.Env = append(os.Environ(),
		"MINOS_RUN_STARTED_AT=", "MINOS_OWNER="+owner, "MINOS_REPO_NAME="+repo, "MINOS_PR="+pr)
	cmd.Env = withArchiveConfig(cfg, cmd.Env)
	cmd.Stdout = io.Discard
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		diagnostic := strings.TrimSpace(stderr.String())
		if line, _, found := strings.Cut(diagnostic, "\n"); found {
			diagnostic = line
		}
		if diagnostic == "" {
			diagnostic = fmt.Sprintf("minos: could not archive run evidence for %s", label)
		}
		fmt.Fprintln(os.Stderr, diagnostic)
		return err
	}
	return nil
}

func processGroupCommandContext(ctx context.Context, name string, arguments ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, name, arguments...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		if errors.Is(err, syscall.ESRCH) {
			return nil
		}
		return err
	}
	return cmd
}

func publishFailureDigest(ctx context.Context, cfg ServiceConfig) error {
	if cfg.Runs.FailuresRepo == "" || cfg.Runs.FailuresCredentialFile == "" {
		return fmt.Errorf("failure-ledger repository or credential file is unset. The local entry was retained")
	}
	forgeConfig, ok := cfg.Forges[cfg.Runs.FailuresForge]
	if !ok {
		return fmt.Errorf("runs.failures-forge %q is not a configured forge; durable local append retained", cfg.Runs.FailuresForge)
	}
	forgeConfig.CredentialFile = cfg.Runs.FailuresCredentialFile
	adapter, err := newBehaviouralForgeFromConfig(cfg, cfg.Runs.FailuresForge, forgeConfig)
	if err != nil {
		return fmt.Errorf("failure-ledger adapter: %w", err)
	}
	publishCtx, cancel := context.WithTimeout(ctx, failurePublishTimeout)
	defer cancel()
	repository := forge.Repository{}
	remote := processGroupCommandContext(publishCtx, "git", "-C", cfg.Runs.FailuresRepo, "remote", "get-url", "--push", "origin")
	if rawURL, err := remote.Output(); err == nil {
		if origin, err := url.Parse(strings.TrimSpace(string(rawURL))); err == nil && (origin.Scheme == "https" || origin.Scheme == "http") {
			parts := strings.Split(strings.Trim(origin.Path, "/"), "/")
			if len(parts) >= 2 {
				repository = forge.Repository{Owner: parts[len(parts)-2], Name: strings.TrimSuffix(parts[len(parts)-1], ".git")}
			}
		}
	}
	credential, err := adapter.CloneCredential(publishCtx, repository)
	if err != nil {
		return fmt.Errorf("failure-ledger clone credential: %w", err)
	}
	if credential.Anonymous {
		return fmt.Errorf("failure-ledger push requires an authenticated forge credential")
	}
	authConfig, err := os.CreateTemp("", "minos-git-auth-*.conf")
	if err != nil {
		return fmt.Errorf("create failure-ledger git credential config: %w", err)
	}
	defer os.Remove(authConfig.Name())
	authorisation := base64.StdEncoding.EncodeToString([]byte(credential.Username + ":" + credential.Password))
	_, writeErr := fmt.Fprintf(authConfig, "[http]\n\textraHeader = Authorization: Basic %s\n", authorisation)
	if err := errors.Join(writeErr, authConfig.Close()); err != nil {
		return fmt.Errorf("write failure-ledger git credential config: %w", err)
	}
	env := append(os.Environ(),
		"GIT_TERMINAL_PROMPT=0",
		"GIT_CONFIG_COUNT=1",
		"GIT_CONFIG_KEY_0=include.path",
		"GIT_CONFIG_VALUE_0="+authConfig.Name(),
		"GIT_AUTHOR_NAME="+cfg.Service.CommitAuthorName,
		"GIT_AUTHOR_EMAIL="+cfg.Service.CommitAuthorEmail,
		"GIT_COMMITTER_NAME="+cfg.Service.CommitAuthorName,
		"GIT_COMMITTER_EMAIL="+cfg.Service.CommitAuthorEmail,
	)
	commands := [][]string{
		{"add", "--", "FAILURES.md"},
		{"commit", "--only", "--quiet", "-m", "docs: record salvaged Minos run failure", "--", "FAILURES.md"},
		{"fetch", "origin", "main"},
		{"rebase", "origin/main"},
		{"push", "origin", "HEAD:main"},
	}
	for _, arguments := range commands {
		cmd := failureLedgerCommand(publishCtx, "git", append([]string{"-C", cfg.Runs.FailuresRepo}, arguments...)...)
		cmd.Env = env
		if out, err := cmd.CombinedOutput(); err != nil {
			if arguments[0] == "rebase" {
				abort := failureLedgerCommand(publishCtx, "git", "-C", cfg.Runs.FailuresRepo, "rebase", "--abort")
				abort.Env = env
				if abortOut, abortErr := abort.CombinedOutput(); abortErr != nil {
					return fmt.Errorf("git rebase: %w: %s; preserve local commit but rebase abort failed: %v: %s",
						err, strings.TrimSpace(string(out)), abortErr, strings.TrimSpace(string(abortOut)))
				}
			}
			return fmt.Errorf("git %s: %w: %s", arguments[0], err, strings.TrimSpace(string(out)))
		}
	}
	return nil
}

package shell

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var archiveBundleName = regexp.MustCompile(`^\d{8}T\d{6}Z-[A-Za-z0-9_.-]+\.tar\.zst$`)

type ArchiveInventory struct {
	ArchiveRetryConfigured bool
	ListingConfigured      bool
	Bundles                []ArchiveBundle
}

type ArchiveBundle struct {
	Name       string
	SizeBytes  int64
	HasSidecar bool
	Run        RecentRun
}

// ArchiveInventory lists committed bundles independently of their optional
// timing sidecars. Older listing commands are identified by the missing
// protocol marker, so their sidecar listings cannot be mistaken for bundles.
func (reader *StateReader) ArchiveInventory(ctx context.Context, before string, limit int) (ArchiveInventory, error) {
	cfg, err := LoadServiceConfig(reader.root)
	if err != nil {
		return ArchiveInventory{}, err
	}
	inventory := ArchiveInventory{
		ArchiveRetryConfigured: cfg.Runs.ArchiveCommand != "",
		ListingConfigured:      cfg.Runs.RecentTimingsCommand != "",
	}
	if !inventory.ListingConfigured {
		return inventory, nil
	}
	if before == "" {
		before = "latest"
	} else if !archiveBundleName.MatchString(before) {
		return inventory, fmt.Errorf("invalid archive page cursor")
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := processGroupCommandContext(ctx, cfg.Runs.RecentTimingsCommand, before, strconv.Itoa(limit), "inventory")
	if cfg.Root != "" && os.Getenv("MINOS_ARCHIVE_CONFIG") == "" {
		// Respect an explicit transport configuration, as archiveRunEvidence does.
		cmd.Env = append(os.Environ(), "MINOS_ARCHIVE_CONFIG="+filepath.Join(cfg.Root, "archive.env"))
	}
	out, err := cmd.Output()
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			return inventory, fmt.Errorf("list archived bundles: %w: %s", err, strings.TrimSpace(string(exit.Stderr)))
		}
		return inventory, fmt.Errorf("list archived bundles: %w", err)
	}
	header, lines, _ := strings.Cut(string(out), "\n")
	if header != "minos-archive-inventory-v1" {
		return inventory, fmt.Errorf("the configured archive listing command did not return a bundle inventory")
	}
	for _, line := range strings.Split(strings.TrimSuffix(lines, "\n"), "\n") {
		if line == "" {
			continue
		}
		fields := strings.SplitN(line, "\t", 3)
		if len(fields) != 3 {
			return inventory, fmt.Errorf("the archive host returned an invalid bundle record")
		}
		name, sizeText, encoded := fields[0], fields[1], fields[2]
		if !archiveBundleName.MatchString(name) {
			return inventory, fmt.Errorf("the archive host returned an invalid bundle name")
		}
		sidecarName := strings.TrimSuffix(name, ".tar.zst") + ".timings.json"
		match := archiveNamePattern.FindStringSubmatch(sidecarName)
		size, sizeErr := strconv.ParseInt(sizeText, 10, 64)
		if sizeErr != nil || size < 0 {
			return inventory, fmt.Errorf("the archive host returned an invalid bundle record")
		}
		archivedAt, err := time.Parse(archiveTimestampLayout, match[1])
		if err != nil {
			return inventory, fmt.Errorf("parse archive timestamp: %w", err)
		}
		run, ok := archivedRunFromSidecar(sidecarName, encoded)
		if !ok {
			run = RecentRun{ArchivedAt: archivedAt.Format(time.RFC3339), Unit: unitFromArchiveName(match[2])}
		}
		run.Archive = name
		inventory.Bundles = append(inventory.Bundles, ArchiveBundle{
			Name: name, SizeBytes: size, HasSidecar: encoded != "", Run: run,
		})
	}
	return inventory, nil
}

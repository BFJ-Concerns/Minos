package shell

import (
	"bufio"
	"os"
	"path/filepath"
	"strings"
)

// engineSeedVariables are the run-body.env variables that provision each
// engine: run-body seeds an engine's home from the directory its variable
// names and leaves out an engine whose variable is empty
// (resolve_provisioned_engines in scripts/run-body/engine-home.sh).
var engineSeedVariables = []struct{ engine, variable string }{
	{"claude", "MINOS_CLAUDE_CONFIG_SEED"},
	{"codex", "MINOS_CODEX_CONFIG_SEED"},
}

// engineProvisioning is which engines the configuration root's run-body.env
// provisions, as far as the service can tell without running it. Known is
// false where the file cannot be read or provisions no engine, since a run
// may then take its seeds from the environment it is started in.
type engineProvisioning struct {
	Known   bool
	Engines []string
}

// readEngineProvisioning reads root's run-body.env for the engine seed
// variables. run-body sources the file as shell; the shipped file and the
// deployment guide assign each variable on a line of its own, which is all
// this reads, the last assignment of a variable standing.
func readEngineProvisioning(root string) engineProvisioning {
	file, err := os.Open(filepath.Join(root, "run-body.env"))
	if err != nil {
		return engineProvisioning{}
	}
	defer file.Close()
	seeds := map[string]string{}
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		line = strings.TrimSpace(strings.TrimPrefix(line, "export "))
		name, value, assigned := strings.Cut(line, "=")
		if !assigned {
			continue
		}
		for _, seed := range engineSeedVariables {
			if name == seed.variable {
				seeds[seed.engine] = unquoteShellWord(value)
			}
		}
	}
	if scanner.Err() != nil {
		return engineProvisioning{}
	}
	var provisioning engineProvisioning
	for _, seed := range engineSeedVariables {
		if seeds[seed.engine] != "" {
			provisioning.Engines = append(provisioning.Engines, seed.engine)
		}
	}
	provisioning.Known = len(provisioning.Engines) > 0
	return provisioning
}

// unquoteShellWord is value without the one pair of quotes wrapping it.
func unquoteShellWord(value string) string {
	value = strings.TrimSpace(value)
	if len(value) >= 2 && (value[0] == '"' || value[0] == '\'') && value[len(value)-1] == value[0] {
		return value[1 : len(value)-1]
	}
	return value
}

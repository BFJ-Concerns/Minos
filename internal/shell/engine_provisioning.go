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
	{"agy", "MINOS_AGY_CONFIG_SEED"},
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
			if name != seed.variable {
				continue
			}
			word, literal := shellAssignedWord(value)
			if !literal {
				// An expansion's value is the environment's, which the
				// service cannot see.
				return engineProvisioning{}
			}
			seeds[seed.engine] = word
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

// shellAssignedWord is the value the shell assigns from the text after a
// line's `=`: quoted and unquoted parts joined, up to the first unquoted
// blank or `;`, so a trailing comment or command is left out. literal is
// false where the word holds an expansion or a quote left open, whose value
// this cannot know.
func shellAssignedWord(text string) (word string, literal bool) {
	var out strings.Builder
	for index := 0; index < len(text); index++ {
		switch c := text[index]; c {
		case ' ', '\t', ';':
			return out.String(), true
		case '\'':
			end := strings.IndexByte(text[index+1:], '\'')
			if end < 0 {
				return "", false
			}
			out.WriteString(text[index+1 : index+1+end])
			index += end + 1
		case '"':
			closing := -1
			for at := index + 1; at < len(text) && closing < 0; at++ {
				switch text[at] {
				case '"':
					closing = at
				case '$', '`':
					return "", false
				case '\\':
					at++
					if at < len(text) {
						out.WriteByte(text[at])
					}
				default:
					out.WriteByte(text[at])
				}
			}
			if closing < 0 {
				return "", false
			}
			index = closing
		case '$', '`':
			return "", false
		case '\\':
			if index+1 < len(text) {
				index++
				out.WriteByte(text[index])
			}
		default:
			out.WriteByte(c)
		}
	}
	return out.String(), true
}

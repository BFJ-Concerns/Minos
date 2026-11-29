package shell

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/BFJ-Concerns/Minos/internal/forge"
	"github.com/BFJ-Concerns/Minos/internal/product"
)

// The summary comment's text where the service writes the comment itself.
//
// A run composes the text of its own writes (workflows/run-steps/
// forge-writes.mjs). Where no run holds the head, the service asks the
// same composer through the script shipped beside the run body, so the
// comment keeps the repository's layout and the walkthrough kept for the
// pull request whoever wrote it. composeSummaryText is that request, and
// its text goes to writeSummary as a run's does.
//
// The composer is a convenience and never the write's condition: every
// caller holds plain words of its own for the state it writes and uses
// them when composeSummaryText returns an error, since a box without the
// script, without node or with a run-body.env that names no workflows
// still owes the author the comment.

// summaryComposerName is the composer's file name among the scripts
// shipped beside the run body.
const summaryComposerName = "compose-summary"

// summaryComposeTimeout bounds one composition. The composer reads two
// small files and formats text, so a composer still running after this
// long is stuck, and admission, which holds its lock meanwhile, goes on
// with the caller's plain words.
const summaryComposeTimeout = 20 * time.Second

// summaryFacts is what the service knows of a head beyond its state, each
// under the name the composer's parts read it by
// (workflows/summary-comment.mjs). A fact left empty is not sent.
type summaryFacts struct {
	// Condition is why the head was not judged, in words its author can
	// read.
	Condition string `json:"condition,omitempty"`
	// Mention is the account a review command names, as written after
	// the `@` (reviewCommandMention), for a state that tells the author
	// how to ask for a review.
	Mention string `json:"mention,omitempty"`
}

// reviewCommandMention is how a review command names the service on
// forgeName: its login, which a command may write without a "[bot]"
// suffix (parseCommentCommand), so the shorter form is the one shown.
func reviewCommandMention(cfg ServiceConfig, forgeName string) string {
	return strings.TrimSuffix(cfg.BotLogin(forgeName), "[bot]")
}

// composeSummaryText is the summary comment's text for state of the
// guarded head, under repo's output and walkthrough settings. The text
// stands below the record line writeSummary writes. What the layout gave
// way on, as a template that failed its checks, is logged and costs
// nothing else. An error means there is no text to post: the composer
// could not be run, refused the request, ran out of time or answered with
// something that is not a text.
func composeSummaryText(ctx context.Context, cfg ServiceConfig, repo RepoConfig, guard forge.Guard, state product.SummaryState, facts summaryFacts) (string, error) {
	request, err := json.Marshal(struct {
		State  product.SummaryState `json:"state"`
		Head   string               `json:"head"`
		Target string               `json:"target"`
		Facts  summaryFacts         `json:"facts"`
	}{state, guard.HeadSHA, guard.TargetSHA, facts})
	if err != nil {
		return "", fmt.Errorf("encode the summary request: %w", err)
	}
	// The settings cross under the names and in the forms a run is given
	// them (SpawnRun), so the composer reads them as it does in a run. Each
	// is always set: a variable the service itself inherited never stands
	// in for a setting the repository leaves off.
	walkthroughRecord := ""
	if repo.Walkthrough.Enabled {
		walkthroughRecord = walkthroughRecordPath(cfg, repo.Forge, guard)
	}
	env := append(os.Environ(), "MINOS_CONFIG="+cfg.Root, "MINOS_WALKTHROUGH_RECORD="+walkthroughRecord)
	for _, setting := range []struct {
		name  string
		value any
	}{
		{"MINOS_OUTPUT", repo.Output.forRun(cfg.Root)},
		{"MINOS_WALKTHROUGH", repo.Walkthrough},
	} {
		encoded, err := json.Marshal(setting.value)
		if err != nil {
			return "", fmt.Errorf("encode %s: %w", setting.name, err)
		}
		env = append(env, setting.name+"="+string(encoded))
	}

	ctx, cancel := context.WithTimeout(ctx, summaryComposeTimeout)
	defer cancel()
	composer := repo.shippedScript(summaryComposerName)
	cmd := exec.CommandContext(ctx, composer)
	cmd.Env = env
	cmd.Stdin = bytes.NewReader(request)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	// A composer that outlives its time is killed, and its pipes are closed
	// a moment later whatever still holds them.
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	if err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			err = fmt.Errorf("no answer within %s", summaryComposeTimeout)
		}
		if reason := strings.TrimSpace(stderr.String()); reason != "" {
			return "", fmt.Errorf("compose the summary comment with %s: %w: %s", composer, err, reason)
		}
		return "", fmt.Errorf("compose the summary comment with %s: %w", composer, err)
	}
	var answer struct {
		Text    string `json:"text"`
		Problem string `json:"problem"`
	}
	if err := json.Unmarshal(out, &answer); err != nil {
		return "", fmt.Errorf("read the composed summary comment: %w", err)
	}
	if strings.TrimSpace(answer.Text) == "" {
		return "", fmt.Errorf("the composed summary comment has no text")
	}
	if answer.Problem != "" {
		log.Printf("%s/%s/%s#%d: summary comment: %s", repo.Forge, guard.Repository.Owner, guard.Repository.Name, guard.PullRequest, answer.Problem)
	}
	return answer.Text, nil
}

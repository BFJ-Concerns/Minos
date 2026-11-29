// Package forge defines the small behavioural protocol Minos requires from a
// forge. Forge-specific scripts normalise wire formats; this package owns the
// safety vocabulary consumed by reconciliation and the run driver.
package forge

import (
	"context"
	"io"

	"github.com/BFJ-Concerns/Minos/internal/product"
)

type Repository struct {
	Owner string
	Name  string
}

type Guard struct {
	Repository  Repository
	PullRequest int64
	HeadSHA     string
	TargetSHA   string
}

type StatusState string

const (
	StatusPending StatusState = "pending"
	StatusSuccess StatusState = "success"
	StatusFailure StatusState = "failure"
	StatusError   StatusState = "error"
)

type Status struct {
	ID          int64       `json:"id"`
	Provider    string      `json:"provider"`
	Context     string      `json:"context"`
	State       StatusState `json:"state"`
	Creator     string      `json:"creator"`
	Description string      `json:"description"`
	TargetURL   string      `json:"target_url"`
	// PullRequest is the pull request of the commit's repository the status
	// was written for, read from its target address by the adaptation; 0
	// when the address names none. Two pull requests can share a commit,
	// and a status speaks only for its own.
	PullRequest int64 `json:"pull_request"`
	// CreatedAt is the forge's own RFC 3339 time the status was written,
	// so it can be told from a summary comment edited before or after it.
	CreatedAt string `json:"created_at"`
}

// Review is one submitted review. SubmittedAt is the forge's own RFC 3339
// time of submission, so a later comment can be told from an earlier one.
type Review struct {
	ID          int64  `json:"id"`
	State       string `json:"state"`
	CommitID    string `json:"commit_id"`
	Body        string `json:"body"`
	User        string `json:"user"`
	SubmittedAt string `json:"submitted_at"`
}

// ReviewThread is one inline conversation on a pull request: where it sits,
// whether the forge records it as resolved, and its comments oldest first.
// Removed says which side of the diff it sits on: true where Path and Line
// are a line the pull request removed, counted in the file at the merge
// base the diff was read from when the thread was opened, and false where
// they are a line of the head.
type ReviewThread struct {
	Path     string                `json:"path"`
	Line     int64                 `json:"line"`
	Removed  bool                  `json:"removed"`
	Resolved bool                  `json:"resolved"`
	Outdated bool                  `json:"outdated"`
	Comments []ReviewThreadComment `json:"comments"`
}

// ReviewThreadComment is one comment in a thread. CommitID is the head the
// comment was written against.
type ReviewThreadComment struct {
	User     string `json:"user"`
	Body     string `json:"body"`
	CommitID string `json:"commit_id"`
	ReviewID int64  `json:"review_id"`
}

// PullRequestComment is one comment in a pull request's conversation, apart
// from any review or thread. CreatedAt is the forge's RFC 3339 time the
// comment was written, comparable with a review's SubmittedAt: a comment
// answers only what was already published when it was written. ID names
// the comment to the forge, so a reaction can be written on it.
type PullRequestComment struct {
	ID        int64  `json:"id"`
	User      string `json:"user"`
	Body      string `json:"body"`
	CreatedAt string `json:"created_at"`
}

// SummaryComment is the service's summary comment as the forge holds it:
// the oldest conversation comment the service wrote on the pull request
// whose body opens with a summary record (product.SummaryOpening). A pull
// request has at most one in the ordinary course; were a second ever made,
// the oldest is the one read and edited, so reader and writer agree.
// UpdatedAt is the forge's time of the comment's last edit: two writes of
// the same record are told apart by it.
type SummaryComment struct {
	ID        int64  `json:"id"`
	Body      string `json:"body"`
	UpdatedAt string `json:"updated_at"`
}

type Dependency struct {
	Repository string `json:"repository"`
	Number     int64  `json:"number"`
}

type Snapshot struct {
	AuthenticatedUser     string       `json:"authenticated_user"`
	Repository            string       `json:"repository"`
	PullRequest           int64        `json:"pull_request"`
	State                 string       `json:"state"`
	Merged                bool         `json:"merged"`
	Draft                 bool         `json:"draft"`
	Author                string       `json:"author"`
	HeadSHA               string       `json:"head_sha"`
	HeadBranch            string       `json:"head_branch"`
	HeadRepository        string       `json:"head_repository"`
	Title                 string       `json:"title"`
	Body                  string       `json:"body"`
	TargetSHA             string       `json:"target_sha"`
	TargetBranch          string       `json:"target_branch"`
	TargetRepository      string       `json:"target_repository"`
	Statuses              []Status     `json:"statuses"`
	Labels                []string     `json:"labels"`
	Reviews               []Review     `json:"reviews"`
	DependenciesAvailable bool         `json:"dependencies_available"`
	DependencyError       string       `json:"dependency_error,omitempty"`
	OpenDependencies      []Dependency `json:"open_dependencies"`

	// Summary is the service's summary comment, nil when the pull request
	// has none.
	Summary *SummaryComment `json:"summary,omitempty"`
	// Comments are the pull request's conversation comments, oldest first,
	// from the same listing the summary comment was found in, so admission
	// reads its comment commands without listing them again.
	Comments []PullRequestComment `json:"comments"`
}

// SummaryRecord reads the record the pull request's summary comment opens
// with. A pull request with no summary comment, or one whose first line is
// no longer a record, has none, and its head is then judged by the review
// and status it carries.
func (snapshot Snapshot) SummaryRecord() (product.SummaryRecord, bool) {
	if snapshot.Summary == nil {
		return product.SummaryRecord{}, false
	}
	return product.ParseSummary(snapshot.Summary.Body)
}

// RepositoryMetadata is what a forge says about a repository a run clones:
// where it clones from and which branch is its default.
type RepositoryMetadata struct {
	CloneURL      string `json:"clone_url"`
	DefaultBranch string `json:"default_branch"`
}

// BranchTip is the commit a repository's default branch stands at. Commit
// is empty for a repository whose default branch holds no commit yet.
type BranchTip struct {
	DefaultBranch string `json:"default_branch"`
	Commit        string `json:"commit"`
}

// CloneCredential is the HTTPS git credential the forge's adaptation derives
// for a repository. Public repositories may allow anonymous clones. Callers
// keep passwords out of process arguments and logs.
type CloneCredential struct {
	Username  string `json:"username"`
	Password  string `json:"password"`
	Anonymous bool   `json:"anonymous,omitempty"`
}

type ReviewVerdict string

const (
	ReviewApprove        ReviewVerdict = "APPROVE"
	ReviewRequestChanges ReviewVerdict = "REQUEST_CHANGES"
	ReviewVerdictComment ReviewVerdict = "COMMENT"
)

type ReviewComment struct {
	Path        string `json:"path"`
	Body        string `json:"body"`
	NewPosition int64  `json:"new_position"`
	OldPosition int64  `json:"old_position"`
	// ExtraLinesCount is the number of lines after the anchored one the
	// comment covers, as Forgejo's review-comment schema names it: zero is a
	// single-line comment.
	ExtraLinesCount int64 `json:"extra_lines_count"`
}

type reviewWritePayload struct {
	State    ReviewVerdict   `json:"state"`
	Body     string          `json:"body"`
	Comments []ReviewComment `json:"comments"`
}

type WriteOutcome string

const (
	WriteApplied   WriteOutcome = "applied"
	WriteRejected  WriteOutcome = "rejected"
	WriteRetryable WriteOutcome = "retryable"
	WriteUncertain WriteOutcome = "uncertain"
)

type WriteResult struct {
	Outcome WriteOutcome `json:"outcome"`
	Reason  string       `json:"reason,omitempty"`
	Written *int         `json:"written,omitempty"`
}

type RunRequest struct {
	Operation string
	Arguments []string
	Stdin     io.Reader
	Env       map[string]string
}

type Runner interface {
	Run(context.Context, RunRequest) ([]byte, error)
}

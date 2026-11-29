#!/usr/bin/env sh
set -eu

: "${MINOS_API_BASE:?MINOS_API_BASE is required}"
: "${MINOS_FORGE_CREDENTIAL:?MINOS_FORGE_CREDENTIAL is required}"

# Forgejo routes below already contain /api/v1. Accept a base with or
# without that suffix, including deployments under a path prefix.
forgejo_base="${MINOS_API_BASE%/}"
forgejo_base="${forgejo_base%/api/v1}"

forgejo_request() {
  method="$1"
  path="$2"
  shift 2
  curl -sS \
    -X "$method" \
    -H @/dev/fd/3 \
    -H "Accept: application/json" \
    "$@" \
    "${forgejo_base}${path}" 3<<EOF
Authorization: token $MINOS_FORGE_CREDENTIAL
EOF
}

api() {
  api_method="$1"
  api_path="$2"
  shift 2
  forgejo_request "$api_method" "$api_path" -f "$@"
}

# An HTTP success with no JSON document leaves the forge state unknown.
# jq 1.6 can exit successfully on blank input without emitting a value.
has_response_body() {
  case "$1" in
    *[![:space:]]*) return 0 ;;
    *) return 1 ;;
  esac
}

api_read() {
  read_body="$(api GET "$@")" || return 1
  has_response_body "$read_body" || return 1
  printf '%s' "$read_body"
}

# api_with_status is for decisions where HTTP absence is materially different
# from an unreadable forge. It returns non-zero only for transport failure and
# exposes the confirmed HTTP status and body through global variables.
api_with_status() {
  method="$1"
  path="$2"
  shift 2
  api_status_file="$(mktemp)"
  if api_status_code="$(forgejo_request "$method" "$path" -o "$api_status_file" -w '%{http_code}' "$@")"; then
    api_status_body="$(cat "$api_status_file")"
    rm -f "$api_status_file"
    return 0
  fi
  rm -f "$api_status_file"
  # Callers consume these shared status fields after this sourced function
  # returns; ShellCheck cannot see those reads while analysing the library.
  # shellcheck disable=SC2034
  api_status_code=""
  # shellcheck disable=SC2034
  api_status_body=""
  return 1
}

# A payload whose size the forge or the caller decides reaches jq and curl on
# standard input, never as an argument: Linux caps one exec argument at
# 128 KiB (MAX_ARG_STRLEN), and a single page of pull requests with long
# bodies passes that. Shell functions and the printf builtin exec nothing,
# so handing a payload to them as an argument is safe.

# api_json sends $3 as the request's JSON body; api_json_with_status is the
# same over api_with_status. The heredoc ends the body with a newline, which
# JSON ignores.
api_json() {
  api_json_method="$1"
  api_json_path="$2"
  api_json_body="$3"
  api "$api_json_method" "$api_json_path" -H "Content-Type: application/json" --data-binary @- <<EOF
$api_json_body
EOF
}

api_json_with_status() {
  api_json_method="$1"
  api_json_path="$2"
  api_json_body="$3"
  api_with_status "$api_json_method" "$api_json_path" -H "Content-Type: application/json" --data-binary @- <<EOF
$api_json_body
EOF
}

# json_concat prints the JSON arrays $1 and $2 as one array.
json_concat() {
  printf '%s\n%s\n' "$1" "$2" | jq -cs 'if length == 2 then .[0] + .[1] else error("expected two JSON arrays") end'
}

# Some Forgejo collection endpoints accept a page parameter but return the
# complete collection for every value. Stop when the forge repeats the prior
# non-empty response so those endpoints terminate without duplicating records,
# while genuinely paginated endpoints continue until their empty page.
repeats_previous_page() {
  [ "$1" = "$2" ]
}

write_result() {
  outcome="$1"
  reason="${2:-}"
  jq -nc --arg outcome "$outcome" --arg reason "$reason" \
    '{outcome:$outcome} + (if $reason == "" then {} else {reason:$reason} end)'
}

# Every review on the pull request as one JSON array of review objects, paged
# until the empty page or a repeated one; returns 1 when the forge could not
# be read or answered with something other than an array of objects — a
# `null` listing is a malformed read here, not emptiness (only the reaction
# endpoint answers an empty collection with null).
pull_request_reviews() {
  reviews_path="/api/v1/repos/$1/$2/pulls/$3/reviews"
  reviews_all='[]'
  reviews_previous=''
  reviews_page=1
  while :; do
    reviews_current="$(api_read "${reviews_path}?limit=50&page=${reviews_page}")" || return 1
    reviews_count="$(printf '%s' "$reviews_current" | jq -e 'if type == "array" and all(.[]; type == "object") then length else error("expected reviews array") end')" || return 1
    ! repeats_previous_page "$reviews_current" "$reviews_previous" || break
    [ "$reviews_count" -gt 0 ] || break
    reviews_all="$(json_concat "$reviews_all" "$reviews_current")" || return 1
    reviews_previous="$reviews_current"
    reviews_page=$((reviews_page + 1))
  done
  printf '%s' "$reviews_all"
}

# conversation_comments prints the pull request's conversation comments as
# the forge lists them, in one JSON array; returns 1 when the forge could
# not be read or answered with something other than an array of objects.
# Review comments are not among them: those are read thread by thread.
# Pages until the empty page or a repeated one, so a forge that ignores
# paging answers once and stops.
conversation_comments() {
  comments_all='[]'
  comments_previous=''
  comments_page=1
  while :; do
    comments_current="$(api GET "/api/v1/repos/$1/$2/issues/$3/comments?limit=50&page=${comments_page}")" || return 1
    comments_count="$(printf '%s' "$comments_current" | jq -e 'if type == "array" and all(.[]; type == "object") then length else error("expected an issue-comment array") end')" || return 1
    ! repeats_previous_page "$comments_current" "$comments_previous" || break
    [ "$comments_count" -gt 0 ] || break
    comments_all="$(json_concat "$comments_all" "$comments_current")" || return 1
    comments_previous="$comments_current"
    comments_page=$((comments_page + 1))
  done
  printf '%s' "$comments_all"
}

# How the summary comment opens: the summary record's opening, which
# internal/product names SummaryOpening.
summary_opening='<!-- Minos summary:'

# conversation_comment_records projects a raw listing of the pull
# request's conversation comments ($1) to the protocol's records, oldest
# first: each comment's id, its author's login, its body and the time it was
# written. pull-request-comments prints these, and the snapshot carries them.
conversation_comment_records() {
  printf '%s' "$1" | jq -c 'sort_by((.created_at // ""), (.id // 0)) | map({
    id: (.id // 0),
    user: (.user.login // .user.username // ""),
    body: (.body // ""),
    created_at: (.created_at // "")
  })'
}

# summary_comment_of prints, from a raw listing of the pull request's
# conversation comments ($1), the summary comment the login ($2) keeps as
# {id, body, updated_at}, or null when it keeps none: the oldest of its
# comments whose body opens with the summary record. updated_at is the
# forge's time of the comment's last edit, which tells one write of the same
# record from another.
summary_comment_of() {
  printf '%s' "$1" | jq -c --arg login "$2" --arg opening "$summary_opening" '
    [.[] | select((.user.login // .user.username // "") == $login and ((.body // "") | startswith($opening)))] |
    if length == 0 then null else min_by(.id) | {id, body, updated_at: (.updated_at // "")} end'
}

# summary_comment lists the pull request's conversation comments and prints
# the login's summary comment from them (summary_comment_of). Returns 1 when
# the comments could not be read. This is the one place the comment is
# found, for the read that needs it alone and the guarded write that edits
# it; the snapshot finds it in the listing it also carries.
summary_comment() {
  summary_listing="$(conversation_comments "$1" "$2" "$3")" || return 1
  summary_comment_of "$summary_listing" "$4"
}

# The page anchor of the newest review this login left on the given head,
# as the forge itself reports it — the fragment of the review's `html_url`
# (Forgejo anchors a review's timeline entry as `issuecomment-<comment id>`,
# a different number from the review id; a review-request row carries no
# `commit_id` and no anchor and is never selected): returns 0 and prints the
# fragment without its `#`, 1 when the login has no anchored review on that
# head, 2 when the reviews could not be read.
latest_own_review_anchor() {
  own_reviews="$(pull_request_reviews "$1" "$2" "$3" 2>/dev/null)" || return 2
  own_review_anchor="$(printf '%s' "$own_reviews" | jq -er --arg head "$4" --arg login "$5" '
    [.[] | select(.commit_id == $head and (.user.login // .user.username // "") == $login)] |
    if length == 0 then empty else
      max_by(.id) | (.html_url // "" | if type == "string" then . else error("review html_url is not a string") end) |
      split("#") | .[1:] | join("#") | if . == "" then empty else . end
    end')" || { own_review_status=$?; [ "$own_review_status" -eq 4 ] && return 1; return 2; }
  printf '%s\n' "$own_review_anchor"
}

# Whether the login's reaction with this content is on the pull request:
# returns 0 present, 1 absent, 2 when the reactions could not be read. Pages
# until an empty page (array or null), or until the forge repeats the previous page.
reaction_present() {
  reaction_present_at "/api/v1/repos/$1/$2/issues/$3/reactions" "$4" "$5"
}

# reaction_present_at is reaction_present over any reactions listing: the
# pull request's own ($1 its path) or one of its comments'.
reaction_present_at() {
  reaction_path="$1"
  reaction_content="$2"
  reaction_login="$3"
  reaction_page=1
  reaction_previous=''
  while :; do
    reaction_current="$(api_read "${reaction_path}?limit=50&page=${reaction_page}" 2>/dev/null)" || return 2
    if printf '%s' "$reaction_current" | json_match --arg content "$reaction_content" --arg login "$reaction_login" '
      (if . == null then [] else . end) |
      if type != "array" or any(.[]; type != "object") then error("expected reactions array") else
        any(.[]; .content == $content and (.user.login // .user.username // "") == $login)
      end
    ' >/dev/null; then
      return 0
    else
      reaction_status=$?
      [ "$reaction_status" -eq 1 ] || return 2
    fi
    ! repeats_previous_page "$reaction_current" "$reaction_previous" || return 1
    [ "$(printf '%s' "$reaction_current" | jq 'length')" -gt 0 ] || return 1
    reaction_previous="$reaction_current"
    reaction_page=$((reaction_page + 1))
  done
}

# jq's false result is confirmed absence; any decoding, shape or evaluation
# failure leaves the forge state unknown. Callers preserve this distinction.
json_match() {
  if jq -e "$@" >/dev/null; then
    return 0
  else
    json_match_status=$?
    [ "$json_match_status" -ne 1 ] || return 1
    return 2
  fi
}

urlencode() {
  jq -rn --arg value "$1" '$value | @uri'
}

# guard_open_pull_request is deliberately repeated inside every consequential
# verb. A caller's earlier snapshot is evidence for reasoning, not permission
# for a later mutation.
#
# The guard binds the head, never the target: every guarded write is a
# statement about the change under review, which the target advancing does
# not invalidate.
guard_open_pull_request() {
  guard_owner="$1"
  guard_repo="$2"
  guard_pr="$3"
  guard_expected_head="$4"
  # $5 is the caller's pinned target, accepted so every guarded script
  # passes the same coordinates; the guard does not compare it.
  guard_expected_login="$6"
  guard_reason=""

  guard_user_json="$(api_read "/api/v1/user")" || return 2
  guard_actual_login="$(printf '%s' "$guard_user_json" | jq -er 'if type != "object" then error("expected user object") else .login // .username // "" end')" || return 2
  if [ "$guard_actual_login" != "$guard_expected_login" ]; then
    guard_reason="authenticated forge identity is ${guard_actual_login:-missing}, expected ${guard_expected_login}"
    return 1
  fi

  guard_pr_json="$(api_read "/api/v1/repos/${guard_owner}/${guard_repo}/pulls/${guard_pr}")" || return 2

  if printf '%s' "$guard_pr_json" | json_match \
    --arg repository "${guard_owner}/${guard_repo}" \
    --argjson pr "$guard_pr" \
    'if type != "object" then error("expected pull request object") else .number == $pr and .base.repo.full_name == $repository end' >/dev/null; then
    :
  else
    guard_status=$?
    [ "$guard_status" -eq 1 ] || return 2
    guard_reason="pull request identity no longer matches"
    return 1
  fi
  guard_state="$(printf '%s' "$guard_pr_json" | jq -r '.state')" || return 2
  guard_merged="$(printf '%s' "$guard_pr_json" | jq -r '.merged // false')" || return 2
  if [ "$guard_state" != "open" ] || [ "$guard_merged" = "true" ]; then
    guard_reason="pull request is no longer open"
    return 1
  fi
  guard_head="$(printf '%s' "$guard_pr_json" | jq -r '.head.sha // ""')" || return 2
  if [ "$guard_head" != "$guard_expected_head" ]; then
    # The guarded caller reports this shared rejection reason.
    # shellcheck disable=SC2034
    guard_reason="head moved"
    return 1
  fi
  return 0
}

# guard_merged_pull_request protects cleanup which necessarily happens after
# the target branch has advanced. The merged pull request still binds the
# repository, source head and authenticated writer exactly.
guard_merged_pull_request() {
  guard_owner="$1"
  guard_repo="$2"
  guard_pr="$3"
  guard_expected_head="$4"
  guard_expected_login="$5"
  guard_reason=""

  guard_user_json="$(api_read "/api/v1/user")" || return 2
  guard_actual_login="$(printf '%s' "$guard_user_json" | jq -er 'if type != "object" then error("expected user object") else .login // .username // "" end')" || return 2
  if [ "$guard_actual_login" != "$guard_expected_login" ]; then
    guard_reason="authenticated forge identity is ${guard_actual_login:-missing}, expected ${guard_expected_login}"
    return 1
  fi

  guard_pr_json="$(api_read "/api/v1/repos/${guard_owner}/${guard_repo}/pulls/${guard_pr}")" || return 2
  if printf '%s' "$guard_pr_json" | json_match \
    --arg repository "${guard_owner}/${guard_repo}" \
    --arg head "$guard_expected_head" \
    --argjson pr "$guard_pr" '
      if type != "object" then error("expected pull request object") else
      .number == $pr and
      .base.repo.full_name == $repository and
      .head.sha == $head and
      (.merged // false) end
    ' >/dev/null; then
    :
  else
    guard_status=$?
    [ "$guard_status" -eq 1 ] || return 2
    # Callers report this shared rejection reason after the sourced helper returns.
    # shellcheck disable=SC2034
    guard_reason="merged pull request identity no longer matches"
    return 1
  fi
  return 0
}

# issue_label_id prints the id of the named label the pull request carries.
# It returns 1 when the pull request does not carry it and 2 when the
# forge could not be read. A label has no author, so presence is the pull
# request's, not the writer's.
issue_label_id() {
  label_issue_json="$(api_read "/api/v1/repos/${1}/${2}/issues/${3}/labels" 2>/dev/null)" || return 2
  label_found="$(printf '%s' "$label_issue_json" | jq -r --arg name "$4" 'first(.[]? | select(.name == $name) | .id) // ""')" || return 2
  [ -n "$label_found" ] || return 1
  printf '%s\n' "$label_found"
}

# defined_label_id prints the id of the named label as the repository
# defines it, or else as its owning organisation does. It returns 1 when
# neither defines it — Minos never creates labels on someone's forge — and
# 2 when the forge could not be read.
defined_label_id() {
  label_page=1
  label_previous=''
  while :; do
    label_current="$(api_read "/api/v1/repos/${1}/${2}/labels?limit=50&page=${label_page}" 2>/dev/null)" || return 2
    if repeats_previous_page "$label_current" "$label_previous"; then
      break
    fi
    label_found="$(printf '%s' "$label_current" | jq -r --arg name "$3" 'first(.[]? | select(.name == $name) | .id) // ""')" || return 2
    if [ -n "$label_found" ]; then
      printf '%s\n' "$label_found"
      return 0
    fi
    [ "$(printf '%s' "$label_current" | jq 'length')" -gt 0 ] || break
    label_previous="$label_current"
    label_page=$((label_page + 1))
  done
  label_page=1
  label_previous=''
  while :; do
    api_with_status GET "/api/v1/orgs/${1}/labels?limit=50&page=${label_page}" || return 2
    case "$api_status_code" in
      404) return 1 ;;
      2??) ;;
      *) return 2 ;;
    esac
    has_response_body "$api_status_body" || return 2
    if repeats_previous_page "$api_status_body" "$label_previous"; then
      return 1
    fi
    label_found="$(printf '%s' "$api_status_body" | jq -r --arg name "$3" 'first(.[]? | select(.name == $name) | .id) // ""')" || return 2
    if [ -n "$label_found" ]; then
      printf '%s\n' "$label_found"
      return 0
    fi
    [ "$(printf '%s' "$api_status_body" | jq 'length')" -gt 0 ] || return 1
    label_previous="$api_status_body"
    label_page=$((label_page + 1))
  done
}

# missing_label_reason is the refusal an operator acts on: create the label,
# or configure the marker as a reaction.
missing_label_reason() {
  printf 'label %s is not defined on %s/%s or its organisation; create it there or configure this marker as a reaction' "$3" "$1" "$2"
}

# commit_statuses prints the commit's complete normalised status history,
# newest id first, refusing records whose identity cannot be used by readers.
# A status's pull_request is the number of the pull request of this
# repository its target_url addresses, as guarded-set-status writes it, and
# 0 for any other address.
commit_statuses() {
  status_path="/api/v1/repos/$1/$2/commits/$3/statuses"
  status_all='[]'
  status_previous=''
  status_page=1
  while :; do
    status_current="$(api_read "${status_path}?limit=50&page=${status_page}")" || return 1
    status_count="$(printf '%s' "$status_current" | jq -es '
      if length == 1 and (.[0] | type) == "array" then .[0] | length
      else error("expected one status array") end')" || return 1
    [ "$status_count" -gt 0 ] || break
    ! repeats_previous_page "$status_current" "$status_previous" || break
    status_all="$(json_concat "$status_all" "$status_current")" || return 1
    status_previous="$status_current"
    status_page=$((status_page + 1))
  done
  printf '%s' "$status_all" | jq --arg provider forgejo --arg owner "$1" --arg repo "$2" '[.[] |
    if ((.id | type) != "number" or .id <= 0) then error("Forgejo status is missing a positive id") else
      {id, provider:$provider, context, state:(.status // .state), creator:(.creator.login // .creator.username // ""), description:(.description // ""), target_url:(.target_url // ""), created_at:(.created_at // ""), pull_request:((.target_url // "") | (capture("/(?<owner>[^/]+)/(?<repo>[^/]+)/pulls/(?<number>[0-9]+)/?(#.*)?$") // null) | if . != null and (.owner | ascii_downcase) == ($owner | ascii_downcase) and (.repo | ascii_downcase) == ($repo | ascii_downcase) then (.number | tonumber) else 0 end)}
    end] | sort_by(.id) | reverse'
}

#!/bin/bash
# Run on the server by GitHub Actions' deploy key, and by nothing else: deploy/ci-setup.sh adds that
# key to root's authorized_keys with command="…/ci-deploy.sh",restrict, so the key can do this one
# thing. GitHub sends "deploy <commit> <user>" and, on standard input, a registry token that
# expires when the workflow job ends.
#
# It moves the server's copy of the repository to that commit, pulls the images built from it,
# restarts what changed, and waits until Argus answers over HTTPS. Settings, secrets and data stay.
set -euo pipefail

DIR=${ARGUS_DIR:-/opt/argus}
COMPOSE=(docker compose -f docker-compose.yml -f deploy/compose.server.yml -f deploy/compose.images.yml)
refuse() { echo "Refused: $*" >&2; exit 2; }
fail() { echo "Deploy failed: $*" >&2; exit 1; }
env_set() { # env_set KEY VALUE, for values of letters, digits, dots, slashes and dashes only
  if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else printf '%s=%s\n' "$1" "$2" >> .env; fi
}

# The whole body is a function so bash has read all of it before `git checkout` replaces this file.
main() {
  read -r verb commit actor extra <<<"${SSH_ORIGINAL_COMMAND:-}"
  [ "${verb:-}" = deploy ] || refuse "this key can only deploy."
  [[ "${commit:-}" =~ ^[0-9a-f]{40}$ ]] || refuse "the commit must be a full 40-character id."
  [[ "${actor:-}" =~ ^[A-Za-z0-9][A-Za-z0-9-]{0,38}$ ]] || refuse "the GitHub user name is not valid."
  [ -z "${extra:-}" ] || refuse "unexpected words after the user name."
  IFS= read -r token || true
  [ -n "$token" ] || refuse "no registry token on standard input."

  cd "$DIR"
  [ -f .env ] || fail "$DIR/.env is missing: run deploy/install.sh first."
  branch=$(git rev-parse --abbrev-ref HEAD)
  [ "$branch" != HEAD ] || fail "$DIR is not on a branch."
  git fetch -q origin "$branch"
  git merge-base --is-ancestor "$commit" "origin/$branch" || refuse "$commit is not on $branch."
  git checkout -q -B "$branch" "$commit"
  echo "Code: $(git log -1 --format='%h %s')"

  owner=$(git config --get remote.origin.url | sed -E 's#^.*github\.com[:/]([^/]+)/.*$#\1#' | tr 'A-Z' 'a-z')
  [[ "$owner" =~ ^[a-z0-9][a-z0-9-]{0,38}$ ]] || fail "the repository's origin is not on GitHub: $(git config --get remote.origin.url)"
  env_set ARGUS_REGISTRY "ghcr.io/$owner"
  env_set ARGUS_TAG "$commit"

  trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT
  printf '%s\n' "$token" | docker login ghcr.io -u "$actor" --password-stdin >/dev/null
  "${COMPOSE[@]}" pull --quiet api web
  docker logout ghcr.io >/dev/null

  "${COMPOSE[@]}" up -d --no-build --remove-orphans

  host=$(grep '^ARGUS_HOST=' .env | cut -d= -f2-)
  for _ in $(seq 1 36); do
    if curl -fsS -o /dev/null "https://$host/api/health"; then
      docker image prune -af --filter "until=168h" >/dev/null || true
      echo "Argus is running $commit at https://$host"
      exit 0
    fi
    sleep 5
  done
  "${COMPOSE[@]}" logs --no-color --tail 40 api web >&2 || true
  fail "https://$host/api/health did not answer within 3 minutes."
}

main "$@"; exit $?

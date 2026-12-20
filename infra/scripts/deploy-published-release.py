#!/usr/bin/env python3
"""Deploy only a newly published stable release with successful exact-tag CI."""

import argparse
import json
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

REPO = "kalebhall/the-stand"
API = f"https://api.github.com/repos/{REPO}"
STATE = Path("/var/lib/the-stand-production-release/published-after")
HELPER = "/usr/local/sbin/the-stand-deploy"
STAMP = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z")
TAG = re.compile(r"v[0-9][0-9A-Za-z.+-]*")
SHA = re.compile(r"[0-9a-f]{40}")


def api(path):
    request = Request(API + path, headers={"Accept": "application/vnd.github+json"})
    with urlopen(request, timeout=15) as response:
        return json.load(response)


def timestamp(value):
    if not isinstance(value, str) or not STAMP.fullmatch(value):
        raise ValueError("Expected a UTC publication timestamp")
    return value


def candidate(after, get=api):
    release = get("/releases/latest")
    if release.get("draft") is not False or release.get("prerelease") is not False:
        return None
    published = timestamp(release.get("published_at"))
    if published <= after:
        return None
    tag = release.get("tag_name")
    if not isinstance(tag, str) or not TAG.fullmatch(tag):
        raise ValueError("Latest stable release does not have a valid version tag")
    sha = get(f"/commits/{quote(tag, safe='')}").get("sha")
    if not isinstance(sha, str) or not SHA.fullmatch(sha):
        raise ValueError("GitHub did not return a valid release commit")
    comparison = get(f"/compare/{sha}...main")
    if comparison.get("status") not in {"ahead", "identical"}:
        raise ValueError("Release commit is not on main")
    query = urlencode({"event": "push", "branch": tag, "head_sha": sha, "per_page": 1})
    runs = get(f"/actions/workflows/ci.yml/runs?{query}")["workflow_runs"]
    if not runs:
        return None
    run = runs[0]
    if not (
        run.get("event") == "push"
        and run.get("head_branch") == tag
        and run.get("head_sha") == sha
        and (run.get("head_repository") or {}).get("full_name") == REPO
        and run.get("status") == "completed"
        and run.get("conclusion") == "success"
    ):
        return None
    latest = get("/releases/latest")
    if (
        latest.get("id") != release["id"]
        or latest.get("tag_name") != tag
        or latest.get("published_at") != published
        or latest.get("draft") is not False
        or latest.get("prerelease") is not False
    ):
        return None
    return published, tag, sha


def advance(state, value):
    with tempfile.NamedTemporaryFile(mode="w", dir=state.parent, delete=False) as stream:
        stage = Path(stream.name)
        try:
            stream.write(value + "\n")
            stream.close()
            stage.replace(state)
        finally:
            stage.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    after = timestamp(STATE.read_text().strip())
    selected = candidate(after)
    if selected is None:
        print("No new eligible production release", flush=True)
        return
    published, tag, sha = selected
    print(f"Eligible production release: {tag} at {sha}", flush=True)
    if args.dry_run:
        return
    # A failed, partially applied deploy must be investigated before retrying.
    pending = STATE.with_name("pending")
    with pending.open("x") as stream:
        stream.write(f"{published} {tag} {sha}\n")
    subprocess.run([HELPER, "release", tag, sha], check=True)
    advance(STATE, published)
    pending.unlink()


if __name__ == "__main__":
    main()

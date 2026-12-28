"""Verify a same-run tool bundle and extract it.

usage: python3 -I bundle_verify.py BUNDLE_DIR DEST EXPECTED_TOOL_SHA
env:   TOOL_REPOSITORY EXPECTED_BUNDLE_SHA EXPECTED_DESCRIPTOR_SHA (producer job outputs)
       JOB_WORKFLOW_SHA GITHUB_REPOSITORY GITHUB_RUN_ID GITHUB_RUN_ATTEMPT

Rejects the bundle unless both digests equal the producer's job outputs, the
descriptor names this repository, run, attempt, reusable-body revision and the
expected tool revision, the runtime envelope matches this runner, every archive
member is a regular file inside prefix/ listed exactly once with the right digest
and mode, and both actors' runtime closure resolves.
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import tarfile
from pathlib import Path, PurePosixPath

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bundle_describe import SCHEMA, envelope  # noqa: E402


def fail(message):
    print(f"::error::bundle rejected: {message}")
    raise SystemExit(1)


def main(src_arg, dest_arg, expected_source):
    src, dest = Path(src_arg), Path(dest_arg)
    names = sorted(p.name for p in src.iterdir())
    if names != ["descriptor.json", "prefix.tar.gz"]:
        fail(f"unexpected artifact members {names}")
    descriptor_bytes = (src / "descriptor.json").read_bytes()
    archive = (src / "prefix.tar.gz").read_bytes()
    if hashlib.sha256(descriptor_bytes).hexdigest() != os.environ["EXPECTED_DESCRIPTOR_SHA"]:
        fail("descriptor digest differs from producer output")
    if hashlib.sha256(archive).hexdigest() != os.environ["EXPECTED_BUNDLE_SHA"]:
        fail("archive digest differs from producer output")
    if not re.fullmatch(r"[0-9a-f]{40}", os.environ.get("JOB_WORKFLOW_SHA", "")):
        fail("consumer cannot identify its own reusable workflow revision")
    d = json.loads(descriptor_bytes)
    checks = {
        "schema": (d.get("schema"), SCHEMA),
        "tool_sha": (d.get("tool_sha"), expected_source),
        "tool_repository": (d.get("tool_repository"), os.environ["TOOL_REPOSITORY"]),
        "repository": (d.get("repository"), os.environ["GITHUB_REPOSITORY"]),
        "run_id": (d.get("run_id"), os.environ["GITHUB_RUN_ID"]),
        "run_attempt": (d.get("run_attempt"), os.environ["GITHUB_RUN_ATTEMPT"]),
        # The same reviewed reusable body must have produced the bundle.
        "job_workflow_sha": (d.get("job_workflow_sha"), os.environ["JOB_WORKFLOW_SHA"]),
    }
    local = envelope()
    for key, value in local.items():
        checks[key] = (d.get("envelope", {}).get(key), value)
    for key, (actual, expected) in checks.items():
        if actual != expected:
            fail(f"{key}: bundle has {actual!r}, consumer requires {expected!r}")
    files = {f["path"]: f for f in d["files"]}
    dest.mkdir(parents=True)
    seen = set()
    with tarfile.open(src / "prefix.tar.gz", "r:gz") as tar:
        for member in tar.getmembers():
            path = PurePosixPath(member.name)
            if not member.isfile() or path.is_absolute() or ".." in path.parts or path.parts[0] != "prefix":
                fail(f"unsafe member {member.name!r}")
            rel = PurePosixPath(*path.parts[1:]).as_posix()
            entry = files.get(rel)
            if entry is None or rel in seen:
                fail(f"member not in inventory or duplicated: {rel}")
            data = tar.extractfile(member).read()
            if hashlib.sha256(data).hexdigest() != entry["sha256"] or member.mode != int(entry["mode"], 8):
                fail(f"content or mode mismatch: {rel}")
            target = dest / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            target.chmod(int(entry["mode"], 8))
            seen.add(rel)
    if seen != set(files):
        fail(f"missing members: {sorted(set(files) - seen)[:5]}")
    for actor in ("marx", "engels"):
        ldd = subprocess.run(["ldd", str(dest / "bin" / actor)], text=True, capture_output=True)
        print(ldd.stdout)
        if ldd.returncode != 0 or "not found" in ldd.stdout:
            fail(f"{actor} runtime closure is not satisfied on this runner")
    print(f"verified {len(seen)} files from run {d['run_id']}/{d['run_attempt']} at {d['tool_sha']}")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    main(*sys.argv[1:])

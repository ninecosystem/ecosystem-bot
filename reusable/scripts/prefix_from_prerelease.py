"""Materialize a complete Ecosystem tool prefix from Marx's public handoff.

usage: python3 -I prefix_from_prerelease.py ECOSYSTEM_ROOT SUMMARY PREFIX

SUMMARY is the attempt summary path that `marx prerelease` printed (relative to
ECOSYSTEM_ROOT). Ecosystem decides what a complete product is (actors, templates,
runtime files); Bot only copies the declared files after re-checking every size and
digest, and maps the payload's `usr/` tree onto PREFIX. Nothing outside the v1
handoff is read, so Bot never learns how the native product is installed.
"""
import hashlib
import json
import shutil
import sys
from pathlib import Path, PurePosixPath


def fail(message):
    print(f"::error::prerelease handoff rejected: {message}")
    raise SystemExit(1)


def main(root_arg, summary_arg, prefix_arg):
    root = Path(root_arg).resolve()
    summary_path = (root / summary_arg).resolve()
    attempts = (root / ".ecosystem/prerelease/attempts").resolve()
    if summary_path.parent.parent != attempts or summary_path.name != "summary.json":
        fail(f"summary is not an attempt summary: {summary_arg}")
    summary = json.loads(summary_path.read_text())
    if summary.get("status") != "succeeded" or summary.get("exit_code") != 0:
        fail(f"attempt did not succeed: {summary.get('status')!r}")
    handoff = json.loads((summary_path.parent / "prepared/input.json").read_text())
    if handoff.get("input_version") != 1:
        fail(f"unsupported input_version {handoff.get('input_version')!r}")
    distribution = handoff.get("distribution", {})
    if distribution.get("complete") is not True:
        fail("distribution is not declared complete")
    prefix = Path(prefix_arg)
    if prefix.exists():
        fail(f"prefix already exists: {prefix}")
    seen = set()
    for item in distribution.get("files", []):
        install = PurePosixPath(item["install_path"])
        if install.is_absolute() or ".." in install.parts or install.parts[:1] != ("usr",) or len(install.parts) < 2:
            fail(f"install path outside usr/: {install}")
        relative = PurePosixPath(*install.parts[1:])
        if relative in seen:
            fail(f"duplicate install path: {install}")
        seen.add(relative)
        source = (root / item["source"]).resolve()
        if not source.is_relative_to(summary_path.parent) or source.is_symlink() or not source.is_file():
            fail(f"source is not a retained payload file: {item['source']}")
        data = source.read_bytes()
        if len(data) != item["size"] or hashlib.sha256(data).hexdigest() != item["sha256"]:
            fail(f"size or digest changed after preparation: {install}")
        target = prefix / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
        target.chmod(0o755 if source.stat().st_mode & 0o111 else 0o644)
    if not seen:
        fail("handoff declares no files")
    print(f"prefix: {len(seen)} files from {handoff['product']['artifact']} "
          f"({handoff['project']['id']}), revision {handoff.get('provenance', {}).get('source_revision', 'unrecorded')}")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    main(*sys.argv[1:])

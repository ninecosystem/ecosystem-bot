"""Describe, archive and digest a tool prefix for same-run consumers.

usage: python3 -I bundle_describe.py PREFIX OUT
env:   TOOL_SHA TOOL_REPOSITORY GITHUB_REPOSITORY WORKFLOW_REF WORKFLOW_SHA JOB_WORKFLOW_SHA
       GITHUB_RUN_ID GITHUB_RUN_ATTEMPT GITHUB_OUTPUT [ImageVersion]

Writes OUT/descriptor.json and a deterministic OUT/prefix.tar.gz, and publishes
both digests as step outputs. Consumers trust the digests only through the
producer job's outputs, never through the downloaded bytes.
"""
import hashlib
import io
import json
import os
import platform
import shutil
import stat
import subprocess
import sys
import tarfile
from pathlib import Path

SCHEMA = "ecosystem-bot/tool-bundle/v1"


def envelope():
    osr = platform.freedesktop_os_release()
    version = osr.get("VERSION_ID") or osr["BUILD_ID"]
    config = shutil.which("llvm-config-23") or "llvm-config"
    llvm = subprocess.run([config, "--version"], text=True, capture_output=True, check=True).stdout.strip()
    if llvm.split(".")[0] != "23":
        raise RuntimeError("LLVM 23 is required")
    return {"os_id": osr["ID"], "os_version": version,
            "arch": platform.machine(), "llvm": llvm}


def main(prefix_arg, out_arg):
    prefix, out = Path(prefix_arg), Path(out_arg)
    out.mkdir(parents=True, exist_ok=True)
    inventory = []
    for path in sorted(prefix.rglob("*")):
        rel = path.relative_to(prefix).as_posix()
        info = path.lstat()
        if stat.S_ISLNK(info.st_mode):
            raise SystemExit(f"symlink in prefix is not supported: {rel}")
        if stat.S_ISREG(info.st_mode):
            inventory.append({"path": rel, "size": info.st_size,
                              "mode": oct(stat.S_IMODE(info.st_mode) & 0o755 | 0o644),
                              "sha256": hashlib.sha256(path.read_bytes()).hexdigest()})
    descriptor = {
        "schema": SCHEMA,
        "tool_sha": os.environ["TOOL_SHA"],
        "tool_repository": os.environ["TOOL_REPOSITORY"],
        "repository": os.environ["GITHUB_REPOSITORY"],
        "workflow_ref": os.environ["WORKFLOW_REF"],
        "workflow_sha": os.environ["WORKFLOW_SHA"],
        "job_workflow_sha": os.environ.get("JOB_WORKFLOW_SHA", ""),
        "run_id": os.environ["GITHUB_RUN_ID"],
        "run_attempt": os.environ["GITHUB_RUN_ATTEMPT"],
        "runner_image": os.environ.get("ImageVersion", "unknown"),
        "envelope": envelope(),
        "files": inventory,
        "bytes": sum(f["size"] for f in inventory),
    }
    descriptor_bytes = (json.dumps(descriptor, indent=2, sort_keys=True) + "\n").encode()
    (out / "descriptor.json").write_bytes(descriptor_bytes)
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz", format=tarfile.PAX_FORMAT) as tar:
        for item in inventory:
            data = (prefix / item["path"]).read_bytes()
            member = tarfile.TarInfo("prefix/" + item["path"])
            member.size, member.mode, member.mtime = len(data), int(item["mode"], 8), 0
            member.uid = member.gid = 0
            member.uname = member.gname = ""
            tar.addfile(member, io.BytesIO(data))
    (out / "prefix.tar.gz").write_bytes(buffer.getvalue())
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        output.write(f"bundle-sha256={hashlib.sha256(buffer.getvalue()).hexdigest()}\n")
        output.write(f"descriptor-sha256={hashlib.sha256(descriptor_bytes).hexdigest()}\n")
    print(f"{len(inventory)} files, {descriptor['bytes']} bytes, archive {len(buffer.getvalue())} bytes")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    main(*sys.argv[1:])

#!/usr/bin/env bash
# usage: llvm_apt.sh EVIDENCE_DIR PACKAGE...
# Adds the apt.llvm.org LLVM 23 repository after pinning its signing-key
# fingerprint, then installs the given packages. Shared by producer, consumer and
# CodeQL jobs so the trust anchor is written once.
set -euo pipefail
evidence=$1; shift
. /etc/os-release
sudo apt-get update -q
sudo apt-get install -y -q --no-install-recommends curl ca-certificates gnupg
curl -fsS https://apt.llvm.org/llvm-snapshot.gpg.key -o "$RUNNER_TEMP/llvm.asc"
fpr=$(gpg --batch --show-keys --with-colons "$RUNNER_TEMP/llvm.asc" | awk -F: '$1=="fpr"{print $10; exit}')
test "$fpr" = 6084F3CF814B57C1CF12EFD515CF4D18AF4F7421
sudo install -m 0644 "$RUNNER_TEMP/llvm.asc" /usr/share/keyrings/bot-llvm.asc
echo "deb [signed-by=/usr/share/keyrings/bot-llvm.asc] https://apt.llvm.org/$VERSION_CODENAME/ llvm-toolchain-$VERSION_CODENAME-23 main" \
  | sudo tee /etc/apt/sources.list.d/bot-llvm.list
sudo apt-get update -q
sudo apt-get install -y -q --no-install-recommends "$@" 2>&1 | tee "$evidence/apt.log" | tail -n 3
echo "/usr/lib/llvm-23/bin" >> "$GITHUB_PATH"

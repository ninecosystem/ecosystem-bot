#!/usr/bin/env bash
# usage: llvm_apt.sh EVIDENCE_DIR PACKAGE...
# Adds the apt.llvm.org LLVM 23 repository after pinning its signing-key
# fingerprint, then installs the given packages. Shared by producer, consumer and
# CodeQL jobs so the trust anchor is written once.
set -euo pipefail
evidence=$1; shift
. /etc/os-release
runner_apt() {
  sudo env DEBIAN_FRONTEND=noninteractive apt-get \
    -o Acquire::Retries=3 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 "$@"
}
runner_apt update -q
runner_apt install -y -q --no-install-recommends curl ca-certificates gnupg
curl -fsS --connect-timeout 15 --max-time 60 --retry 3 \
  https://apt.llvm.org/llvm-snapshot.gpg.key -o "$RUNNER_TEMP/llvm.asc"
fpr=$(gpg --batch --show-keys --with-colons "$RUNNER_TEMP/llvm.asc" | awk -F: '$1=="fpr"{print $10; exit}')
test "$fpr" = 6084F3CF814B57C1CF12EFD515CF4D18AF4F7421
sudo install -m 0644 "$RUNNER_TEMP/llvm.asc" /usr/share/keyrings/bot-llvm.asc
echo "deb [signed-by=/usr/share/keyrings/bot-llvm.asc] https://apt.llvm.org/$VERSION_CODENAME/ llvm-toolchain-$VERSION_CODENAME-23 main" \
  | sudo tee /etc/apt/sources.list.d/bot-llvm.list
runner_apt update -q
# Show progress and errors while the runner downloads the development SDKs.
runner_apt install -y -q --no-install-recommends "$@" 2>&1 | tee "$evidence/apt.log"
echo "/usr/lib/llvm-23/bin" >> "$GITHUB_PATH"
# A consumer may itself build the native tools. Resolve both SDKs from the
# same LLVM installation if it requested development packages.
llvm_dir="/usr/lib/llvm-23/lib/cmake/llvm"
clang_dir="$(dirname "$llvm_dir")/clang"
if [[ -f "$llvm_dir/LLVMConfig.cmake" && -f "$clang_dir/ClangConfig.cmake" ]]; then
  printf 'LLVM_DIR=%s\nClang_DIR=%s\n' "$llvm_dir" "$clang_dir" >> "$GITHUB_ENV"
fi
# Ubuntu runners with a second coreutils implementation expose GNU timeout
# under a prefixed name. Android process tests require GNU signal handling.
if command -v gnutimeout >/dev/null; then
  mkdir -p "$RUNNER_TEMP/gnu"
  ln -s "$(command -v gnutimeout)" "$RUNNER_TEMP/gnu/timeout"
  echo "$RUNNER_TEMP/gnu" >> "$GITHUB_PATH"
fi

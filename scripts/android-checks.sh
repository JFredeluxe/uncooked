#!/usr/bin/env bash
# Checks the parts of the Android app that are plain Java, with no phone or SDK needed.
set -eu
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
javac -d "$OUT" android/app/src/main/java/com/jfredeluxe/uncooked/Versions.java android/checks/VersionsCheck.java
java -cp "$OUT" com.jfredeluxe.uncooked.VersionsCheck

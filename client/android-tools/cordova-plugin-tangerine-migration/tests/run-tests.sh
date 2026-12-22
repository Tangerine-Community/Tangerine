#!/bin/sh
# Compiles the pure-Java gate classes with the test and runs it. Needs a JDK and openssl.
# Usage: sh tests/run-tests.sh   (from any folder)
set -e
PLUGIN_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
openssl ecparam -name prime256v1 -genkey -noout -out "$WORK/k.pem"
openssl ec -in "$WORK/k.pem" -pubout -out "$WORK/pub.pem" 2>/dev/null
printf 'TMIG1\norg.tangerinecentral.app\n%s\n*\nopenssl-1' "$(printf 'ab%.0s' $(seq 32))" > "$WORK/slip.txt"
openssl dgst -sha256 -sign "$WORK/k.pem" -out "$WORK/slip.sig" "$WORK/slip.txt"
SRC="$PLUGIN_DIR/src/android/org/tangerinecentral/migration"
javac -d "$WORK/out" "$SRC/MigrationSlip.java" "$SRC/MigrationGate.java" "$SRC/MigrationKeys.java" "$PLUGIN_DIR/tests/MigrationGateTest.java"
java -ea -cp "$WORK/out" MigrationGateTest "$WORK/slip.txt" "$WORK/slip.sig" "$WORK/pub.pem"

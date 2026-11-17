#!/bin/sh
# Stage, validate and transactionally install the Herdr layout and mods.
# Existing user files and settings are preserved; --force replaces conflicting files.
set -eu
exec node "$(dirname "$0")/install-herdr.ts" "$@"

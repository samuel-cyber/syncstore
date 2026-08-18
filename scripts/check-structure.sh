#!/usr/bin/env bash
#
# Structural guards that keep the architecture's promises mechanical rather
# than aspirational. Run as part of `npm test`.
#
#   1. DETERMINISM — src/domain must not read the wall clock or a random
#      source. Time enters through the injected Clock (src/domain/clock.ts);
#      randomness, where the demo needs it, comes from a seeded generator.
#      Without this, the Trust Score and anomaly threshold could not be
#      reproduced in a test or on stage twice in a row.
#
#   2. LAYERING — src/domain must not import the database, the services, the
#      adapters or the Next.js app. This is what makes the business logic
#      testable independently of the UI.
#
# Both are deliberately dumb greps. They cost nothing and they fail on the
# commit that introduces the problem instead of during a demo.

set -uo pipefail

status=0
domain="src/domain"

if [ ! -d "$domain" ]; then
  echo "check-determinism: $domain does not exist yet — nothing to check."
  exit 0
fi

# --- 1. determinism -----------------------------------------------------------
# clock.ts is the one permitted home for `new Date()`: it is the seam itself.
banned=$(grep -rnE '(Date\.now\(|Math\.random\(|new Date\(\))' "$domain" \
  --include='*.ts' | grep -v '^src/domain/clock.ts:' || true)

if [ -n "$banned" ]; then
  status=1
  echo "✗ determinism: src/domain must not read the wall clock or a random source."
  echo "  Inject a Clock (src/domain/clock.ts) or a seeded generator instead."
  echo "$banned" | sed 's/^/    /'
fi

# --- 2. layering --------------------------------------------------------------
leaks=$(grep -rnE "from '[^']*(src/)?(db|services|adapters|app|generated)/" "$domain" \
  --include='*.ts' || true)

if [ -n "$leaks" ]; then
  status=1
  echo "✗ layering: src/domain must not import db, services, adapters, app or generated code."
  echo "$leaks" | sed 's/^/    /'
fi

# --- 3. money ----------------------------------------------------------------
# Money is integer kobo held in bigint. A float literal in a money identifier
# is almost always a bug; parseFloat/toFixed on an amount certainly is.
float_money=$(grep -rnE '(parseFloat|Number\.parseFloat)\s*\([^)]*[Mm]inor' "$domain" \
  --include='*.ts' || true)

if [ -n "$float_money" ]; then
  status=1
  echo "✗ money: minor-unit amounts must never pass through floating point."
  echo "$float_money" | sed 's/^/    /'
fi

if [ "$status" -eq 0 ]; then
  echo "✓ structural guards: determinism, layering and money discipline hold in $domain"
fi

exit "$status"

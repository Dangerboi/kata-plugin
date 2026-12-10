# Prints the body of the `## [<v>]` section of a Keep a Changelog file: no heading, nothing from the next heading on, no link definitions.
# awk -v v=3.7.0 -f scripts/changelog-section.awk plugins/pi/CHANGELOG.md
/^## / { if (found) exit; h = $2; gsub(/[][]/, "", h); found = (h == v); next }
found && !/^\[[^]]+\]: / { print }

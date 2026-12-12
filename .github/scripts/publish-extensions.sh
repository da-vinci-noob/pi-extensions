#!/usr/bin/env bash
set -euo pipefail

if [[ $# -gt 1 || ( $# -eq 1 && "$1" != --publish ) ]]; then
	echo "Usage: $0 [--publish]" >&2
	exit 2
fi
cd "$(git rev-parse --show-toplevel)"
if [[ $# -eq 1 && -n $(git status --porcelain) ]]; then
	echo 'Publishing requires a clean checkout.' >&2
	exit 1
fi
export npm_config_registry=https://registry.npmjs.org/

# Compare against npm, not the previous push: a skipped or failed run must not lose a release.
for manifest in */package.json; do
	dir=${manifest%/*}
	name=$(node -e '
		const pkg = require("./" + process.argv[1]);
		if (Object.hasOwn(pkg, "publishConfig")) throw new Error("Unexpected publishConfig in " + process.argv[1]);
		console.log(pkg.name);
	' "$manifest")
	[[ "$name" == "@da-vinci-noob/pi-$dir" ]] || { echo "Unexpected package name in $manifest" >&2; exit 1; }
	published=$(npm view "$name@latest" version gitHead --json --prefer-online)
	read -r version commit <<< "$(node -e 'const {version, gitHead} = JSON.parse(process.argv[1]); console.log(version, gitHead)' "$published")"
	if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ || ! "$commit" =~ ^[0-9a-f]{40}$ ]] || ! git merge-base --is-ancestor "$commit" HEAD; then
		echo "Cannot determine a release baseline for $name ($version, $commit)." >&2
		exit 1
	fi
	changed=$(git diff --name-only "$commit" HEAD -- "$dir/")
	if [[ -z "$changed" ]]; then
		echo "Skip $name: unchanged since $version"
		continue
	fi
	next="${version%.*}.$(( ${version##*.} + 1 ))"
	echo "Release $name: $version -> $next"
	if [[ $# -eq 1 ]]; then
		(
			cd "$dir"
			npm version "$next" --no-git-tag-version --allow-same-version --ignore-scripts
			npm publish --access public --ignore-scripts
		)
	fi
done

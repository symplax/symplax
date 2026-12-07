#!/usr/bin/env bash
# Publish this repo's buildspec to the bucket CodeBuild reads it from.
#
# The project's source.buildspec is an S3 ARN, so this file is the live one
# rather than a copy that drifts from it. Before this, the buildspec was pasted
# inline on the project and the repo version rotted between edits; it had also
# grown to within four characters of AWS's 25600 limit for an inline spec,
# which S3 does not impose.
#
# Verifies after uploading, because a buildspec that fails to parse breaks
# every customer build and the upload itself would report success.
set -euo pipefail

BUCKET=symplax-codebuild-buildspec
KEY=buildspec.yml
HERE="$(cd "$(dirname "$0")" && pwd)"
FILE="$HERE/buildspec.codebuild.yml"

python3 -c "import sys,yaml; yaml.safe_load(open(sys.argv[1])); print('YAML parses')" "$FILE"

aws s3 cp "$FILE" "s3://$BUCKET/$KEY" --only-show-errors
echo "uploaded to s3://$BUCKET/$KEY"

TMP=$(mktemp)
aws s3 cp "s3://$BUCKET/$KEY" "$TMP" --only-show-errors
if diff -q "$FILE" "$TMP" >/dev/null; then
  echo "verified: S3 matches the repo"
else
  echo "MISMATCH between the repo and S3" >&2
  rm -f "$TMP"; exit 1
fi
rm -f "$TMP"

echo "Builds use this on their next run. No project update needed."

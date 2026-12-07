#!/usr/bin/env bash
# Builds php-8.2/8.3/8.4-laravel into symplax-base-images, on CodeBuild (x86, next
# to ECR) with a one-off buildspec, so nothing is compiled under emulation here.
# Customer builds only use these once the live buildspec says so.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
PROJECT="${CODEBUILD_PROJECT:-symplax-bk-builder}"
ECR="${BASE_IMAGES_ECR:-$(aws sts get-caller-identity --query Account --output text).dkr.ecr.us-east-1.amazonaws.com/symplax-base-images}"
DOCKERFILE_B64=$(base64 < "$HERE/php-laravel.Dockerfile" | tr -d '\n')

SPEC=$(cat <<YAML
version: 0.2
phases:
  build:
    commands:
      - |
        set -euo pipefail
        aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin ${ECR%%/*}
        mkdir -p ctx && echo "$DOCKERFILE_B64" | base64 -d > ctx/Dockerfile
        for v in 8.2 8.3 8.4; do
          echo "=== php-\$v-laravel"
          docker build --pull --build-arg ECR=$ECR --build-arg PHP=\$v -t $ECR:php-\$v-laravel ctx
          docker run --rm $ECR:php-\$v-laravel php -m | grep -i '^intl\$' >/dev/null
          docker run --rm $ECR:php-\$v-laravel php -m | grep -i '^redis\$' >/dev/null
          docker run --rm $ECR:php-\$v-laravel composer --version
          docker push $ECR:php-\$v-laravel
        done
YAML
)

ID=$(aws codebuild start-build --project-name "$PROJECT" --source-type-override NO_SOURCE \
  --buildspec-override "$SPEC" --query 'build.id' --output text)
echo "started $ID"
while :; do
  S=$(aws codebuild batch-get-builds --ids "$ID" --query 'builds[0].buildStatus' --output text)
  [ "$S" != "IN_PROGRESS" ] && break
  sleep 15
done
echo "status $S"
G=$(aws codebuild batch-get-builds --ids "$ID" --query 'builds[0].logs.[groupName,streamName]' --output text)
aws logs get-log-events --log-group-name "$(echo "$G" | cut -f1)" --log-stream-name "$(echo "$G" | cut -f2)" --limit 40 --query 'events[].message' --output text | tr '\t' '\n' | tail -25
[ "$S" = "SUCCEEDED" ]

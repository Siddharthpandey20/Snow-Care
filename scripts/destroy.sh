#!/usr/bin/env bash
# Remove every SnowCare resource created by deploy.sh.
set -euo pipefail
STACK="${STACK_NAME:-snowcare}"
REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-ap-south-1}}"
export AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION"
out() { aws cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text 2>/dev/null || true; }
empty_bucket() {  # also removes old object versions (the assets bucket is versioned)
  local b="$1"; [ -z "$b" ] || [ "$b" = "None" ] && return 0
  echo "Emptying s3://$b"
  aws s3 rm "s3://$b" --recursive >/dev/null || true
  local versions
  versions="$(aws s3api list-object-versions --bucket "$b" --output json --query '{Objects: [].concat(Versions[], DeleteMarkers[])[].{Key:Key,VersionId:VersionId}}' 2>/dev/null || echo '')"
  if echo "$versions" | grep -q VersionId; then
    aws s3api delete-objects --bucket "$b" --delete "$versions" >/dev/null || true
  fi
}
empty_bucket "$(out WebBucketName)"
empty_bucket "$(out AssetsBucketName)"
aws cloudformation delete-stack --stack-name "$STACK"
echo "Waiting for stack deletion..."
aws cloudformation wait stack-delete-complete --stack-name "$STACK"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
echo "Stack deleted. The artifact bucket snowcare-artifacts-$ACCOUNT-$REGION is kept; remove it with:"
echo "  aws s3 rb s3://snowcare-artifacts-$ACCOUNT-$REGION --force"

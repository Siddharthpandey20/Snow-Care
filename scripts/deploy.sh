#!/usr/bin/env bash
# One-command deploy of SnowCare to AWS.
#   Requirements: AWS CLI v2 with credentials, Python 3.11+, Node 20+.
#   Usage: scripts/deploy.sh            (defaults: stack "snowcare", region ap-south-1)
#          STACK_NAME=snowcare-dev AWS_REGION=us-east-1 scripts/deploy.sh
#          AUTH_MODE=cognito scripts/deploy.sh   (optional sign-in with operator/field roles; see docs/AUTH.md)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STACK="${STACK_NAME:-snowcare}"
REGION="${AWS_REGION:-${AWS_DEFAULT_REGION:-ap-south-1}}"
export AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION"

command -v aws >/dev/null || { echo "AWS CLI v2 is required"; exit 1; }
command -v npm >/dev/null || { echo "Node.js/npm is required"; exit 1; }
ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
ARTIFACTS="${ARTIFACT_BUCKET:-snowcare-artifacts-$ACCOUNT-$REGION}"
echo "==> Deploying stack '$STACK' to account $ACCOUNT in $REGION"

echo "==> 1/6 Building Lambda package"
bash "$ROOT/scripts/build_lambda.sh"

echo "==> 2/6 Ensuring artifact bucket s3://$ARTIFACTS"
if ! aws s3api head-bucket --bucket "$ARTIFACTS" 2>/dev/null; then
  if [ "$REGION" = "us-east-1" ]; then
    aws s3api create-bucket --bucket "$ARTIFACTS" >/dev/null
  else
    aws s3api create-bucket --bucket "$ARTIFACTS" --create-bucket-configuration LocationConstraint="$REGION" >/dev/null
  fi
  aws s3api put-public-access-block --bucket "$ARTIFACTS" --public-access-block-configuration \
    BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
fi

STATUS="$(aws cloudformation describe-stacks --stack-name "$STACK" --query 'Stacks[0].StackStatus' --output text 2>/dev/null || echo NONE)"
case "$STATUS" in
  ROLLBACK_COMPLETE)
    echo "Stack '$STACK' is in ROLLBACK_COMPLETE (a failed first deploy) and cannot be updated."
    echo "Inspect the failure in the CloudFormation console, then remove it with:"
    echo "  aws cloudformation delete-stack --stack-name $STACK && aws cloudformation wait stack-delete-complete --stack-name $STACK"
    echo "and run this script again. Nothing was changed."
    exit 1 ;;
  *_IN_PROGRESS)
    echo "Stack '$STACK' is busy ($STATUS). Wait for it to finish, then run this script again."
    exit 1 ;;
esac

echo "==> 3/6 Packaging and deploying CloudFormation (SAM transform)"
mkdir -p "$ROOT/build"
aws cloudformation package --template-file "$ROOT/infra/template.yaml" \
  --s3-bucket "$ARTIFACTS" --s3-prefix "$STACK" --output-template-file "$ROOT/build/packaged.yaml" >/dev/null
aws cloudformation deploy --template-file "$ROOT/build/packaged.yaml" --stack-name "$STACK" \
  --capabilities CAPABILITY_IAM CAPABILITY_AUTO_EXPAND --no-fail-on-empty-changeset \
  --parameter-overrides "CorsOrigins=${CORS_ORIGINS:-*}" "AuthMode=${AUTH_MODE:-none}"

out() { aws cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
WEB_URL="$(out WebsiteUrl)"; API_URL="$(out ApiUrl)"; WEB_BUCKET="$(out WebBucketName)"
ASSETS="$(out AssetsBucketName)"; DIST="$(out DistributionId)"

echo "==> 4/6 Uploading scenario assets to s3://$ASSETS/scenarios/"
aws s3 sync "$ROOT/backend/src/snowcare/data/scenarios" "s3://$ASSETS/scenarios/" --delete --exclude "*" --include "*.json"

echo "==> 5/6 Building and uploading the web app"
( cd "$ROOT/frontend" && npm ci --no-audit --no-fund && VITE_API_BASE="" npm run build )
# Only content-hashed bundles under assets/ are immutable. The shell, service worker,
# manifest, icons and bundled offline data must revalidate so updates reach devices.
aws s3 sync "$ROOT/frontend/dist" "s3://$WEB_BUCKET" --delete --exclude "assets/*" --cache-control "no-cache"
aws s3 sync "$ROOT/frontend/dist/assets" "s3://$WEB_BUCKET/assets" --delete \
  --cache-control "public,max-age=31536000,immutable"

echo "==> 6/6 Invalidating CloudFront cache"
aws cloudfront create-invalidation --distribution-id "$DIST" --paths "/*" >/dev/null

cat <<MSG

SnowCare deployed.
  Web app : $WEB_URL      (CloudFront can take ~5 minutes to propagate on first deploy)
  API     : $API_URL
Smoke test:
  python3 scripts/smoke.py $WEB_URL
MSG
if [ "${AUTH_MODE:-none}" = "cognito" ]; then
  echo "Sign-in is on. User pool: $(out UserPoolId). Create accounts as described in docs/AUTH.md."
fi

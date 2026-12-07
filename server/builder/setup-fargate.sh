#!/bin/bash
# ─────────────────────────────────────────────────────────────────────────────
# Symplax Fargate Build Infrastructure, One-time Setup Script
#
# Run this ONCE to provision everything needed for isolated Fargate builds.
# All commands are idempotent, safe to re-run.
#
# Prerequisites:
#   • AWS CLI v2 installed and configured (aws configure)
#   • Docker installed and running (for building the builder image)
#   • You must be in the server/builder/ directory when running this
#
# Usage:
#   cd server/builder
#   chmod +x setup-fargate.sh
#   ./setup-fargate.sh
#
# After running, add the printed env vars to your EC2 server's .env file
# and restart the API: docker compose up -d --force-recreate symplax-api
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

# ── Configuration, edit these if needed ─────────────────────────────────────
REGION="${AWS_DEFAULT_REGION:-us-east-1}"
CLUSTER_NAME="symplax-builders"
BUILDER_REPO_NAME="symplax-builder"
TASK_FAMILY="symplax-builder"
TASK_ROLE_NAME="symplax-builder-task-role"
EXEC_ROLE_NAME="symplax-builder-exec-role"
SG_NAME="symplax-builder-sg"
# CPU and memory for each build container
# 1 vCPU / 2 GB is enough for most apps; bump to 2048/4096 for heavy builds
TASK_CPU="1024"   # 1 vCPU
TASK_MEM="2048"   # 2 GB

# ── Resolve account ID and ECR registry ──────────────────────────────────────
echo "▶ Resolving AWS account..."
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
ECR_REGISTRY="${ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com"
BUILDER_IMAGE_URI="${ECR_REGISTRY}/${BUILDER_REPO_NAME}:latest"

echo "  Account:  ${ACCOUNT_ID}"
echo "  Region:   ${REGION}"
echo "  Registry: ${ECR_REGISTRY}"
echo ""

# ── 1. ECS Cluster ───────────────────────────────────────────────────────────
echo "▶ Creating ECS cluster: ${CLUSTER_NAME}"
aws ecs create-cluster \
  --cluster-name "${CLUSTER_NAME}" \
  --capacity-providers FARGATE FARGATE_SPOT \
  --default-capacity-provider-strategy \
    capacityProvider=FARGATE,weight=1 \
  --region "${REGION}" \
  --output text --query 'cluster.clusterArn' \
  2>/dev/null || echo "  (cluster already exists — skipping)"
echo ""

# ── 2. ECR Repository for builder image ──────────────────────────────────────
echo "▶ Creating ECR repo: ${BUILDER_REPO_NAME}"
aws ecr create-repository \
  --repository-name "${BUILDER_REPO_NAME}" \
  --image-scanning-configuration scanOnPush=false \
  --region "${REGION}" \
  --output text --query 'repository.repositoryUri' \
  2>/dev/null || echo "  (repo already exists — skipping)"
echo ""

# ── 3. IAM Task Execution Role ────────────────────────────────────────────────
# This role allows ECS to pull the image from ECR and write CloudWatch logs.
echo "▶ Creating IAM task execution role: ${EXEC_ROLE_NAME}"

TRUST_POLICY='{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Service": "ecs-tasks.amazonaws.com" },
    "Action": "sts:AssumeRole"
  }]
}'

aws iam create-role \
  --role-name "${EXEC_ROLE_NAME}" \
  --assume-role-policy-document "${TRUST_POLICY}" \
  --output text --query 'Role.Arn' \
  2>/dev/null || echo "  (role already exists — skipping)"

aws iam attach-role-policy \
  --role-name "${EXEC_ROLE_NAME}" \
  --policy-arn "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy" \
  2>/dev/null || true

EXEC_ROLE_ARN="arn:aws:iam::${ACCOUNT_ID}:role/${EXEC_ROLE_NAME}"
echo "  Exec role ARN: ${EXEC_ROLE_ARN}"
echo ""

# ── 4. IAM Task Role ─────────────────────────────────────────────────────────
# This role is assumed by the running container, it needs ECR push access.
echo "▶ Creating IAM task role: ${TASK_ROLE_NAME}"

aws iam create-role \
  --role-name "${TASK_ROLE_NAME}" \
  --assume-role-policy-document "${TRUST_POLICY}" \
  --output text --query 'Role.Arn' \
  2>/dev/null || echo "  (role already exists — skipping)"

# Inline policy: ECR full access + ECR token (needed to push built images)
TASK_POLICY='{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ECRAuth",
      "Effect": "Allow",
      "Action": ["ecr:GetAuthorizationToken"],
      "Resource": "*"
    },
    {
      "Sid": "ECRReadWrite",
      "Effect": "Allow",
      "Action": [
        "ecr:BatchCheckLayerAvailability",
        "ecr:GetDownloadUrlForLayer",
        "ecr:GetRepositoryPolicy",
        "ecr:DescribeRepositories",
        "ecr:ListImages",
        "ecr:DescribeImages",
        "ecr:BatchGetImage",
        "ecr:InitiateLayerUpload",
        "ecr:UploadLayerPart",
        "ecr:CompleteLayerUpload",
        "ecr:PutImage",
        "ecr:CreateRepository"
      ],
      "Resource": "*"
    }
  ]
}'

aws iam put-role-policy \
  --role-name "${TASK_ROLE_NAME}" \
  --policy-name "symplax-builder-ecr-policy" \
  --policy-document "${TASK_POLICY}" \
  2>/dev/null || true

TASK_ROLE_ARN="arn:aws:iam::${ACCOUNT_ID}:role/${TASK_ROLE_NAME}"
echo "  Task role ARN: ${TASK_ROLE_ARN}"
echo ""

# ── 5. Security Group ─────────────────────────────────────────────────────────
# Fargate tasks only need OUTBOUND internet access (to clone GitHub, push ECR,
# call the Symplax API). No inbound rules required.
echo "▶ Creating security group: ${SG_NAME}"

# Use the default VPC
DEFAULT_VPC_ID=$(aws ec2 describe-vpcs \
  --filters "Name=isDefault,Values=true" \
  --query 'Vpcs[0].VpcId' \
  --output text \
  --region "${REGION}")

echo "  Using VPC: ${DEFAULT_VPC_ID}"

SG_ID=$(aws ec2 describe-security-groups \
  --filters "Name=group-name,Values=${SG_NAME}" "Name=vpc-id,Values=${DEFAULT_VPC_ID}" \
  --query 'SecurityGroups[0].GroupId' \
  --output text \
  --region "${REGION}" 2>/dev/null || echo "None")

if [ "${SG_ID}" = "None" ] || [ -z "${SG_ID}" ]; then
  SG_ID=$(aws ec2 create-security-group \
    --group-name "${SG_NAME}" \
    --description "Symplax Fargate builder - outbound only" \
    --vpc-id "${DEFAULT_VPC_ID}" \
    --query 'GroupId' \
    --output text \
    --region "${REGION}")
  echo "  Created: ${SG_ID}"

  # Allow all outbound (clone GitHub, push ECR, POST to Symplax API)
  aws ec2 authorize-security-group-egress \
    --group-id "${SG_ID}" \
    --protocol -1 \
    --port -1 \
    --cidr 0.0.0.0/0 \
    --region "${REGION}" \
    2>/dev/null || true
else
  echo "  Already exists: ${SG_ID}"
fi
echo ""

# ── 6. Discover public subnets ────────────────────────────────────────────────
echo "▶ Discovering public subnets in default VPC..."
SUBNET_IDS=$(aws ec2 describe-subnets \
  --filters \
    "Name=vpc-id,Values=${DEFAULT_VPC_ID}" \
    "Name=map-public-ip-on-launch,Values=true" \
  --query 'Subnets[*].SubnetId' \
  --output text \
  --region "${REGION}" | tr '\t' ',')

if [ -z "${SUBNET_IDS}" ]; then
  # Fallback: grab any subnets in the default VPC
  SUBNET_IDS=$(aws ec2 describe-subnets \
    --filters "Name=vpc-id,Values=${DEFAULT_VPC_ID}" \
    --query 'Subnets[*].SubnetId' \
    --output text \
    --region "${REGION}" | tr '\t' ',' | cut -d, -f1,2)
fi

echo "  Subnets: ${SUBNET_IDS}"
echo ""

# ── 7. Build and push the builder Docker image ────────────────────────────────
echo "▶ Building Symplax builder image..."
echo "  This takes ~5 minutes on first build (Kaniko + nixpacks + AWS CLI)."
echo ""

# Authenticate Docker to ECR
aws ecr get-login-password --region "${REGION}" \
  | docker login --username AWS --password-stdin "${ECR_REGISTRY}"

# Build from current directory (should be server/builder/)
docker build \
  --platform linux/amd64 \
  -t "${BUILDER_IMAGE_URI}" \
  .

echo ""
echo "▶ Pushing builder image to ECR..."
docker push "${BUILDER_IMAGE_URI}"
echo ""

# ── 8. Register ECS Task Definition ──────────────────────────────────────────
echo "▶ Registering ECS task definition: ${TASK_FAMILY}"

TASK_DEF=$(cat <<EOF
{
  "family": "${TASK_FAMILY}",
  "networkMode": "awsvpc",
  "requiresCompatibilities": ["FARGATE"],
  "cpu": "${TASK_CPU}",
  "memory": "${TASK_MEM}",
  "executionRoleArn": "${EXEC_ROLE_ARN}",
  "taskRoleArn": "${TASK_ROLE_ARN}",
  "containerDefinitions": [
    {
      "name": "builder",
      "image": "${BUILDER_IMAGE_URI}",
      "essential": true,
      "environment": [],
      "logConfiguration": {
        "logDriver": "awslogs",
        "options": {
          "awslogs-group": "/ecs/symplax-builder",
          "awslogs-region": "${REGION}",
          "awslogs-stream-prefix": "ecs",
          "awslogs-create-group": "true"
        }
      }
    }
  ]
}
EOF
)

TASK_DEF_ARN=$(aws ecs register-task-definition \
  --cli-input-json "${TASK_DEF}" \
  --query 'taskDefinition.taskDefinitionArn' \
  --output text \
  --region "${REGION}")

echo "  Registered: ${TASK_DEF_ARN}"
echo ""

# ── Done, print env vars ─────────────────────────────────────────────────────
echo "════════════════════════════════════════════════════════════"
echo "✅  Fargate build infrastructure is ready!"
echo ""
echo "Add these env vars to your EC2 server's .env file:"
echo ""
echo "ECS_CLUSTER_NAME=${CLUSTER_NAME}"
echo "ECS_TASK_DEFINITION=${TASK_FAMILY}"
echo "FARGATE_SUBNET_IDS=${SUBNET_IDS}"
echo "FARGATE_SECURITY_GROUP_ID=${SG_ID}"
echo "SYMPLAX_API_URL=https://YOUR_API_DOMAIN_HERE"
echo ""
echo "Then restart the API:"
echo "  docker compose up -d --force-recreate symplax-api"
echo "════════════════════════════════════════════════════════════"

# ── Update builder image later ────────────────────────────────────────────────
# To push a new version of the builder image (e.g. after editing entrypoint.sh):
#
#   aws ecr get-login-password --region ${REGION} \
#     | docker login --username AWS --password-stdin ${ECR_REGISTRY}
#   docker build --platform linux/amd64 -t ${BUILDER_IMAGE_URI} .
#   docker push ${BUILDER_IMAGE_URI}
#
# The task definition always uses :latest so no re-registration needed.

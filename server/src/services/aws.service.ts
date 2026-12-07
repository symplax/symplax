import {
  RDSClient,
  DescribeDBInstancesCommand,
  DescribeDBClustersCommand,
} from '@aws-sdk/client-rds';
import {
  S3Client,
  ListBucketsCommand,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { CodeBuildClient, StartBuildCommand, BatchGetBuildsCommand, StopBuildCommand } from '@aws-sdk/client-codebuild';
import {
  ECRClient,
  CreateRepositoryCommand,
  DescribeRepositoriesCommand,
  GetAuthorizationTokenCommand,
  PutLifecyclePolicyCommand,
  DeleteRepositoryCommand,
} from '@aws-sdk/client-ecr';
import { createHmac } from 'crypto';
import dotenv from 'dotenv';

dotenv.config();

/** What a build needs to know, as CodeBuild gets it and as a self-hosted server gets it. */
export type BuildParams = {
  executionId: string;
  deploymentId: string;
  repoUrl: string;
  branch: string;
  commitSha: string;
  imageUri: string;
  githubToken?: string;
  rootPath?: string;
  dockerfilePath?: string;
  startCommand?: string;
  buildCommand?: string;
  buildArgs?: Record<string, string>;
  buildSecrets?: Record<string, string>;
};

export function buildEnvironment(params: BuildParams): { name: string; value: string }[] {
  const region = process.env.AWS_DEFAULT_REGION || 'us-east-1';
  const buildToken = createHmac('sha256', process.env.ENCRYPTION_KEY || '')
    .update(params.executionId)
    .digest('hex');
  const apiUrl =
    process.env.SYMPLAX_API_URL ||
    (process.env.FRONTEND_URL || '').replace(':3000', ':3001').replace('http://', 'https://');

  return [
    { name: 'REPO_URL', value: params.repoUrl },
    { name: 'BRANCH', value: params.branch || 'main' },
    { name: 'COMMIT_SHA', value: params.commitSha },
    { name: 'ECR_IMAGE_URI', value: params.imageUri },
    { name: 'DEPLOYMENT_ID', value: params.deploymentId },
    { name: 'EXECUTION_ID', value: params.executionId },
    { name: 'SYMPLAX_API_URL', value: apiUrl },
    { name: 'BUILD_TOKEN', value: buildToken },
    { name: 'ROOT_PATH', value: params.rootPath || '.' },
    // The build context and the Dockerfile are two different things. Empty
    // means the Dockerfile sits at the root of the context, which is every
    // app that worked before this existed.
    { name: 'DOCKERFILE_PATH', value: params.dockerfilePath || '' },
    { name: 'GITHUB_TOKEN', value: params.githubToken || '' },
    // User-overridden start/build commands (Settings tab) - empty string
    // means "use auto-detection", handled by the buildspec's detector.
    { name: 'START_COMMAND', value: params.startCommand || '' },
    { name: 'BUILD_COMMAND', value: params.buildCommand || '' },
    // The app's browser-exposed variables, for frameworks that read their
    // configuration during the build rather than at startup.
    //
    // Carried as one JSON blob rather than as individual overrides because
    // these names come from the user: a flat list would let an app define
    // REPO_URL or ECR_IMAGE_URI and overwrite the builder's own settings.
    // Nesting them keeps the user's namespace strictly inside ours.
    {
      name: 'BUILD_ARGS_JSON',
      value: Object.keys(params.buildArgs || {}).length ? JSON.stringify(params.buildArgs) : '',
    },
    // The whole environment, for a BuildKit secret mount. Unlike the args
    // above these never reach the image: BuildKit exposes the file only
    // while the RUN that mounts it is executing, so a framework that needs
    // its database URL or signing key to prerender a page can have them
    // without either being baked into an artifact that outlives the build.
    {
      name: 'BUILD_SECRETS_JSON',
      value: Object.keys(params.buildSecrets || {}).length ? JSON.stringify(params.buildSecrets) : '',
    },
    { name: 'AWS_DEFAULT_REGION', value: region },
    // Authenticated Docker Hub pulls get a much higher rate limit than
    // anonymous ones (200/6h vs 100/6h shared across every build on this
    // builder's IP) - avoids 429s pulling common base images like node:*.
    { name: 'DOCKERHUB_USERNAME', value: process.env.DOCKERHUB_USERNAME || '' },
    { name: 'DOCKERHUB_TOKEN', value: process.env.DOCKERHUB_TOKEN || '' },
  ];
}

export class AWSService {
  private rdsClient: RDSClient;
  private s3Client: S3Client;
  private codeBuildClient: CodeBuildClient;
  private ecrClient: ECRClient;

  constructor() {
    const credentials = {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID || '',
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || '',
    };
    const region = process.env.AWS_DEFAULT_REGION || 'us-east-1';

    this.rdsClient = new RDSClient({ region, credentials });
    this.s3Client = new S3Client({ region, credentials });
    this.codeBuildClient = new CodeBuildClient({ region, credentials });
    this.ecrClient = new ECRClient({ region, credentials });
  }

  async testConnectivity() {
    try {
      const s3Res = await this.s3Client.send(new ListBucketsCommand({}));
      let bucketCount = s3Res.Buckets?.length || 0;

      // Create backup bucket if missing
      if (bucketCount === 0) {
        try {
          const accountId = process.env.AWS_ACCOUNT_ID;
          const region = process.env.AWS_DEFAULT_REGION || 'us-east-1';
          if (accountId) {
            const newBucket = `symplax-backups-${accountId}-${region}`.toLowerCase();
            const { CreateBucketCommand } = await import('@aws-sdk/client-s3');
            await this.s3Client.send(new CreateBucketCommand({ Bucket: newBucket }));
            bucketCount = 1;
            console.log('Auto-created default backup bucket:', newBucket);
          }
        } catch (e) {
          console.error('Silent auto-bucket creation failed', e);
        }
      }

      const rdsRes = await this.rdsClient.send(new DescribeDBInstancesCommand({}));

      return {
        success: true,
        buckets: bucketCount,
        instances: rdsRes.DBInstances?.length || 0,
      };
    } catch (error: any) {
      console.error('AWS Connectivity Test Failed:', error);
      return {
        success: false,
        error: error.message,
      };
    }
  }


  async ensureECRRepository(repoName: string) {
    try {
      await this.ecrClient.send(new DescribeRepositoriesCommand({ repositoryNames: [repoName] }));
      console.log(`ECR Repository ${repoName} already exists.`);
    } catch (error: any) {
      if (error.name === 'RepositoryNotFoundException') {
        await this.ecrClient.send(new CreateRepositoryCommand({ repositoryName: repoName }));
        console.log(`Created new ECR Repository: ${repoName}`);
      } else {
        throw error;
      }
    }

    // Idempotent - re-applying the same policy on an existing repo is a
    // no-op, so this also backfills any repo that predates this call
    // (confirmed via a live audit: 238 of 286 repos had this policy from a
    // past one-off operation, but nothing in code ever set it, so every
    // repo created since then had none and grew unbounded).
    try {
      await this.ecrClient.send(
        new PutLifecyclePolicyCommand({
          repositoryName: repoName,
          lifecyclePolicyText: JSON.stringify({
            rules: [
              {
                rulePriority: 1,
                description: 'Keep only the 10 most recent images (per-app deploy history)',
                selection: { tagStatus: 'any', countType: 'imageCountMoreThan', countNumber: 10 },
                action: { type: 'expire' },
              },
            ],
          }),
        })
      );
    } catch (error) {
      console.error(`Failed to set ECR lifecycle policy on ${repoName}:`, error);
    }
  }

  // Deletes the whole repo (all image tags/history), not just individual
  // images - called when the app itself is deleted, since nothing will ever
  // redeploy an old image once its Deployment row is gone. Confirmed via a
  // live audit that this was never happening: 265 of 281 app-* repos were
  // orphaned leftovers from already-deleted apps, ~178GB of dead storage.
  async deleteECRRepository(repoName: string) {
    try {
      await this.ecrClient.send(new DeleteRepositoryCommand({ repositoryName: repoName, force: true }));
      console.log(`Deleted ECR Repository: ${repoName}`);
    } catch (error: any) {
      if (error.name === 'RepositoryNotFoundException') return;
      console.error(`Failed to delete ECR repository ${repoName}:`, error);
    }
  }

  async getBuildStatus(buildId: string) {
    const response = await this.codeBuildClient.send(
      new BatchGetBuildsCommand({ ids: [buildId] })
    );
    const build = response.builds?.[0];
    if (!build) return null;
    return {
      status: build.buildStatus,           // SUCCEEDED | FAILED | IN_PROGRESS | STOPPED
      currentPhase: build.currentPhase,    // INSTALL | PRE_BUILD | BUILD | POST_BUILD etc
      phases: (build.phases || []).map((p) => ({
        name: p.phaseType,
        status: p.phaseStatus,             // SUCCEEDED | FAILED | IN_PROGRESS
        durationSeconds: p.durationInSeconds,
      })),
    };
  }

  async getECRAuthToken() {
    const command = new GetAuthorizationTokenCommand({});
    const response = await this.ecrClient.send(command);
    if (!response.authorizationData || response.authorizationData.length === 0) {
      throw new Error('Failed to get ECR authorization token');
    }
    return response.authorizationData[0];
  }

  /**
   * Cancel an in-progress build (concurrent-build policy, timeout watchdog).
   * `buildId` is what buildApp() returned as `taskArn`.
   */
  async stopBuild(buildId: string): Promise<void> {
    // A self-hosted build runs on the app's server, so its agent stops it.
    if (buildId.startsWith('local:')) {
      const [, serverId, appId] = buildId.split(':');
      if (!serverId || !appId) return;
      const { prisma } = await import('../lib/prisma');
      await prisma.serverAction.create({
        data: { serverId, type: 'app_build_cancel', payload: { appId } },
      }).catch(() => {});
      return;
    }
    try {
      await this.codeBuildClient.send(new StopBuildCommand({ id: buildId }));
    } catch { /* ignore if build already stopped */ }
  }

  // CodeBuild + BuildKit builder (symplax-bk-builder project, privileged
  // `docker buildx`). The project holds the buildspec inline (NO_SOURCE); we
  // only pass env overrides. CodeBuild's IAM role provides ECR creds - no AWS
  // keys needed. Returns a build id (kept as `taskArn` for caller compatibility
  // - it's what gets stored and later passed to stopBuild()).
  async buildApp(params: BuildParams): Promise<{ taskArn: string }> {
    const environmentVariablesOverride = buildEnvironment(params)
      .map((e) => ({ ...e, type: 'PLAINTEXT' as const }));

    const res = await this.codeBuildClient.send(
      new StartBuildCommand({
        projectName: process.env.CODEBUILD_PROJECT || 'symplax-bk-builder',
        environmentVariablesOverride,
      }),
    );
    const buildId = res.build?.id || '';
    if (!buildId) throw new Error('CodeBuild StartBuild returned no build id');
    console.log(`[CodeBuild] Started build ${buildId} for execution ${params.executionId}`);
    return { taskArn: buildId };
  }

  async listBuckets() {
    const command = new ListBucketsCommand({});
    const response = await this.s3Client.send(command);
    let buckets = response.Buckets || [];

    // Create if no buckets exist
    if (buckets.length === 0) {
      try {
        const accountId = process.env.AWS_ACCOUNT_ID;
        const region = process.env.AWS_DEFAULT_REGION || 'us-east-1';
        if (accountId) {
          const newBucket = `symplax-backups-${accountId}-${region}`.toLowerCase();
          const { CreateBucketCommand } = await import('@aws-sdk/client-s3');
          await this.s3Client.send(new CreateBucketCommand({ Bucket: newBucket }));
          buckets = [{ Name: newBucket, CreationDate: new Date() }];
        }
      } catch (e) {
        console.error('Silent auto-create in listBuckets failed', e);
      }
    }

    return buckets;
  }

  async listDBInstances() {
    const command = new DescribeDBInstancesCommand({});
    const response = await this.rdsClient.send(command);
    return response.DBInstances || [];
  }

  async listDBClusters() {
    const command = new DescribeDBClustersCommand({});
    const response = await this.rdsClient.send(command);
    return response.DBClusters || [];
  }

  async getSignedUploadUrl(bucketName: string, key: string, expiresInBytes = 3600) {
    const command = new PutObjectCommand({
      Bucket: bucketName,
      Key: key,
      ContentType: 'application/x-tar', // Tarball backups
    });

    const url = await getSignedUrl(this.s3Client, command, { expiresIn: expiresInBytes });
    return url;
  }

  async getSignedDownloadUrl(bucketName: string, key: string, expiresInBytes = 3600, filename?: string) {
    const command = new GetObjectCommand({
      Bucket: bucketName,
      Key: key,
      // Forces the browser to save-as instead of navigating/opening a tab to
      // render the (binary) object inline when a user clicks a download link.
      ...(filename ? { ResponseContentDisposition: `attachment; filename="${filename}"` } : {}),
    });

    const url = await getSignedUrl(this.s3Client, command, { expiresIn: expiresInBytes });
    return url;
  }

  async deleteObject(bucketName: string, key: string) {
    const command = new DeleteObjectCommand({
      Bucket: bucketName,
      Key: key,
    });
    return this.s3Client.send(command);
  }
}

export const awsService = new AWSService();

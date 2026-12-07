import { prisma } from '../lib/prisma';

// Phase timeouts (ms)
const PHASE_TIMEOUTS = {
  PRECHECK: 10_000,
  SHADOW_START: 60_000,
  SWITCH_PROXY: 20_000,
  RETIRE_ORIGINAL: 10_000,
};

type ConversionState =
  | 'PRECHECK'
  | 'SHADOW_START'
  | 'HEALTHCHECK'
  | 'SWITCH_PROXY'
  | 'RETIRE_ORIGINAL'
  | 'COMPLETE'
  | 'FAILED';

export class ConversionService {
  /** Run preflight check only */
  static async runPreflight(serverId: string, deploymentId: string) {
    const deployment = await this.getDeployment(serverId, deploymentId);

    if (!deployment.externalOrigin) {
      throw new Error('Only adopted (external) containers can be converted.');
    }

    if (deployment.isConversionLocked) {
      throw new Error('A conversion is already in progress for this container.');
    }

    const adoptionData = deployment.adoptionData as any;
    if (!adoptionData?.name) {
      throw new Error('Missing container metadata. Please re-adopt the container.');
    }

    const action = await prisma.serverAction.create({
      data: {
        serverId,
        type: 'container_preflight_check',
        payload: { containerName: adoptionData.name },
        status: 'pending',
      },
    });

    return { actionId: action.id };
  }

  /** Reclaim container already on network */
  static async reclaimToManaged(serverId: string, deploymentId: string) {
    const deployment = await this.getDeployment(serverId, deploymentId);

    if (!deployment.externalOrigin) {
      throw new Error('Only adopted (external) containers can be reclaimed.');
    }

    const adoptionData = deployment.adoptionData as any;

    await prisma.deployment.update({
      where: { id: deploymentId },
      data: {
        conversionState: 'COMPLETE',
        conversionError: null,
        originType: 'converted',
        isManaged: true,
        originalContainerName: adoptionData?.name || deployment.name,
        backupImageTag: adoptionData?.image || null,
      },
    });

    return { reclaimed: true };
  }

  /** Full conversion flow */
  static async convertToManaged(serverId: string, deploymentId: string) {
    const deployment = await this.getDeployment(serverId, deploymentId);

    if (!deployment.externalOrigin) {
      throw new Error('Only adopted (external) containers can be converted.');
    }

    if (deployment.isConversionLocked) {
      throw new Error('A conversion is already in progress.');
    }

    const adoptionData = deployment.adoptionData as any;
    if (!adoptionData?.name) {
      throw new Error('Missing container metadata.');
    }

    // Lock the deployment
    await prisma.deployment.update({
      where: { id: deploymentId },
      data: {
        isConversionLocked: true,
        conversionState: 'PRECHECK',
        conversionError: null,
      },
    });

    // Run async state machine
    this.executeStateMachine(serverId, deploymentId, adoptionData).catch((err) => {
      console.error('Conversion state machine crashed:', err);
    });

    return { started: true };
  }

  // State Machine

  private static async executeStateMachine(
    serverId: string,
    deploymentId: string,
    adoptionData: any
  ) {
    try {
      // Preflight
      await this.transitionState(deploymentId, 'PRECHECK');
      const preflightResult = await this.executeAction(
        serverId,
        'container_preflight_check',
        { containerName: adoptionData.name },
        PHASE_TIMEOUTS.PRECHECK
      );

      if (!preflightResult?.ready) {
        const blockers = preflightResult?.blockers?.join('; ') || 'Unknown blockers';
        throw new Error(`Preflight failed: ${blockers}`);
      }

      // Save backup image
      await prisma.deployment.update({
        where: { id: deploymentId },
        data: { backupImageTag: preflightResult.image },
      });


      await this.transitionState(deploymentId, 'SHADOW_START');

      // Build env variables
      const shadowResult = await this.executeAction(
        serverId,
        'container_shadow_start',
        {
          deploymentId,
          originalContainerName: adoptionData.name,
          image: preflightResult.image,
          envVars: {}, // We don't have values , agent copies from inspect
          mounts: preflightResult.mounts || [],
          appPort: this.extractPort(preflightResult.ports),
        },
        PHASE_TIMEOUTS.SHADOW_START
      );

      if (!shadowResult?.healthy) {
        throw new Error('Shadow container health check failed.');
      }

      // Switch Proxy
      const deployment = await prisma.deployment.findUnique({
        where: { id: deploymentId },
        select: { domain: true, port: true },
      });

      await this.transitionState(deploymentId, 'SWITCH_PROXY');
      const switchResult = await this.executeAction(
        serverId,
        'container_switch_proxy',
        {
          deploymentId,
          shadowName: shadowResult.shadowName,
          domain: deployment?.domain,
          appPort: deployment?.port || this.extractPort(preflightResult.ports),
        },
        PHASE_TIMEOUTS.SWITCH_PROXY
      );

      if (!switchResult?.switched) {
        throw new Error('Proxy switch verification failed.');
      }


      await this.transitionState(deploymentId, 'RETIRE_ORIGINAL');
      await this.executeAction(
        serverId,
        'container_retire_original',
        {
          originalContainerName: adoptionData.name,
          deploymentId,
        },
        PHASE_TIMEOUTS.RETIRE_ORIGINAL
      );

      await prisma.deployment.update({
        where: { id: deploymentId },
        data: {
          conversionState: 'COMPLETE',
          isConversionLocked: false,
          originType: 'converted',
          isManaged: true,
          originalContainerName: adoptionData.name,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error(`Conversion failed for ${deploymentId}:`, message);
      await prisma.deployment.update({
        where: { id: deploymentId },
        data: {
          conversionState: 'FAILED',
          conversionError: message,
          isConversionLocked: false,
        },
      });
    }
  }

  // Helpers

  private static async transitionState(deploymentId: string, state: ConversionState) {
    await prisma.deployment.update({
      where: { id: deploymentId },
      data: { conversionState: state },
    });
  }

  private static async executeAction(
    serverId: string,
    type: string,
    payload: any,
    timeoutMs: number
  ): Promise<any> {
    const action = await prisma.serverAction.create({
      data: {
        serverId,
        type,
        payload,
        status: 'pending',
      },
    });

    // Poll with timeout
    const deadline = Date.now() + timeoutMs;
    const pollInterval = 1000;

    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, pollInterval));

      const current = await prisma.serverAction.findUnique({
        where: { id: action.id },
        select: { status: true, result: true },
      });

      if (!current) throw new Error(`Action ${action.id} disappeared.`);

      if (current.status === 'completed') {
        return current.result;
      }

      if (current.status === 'failed') {
        const msg = (current.result as any)?.message || 'Action failed';
        throw new Error(msg);
      }
    }

    await prisma.serverAction.update({
      where: { id: action.id },
      data: { status: 'failed', result: { message: 'Phase timed out' } },
    });
    throw new Error(`Phase ${type} timed out after ${timeoutMs / 1000}s`);
  }

  private static async getDeployment(serverId: string, deploymentId: string) {
    const deployment = await prisma.deployment.findFirst({
      where: { id: deploymentId, serverId },
    });
    if (!deployment) {
      throw new Error('Deployment not found for this server.');
    }
    return deployment;
  }

  private static extractPort(ports: any[]): number {
    if (!ports || ports.length === 0) return 3000;
    const firstPort = ports[0]?.container;
    if (!firstPort) return 3000;
    // Extract port number
    const num = parseInt(firstPort.split('/')[0], 10);
    return isNaN(num) ? 3000 : num;
  }
}

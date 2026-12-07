import { PrismaClient } from '@prisma/client';
import { Socket } from 'socket.io'; // Note: Actual socket emission might happen higher up, but we'll return structured events
import { prisma } from '../lib/prisma';

export type ProductEventState =
  | 'PREPARING'
  | 'BUILDING'
  | 'PACKAGING'
  | 'DELIVERING'
  | 'REPLACING'
  | 'VERIFYING'
  | 'ROUTING'
  | 'SUCCESS'
  | 'FAILED';

interface ProductEvent {
  type: 'product_event';
  state: ProductEventState;
  message: string;
  timestamp: string;
}

export class DeploymentEventEmitter {
  public static getDefaultMessageForState(state: ProductEventState): string {
    const messages: Record<ProductEventState, string> = {
      PREPARING: 'Validating repository and environment',
      BUILDING: 'Compiling and optimizing release',
      PACKAGING: 'Finalizing application bundle',
      DELIVERING: 'Preparing application image',
      REPLACING: 'Updating container safely',
      VERIFYING: 'Verifying application health',
      ROUTING: 'Applying network routing',
      SUCCESS: 'Your application is live',
      FAILED: 'Deployment failed. Something went wrong during build.',
    };
    return messages[state] || 'Processing...';
  }

  /* * * Directly emits a structured product event for the UI narrator. */
  public static async emitProductEvent(
    executionId: string,
    state: ProductEventState,
    message?: string
  ): Promise<{ event: ProductEvent; log: any }> {
    const timestamp = new Date().toISOString();
    const event: ProductEvent = {
      type: 'product_event',
      state,
      message: message || this.getDefaultMessageForState(state),
      timestamp,
    };

    const log = await prisma.deploymentLog.create({
      data: {
        executionId,
        message: `EVENT:${state}:${event.message}`,
        level: 'info',
      },
    });

    return { event, log };
  }

  /* * * Translates a raw infrastructure log string into a structured product event if applicable. * (Kept for backward compatibility/fallback, but explicit emitProductEvent is preferred) */
  public static translateRawLogToEvent(
    rawMessage: string,
    isError: boolean = false
  ): ProductEvent | null {
    const timestamp = new Date().toISOString();

    // Fallback parsing for legacy triggers
    if (rawMessage.includes('--- Phase 1: PREPARING (Build Pipeline) ---'))
      return {
        type: 'product_event',
        state: 'PREPARING',
        message: this.getDefaultMessageForState('PREPARING'),
        timestamp,
      };
    if (rawMessage.includes('--- Phase 2: BUILDING'))
      return {
        type: 'product_event',
        state: 'BUILDING',
        message: this.getDefaultMessageForState('BUILDING'),
        timestamp,
      };
    if (rawMessage.includes('--- Phase 3: PULLING'))
      return {
        type: 'product_event',
        state: 'DELIVERING',
        message: this.getDefaultMessageForState('DELIVERING'),
        timestamp,
      };
    if (
      rawMessage.includes('AWS Migration Successful!') ||
      rawMessage.includes('Zero-Downtime Safe')
    ) {
      return {
        type: 'product_event',
        state: 'SUCCESS',
        message: this.getDefaultMessageForState('SUCCESS'),
        timestamp,
      };
    }
    if (
      isError ||
      rawMessage.includes('Deployment failed') ||
      rawMessage.includes('Certbot failed')
    ) {
      return {
        type: 'product_event',
        state: 'FAILED',
        message: this.getDefaultMessageForState('FAILED'),
        timestamp,
      };
    }

    if (rawMessage.includes('EVENT:SSL:') || rawMessage.includes('Requesting certificate for')) {
      return {
        type: 'product_event',
        state: 'ROUTING',
        message: 'SSL Activation in progress...',
        timestamp,
      };
    }

    if (
      rawMessage.includes('Certificate installed successfully') ||
      rawMessage.includes('Successfully received certificate')
    ) {
      return {
        type: 'product_event',
        state: 'SUCCESS',
        message: 'SSL certificate issued successfully!',
        timestamp,
      };
    }

    return null;
  }

  /* * * Saves a raw log to the DB and returns it. */
  public static async emitLog(
    executionId: string,
    message: string,
    level: 'info' | 'warning' | 'error' = 'info'
  ) {
    const dbLog = await prisma.deploymentLog.create({
      data: {
        executionId,
        message,
        level,
      },
    });

    return {
      rawLog: dbLog,
      productEvent: this.translateRawLogToEvent(message, level === 'error'),
    };
  }
}

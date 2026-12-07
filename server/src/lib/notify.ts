import { prisma } from './prisma';
import { getIO } from './socket';

type NotifType = 'success' | 'warning' | 'error' | 'info';

/** Create notification (non-blocking) */
export async function createNotification(
  userId: string,
  data: {
    title: string;
    message: string;
    type: NotifType;
    category?: string;
  }
): Promise<void> {
  try {
    const notification = await prisma.notification.create({
      data: {
        userId,
        title: data.title,
        message: data.message,
        type: data.type,
        category: data.category ?? null,
        isRead: false,
      },
    });

    try {
      getIO().to(`user-${userId}`).emit('notification', notification);
    } catch (socketErr) {
      console.error('[notify] Failed to broadcast notification:', socketErr);
    }
  } catch (err) {
    console.error('[notify] Failed to create notification:', err);
  }
}

import { prisma } from './prisma';

interface NotifPrefs {
  server: boolean;
  deployments: boolean;
  billing: boolean;
  marketing: boolean;
}

const DEFAULTS: NotifPrefs = {
  server: true,
  deployments: true,
  billing: true,
  // On by default, matching the toggle in Settings. It defaulted to false, which
  // meant nobody ever received a product announcement unless they had gone
  // looking for a preference they had no reason to know existed - the marketing
  // list was structurally empty and would have stayed that way for every future
  // signup. Anyone who turns it off keeps it off; this only decides what happens
  // when someone has never expressed a preference at all.
  marketing: true,
};

export async function getUserNotifPrefs(userId: string): Promise<NotifPrefs> {
  try {
    const user = await (prisma.user as any).findUnique({
      where: { id: userId },
      select: { notificationPrefs: true },
    });
    const saved = user?.notificationPrefs as Partial<NotifPrefs> | null;
    return {
      server: saved?.server ?? DEFAULTS.server,
      deployments: saved?.deployments ?? DEFAULTS.deployments,
      billing: saved?.billing ?? DEFAULTS.billing,
      marketing: saved?.marketing ?? DEFAULTS.marketing,
    };
  } catch {
    return DEFAULTS;
  }
}

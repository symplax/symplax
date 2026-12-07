import { AppWindow, Cloud, Terminal, type LucideIcon } from 'lucide-react';
import type { ModeId } from './modes';

/** The icon for each way in, in the account menu and in the prompt that asks which one fits. */
export const MODE_ICONS: Record<ModeId, LucideIcon> = { 'self-hosted': Terminal, cloud: Cloud, apps: AppWindow };

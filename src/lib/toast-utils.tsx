import { globalToastBus } from '@/components/ui/NotificationToast';

export type ToastType = 'success' | 'error' | 'info' | 'warning';

interface ToastOptions {
  duration?: number;
  id?: string;
}

const triggerToast = (
  title: string,
  message?: string,
  type: ToastType = 'info',
  options?: ToastOptions
) => {
  if (globalToastBus.notify) {
    return globalToastBus.notify({
      type,
      title,
      message,
      // Errors last longer. Four seconds is fine for "Saved"; it is not
      // enough to read why an import was refused and act on it.
      duration: options?.duration ?? (type === 'error' ? 9000 : 4000),
    });
  } else {
    // Fallback if called before mount
    console.log(`[${type.toUpperCase()}] ${title}: ${message}`);
  }
};

export const showToast = {
  success: (title: string, message?: string, options?: ToastOptions) =>
    triggerToast(title, message, 'success', options),
  error: (title: string, message?: string, options?: ToastOptions) =>
    triggerToast(title, message, 'error', options),
  info: (title: string, message?: string, options?: ToastOptions) =>
    triggerToast(title, message, 'info', options),
  warning: (title: string, message?: string, options?: ToastOptions) =>
    triggerToast(title, message, 'warning', options),
};

'use client';

import { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { motion, AnimatePresence, useMotionValue, useTransform } from 'framer-motion';
import { ShoppingBag } from 'lucide-react';

// Global toast bridge
export const globalToastBus: any = {
  notify: null,
};

const NotificationContext = createContext<any>(null);

let _id = 0;
const genId = () => ++_id;

// Device detection
function useIsMobile() {
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth < 640);
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);
  return isMobile;
}


const icons = {
  error: (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
      <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 4.5v4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="8" cy="11" r="0.75" fill="currentColor" />
    </svg>
  ),
  success: (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
      <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M5 8.5L7 10.5L11 6"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ),
  warning: (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
      <path
        d="M8 1.5L14.5 13.5H1.5L8 1.5Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path d="M8 6v3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="8" cy="11.5" r="0.75" fill="currentColor" />
    </svg>
  ),
  info: (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
      <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 7v4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="8" cy="5" r="0.75" fill="currentColor" />
    </svg>
  ),
};


const CONFIG: Record<string, any> = {
  error: {
    icon: icons.error,
    accent: '#EF4444',
    iconBg: '#FEE2E2',
    iconColor: '#DC2626',
  },
  success: {
    icon: icons.success,
    accent: '#22C55E',
    iconBg: '#DCFCE7',
    iconColor: '#16A34A',
  },
  warning: {
    icon: icons.warning,
    accent: '#F59E0B',
    iconBg: '#FEF3C7',
    iconColor: '#D97706',
  },
  info: {
    icon: icons.info,
    accent: '#3B82F6',
    iconBg: '#DBEAFE',
    iconColor: '#2563EB',
  },
};


function CartToast({ id, product, quantity, duration = 4000, onDismiss, isMobile }: any) {
  const timerRef = useRef<any>(null);
  const [paused, setPaused] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const startedAt = useRef(Date.now());

  const dragX = useMotionValue(0);
  const dragOpacity = useTransform(dragX, [-80, -20, 0, 20, 80], [0, 0.6, 1, 0.6, 0]);
  const dragScale = useTransform(dragX, [-80, 0, 80], [0.92, 1, 0.92]);

  const remaining = duration - elapsed;

  // Runs only while not hovered. Pausing banks the time spent so far, so the
  // countdown resumes where it stopped instead of starting over.
  useEffect(() => {
    if (paused) return;
    startedAt.current = Date.now();
    timerRef.current = setTimeout(() => onDismiss(id), remaining);
    return () => clearTimeout(timerRef.current);
  }, [paused, remaining, id, onDismiss]);

  const pauseTimer = () => {
    clearTimeout(timerRef.current);
    setElapsed((e) => e + (Date.now() - startedAt.current));
    setPaused(true);
  };

  const resumeTimer = () => setPaused(false);

  const imageUrl = product?.images?.[0]?.url ?? '/product.png';
  const name = product?.name ?? 'Item';
  const price = product?.basePrice ?? 0;

  const motionProps: any = isMobile
    ? {
        initial: { opacity: 0, y: -52, scale: 0.9 },
        animate: { opacity: 1, y: 0, scale: 1 },
        exit: {
          opacity: 0,
          y: -36,
          scale: 0.94,
          transition: { duration: 0.2, ease: [0.4, 0, 1, 1] },
        },
        transition: { type: 'spring', stiffness: 460, damping: 34, mass: 0.75 },
        drag: 'x',
        dragConstraints: { left: 0, right: 0 },
        dragElastic: 0.2,
        onDragEnd: (_: any, info: any) => {
          if (Math.abs(info.offset.x) > 55 || Math.abs(info.velocity.x) > 450) onDismiss(id);
        },
        style: { x: dragX, opacity: dragOpacity, scale: dragScale },
      }
    : {
        initial: { opacity: 0, x: 52, scale: 0.93, filter: 'blur(6px)' },
        animate: { opacity: 1, x: 0, scale: 1, filter: 'blur(0px)' },
        exit: {
          opacity: 0,
          x: 36,
          scale: 0.96,
          filter: 'blur(3px)',
          transition: { duration: 0.22, ease: [0.4, 0, 1, 1] },
        },
        transition: { type: 'spring', stiffness: 360, damping: 30, mass: 0.85 },
      };

  return (
    <motion.div
      layout
      {...motionProps}
      onMouseEnter={isMobile ? undefined : pauseTimer}
      onMouseLeave={isMobile ? undefined : resumeTimer}
      className={`bg-white relative select-none overflow-hidden border border-gray-200/50 shadow-[0_10px_40px_rgba(0,0,0,0.14),0_2px_10px_rgba(0,0,0,0.06)] backdrop-blur-2xl ${isMobile ? 'w-full rounded-[18px]' : 'w-[340px] rounded-2xl'} `}
      style={{
        fontFamily: "'DM Sans', sans-serif",
        WebkitBackdropFilter: 'blur(24px)',
        zIndex: 100000,
        ...(motionProps.style || {}),
      }}
    >
      <div className="flex justify-center pb-0 pt-2.5">
        <motion.div
          className="rounded-full"
          style={{ background: '#F97316', height: 3 }}
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: 28, opacity: 1 }}
          transition={{ delay: 0.05, duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
        />
      </div>

      <div className="px-3 pb-3 pt-2.5">
        <div className="mb-2.5 flex flex-col">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <motion.div
                className="flex h-5 w-5 items-center justify-center rounded-md bg-orange-50"
                initial={{ scale: 0.5, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{
                  delay: 0.05,
                  type: 'spring',
                  stiffness: 400,
                  damping: 22,
                }}
              >
                <ShoppingBag className="h-3 w-3 text-orange-500" />
              </motion.div>
              <motion.p
                className="text-[11px] font-semibold uppercase tracking-wide text-orange-500"
                initial={{ opacity: 0, x: 4 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: 0.07 }}
              >
                Added to cart
              </motion.p>
            </div>
            <button
              onClick={() => onDismiss(id)}
              className="flex h-6 w-6 items-center justify-center rounded-lg text-gray-300 transition-all hover:bg-gray-100 hover:text-gray-500 active:scale-95"
            >
              <svg width="9" height="9" viewBox="0 0 9 9" fill="none">
                <path
                  d="M1 1L8 8M8 1L1 8"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
        </div>
      </div>

      <div className="bg-black/4 absolute bottom-0 left-0 right-0 h-[1.5px]">
        <motion.div
          className="absolute inset-y-0 left-0 bg-orange-400"
          style={{ opacity: 0.7 }}
          initial={{ width: '100%' }}
          animate={{ width: paused ? `${(remaining / duration) * 100}%` : '0%' }}
          transition={paused ? { duration: 0 } : { duration: remaining / 1000, ease: 'linear' }}
        />
      </div>
    </motion.div>
  );
}


function Toast({ id, type = 'info', title, message, duration = 5000, onDismiss, isMobile }: any) {
  const cfg = CONFIG[type] || CONFIG.info;
  const timerRef = useRef<any>(null);
  const [paused, setPaused] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const startedAt = useRef(Date.now());

  const dragX = useMotionValue(0);
  const dragOpacity = useTransform(dragX, [-80, -20, 0, 20, 80], [0, 0.6, 1, 0.6, 0]);
  const dragScale = useTransform(dragX, [-80, 0, 80], [0.92, 1, 0.92]);

  const remaining = duration - elapsed;

  // Runs only while not hovered. Pausing banks the time spent so far, so the
  // countdown resumes where it stopped instead of starting over.
  useEffect(() => {
    if (paused) return;
    startedAt.current = Date.now();
    timerRef.current = setTimeout(() => onDismiss(id), remaining);
    return () => clearTimeout(timerRef.current);
  }, [paused, remaining, id, onDismiss]);

  const pauseTimer = () => {
    clearTimeout(timerRef.current);
    setElapsed((e) => e + (Date.now() - startedAt.current));
    setPaused(true);
  };

  const resumeTimer = () => setPaused(false);

  const motionProps: any = isMobile
    ? {
        initial: { opacity: 0, y: -52, scale: 0.9 },
        animate: { opacity: 1, y: 0, scale: 1 },
        exit: {
          opacity: 0,
          y: -36,
          scale: 0.94,
          transition: { duration: 0.2, ease: [0.4, 0, 1, 1] },
        },
        transition: { type: 'spring', stiffness: 460, damping: 34, mass: 0.75 },
        drag: 'x',
        dragConstraints: { left: 0, right: 0 },
        dragElastic: 0.2,
        whileDrag: { cursor: 'grabbing' },
        onDragEnd: (_: any, info: any) => {
          if (Math.abs(info.offset.x) > 55 || Math.abs(info.velocity.x) > 450) onDismiss(id);
        },
        style: { x: dragX, opacity: dragOpacity, scale: dragScale },
      }
    : {
        initial: { opacity: 0, x: 52, scale: 0.93, filter: 'blur(6px)' },
        animate: { opacity: 1, x: 0, scale: 1, filter: 'blur(0px)' },
        exit: {
          opacity: 0,
          x: 36,
          scale: 0.96,
          filter: 'blur(3px)',
          transition: { duration: 0.22, ease: [0.4, 0, 1, 1] },
        },
        transition: { type: 'spring', stiffness: 360, damping: 30, mass: 0.85 },
      };

  return (
    <motion.div
      layout
      {...motionProps}
      onMouseEnter={isMobile ? undefined : pauseTimer}
      onMouseLeave={isMobile ? undefined : resumeTimer}
      className={`bg-white relative select-none overflow-hidden border border-gray-200/50 shadow-[0_10px_40px_rgba(0,0,0,0.14),0_2px_10px_rgba(0,0,0,0.06)] backdrop-blur-2xl dark:border-border dark:bg-card/90 ${isMobile ? 'w-full rounded-[18px]' : 'w-[320px] rounded-2xl'} `}
      style={{
        fontFamily: 'var(--font-sans), sans-serif',
        WebkitBackdropFilter: 'blur(24px)',
        zIndex: 100000,
        ...(motionProps.style || {}),
      }}
    >
      <div className="flex justify-center pb-0 pt-2.5">
        <motion.div
          className="rounded-full"
          style={{ background: cfg.accent, height: 3 }}
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: 28, opacity: 1 }}
          transition={{ delay: 0.05, duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
        />
      </div>

      <div className="flex items-center gap-3 px-3 pb-3 pt-2">
        <motion.div
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px]"
          style={{ background: cfg.iconBg, color: cfg.iconColor }}
          initial={{ scale: 0.5, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{
            delay: 0.05,
            type: 'spring',
            stiffness: 400,
            damping: 22,
          }}
        >
          {cfg.icon}
        </motion.div>

        <motion.div
          className="min-w-0 flex-1"
          initial={{ opacity: 0, x: 6 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ delay: 0.08, duration: 0.22 }}
        >
          {/* Wraps rather than truncating. A one-line clamp silently ate the
              half of a message that carried the numbers: a plan-limit error
              read "This import needs 1 database an...", which is worse than no
              toast, because it looks like the whole sentence. */}
          {title && (
            <p className="line-clamp-3 text-[13px] font-semibold leading-tight text-gray-900 dark:text-zinc-100">
              {title}
            </p>
          )}
          {/* Errors get room to be read. Two lines suits a confirmation nobody
              needs to study, and is wrong for the one sentence explaining why
              something was refused. */}
          {message && (
            <p
              className={`${type === 'error' ? 'line-clamp-6' : 'line-clamp-2'} text-[12px] leading-snug text-gray-500 dark:text-zinc-400 ${title ? 'mt-0.5' : ''}`}
            >
              {message}
            </p>
          )}
        </motion.div>

        <button
          onClick={() => onDismiss(id)}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-gray-400 transition-all hover:bg-gray-100 hover:text-gray-600 active:scale-95 dark:text-zinc-500 dark:hover:bg-muted dark:hover:text-zinc-300"
        >
          <svg width="9" height="9" viewBox="0 0 9 9" fill="none">
            <path
              d="M1 1L8 8M8 1L1 8"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>

      <div className="bg-black/4 absolute bottom-0 left-0 right-0 h-[1.5px] dark:bg-white/10">
        <motion.div
          className="absolute inset-y-0 left-0"
          style={{ background: cfg.accent, opacity: 0.7 }}
          initial={{ width: '100%' }}
          animate={{ width: paused ? `${(remaining / duration) * 100}%` : '0%' }}
          transition={paused ? { duration: 0 } : { duration: remaining / 1000, ease: 'linear' }}
        />
      </div>

      {isMobile && (
        <motion.div
          className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-[18px]"
          style={{
            opacity: useTransform(dragX, [-30, -8, 8, 30], [1, 0, 0, 1]),
            background: 'rgba(239,68,68,0.06)',
          }}
        >
          <p className="text-[10px] font-bold uppercase tracking-widest text-red-400">
            Swipe to dismiss
          </p>
        </motion.div>
      )}
    </motion.div>
  );
}


function ToastContainer({ toasts, onDismiss }: any) {
  const isMobile = useIsMobile();

  return (
    <div
      className={`pointer-events-none fixed z-[100000] flex flex-col ${
        isMobile
          ? 'left-0 right-0 top-[env(safe-area-inset-top,16px)] items-center gap-2 px-4 pt-4'
          : 'right-5 top-5 items-end gap-2'
      } `}
      aria-live="polite"
      aria-atomic="false"
      aria-label="Notifications"
    >
      <AnimatePresence mode="popLayout" initial={false}>
        {toasts.map((t: any) => (
          <motion.div
            key={t.id}
            layout="position"
            className={`pointer-events-auto ${isMobile ? 'w-full' : ''}`}
            style={{ zIndex: 9999 }}
          >
            {t.type === 'cart' ? (
              <CartToast {...t} onDismiss={onDismiss} isMobile={isMobile} />
            ) : (
              <Toast {...t} onDismiss={onDismiss} isMobile={isMobile} />
            )}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}


export function NotificationProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<any[]>([]);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const notify = useCallback(
    ({ type = 'info', title, message, duration = 5000, product, quantity }: any) => {
      const id = genId();
      setToasts((prev) => [
        ...prev.slice(-4),
        { id, type, title, message, duration, product, quantity },
      ]);
      return id;
    },
    []
  );

  const error = useCallback(
    (message: string, title = 'Something went wrong') => notify({ type: 'error', title, message }),
    [notify]
  );
  const success = useCallback(
    (message: string, title = 'Success') => notify({ type: 'success', title, message }),
    [notify]
  );
  const warning = useCallback(
    (message: string, title = 'Heads up') => notify({ type: 'warning', title, message }),
    [notify]
  );
  const info = useCallback(
    (message: string, title: string) => notify({ type: 'info', title, message }),
    [notify]
  );

  // Legacy bridge for showToast
  useEffect(() => {
    globalToastBus.notify = notify;
  }, [notify]);

  return (
    <NotificationContext.Provider value={{ notify, error, success, warning, info, dismiss }}>
      {children}
      <ToastContainer toasts={toasts} onDismiss={dismiss} />
    </NotificationContext.Provider>
  );
}

// Hook
export function useNotification() {
  const ctx = useContext(NotificationContext);
  if (!ctx) throw new Error('useNotification must be used within <NotificationProvider>');
  return ctx;
}

import * as Sentry from '@sentry/nextjs';
import { cleanUrl, initAnalytics, SENTRY_DSN } from '@/lib/analytics';

initAnalytics();

if (SENTRY_DSN) {
  Sentry.init({
    dsn: SENTRY_DSN,
    environment: process.env.NODE_ENV,
    // This SDK collects all of these by default. A crash report needs none of them.
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
    tracesSampleRate: 0,
    // Console lines can carry API responses, and a URL can carry a one-time token.
    beforeBreadcrumb(crumb) {
      if (crumb.category === 'console') return null;
      if (crumb.data?.url) crumb.data.url = cleanUrl(String(crumb.data.url));
      if (crumb.data?.from) crumb.data.from = cleanUrl(String(crumb.data.from));
      if (crumb.data?.to) crumb.data.to = cleanUrl(String(crumb.data.to));
      return crumb;
    },
    beforeSend(event) {
      if (event.request?.url) event.request.url = cleanUrl(event.request.url);
      if (event.request) {
        delete event.request.query_string;
        delete event.request.headers;
        delete event.request.cookies;
      }
      return event;
    },
  });
}

export const onRouterTransitionStart = SENTRY_DSN ? Sentry.captureRouterTransitionStart : undefined;

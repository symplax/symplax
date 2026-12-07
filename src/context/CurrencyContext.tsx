'use client';

import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { PRICING } from '@/config/pricing';
import { apiCall } from '@/lib/api';
import Cookies from 'js-cookie';

type Currency = 'USD' | 'NGN';

/**
 * The browser's IANA timezone, or '' when the environment will not say.
 *
 * A better country signal than an IP address for the case that actually breaks
 * this product: Starlink moves your apparent location to the United States but
 * not your clock, so a Lagos developer still reports Africa/Lagos.
 */
export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}

interface CurrencyContextType {
  currency: Currency;
  symbol: string;
  isNGN: boolean;
  isUSD: boolean;
  setCurrency: (currency: Currency) => void;
  formatPrice: (amount: number) => string;
}

const CurrencyContext = createContext<CurrencyContextType | undefined>(undefined);

export function CurrencyProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [currency, setCurrencyState] = useState<Currency>('USD');

  useEffect(() => {

    // A logged-in user's own account currency must win over a saved cookie -
    // the cookie is browser-scoped, not account-scoped, so it survives
    // switching accounts on the same browser (confirmed via a real account
    // deletion + recreation: the old account's NGN cookie silently carried
    // into a brand new USD account, showing Naira prices everywhere except
    // the wallet modal, which already trusted the backend's real currency
    // over this same cookie for exactly this reason).
    if (user?.currency) {
      setCurrencyState(user.currency);
      Cookies.set('symplax_currency', user.currency, { expires: 30 });
      return;
    }

    // Logged out / no profile currency yet - a previously-saved cookie is
    // the best available signal.
    const savedCurrency = Cookies.get('symplax_currency') as Currency;
    if (savedCurrency && (savedCurrency === 'USD' || savedCurrency === 'NGN')) {
      setCurrencyState(savedCurrency);
      return;
    }

    // Auto-detect for guests - via our own backend (local geoip-lite lookup,
    // no external API, no rate limit), not ipapi.co directly. That was the
    // exact unreliable service the backend's own detection moved away from
    // (see server/src/lib/geo.ts) because it could silently misreport under
    // rate limiting - this call site never got the same fix.
    const detectLocation = async () => {
      try {
        // The timezone goes with the request because the server's fallback is
        // an IP lookup, and an IP cannot see through Starlink: its whole range
        // is registered to a US entity, so Nigerian customers were quoted in
        // dollars while their own clock said Africa/Lagos.
        const data = await apiCall<{ currency: Currency }>(
          `/auth/detect-currency?timezone=${encodeURIComponent(browserTimezone())}`
        );
        setCurrencyState(data.currency);
        Cookies.set('symplax_currency', data.currency, { expires: 30 });
      } catch (err) {
        console.error('Failed to detect location:', err);
      }
    };
    detectLocation();
  }, [user]);

  // Report the browser's clock once per signed-in session, which is what
  // reaches the people a signup-time field cannot: everyone who registered
  // before this existed, and anyone who signed in through GitHub, whose OAuth
  // callback has no browser to ask. The server applies it only when nothing
  // better has decided, so this can never overwrite a deliberate choice or a
  // real payment - which is also why it is safe to fire on every load.
  const reportedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!user?.id || reportedRef.current === user.id) return;
    reportedRef.current = user.id;
    const tz = browserTimezone();
    if (!tz) return;
    apiCall<{ applied: boolean; currency?: Currency }>('/auth/currency/timezone', {
      method: 'POST',
      body: JSON.stringify({ timezone: tz }),
    })
      .then((res) => {
        if (res.applied && res.currency) {
          setCurrencyState(res.currency);
          Cookies.set('symplax_currency', res.currency, { expires: 30 });
        }
      })
      .catch(() => {
        // Silent: a currency default is not worth a console error on every load.
      });
  }, [user?.id]);

  const setCurrency = (newCurrency: Currency) => {
    setCurrencyState(newCurrency);
    Cookies.set('symplax_currency', newCurrency, { expires: 30 });
  };

  const isNGN = currency === 'NGN';
  const isUSD = currency === 'USD';
  const symbol = PRICING[currency].symbol;

  const formatPrice = (amount: number) => {
    return `${symbol}${amount.toLocaleString()}`;
  };

  return (
    <CurrencyContext.Provider value={{ currency, symbol, isNGN, isUSD, setCurrency, formatPrice }}>
      {children}
    </CurrencyContext.Provider>
  );
}

export function useCurrency() {
  const context = useContext(CurrencyContext);
  if (context === undefined) {
    throw new Error('useCurrency must be used within a CurrencyProvider');
  }
  return context;
}

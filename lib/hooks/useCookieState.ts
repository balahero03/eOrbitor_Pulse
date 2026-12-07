'use client';

import { useState, useEffect, useCallback } from 'react';

const DEFAULT_MAX_AGE = 60 * 60 * 24 * 7; // 7 days

function readCookieJson<T extends Record<string, any>>(cookieName: string, defaults: T): T {
  if (typeof document === 'undefined') return { ...defaults };
  try {
    const prefix = `${encodeURIComponent(cookieName)}=`;
    const match = document.cookie.split('; ').find((row) => row.startsWith(prefix));
    if (!match) return { ...defaults };

    const parsed = JSON.parse(decodeURIComponent(match.slice(prefix.length)));
    if (!parsed || typeof parsed !== 'object') return { ...defaults };

    const merged = { ...defaults };
    for (const key of Object.keys(defaults) as (keyof T)[]) {
      if (parsed[key] !== undefined && typeof parsed[key] === typeof defaults[key]) {
        merged[key] = parsed[key];
      }
    }
    return merged;
  } catch {
    return { ...defaults };
  }
}

function writeCookieJson<T extends Record<string, any>>(
  cookieName: string,
  values: T,
  defaults: T,
  maxAgeSeconds = DEFAULT_MAX_AGE,
): void {
  if (typeof document === 'undefined') return;
  const diff: Partial<T> = {};
  let hasChanges = false;
  for (const key of Object.keys(defaults) as (keyof T)[]) {
    if (values[key] !== defaults[key]) {
      diff[key] = values[key];
      hasChanges = true;
    }
  }
  const encodedName = encodeURIComponent(cookieName);
  if (!hasChanges) {
    document.cookie = `${encodedName}=; path=/; max-age=0; SameSite=Lax`;
    return;
  }
  document.cookie = `${encodedName}=${encodeURIComponent(JSON.stringify(diff))}; path=/; max-age=${maxAgeSeconds}; SameSite=Lax`;
}

/**
 * Persists a page's filter/tab/pagination state object in a browser cookie.
 * Returns `[state, setState, hydrated, resetState]`.
 * Gate initial data fetches on `hydrated` so the first request uses restored cookie values.
 */
export function useCookieState<T extends Record<string, any>>(
  cookieName: string,
  defaults: T,
) {
  const [state, setState] = useState<T>(() => ({ ...defaults }));
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setState(readCookieJson(cookieName, defaults));
    setHydrated(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cookieName]);

  useEffect(() => {
    if (!hydrated) return;
    writeCookieJson(cookieName, state, defaults);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cookieName, state, hydrated]);

  const reset = useCallback(() => {
    setState({ ...defaults });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cookieName]);

  return [state, setState, hydrated, reset] as const;
}

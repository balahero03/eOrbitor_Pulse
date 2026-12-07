/**
 * Lightweight browser cookie helpers for persisting table/list filters across navigation.
 */

const DEFAULT_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 days

export function readFilterCookie<T extends Record<string, string>>(
  cookieName: string,
  defaults: T,
): T {
  if (typeof document === 'undefined') return { ...defaults };
  try {
    const prefix = `${encodeURIComponent(cookieName)}=`;
    const match = document.cookie
      .split('; ')
      .find((row) => row.startsWith(prefix));
    if (!match) return { ...defaults };

    const raw = decodeURIComponent(match.slice(prefix.length));
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...defaults };

    const merged = { ...defaults };
    for (const key of Object.keys(defaults) as (keyof T)[]) {
      if (typeof parsed[key] === 'string') {
        merged[key] = parsed[key] as T[keyof T];
      }
    }
    return merged;
  } catch {
    return { ...defaults };
  }
}

export function saveFilterCookie<T extends Record<string, string>>(
  cookieName: string,
  values: T,
  maxAgeSeconds = DEFAULT_MAX_AGE_SECONDS,
): void {
  if (typeof document === 'undefined') return;
  const nonEmpty: Partial<T> = {};
  let hasValue = false;
  for (const [k, v] of Object.entries(values)) {
    if (v) {
      nonEmpty[k as keyof T] = v as T[keyof T];
      hasValue = true;
    }
  }
  const encodedName = encodeURIComponent(cookieName);
  if (!hasValue) {
    document.cookie = `${encodedName}=; path=/; max-age=0; SameSite=Lax`;
    return;
  }
  const encodedVal = encodeURIComponent(JSON.stringify(nonEmpty));
  document.cookie = `${encodedName}=${encodedVal}; path=/; max-age=${maxAgeSeconds}; SameSite=Lax`;
}

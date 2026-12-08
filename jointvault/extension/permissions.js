/*
 * İzin modeli: tek kaynak.
 *
 * Kurulumda yalnız dört zorunlu izin istenir (`manifest.permissions`).
 * Geniş erişim gerektiren özellikler kullanıcı ilgili anahtarı açınca,
 * Türkçe gerekçesiyle birlikte `chrome.permissions.request` ile istenir.
 *
 * `chrome`'a doğrudan bağımlı değildir: API enjekte edilir, böylece saf
 * katman Vitest'te koşar (`permissions.test.mjs`).
 */

/** X/Instagram/YouTube için dar host desenleri. */
export const PLATFORM_ORIGINS = [
  '*://*.x.com/*',
  '*://*.twitter.com/*',
  '*://*.instagram.com/*',
  '*://*.youtube.com/*',
  '*://youtu.be/*',
];

/** Tüm siteler: yalnız kullanıcı açıkça isterse. */
export const ALL_SITES_ORIGIN = '*://*/*';

/**
 * Özellik → izin kümesi.
 * - capture: tarayıcı indirmesini devralma (çerez + iptal + tüm siteler).
 * - sniff: sayfa yanıt başlıklarından kaynak koklama (tüm siteler).
 * - menus: sağ tık menüleri (platform sayfalarında koşullu öğeler için).
 * - cookies: çerez aktarımı (yalnız platform siteleri).
 */
export const FEATURE_PERMISSIONS = {
  capture: {
    permissions: ['downloads', 'cookies'],
    origins: [ALL_SITES_ORIGIN],
  },
  sniff: {
    permissions: ['webRequest'],
    origins: [ALL_SITES_ORIGIN],
  },
  menus: {
    permissions: ['contextMenus'],
    origins: PLATFORM_ORIGINS,
  },
  cookies: {
    permissions: ['cookies'],
    origins: PLATFORM_ORIGINS,
  },
};

/** İzin kümesi var mı? Hata (API yok/izin reddi) false sayılır. */
export async function featureGranted(name, api = chrome.permissions) {
  const spec = FEATURE_PERMISSIONS[name];
  if (!spec || !api) return false;
  try {
    return await api.contains(spec);
  } catch {
    return false;
  }
}

/** Kullanıcı hareketiyle izin iste; hata/ret false. */
export async function requestFeature(name, api = chrome.permissions) {
  const spec = FEATURE_PERMISSIONS[name];
  if (!spec || !api) return false;
  try {
    return await api.request(spec);
  } catch {
    return false;
  }
}

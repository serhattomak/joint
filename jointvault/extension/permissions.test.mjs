import { describe, expect, it } from 'vitest';
import {
  ALL_SITES_ORIGIN,
  FEATURE_PERMISSIONS,
  PLATFORM_ORIGINS,
  featureGranted,
  requestFeature,
} from './permissions.js';

describe('eklenti izin modeli', () => {
  it('capture tek anahtarda downloads + cookies + tüm siteleri ister', () => {
    expect(FEATURE_PERMISSIONS.capture).toEqual({
      permissions: ['downloads', 'cookies'],
      origins: [ALL_SITES_ORIGIN],
    });
  });

  it('sniff yalnız webRequest + tüm siteleri ister', () => {
    expect(FEATURE_PERMISSIONS.sniff).toEqual({
      permissions: ['webRequest'],
      origins: [ALL_SITES_ORIGIN],
    });
  });

  it('menus ve cookies yalnız platform sitelerini ister', () => {
    expect(FEATURE_PERMISSIONS.menus.permissions).toEqual(['contextMenus']);
    expect(FEATURE_PERMISSIONS.menus.origins).toEqual(PLATFORM_ORIGINS);
    expect(FEATURE_PERMISSIONS.menus.origins).not.toContain(ALL_SITES_ORIGIN);
    expect(FEATURE_PERMISSIONS.cookies.permissions).toEqual(['cookies']);
    expect(FEATURE_PERMISSIONS.cookies.origins).toEqual(PLATFORM_ORIGINS);
  });

  it('contains/request sonucunu olduğu gibi döndürür', async () => {
    const seen = [];
    const api = {
      contains: async (spec) => {
        seen.push(['contains', spec]);
        return true;
      },
      request: async (spec) => {
        seen.push(['request', spec]);
        return false;
      },
    };
    expect(await featureGranted('sniff', api)).toBe(true);
    expect(await requestFeature('sniff', api)).toBe(false);
    expect(seen[0][1]).toEqual(FEATURE_PERMISSIONS.sniff);
    expect(seen[1][1]).toEqual(FEATURE_PERMISSIONS.sniff);
  });

  it('API hatasını ve bilinmeyen özelliği false sayar', async () => {
    const api = {
      contains: async () => {
        throw new Error('yok');
      },
      request: async () => {
        throw new Error('yok');
      },
    };
    expect(await featureGranted('capture', api)).toBe(false);
    expect(await requestFeature('capture', api)).toBe(false);
    expect(await featureGranted('bilinmeyen', api)).toBe(false);
    expect(await featureGranted('capture', null)).toBe(false);
  });
});

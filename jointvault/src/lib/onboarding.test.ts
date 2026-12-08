import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearOnboardingStep,
  isOnboarded,
  markOnboarded,
  readOnboardingStep,
  writeOnboardingStep,
} from './onboarding';

const store = new Map<string, string>();

beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  });
});

describe('onboarding', () => {
  it('başlangıçta tamamlanmamış', () => {
    expect(isOnboarded()).toBe(false);
  });

  it('markOnboarded sonrası tamamlanmış', () => {
    markOnboarded();
    expect(isOnboarded()).toBe(true);
  });

  it('adım yokken 0 döndürür', () => {
    expect(readOnboardingStep(6)).toBe(0);
  });

  it('yazılan adımı okur ve temizler', () => {
    writeOnboardingStep(4);
    expect(readOnboardingStep(6)).toBe(4);
    clearOnboardingStep();
    expect(readOnboardingStep(6)).toBe(0);
  });

  it('bozuk, negatif ve taşan adımı güvenli değere kırpar', () => {
    localStorage.setItem('jv-onboarding-step', 'abc');
    expect(readOnboardingStep(6)).toBe(0);
    localStorage.setItem('jv-onboarding-step', '-3');
    expect(readOnboardingStep(6)).toBe(0);
    localStorage.setItem('jv-onboarding-step', '99');
    expect(readOnboardingStep(6)).toBe(5);
    expect(readOnboardingStep(0)).toBe(0);
  });
});

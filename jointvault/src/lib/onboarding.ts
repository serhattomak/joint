export const ONBOARD_KEY = 'jv-onboarded';
export const ONBOARD_STEP_KEY = 'jv-onboarding-step';

export function isOnboarded(): boolean {
  return localStorage.getItem(ONBOARD_KEY) === '1';
}

export function markOnboarded(): void {
  localStorage.setItem(ONBOARD_KEY, '1');
}

/*
 * Sihirbaz kaldığı adımdan devam eder. Adım sayısı sürümle değişebilir:
 * bozuk, negatif veya taşan değer güvenli aralığa kırpılır; sihirbaz
 * açılmazsa diye hata fırlatılmaz.
 */
export function readOnboardingStep(maxSteps: number): number {
  const max = Math.max(0, maxSteps - 1);
  const raw = localStorage.getItem(ONBOARD_STEP_KEY);
  const parsed = raw === null ? Number.NaN : Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(parsed, max);
}

export function writeOnboardingStep(step: number): void {
  localStorage.setItem(ONBOARD_STEP_KEY, String(Math.max(0, Math.floor(step))));
}

export function clearOnboardingStep(): void {
  localStorage.removeItem(ONBOARD_STEP_KEY);
}

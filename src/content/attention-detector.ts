/**
 * Detects human-gated states. This module alerts the applicant; it never solves
 * CAPTCHA, logs in, automates OTP, or attempts to bypass access controls.
 */
import type { AttentionNotice } from '../shared/types';

const CAPTCHA_SELECTORS = [
  'iframe[src*="recaptcha"]', 'iframe[src*="hcaptcha"]', 'iframe[src*="arkoselabs"]',
  '[class*="captcha" i]', '[id*="captcha" i]', '[data-sitekey]',
];

export function detectAttention(doc: Document, url: string): AttentionNotice | null {
  const body = (doc.body?.innerText || doc.body?.textContent || '').slice(0, 10000);
  const lower = body.toLowerCase();
  const now = Date.now();
  let path = '';
  try { path = new URL(url).pathname; } catch { /* no path */ }

  const hasCaptcha = CAPTCHA_SELECTORS.some((selector) => {
    try { return doc.querySelector(selector) !== null; } catch { return false; }
  }) || /verify you are human|complete the captcha|security challenge/i.test(body);
  if (hasCaptcha) {
    return {
      id: 'captcha:' + url.split('?')[0], kind: 'captcha',
      title: 'CAPTCHA needs your attention',
      message: 'Complete the CAPTCHA in the page. FormPilot will not attempt to solve or bypass it.',
      url, createdAt: now,
    };
  }

  const hasPassword = doc.querySelector('input[type="password"]') !== null;
  const loginCopy = /sign in to continue|log in to apply|create an account to apply|already have an account|sign in or create an account/i.test(body);
  const loginPath = /login|log-in|signin|sign-in|auth/i.test(path);
  if (hasPassword && (loginCopy || loginPath || /login|sign in|log in/i.test(doc.title))) {
    return {
      id: 'login:' + url.split('?')[0], kind: 'login',
      title: 'Login required',
      message: 'Sign in or create your account in the page, then return to FormPilot.',
      url, createdAt: now,
    };
  }

  if (/verify your email|email verification|enter (?:the )?(?:one.time )?code|one.time password|two.factor authentication|enter otp|verification code/i.test(lower)) {
    return {
      id: 'verification:' + url.split('?')[0], kind: 'verification',
      title: 'Verification required',
      message: 'Complete the email, OTP or identity verification step in the page.',
      url, createdAt: now,
    };
  }
  return null;
}

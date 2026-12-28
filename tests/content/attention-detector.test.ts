import { describe, expect, it } from 'vitest';
import { detectAttention } from '../../src/content/attention-detector';

describe('detectAttention', () => {
  it('identifies reCAPTCHA and requests applicant action', () => {
    document.body.innerHTML = '<iframe src="https://www.google.com/recaptcha/api2/anchor"></iframe>';
    const notice = detectAttention(document, 'https://jobs.example.com/apply');
    expect(notice?.kind).toBe('captcha');
    expect(notice?.message).toContain('will not attempt to solve');
  });

  it('identifies a login gate from password field and page copy', () => {
    document.title = 'Sign in to apply';
    document.body.innerHTML = '<form><input type="password"></form><p>Log in to apply</p>';
    const notice = detectAttention(document, 'https://jobs.example.com/login');
    expect(notice?.kind).toBe('login');
  });

  it('identifies an email or OTP verification gate', () => {
    document.body.innerHTML = '<p>Verify your email to continue. Enter verification code.</p>';
    const notice = detectAttention(document, 'https://jobs.example.com/verify');
    expect(notice?.kind).toBe('verification');
  });

  it('does not raise an alert for a normal application page', () => {
    document.title = 'Apply for Backend Engineer';
    document.body.innerHTML = '<form><label>Name <input type="text"></label></form>';
    expect(detectAttention(document, 'https://jobs.example.com/apply')).toBeNull();
  });
});

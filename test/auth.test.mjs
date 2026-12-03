import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthChecker } from '../container/auth.mjs';

function fakeFetch(answers) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const email = decodeURIComponent(new URL(url).searchParams.get('email'));
    const a = answers[email];
    if (a instanceof Error) throw a;
    if (a === 500) return { ok: false, text: async () => '' };
    return { ok: true, text: async () => a ?? 'email_not_found' };
  };
  fn.calls = calls;
  return fn;
}

test('active subscriber passes; others are refused with a reason', async () => {
  const f = fakeFetch({ 'sim-a@example.test': 'found_and_active', 'sim-b@example.test': 'found_and_not_active' });
  const check = createAuthChecker({ checkUrl: 'https://backend.test/check-user', fetchImpl: f });
  assert.deepEqual(await check('sim-a@example.test'), { active: true, reason: 'ok', cached: false });
  assert.equal((await check('sim-b@example.test')).reason, 'found_and_not_active');
  assert.equal((await check('sim-c@example.test')).active, false);
});

test('results are cached for the TTL, then re-checked', async () => {
  let t = 0;
  const f = fakeFetch({ 'sim-a@example.test': 'found_and_active' });
  const check = createAuthChecker({ checkUrl: 'https://backend.test/check-user', fetchImpl: f, ttlMs: 1000, now: () => t });
  await check('Sim-A@Example.test ');
  t = 500; assert.equal((await check('sim-a@example.test')).cached, true);
  t = 1500; assert.equal((await check('sim-a@example.test')).cached, false);
  assert.equal(f.calls.length, 2);
});

test('without a configured check URL every account is refused', async () => {
  const f = fakeFetch({ 'sim-a@example.test': 'found_and_active' });
  const check = createAuthChecker({ checkUrl: undefined, fetchImpl: f });
  assert.equal((await check('sim-a@example.test')).reason, 'check_failed');
  assert.equal(f.calls.length, 0);
});

test('invalid emails never reach the backend', async () => {
  const f = fakeFetch({});
  const check = createAuthChecker({ checkUrl: 'https://backend.test/check-user', fetchImpl: f });
  assert.equal((await check('not-an-email')).reason, 'invalid_email');
  assert.equal((await check('')).reason, 'invalid_email');
  assert.equal(f.calls.length, 0);
});

test('backend failures are refused but not cached', async () => {
  const f = fakeFetch({ 'sim-a@example.test': 500, 'sim-b@example.test': new Error('network') });
  const check = createAuthChecker({ checkUrl: 'https://backend.test/check-user', fetchImpl: f });
  assert.equal((await check('sim-a@example.test')).reason, 'check_failed');
  assert.equal((await check('sim-a@example.test')).reason, 'check_failed');
  assert.equal((await check('sim-b@example.test')).reason, 'check_failed');
  assert.equal(f.calls.length, 3);
});

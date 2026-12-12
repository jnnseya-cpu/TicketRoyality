/**
 * URL-safety tests. `npm run test:url-safety`
 *
 * Pins the one property that matters: no dangerous scheme ever survives to an href/src.
 */
import assert from 'node:assert/strict';

import { safeHttpUrl, isSafeHttpUrl } from './url-safety';

let passed = 0;
const failures: string[] = [];
function test(name: string, fn: () => void) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`  ✗ ${name}\n      ${error instanceof Error ? error.message : String(error)}`);
  }
}

console.log('\nURL safety\n');

test('allows ordinary https and http', () => {
  assert.equal(safeHttpUrl('https://www.youtube.com/embed/abc'), 'https://www.youtube.com/embed/abc');
  assert.ok(isSafeHttpUrl('http://example.com/'));
});

test('rejects javascript: in every casing and with whitespace', () => {
  assert.equal(safeHttpUrl('javascript:alert(1)'), null);
  assert.equal(safeHttpUrl('JavaScript:alert(1)'), null);
  assert.equal(safeHttpUrl('  javascript:fetch("//evil")  '), null);
  assert.equal(safeHttpUrl('\tjavascript:void(0)'), null);
});

test('rejects data:, vbscript:, file:, blob: and other schemes', () => {
  for (const u of [
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'blob:https://x',
    'rtmp://ingest.example.com/live', // cannot be framed anyway
  ]) {
    assert.equal(safeHttpUrl(u), null, `${u} should be rejected`);
  }
});

test('rejects relative strings, bare words, empty and nullish', () => {
  for (const u of ['/dashboard', '//evil.com', 'not a url', '', '   ', null, undefined]) {
    assert.equal(safeHttpUrl(u as string | null | undefined), null, `${JSON.stringify(u)} should be null`);
  }
});

test('a protocol-relative //host is rejected (not an absolute http(s) URL)', () => {
  // `new URL('//evil.com')` throws without a base, so it is correctly refused here.
  assert.equal(safeHttpUrl('//evil.com/x'), null);
});

console.log(
  failures.length === 0
    ? `\n${passed} passed\n`
    : `\n${passed} passed, ${failures.length} FAILED: ${failures.join(', ')}\n`
);
if (failures.length > 0) process.exit(1);

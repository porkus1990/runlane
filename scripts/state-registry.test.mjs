import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRegistry } from './state-registry.mjs';

test('historical inventory is complete and remains pending', () => {
  const registry = buildRegistry();
  assert.equal(registry.cases.length, 134);
  assert.equal(registry.cases.filter((c) => c.special).length, 38);
  assert.equal(registry.cases.filter((c) => c.pdfPage !== null).length, 10);
  for (const [kind, count] of [
    ['strict', 6],
    ['form', 12],
    ['text', 20],
  ])
    assert.equal(registry.cases.filter((c) => c.special?.category === kind).length, count);
  assert.equal(new Set(registry.cases.map((c) => c.key)).size, 134);
  assert.ok(registry.cases.every((c) => /^[a-f0-9]{64}$/.test(c.referencePngSha256)));
  assert.ok(registry.cases.every((c) => c.decision.startsWith('open')));
});
test('missing catalog is an error', () => {
  assert.throws(() => buildRegistry('/nonexistent/states.json'));
});

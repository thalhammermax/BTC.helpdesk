import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The page scripts aren't run by the other tests, so at least make sure they parse.
test('page scripts parse', () => {
  for (const f of ['App.html', 'Index.html']) {
    const html = readFileSync(new URL('../src/' + f, import.meta.url), 'utf8');
    for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      assert.doesNotThrow(() => new Function(code.replace(/<\?!?=[\s\S]*?\?>/g, 'null')), f);
    }
  }
});

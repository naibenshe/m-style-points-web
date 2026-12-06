import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { readFile } from 'node:fs/promises'

test('customer app JavaScript parses before the login button is used', async () => {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8')
  assert.doesNotThrow(() => new vm.Script(source))
})

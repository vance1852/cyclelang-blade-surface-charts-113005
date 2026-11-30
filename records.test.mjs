import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test("方向相反时标记参数也随之镜像。", async () => {
  const source = new URL('./fixtures/records.json', import.meta.url);
  const records = JSON.parse(await readFile(source, 'utf8'));
  assert.notDeepEqual(records.events[2].endpoints,records.events[3].endpoints);
  assert.notEqual(records.events[2].position,records.events[3].position);
});

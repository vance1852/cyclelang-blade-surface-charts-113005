import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readInput } from '../input.mjs';
import { analyze } from '../src/compile.mjs';
import { decodeWireFile, decodeWireSession, groupBySession } from '../src/wire.mjs';
import { rehearsal } from '../src/wire-rehearsal.mjs';

const { source } = await readInput();
const analysis = analyze(source);
const raw = JSON.parse(await readFile('fixtures/wire.json', 'utf8'));
const sessions = decodeWireFile(raw);

test('分片边界不承载消息含义', () => {
  const [chunks] = raw;
  const combined = chunks.join('');
  const resplit = [combined.slice(0, 7), combined.slice(7, 40), combined.slice(40)];
  assert.deepEqual(decodeWireSession(resplit), decodeWireSession(chunks));
});

test('按 channel/session 分组而不按分片', () => {
  const grouped = groupBySession(sessions.flat());
  assert.deepEqual([...grouped.keys()], ['indexed', 'ordered']);
  assert.equal(grouped.get('ordered').length, 3);
});

test('坏报文给出可定位的错误', () => {
  const bad = Buffer.from('not json\n', 'utf8').toString('hex');
  assert.throws(() => decodeWireSession([bad]), /not JSON/);
  const wrongChannel = Buffer.from('{"channel":"other","session":"x","record":{}}\n', 'utf8').toString('hex');
  assert.throws(() => decodeWireSession([wrongChannel]), /unexpected channel/);
});

test('无加载边序的报文按样本核对，绝不认证闭合', () => {
  const results = rehearsal(analysis, sessions, { source });
  for (const session of results) {
    for (const result of session.results) {
      assert.equal(result.report.evidence, 'samples-only');
      assert.equal(result.report.accepted, false);
      assert.equal(result.report.summary.seamsClosed, 0);
      assert.equal(result.report.summary.marksAccepted, 0);
    }
  }
});

test('夹具首条缝样本报告相反方向，但只在样本层面成立', () => {
  const result = rehearsal(analysis, sessions, { source })[0].results[0];
  assert.equal(result.key, 'indexed:1');
  assert.equal(result.received.seams, 1);
  const seam = result.report.items.find(item => item.kind === 'seam');
  assert.equal(seam.seamId, 0);
  assert.equal(seam.sampleConsistent, true);
  assert.match(seam.reason, /loaded edge order/);
});

test('夹具裂纹按互补位置读回，方向仍属原面', () => {
  const results = rehearsal(analysis, sessions, { source });
  const ordered2 = results[1].results.find(result => result.key === 'ordered:2');
  const mark = ordered2.report.items.find(item => item.kind === 'mark');
  assert.equal(mark.sampleConsistent, true);
  assert.deepEqual(mark.belongsTo.patch, 'rim');
  assert.equal(mark.belongsTo.acrossSeam.sourceSeamId, 0);
  assert.equal(mark.belongsTo.acrossSeam.patch, 'root');
  assert.equal(mark.belongsTo.acrossSeam.side, 'bc');
  assert.deepEqual(mark.observed.endpoints, ['c', 'b']);
});

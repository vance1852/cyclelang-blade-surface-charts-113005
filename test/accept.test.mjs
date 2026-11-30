import test from 'node:test';
import assert from 'node:assert/strict';
import { readInput } from '../input.mjs';
import { analyze } from '../src/compile.mjs';
import { buildHandoff } from '../src/handoff.mjs';
import { createViewer } from '../src/receiver.mjs';
import { acceptReadings } from '../src/accept.mjs';

const { source } = await readInput();
const analysis = analyze(source);

function run(device, fit, options = {}) {
  const unit = buildHandoff(analysis, { device, fit, source, ...options }).units[0];
  const viewer = createViewer(device, { fit });
  const loaded = viewer.load(unit);
  const seamReads = unit.seams.map(seam => viewer.readSeam(unit, seam.sourceSeamId).record);
  const markReads = unit.marks.map(mark => viewer.readMark(unit, mark.sourceMarkId).record);
  const report = acceptReadings(unit, {
    loadedPatches: loaded.record.patches,
    seamReads,
    markReads,
    derived: true,
  });
  return { unit, viewer, loaded, seamReads, markReads, report };
}

test('indexed 看图机按方向标记绘制，闭合并读到裂纹', () => {
  const { report, unit } = run('indexed', 1);
  assert.equal(report.accepted, true);
  assert.equal(report.summary.seamsClosed, 2);
  assert.equal(report.summary.marksAccepted, 1);
  const [seam] = report.items;
  assert.deepEqual(seam.displayed.map(entry => [entry.patch, entry.from, entry.to]), [
    ['root', 'b', 'c'],
    ['rim', 'c', 'b'],
  ]);
  const mark = report.items.find(item => item.kind === 'mark');
  assert.deepEqual(mark.displayed.endpoints, ['c', 'b']);
  assert.equal(mark.displayed.position, '2/3');
  assert.deepEqual(mark.belongsTo.acrossSeam, { seamId: 0, patch: 'root', side: 'bc' });
  assert.equal(unit.marks[0].sourceMarkId, 0);
});

test('ordered fit 1 只按声明顺序画，两侧同向，闭合不予认证', () => {
  const { report } = run('ordered', 1);
  assert.equal(report.accepted, false);
  assert.equal(report.summary.seamsClosed, 0);
  for (const item of report.items.filter(entry => entry.kind === 'seam')) {
    assert.equal(item.opposite, false);
    assert.match(item.reason, /same direction/);
  }
  // The crack is still readable because the declared order is what was annotated.
  assert.equal(report.summary.marksAccepted, 1);
});

test('ordered fit 2 反写后闭合成立，裂纹按互补位置读回', () => {
  const { report } = run('ordered', 2);
  assert.equal(report.accepted, true);
  assert.equal(report.summary.seamsClosed, 2);
  const mark = report.items.find(item => item.kind === 'mark');
  assert.equal(mark.displayed.position, '2/3');
  assert.equal(mark.accepted, true);
});

test('旧终端谎报缝一致时按实际边序否决', () => {
  const unit = buildHandoff(analysis, { device: 'ordered', fit: 1, source }).units[0];
  const viewer = createViewer('ordered', { fit: 1 });
  const loaded = viewer.load(unit);
  const lying = viewer.readSeam(unit, 0, { indifferentToDirection: true }).record;
  const markReads = unit.marks.map(mark => viewer.readMark(unit, mark.sourceMarkId).record);
  const report = acceptReadings(unit, {
    loadedPatches: loaded.record.patches,
    seamReads: [lying],
    markReads,
  });
  const [seam] = report.items;
  assert.equal(seam.sample.directions[0] !== seam.sample.directions[1], true);
  assert.equal(seam.opposite, false);
  assert.equal(seam.accepted, false);
  assert.match(seam.reason, /same direction/);
});

test('没有加载边序的报文只能报告样本一致，不能认证闭合', () => {
  const unit = buildHandoff(analysis, { device: 'indexed', source }).units[0];
  const report = acceptReadings(unit, {
    seamReads: [{ kind: 'seam-read', faces: ['root', 'rim'], directions: [1, -1], endpoints: ['b', 'c'] }],
    markReads: [{ kind: 'mark-read', patch: 'rim', endpoints: ['b', 'c'], position: '1/3' }],
  });
  assert.equal(report.evidence, 'samples-only');
  assert.equal(report.accepted, false);
  assert.equal(report.summary.seamsClosed, 0);
  const seam = report.items.find(item => item.kind === 'seam');
  assert.equal(seam.sampleConsistent, true);
  const mark = report.items.find(item => item.kind === 'mark');
  assert.equal(mark.sampleConsistent, true);
});

test('裂纹样本被悄悄换边或换位置时不认证', () => {
  const unit = buildHandoff(analysis, { device: 'indexed', source }).units[0];
  const viewer = createViewer('indexed');
  const loaded = viewer.load(unit);
  const seams = unit.seams.map(seam => viewer.readSeam(unit, seam.sourceSeamId).record);
  const real = viewer.readMark(unit, 0).record;
  const swapped = acceptReadings(unit, {
    loadedPatches: loaded.record.patches,
    seamReads: seams,
    markReads: [{ ...real, position: '1/3', endpoints: ['b', 'c'] }],
  });
  assert.equal(swapped.accepted, false);
  const mark = swapped.items.find(item => item.kind === 'mark');
  assert.equal(mark.accepted, false);
  assert.match(mark.reason, /endpoints|position/);
});

test('旋转物化顺序后验收结论不变', () => {
  const plain = run('ordered', 2);
  const rotated = run('ordered', 2, { rotate: { root: 1, rim: 2, tip: 2 } });
  assert.equal(plain.report.accepted, true);
  assert.equal(rotated.report.accepted, true);
  assert.deepEqual(
    rotated.report.items.map(item => [item.kind, item.seamId ?? item.markId, item.accepted]),
    plain.report.items.map(item => [item.kind, item.seamId ?? item.markId, item.accepted]),
  );
});

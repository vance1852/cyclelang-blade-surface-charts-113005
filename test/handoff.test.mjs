import test from 'node:test';
import assert from 'node:assert/strict';
import { readInput } from '../input.mjs';
import { analyze } from '../src/compile.mjs';
import { buildHandoff, sourceDigest } from '../src/handoff.mjs';

const { source } = await readInput();
const analysis = analyze(source);

test('indexed 单元保留声明顶点顺序并携带方向标记', () => {
  const unit = buildHandoff(analysis, { device: 'indexed', source }).units[0];
  assert.equal(unit.basis, 'orientation');
  assert.deepEqual(unit.patches.map(patch => [patch.name, patch.vertices, patch.orientation]), [
    ['root', ['a', 'b', 'c'], 1],
    ['rim', ['b', 'c', 'd'], -1],
    ['tip', ['c', 'd', 'e'], 1],
  ]);
  // The marker reverses the drawn side, so the side map reflects it.
  assert.equal(unit.patches[1].reversed, true);
  assert.equal(unit.patches[1].sideMap.bc.rendered.label, 'cb');
  assert.equal(unit.sourceDigest, sourceDigest(source));
});

test('ordered fit 2 用反写顶点顺序表达方向，并显式重映射边与标记', () => {
  const unit = buildHandoff(analysis, { device: 'ordered', fit: 2, source }).units[0];
  assert.equal(unit.basis, 'winding-oriented');
  assert.deepEqual(unit.patches[1].vertices, ['b', 'd', 'c']);
  const mark = unit.marks[0];
  assert.equal(mark.sourceSide, 'bc');
  assert.equal(mark.renderedSide, 'cb');
  assert.equal(mark.source.position, '1/3');
  assert.equal(mark.position, '2/3');
  assert.deepEqual(mark.endpoints, ['c', 'b']);
  assert.equal(mark.sourceMarkId, 0);
  const provenance = unit.provenance.marks[0];
  assert.equal(provenance.reversed, true);
  assert.equal(provenance.note, 'vertex order reversed: side label and fraction complemented, source index unchanged');
});

test('ordered fit 1 不套用方向标记，边与标记保持声明形态', () => {
  const unit = buildHandoff(analysis, { device: 'ordered', fit: 1, source }).units[0];
  assert.equal(unit.basis, 'winding-declared');
  assert.deepEqual(unit.patches[1].vertices, ['b', 'c', 'd']);
  assert.equal(unit.marks[0].renderedSide, 'bc');
  assert.equal(unit.marks[0].position, '1/3');
});

test('缝合单元记录编译后的双方方向', () => {
  const unit = buildHandoff(analysis, { device: 'indexed', source }).units[0];
  const [seam] = unit.seams;
  assert.deepEqual(seam.directions, [1, -1]);
  assert.deepEqual(seam.rendered.map(entry => entry.side), ['bc', 'cb']);
  assert.equal(seam.parity, -1);
});

test('旋转物化顺序不改变边标签与标记的对应', () => {
  const unit = buildHandoff(analysis, { device: 'ordered', fit: 2, source, rotate: { rim: 1 } }).units[0];
  const rim = unit.patches.find(patch => patch.name === 'rim');
  assert.deepEqual(rim.vertices, ['d', 'c', 'b']);
  assert.equal(rim.sideMap.bc.reversed, true);
  assert.equal(rim.sideMap.bc.rendered.label, 'cb');
  assert.equal(unit.marks[0].renderedSide, 'cb');
  assert.equal(unit.marks[0].position, '2/3');
});

test('有冲突的表面不产生交接单元，而是列入阻塞清单', () => {
  const blocked = analyze(source, { flips: ['rim'] });
  const handoff = buildHandoff(blocked, { device: 'indexed', source });
  assert.equal(handoff.units.length, 0);
  assert.equal(handoff.blockedSurfaces.length, 1);
  assert.equal(handoff.blockedSurfaces[0].surface, 'S1');
  assert.equal(handoff.blockedSurfaces[0].reSew[0].key, 'root.bc+rim.bc');
});

test('每个独立表面单独成单元', () => {
  const split = analyze(source, { cuts: ['root.bc'] });
  const handoff = buildHandoff(split, { device: 'ordered', fit: 2, source });
  assert.deepEqual(handoff.units.map(unit => [unit.surface, unit.patches.map(p => p.name)]), [
    ['S1', ['root']],
    ['S2', ['rim', 'tip']],
  ]);
  // The crack belongs to rim, so only S2 carries it.
  assert.equal(handoff.units[0].marks.length, 0);
  assert.deepEqual(handoff.units[0].provenance.excludedMarks, [0]);
  assert.equal(handoff.units[1].marks.length, 1);
});

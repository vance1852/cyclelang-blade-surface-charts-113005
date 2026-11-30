import test from 'node:test';
import assert from 'node:assert/strict';
import { readInput } from '../input.mjs';
import { analyze, CompileError } from '../src/compile.mjs';

const { source } = await readInput();
const program = Buffer.from(source).toString('utf8');

function programWithoutOutside() {
  return program.replace(' outside;', ';');
}

test('夹具规程编译为单一已定向表面', () => {
  const analysis = analyze(source);
  assert.equal(analysis.surfaces.length, 1);
  const [surface] = analysis.surfaces;
  assert.equal(surface.status, 'unique');
  assert.deepEqual(surface.patches, ['root', 'rim', 'tip']);
  assert.deepEqual(surface.anchors, ['root']);
  assert.deepEqual(surface.selected.signs, { root: 1, rim: -1, tip: 1 });
});

test('缝两侧同向声明时片符号必须相反', () => {
  const analysis = analyze(source);
  const [seam] = analysis.seams;
  assert.equal(seam.sameTraversal, true);
  assert.equal(seam.parity, -1);
  const signs = analysis.surfaces[0].selected.signs;
  assert.equal(signs[seam.leftPatch] * signs[seam.rightPatch], seam.parity);
});

test('移除锚点后整组可翻转，两种朝向都存在', () => {
  const analysis = analyze(programWithoutOutside());
  const [surface] = analysis.surfaces;
  assert.equal(surface.status, 'flippable');
  assert.equal(surface.orientations.length, 2);
  assert.equal(surface.selected, surface.orientations[0]);
  for (const name of surface.patches) {
    assert.equal(surface.orientations[0].signs[name], -surface.orientations[1].signs[name]);
  }
});

test('翻转未锚组内一片会带动整个表面', () => {
  const analysis = analyze(programWithoutOutside(), { flips: ['rim'] });
  const [surface] = analysis.surfaces;
  assert.equal(surface.status, 'flippable');
  assert.equal(surface.flipReport.applied, true);
  assert.deepEqual(surface.flipReport.affected, ['root', 'rim', 'tip']);
  assert.equal(surface.selected, surface.orientations[1]);
  assert.deepEqual(surface.selected.signs, { root: -1, rim: 1, tip: -1 });
});

test('有锚组中翻转单片被拒绝并给出去锚点的路径', () => {
  const analysis = analyze(source, { flips: ['rim'] });
  const [surface] = analysis.surfaces;
  assert.equal(surface.status, 'conflict');
  assert.equal(surface.flipReport.applied, false);
  assert.equal(surface.selected, null);
  const [conflict] = analysis.conflicts;
  assert.equal(conflict.kind, 'anchor-flip');
  assert.equal(conflict.patch, 'rim');
  assert.equal(conflict.anchor, 'root');
  assert.deepEqual(conflict.seamIds, [0]);
  assert.deepEqual(analysis.reSew.map(entry => entry.key), ['root.bc+rim.bc']);
});

test('翻转锚定片不静默执行，而是报告与锚点冲突', () => {
  const analysis = analyze(source, { flips: ['root'] });
  const [surface] = analysis.surfaces;
  assert.equal(surface.status, 'conflict');
  assert.equal(surface.flipReport.applied, false);
  assert.equal(analysis.conflicts[0].kind, 'anchored-flip');
  assert.equal(analysis.conflicts[0].patch, 'root');
});

test('未知片无法翻转', () => {
  assert.throws(() => analyze(source, { flips: ['nope'] }), CompileError);
});

test('奇数条反向缝合的闭环无法同时满足，列出全部候选缝', () => {
  const twisted = `patch A (a,b,c,d);
patch B (a,b,e);
patch C (b,e,c,d);
seam A.ab B.ab opposite;
seam B.be C.be opposite;
seam A.cd C.cd opposite;
`;
  const analysis = analyze(twisted);
  const [surface] = analysis.surfaces;
  assert.equal(surface.status, 'conflict');
  const [conflict] = analysis.conflicts;
  assert.equal(conflict.kind, 'odd-cycle');
  assert.deepEqual([...conflict.seamIds].sort(), [0, 1, 2]);
  assert.deepEqual(analysis.reSew.map(entry => entry.seamId).sort(), [0, 1, 2]);
  assert.match(conflict.message, /re-sew/);
});

test('剪开闭环上任一缝即可一致定向', () => {
  const twisted = `patch A (a,b,c,d);
patch B (a,b,e);
patch C (b,e,c,d);
seam A.ab B.ab opposite;
seam B.be C.be opposite;
seam A.cd C.cd opposite;
`;
  for (const cut of [0, 1, 2]) {
    const analysis = analyze(twisted, { cuts: [cut] });
    assert.notEqual(analysis.surfaces[0].status, 'conflict');
    assert.equal(analysis.conflicts.length, 0);
  }
});

test('剪开缝合把表面拆成独立交接单元', () => {
  const analysis = analyze(programWithoutOutside(), { cuts: ['root.bc'] });
  assert.deepEqual(analysis.surfaces.map(surface => [surface.id, surface.patches, surface.status]), [
    ['S1', ['root'], 'flippable'],
    ['S2', ['rim', 'tip'], 'flippable'],
  ]);
  assert.deepEqual(analysis.surfaces[1].openEdges, []);
  assert.equal(analysis.patches.rim.surface, 'S2');
  const cutSeam = analysis.seams.find(seam => seam.id === 0);
  assert.equal(cutSeam.cut, true);
});

test('同一表面内两个锚点互相矛盾时报锚点冲突', () => {
  const conflict = `patch p (a,b,c) outside;
patch q (b,c,d) outside;
seam p.bc q.bc opposite;
`;
  const analysis = analyze(conflict);
  const [surface] = analysis.surfaces;
  assert.equal(surface.status, 'conflict');
  assert.equal(analysis.conflicts[0].kind, 'anchor-conflict');
  assert.deepEqual([...analysis.conflicts[0].patches].sort(), ['p', 'q']);
});

test('原始标注索引在分析结果中保持稳定', () => {
  const analysis = analyze(source);
  assert.deepEqual(analysis.patchOrder, ['root', 'rim', 'tip']);
  assert.deepEqual(analysis.marks.map(mark => [mark.id, mark.patch, mark.side]), [[0, 'rim', 'bc']]);
  assert.deepEqual(analysis.marks[0].direction, { from: 'b', to: 'c' });
  assert.deepEqual(analysis.marks[0].across, { seamId: 0, patch: 'root', side: 'bc', cut: false });
});

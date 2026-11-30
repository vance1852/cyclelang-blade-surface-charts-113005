import test from 'node:test';
import assert from 'node:assert/strict';
import { readInput } from '../input.mjs';
import { analyze } from '../src/compile.mjs';
import { buildTechnicianReport } from '../src/technician.mjs';

const { source } = await readInput();

test('技术员报告按目标列出可交接表面与闭合结论', () => {
  const report = buildTechnicianReport(analyze(source), { source });
  assert.deepEqual(report.runs.map(run => [run.device, run.fit, run.accepted]), [
    ['indexed', 1, true],
    ['ordered', 1, false],
    ['ordered', 2, true],
  ]);
  assert.deepEqual(report.surfaces.map(surface => [surface.surface, surface.status, surface.deliverable]), [
    ['S1', 'unique', true],
  ]);
  assert.equal(report.reSew.length, 0);
});

test('裂纹报告追溯每一目标上它落在哪一面、哪个方向', () => {
  const report = buildTechnicianReport(analyze(source), { source });
  const [crack] = report.cracks;
  assert.equal(crack.markId, 0);
  assert.equal(crack.patch, 'rim');
  assert.equal(crack.side, 'bc');
  assert.equal(crack.anchorFraction, '1/3');
  assert.deepEqual(crack.direction, { from: 'b', to: 'c' });
  assert.equal(crack.acrossSeam.seamId, 0);
  assert.deepEqual(
    crack.reads.map(read => [read.device, read.fit, read.renderedSide, read.position, read.accepted]),
    [
      ['indexed', 1, 'cb', '2/3', true],
      ['ordered', 1, 'bc', '1/3', true],
      ['ordered', 2, 'cb', '2/3', true],
    ],
  );
});

test('冲突组给出需要重新接缝的闭环与可独立交接的表面', () => {
  const twisted = `patch A (a,b,c,d);
patch B (a,b,e);
patch C (b,e,c,d);
seam A.ab B.ab opposite;
seam B.be C.be opposite;
seam A.cd C.cd opposite;
mark crack on B.ab from a near 1/4;
`;
  const analysis = analyze(twisted);
  const report = buildTechnicianReport(analysis, { source: null });
  assert.deepEqual(report.blocked, ['S1']);
  assert.equal(report.surfaces[0].deliverable, false);
  assert.equal(report.runs.length, 0);
  assert.deepEqual(report.reSew.map(entry => entry.seamId).sort(), [0, 1, 2]);
  assert.equal(report.cracks[0].reads.length, 0);
});

test('剪开缝后各表面分别可交接，标记只随所属表面走', () => {
  const analysis = analyze(source, { cuts: ['root.bc'] });
  const report = buildTechnicianReport(analysis, { source });
  // root keeps its anchor; rim+tip are now a free (flippable) pair.
  assert.deepEqual(report.surfaces.map(surface => [surface.surface, surface.patches, surface.status]), [
    ['S1', ['root'], 'unique'],
    ['S2', ['rim', 'tip'], 'flippable'],
  ]);
  // S1 has no marks; S2 carries the crack.
  const s1Runs = report.runs.filter(run => run.surface === 'S1');
  const s2Runs = report.runs.filter(run => run.surface === 'S2');
  assert.equal(s1Runs[0].marks.length, 0);
  assert.equal(s2Runs[0].marks.length, 1);
  assert.equal(report.cracks[0].surface, 'S2');
});

test('重新办理时换一组片和目标得到独立报告', () => {
  const other = `patch west (m,n,o) outside;
patch east (n,o,p);
seam west.no east.no opposite;
mark crack on east.no from n near 1/2;
`;
  const first = buildTechnicianReport(analyze(source), { source });
  const second = buildTechnicianReport(analyze(other), { source: null });
  assert.deepEqual(first.runs.map(run => run.accepted), [true, false, true]);
  assert.deepEqual(second.runs.map(run => run.accepted), [true, false, true]);
  assert.equal(second.cracks[0].patch, 'east');
  assert.equal(second.surfaces[0].surface, 'S1');
});

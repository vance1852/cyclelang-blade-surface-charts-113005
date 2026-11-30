import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProgram } from '../src/lang.mjs';
import { fraction, parseFraction, complement, sameFraction, formatFraction } from '../src/rational.mjs';

test('规程解析出片、缝合与裂纹标记', () => {
  const program = parseProgram(`patch root (a,b,c) outside;
patch rim (b,c,d);
patch tip (c,d,e);
seam root.bc rim.bc opposite;
seam rim.cd tip.cd opposite;
mark crack on rim.bc from b near 1/3;
`);
  assert.deepEqual(program.patches.map(patch => [patch.name, patch.vertices, patch.outside]), [
    ['root', ['a', 'b', 'c'], true],
    ['rim', ['b', 'c', 'd'], false],
    ['tip', ['c', 'd', 'e'], false],
  ]);
  assert.deepEqual(program.seams.map(seam => [seam.left.key, seam.right.key]), [
    ['root.bc', 'rim.bc'],
    ['rim.cd', 'tip.cd'],
  ]);
  assert.equal(program.marks.length, 1);
  assert.equal(program.marks[0].fraction, '1/3');
  assert.equal(program.marks[0].from, 'b');
});

test('边名可用顶点或两端点串出，仍按声明方向解释', () => {
  const program = parseProgram(`patch p (a,b,c);
patch q (b,a,d);
seam p.ab q.ba opposite;
`);
  const [seam] = program.seams;
  assert.deepEqual([seam.left.from, seam.left.to], ['a', 'b']);
  // q.ba names the side b->a: the reverse traversal of p.ab.
  assert.deepEqual([seam.right.from, seam.right.to], ['b', 'a']);
  assert.equal(seam.right.label, 'ba');
});

test('单顶点边名指向从该顶点出发的边', () => {
  const program = parseProgram(`patch p (a,b,c);
patch q (a,b,d);
seam p.a q.a opposite;
`);
  const [seam] = program.seams;
  assert.deepEqual([seam.left.from, seam.left.to], ['a', 'b']);
  assert.deepEqual([seam.right.from, seam.right.to], ['a', 'b']);
});

test('缝合必须落在同一物理边上', () => {
  assert.throws(
    () => parseProgram('patch p (a,b,c);\npatch q (b,c,d);\nseam p.ab q.bc opposite;\n'),
    /different edges|not an edge|same physical/,
  );
});

test('一条边不能被两条缝合同时占用', () => {
  assert.throws(
    () => parseProgram(`patch p (a,b,c);
patch q (b,c,d);
patch r (b,c,e);
seam p.bc q.bc opposite;
seam p.bc r.bc opposite;
`),
    /already seamed/,
  );
});

test('锚点只能指向已声明的片，且不能重复', () => {
  assert.throws(() => parseProgram('patch p (a,b,c);\nanchor q outside;\n'), /undeclared/);
  assert.throws(() => parseProgram('patch p (a,b,c) outside;\nanchor p outside;\n'), /already anchored/);
});

test('裂纹锚点必须在该边上', () => {
  assert.throws(
    () => parseProgram('patch p (a,b,c);\nmark crack on p.ab from c near 1/2;\n'),
    /not on/,
  );
});

test('语法错误带行号', () => {
  assert.throws(() => parseProgram('patch p (a,b,c);\nfrobnicate x;\n'), /line 2/);
});

test('有理数精确互补', () => {
  assert.equal(formatFraction(complement(fraction(1, 3))), '2/3');
  assert.ok(sameFraction(parseFraction('2/3'), complement(parseFraction('1/3'))));
  assert.equal(formatFraction(parseFraction('0.25')), '1/4');
  assert.ok(sameFraction(parseFraction('0.5'), fraction(1, 2)));
});

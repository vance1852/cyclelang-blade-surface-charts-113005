// Orientation compiler.
//
// Model
// -----
// A patch's declared vertex order is a directed boundary cycle.  Orientation
// sign s=+1 means the surface is rendered following that cycle (outward when
// the patch is anchored); s=-1 means the cycle is reversed.
//
// A seam ties two directed sides that are the same physical edge.  When both
// patches declared the shared edge from the same endpoint the traversals are
// parallel and the signs must differ (parity -1); when one declared it
// reversed the signs must agree (parity +1).  So every seam is the constraint
//   s_right = parity * s_left.
//
// Orientation is therefore a signed-graph 2-colouring problem.  Every
// independent surface (a seam-connected component, with explicitly cut seams
// removed) gets exactly one status:
//
//   unique     anchored and consistent: one outward orientation
//   flippable  consistent but unanchored: two global orientations
//   conflict   an odd cycle or disagreeing anchors: no orientation satisfies
//              every seam at once; witness cycles name the seams to re-sew.
//
// Flipping an unanchored patch seeds the whole component's other phase, so the
// flip reaches every neighbour.  In an anchored component no single patch can
// flip without reversing its seams; that is reported with the seam path to the
// anchor, never silently dropped.

import { parseProgram } from './lang.mjs';
import { formatFraction, isUnitInterval, parseFraction } from './rational.mjs';

export class CompileError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'CompileError';
    Object.assign(this, details);
  }
}

const NEGATE = sign => (sign === 1 ? -1 : 1);

function pathToRoot(node, parent) {
  const nodes = [node];
  const seamIds = [];
  let current = node;
  while (parent.has(current)) {
    seamIds.push(parent.get(current).seamId);
    current = parent.get(current).node;
    nodes.push(current);
  }
  return { nodes, seamIds };
}

function witnessCycle(a, b, closingSeam, parent) {
  const pathA = pathToRoot(a, parent);
  const pathB = pathToRoot(b, parent);
  const indexInB = new Map(pathB.nodes.map((node, index) => [node, index]));
  const lca = pathA.nodes.find(node => indexInB.has(node));
  if (lca === undefined) {
    return {
      nodes: [a, b],
      seamIds: closingSeam === null ? [] : [closingSeam],
    };
  }
  const aIndex = pathA.nodes.indexOf(lca);
  const bIndex = indexInB.get(lca);
  const seamIds = [
    ...pathA.seamIds.slice(0, aIndex),
    ...(closingSeam === null ? [] : [closingSeam]),
    ...pathB.seamIds.slice(0, bIndex).reverse(),
  ];
  const nodes = [...pathA.nodes.slice(0, aIndex + 1), ...pathB.nodes.slice(0, bIndex).reverse()];
  return { nodes, seamIds };
}

function solveComponent(members, adjacency, anchorNames) {
  const signs = new Map();
  const parent = new Map();
  const conflicts = [];
  const queue = [];

  for (const name of members) {
    if (anchorNames.has(name)) {
      signs.set(name, 1);
      queue.push(name);
    }
  }
  if (queue.length === 0 && members.length > 0) {
    signs.set(members[0], 1);
    queue.push(members[0]);
  }

  while (queue.length > 0) {
    const node = queue.shift();
    const sign = signs.get(node);
    for (const edge of adjacency.get(node) ?? []) {
      if (!members.includes(edge.to)) continue;
      const expected = sign * edge.parity;
      if (!signs.has(edge.to)) {
        signs.set(edge.to, expected);
        parent.set(edge.to, { node, seamId: edge.seamId });
        queue.push(edge.to);
      } else if (signs.get(edge.to) !== expected) {
        const cycle = witnessCycle(node, edge.to, edge.seamId, parent);
        const seamIds = [...new Set(cycle.seamIds)];
        const anchoredInside = cycle.nodes.filter(name => anchorNames.has(name));
        conflicts.push({
          kind: anchoredInside.length >= 2 ? 'anchor-conflict' : 'odd-cycle',
          seamIds,
          patches: cycle.nodes,
          message: anchoredInside.length >= 2
            ? `anchors ${anchoredInside.join(', ')} demand incompatible outside orientations; re-sew one seam on the path or re-anchor`
            : `seam #${edge.seamId} closes a cycle with an odd number of reversals; re-sew (cut) one seam in the cycle`,
        });
      }
    }
  }
  return { signs, parent, conflicts };
}

function dedupeConflicts(conflicts) {
  const seen = new Set();
  return conflicts.filter(conflict => {
    const key = `${conflict.kind}:${[...conflict.seamIds].sort((a, b) => a - b).join(',')}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function makeSide(patchName, patch, index) {
  const from = patch.vertices[index];
  const to = patch.vertices[(index + 1) % patch.vertices.length];
  return {
    patch: patchName,
    index,
    from,
    to,
    label: `${from}${to}`,
    key: `${patchName}.${from}${to}`,
  };
}

export function analyze(programOrSource, options = {}) {
  const program = typeof programOrSource === 'string' || Buffer.isBuffer(programOrSource)
    ? parseProgram(programOrSource)
    : programOrSource;

  const patches = new Map();
  for (const decl of program.patches) {
    const patch = {
      name: decl.name,
      vertices: [...decl.vertices],
      outside: Boolean(decl.outside),
      sides: [],
    };
    patch.sides = patch.vertices.map((_, index) => makeSide(patch.name, patch, index));
    patches.set(patch.name, patch);
  }

  const flips = [...new Set(options.flips ?? [])];
  for (const name of flips) {
    if (!patches.has(name)) {
      throw new CompileError(`flip of unknown patch: ${name}`, { code: 'UNKNOWN_PATCH', patch: name });
    }
  }

  const rawCuts = [...new Set((options.cuts ?? []).map(String))];
  const seamBySide = new Map();
  for (const [id, seam] of program.seams.entries()) {
    seamBySide.set(seam.left.key, id);
    seamBySide.set(seam.right.key, id);
  }
  const cutSeamIds = new Set();
  for (const key of rawCuts) {
    if (/^\d+$/.test(key)) {
      if (Number(key) >= program.seams.length) {
        throw new CompileError(`cut refers to unknown seam: ${key}`, { code: 'UNKNOWN_CUT' });
      }
      cutSeamIds.add(Number(key));
    } else if (key.startsWith('seam:')) {
      const id = Number(key.slice(5));
      if (!Number.isInteger(id) || id < 0 || id >= program.seams.length) {
        throw new CompileError(`cut refers to unknown seam: ${key}`, { code: 'UNKNOWN_CUT' });
      }
      cutSeamIds.add(id);
    } else if (seamBySide.has(key)) {
      cutSeamIds.add(seamBySide.get(key));
    } else {
      throw new CompileError(`cut refers to unknown seam or side: ${key}`, { code: 'UNKNOWN_CUT' });
    }
  }

  const seams = program.seams.map((decl, id) => {
    const leftPatch = patches.get(decl.left.patch);
    const rightPatch = patches.get(decl.right.patch);
    const left = leftPatch.sides.find(side => side.from === decl.left.from && side.to === decl.left.to);
    const right = rightPatch.sides.find(side => side.from === decl.right.from && side.to === decl.right.to);
    if (!left || !right) throw new CompileError(`seam #${id} references a side that vanished`);
    const parity = left.from === right.from ? -1 : 1;
    return {
      id,
      left: left.key,
      right: right.key,
      leftPatch: left.patch,
      rightPatch: right.patch,
      leftSide: { from: left.from, to: left.to },
      rightSide: { from: right.from, to: right.to },
      endpoints: [left.from, left.to],
      sameTraversal: parity === -1,
      parity,
      cut: cutSeamIds.has(id),
    };
  });

  const marks = program.marks.map(decl => {
    const patch = patches.get(decl.patch);
    const side = patch.sides.find(entry => entry.from === decl.sideFrom && entry.to === decl.sideTo);
    if (!side) throw new CompileError(`mark #${decl.id} references a side that vanished`);
    const fraction = parseFraction(decl.fraction);
    if (!isUnitInterval(fraction)) {
      throw new CompileError(`mark position out of range: ${decl.fraction}`, { code: 'MARK_RANGE', patch: decl.patch });
    }
    const pointFromSideStart = decl.from === side.from
      ? fraction
      : { num: fraction.den - fraction.num, den: fraction.den };
    const seam = seams.find(entry =>
      (entry.leftPatch === decl.patch && entry.left === side.key) ||
      (entry.rightPatch === decl.patch && entry.right === side.key));
    let across = null;
    if (seam) {
      const otherPatch = seam.leftPatch === decl.patch ? seam.rightPatch : seam.leftPatch;
      const otherSide = seam.leftPatch === decl.patch ? seam.rightSide : seam.leftSide;
      across = {
        seamId: seam.id,
        patch: otherPatch,
        side: `${otherSide.from}${otherSide.to}`,
        cut: seam.cut,
      };
    }
    return {
      id: decl.id,
      patch: decl.patch,
      side: side.label,
      sideFrom: side.from,
      sideTo: side.to,
      sideIndex: side.index,
      anchorVertex: decl.from,
      anchorFraction: fraction,
      sourceFraction: formatFraction(fraction),
      positionFromStart: pointFromSideStart,
      direction: { from: side.from, to: side.to },
      readDirection: decl.from === side.from
        ? { from: side.from, to: side.to }
        : { from: side.to, to: side.from },
      across,
    };
  });

  // Independent surfaces: seam-connected components with cut seams removed.
  const adjacency = new Map();
  for (const name of patches.keys()) adjacency.set(name, []);
  for (const seam of seams) {
    if (seam.cut) continue;
    adjacency.get(seam.leftPatch).push({ to: seam.rightPatch, parity: seam.parity, seamId: seam.id });
    adjacency.get(seam.rightPatch).push({ to: seam.leftPatch, parity: seam.parity, seamId: seam.id });
  }

  const order = [...patches.keys()];
  const anchoredNames = new Set([...patches.values()].filter(patch => patch.outside).map(patch => patch.name));
  const visited = new Set();
  const surfaces = [];
  const patchSurface = new Map();

  for (const seed of order) {
    if (visited.has(seed)) continue;
    const stack = [seed];
    const members = [];
    while (stack.length > 0) {
      const current = stack.pop();
      if (visited.has(current)) continue;
      visited.add(current);
      members.push(current);
      for (const edge of adjacency.get(current) ?? []) {
        if (!visited.has(edge.to)) stack.push(edge.to);
      }
    }
    const memberSet = new Set(members);
    members.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const surface = {
      id: `S${surfaces.length + 1}`,
      patches: members,
      anchors: members.filter(name => anchoredNames.has(name)),
      anchored: members.some(name => anchoredNames.has(name)),
      seams: seams.filter(seam => !seam.cut && memberSet.has(seam.leftPatch)).map(seam => seam.id),
      cutSeams: seams.filter(seam => seam.cut && memberSet.has(seam.leftPatch)).map(seam => seam.id),
      openEdges: seams.filter(seam => seam.cut && memberSet.has(seam.leftPatch)).flatMap(seam => {
        const sides = [];
        if (memberSet.has(seam.leftPatch)) sides.push({ patch: seam.leftPatch, side: seam.left.replace(/^[^.]*\./, '') });
        if (memberSet.has(seam.rightPatch)) sides.push({ patch: seam.rightPatch, side: seam.right.replace(/^[^.]*\./, '') });
        return sides;
      }),
      status: 'unique',
      signs: {},
      orientations: [],
      selected: null,
      conflicts: [],
      flipReport: { requested: [], applied: false },
    };

    const base = solveComponent(members, adjacency, anchoredNames);
    const componentFlips = flips.filter(name => memberSet.has(name));
    let conflicts = dedupeConflicts(base.conflicts);

    if (conflicts.length === 0 && surface.anchored && componentFlips.length > 0) {
      for (const patch of componentFlips) {
        const path = pathToRoot(patch, base.parent);
        const anchor = path.nodes[path.nodes.length - 1];
        conflicts.push({
          kind: anchoredNames.has(patch) ? 'anchored-flip' : 'anchor-flip',
          patch,
          anchor,
          seamIds: [...path.seamIds],
          patches: path.nodes,
          message: anchoredNames.has(patch)
            ? `patch ${patch} is anchored outside and cannot be flipped`
            : `flipping unanchored patch ${patch} reverses every side it shares; the seam path to anchored patch ${anchor} can no longer be opposite. ` +
              `Flip the whole blade group or re-sew along the path.`,
          affected: [...members],
        });
      }
      conflicts = dedupeConflicts(conflicts);
    }

    if (conflicts.length > 0) {
      surface.status = 'conflict';
      surface.conflicts = conflicts;
      surface.flipReport = {
        requested: componentFlips,
        applied: false,
        reason: 'surface cannot be consistently oriented; request was not applied',
      };
    } else if (surface.anchored) {
      const signs = Object.fromEntries(members.map(name => [name, base.signs.get(name)]));
      surface.status = 'unique';
      surface.signs = signs;
      surface.orientations = [{ phase: 1, signs: { ...signs } }];
      surface.selected = { phase: 1, signs: { ...signs } };
      surface.flipReport = { requested: [], applied: false };
    } else {
      const signs = Object.fromEntries(members.map(name => [name, base.signs.get(name)]));
      const alternate = Object.fromEntries(members.map(name => [name, NEGATE(base.signs.get(name))]));
      surface.status = 'flippable';
      surface.signs = signs;
      surface.orientations = [
        { phase: 1, signs: { ...signs } },
        { phase: 2, signs: { ...alternate } },
      ];
      surface.selected = componentFlips.length > 0
        ? surface.orientations[1]
        : surface.orientations[0];
      surface.flipReport = componentFlips.length > 0
        ? {
          requested: componentFlips,
          applied: true,
          affected: [...members],
          note: 'whole unanchored surface toggled together; its outside is still unpinned',
        }
        : { requested: [], applied: false };
    }

    surface.certified = surface.status === 'unique';
    surface.ambiguous = surface.status === 'flippable';
    surface.independent = surface.status !== 'conflict';
    for (const name of members) patchSurface.set(name, surface.id);
    surfaces.push(surface);
  }

  const publicSeams = seams.map(seam => ({
    id: seam.id,
    left: seam.left,
    right: seam.right,
    leftPatch: seam.leftPatch,
    rightPatch: seam.rightPatch,
    endpoints: seam.endpoints,
    sameTraversal: seam.sameTraversal,
    parity: seam.parity,
    cut: seam.cut,
  }));

  const conflicts = surfaces.flatMap(surface => surface.conflicts.map(conflict => ({
    surface: surface.id,
    ...conflict,
    candidateCuts: conflict.seamIds.map(id => ({
      seamId: id,
      left: seams[id].left,
      right: seams[id].right,
      key: `${seams[id].left}+${seams[id].right}`,
    })),
  })));

  return {
    patchOrder: order,
    patches: Object.fromEntries([...patches].map(([name, patch]) => [name, {
      name,
      vertices: patch.vertices,
      outside: patch.outside,
      surface: patchSurface.get(name),
      sides: patch.sides.map(side => ({ ...side })),
    }])),
    seams: publicSeams,
    marks,
    surfaces,
    conflicts,
    flips,
    cuts: [...cutSeamIds],
    reSew: conflicts.flatMap(conflict => conflict.candidateCuts.map(cut => ({
      surface: conflict.surface,
      kind: conflict.kind,
      ...cut,
    }))),
  };
}

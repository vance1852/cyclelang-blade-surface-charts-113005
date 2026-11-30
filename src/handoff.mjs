// Handoff materialisation.
//
// A handoff unit is one independently deliverable surface.  It carries enough
// provenance that a receiver's read can be mapped back to the original
// annotation index without guessing: every patch keeps its source name and
// vertex order, every mark keeps its source id and declared fraction, and the
// side map states exactly how the rendered winding relates to the declared one.
//
// Two delivery bases exist because target viewers differ:
//
//   indexed  the viewer honours a per-patch orientation marker.  Vertices stay
//            in declared order; the marker carries the compiled sign.
//   ordered  the viewer only draws the materialised vertex order.
//              fit 1  declared winding (marker not applied)
//              fit 2  oriented winding; patches with sign -1 are reversed
//
// Reversing a patch's vertex order reverses every directed side, so each
// source side is remapped (bc -> cb) and each mark's position, measured from a
// side's start, is complemented.  The sideMap and per-mark provenance record
// that mapping explicitly, so a reader that only sees "cb at 2/3" can still be
// proven to have read the original "bc at 1/3" crack.

import { createHash } from 'node:crypto';
import { formatFraction } from './rational.mjs';

export const HANDOFF_VERSION = 'blade-handoff/1';

export function sourceDigest(source) {
  return createHash('sha256').update(Buffer.from(source)).digest('hex');
}

function reverseVertices(vertices) {
  return [vertices[0], ...vertices.slice(1).reverse()];
}

function rotateVertices(vertices, offset) {
  const n = vertices.length;
  const shift = ((offset % n) + n) % n;
  return [...vertices.slice(shift), ...vertices.slice(0, shift)];
}

function complementFraction(value) {
  return { num: value.den - value.num, den: value.den };
}

function buildSideMap(sourcePatch, displayReversed) {
  const sideMap = {};
  for (const side of sourcePatch.sides) {
    sideMap[side.label] = {
      source: { from: side.from, to: side.to, label: side.label, index: side.index },
      rendered: displayReversed
        ? { from: side.to, to: side.from, label: `${side.to}${side.from}` }
        : { from: side.from, to: side.to, label: `${side.from}${side.to}` },
      reversed: displayReversed,
    };
  }
  return sideMap;
}

function buildPatchUnit(analysis, patchName, sign, basis, rotation) {
  const sourcePatch = analysis.patches[patchName];
  // What the target viewer will actually draw for this patch:
  //  - orientation basis: the marker is applied, so sign -1 reverses every side
  //  - winding-oriented: the producer reversed the vertex order for sign -1
  //  - winding-declared: the marker is ignored and the declared order is drawn
  const displayReversed = sign === -1 &&
    (basis === 'orientation' || basis === 'winding-oriented');
  const oriented = basis === 'winding-oriented' && sign === -1;
  let vertices = oriented ? reverseVertices(sourcePatch.vertices) : [...sourcePatch.vertices];
  if (rotation) vertices = rotateVertices(vertices, rotation);
  const sideMap = buildSideMap(sourcePatch, displayReversed);
  const edgeOrder = vertices.map((from, index) => {
    const to = vertices[(index + 1) % vertices.length];
    return { index, from, to, label: `${from}${to}` };
  });
  return {
    name: patchName,
    sourceVertices: [...sourcePatch.vertices],
    vertices,
    orientation: sign,
    markerApplied: basis !== 'winding-declared',
    reversed: displayReversed,
    vertexOrderReversed: oriented,
    rotation: rotation ?? 0,
    edgeOrder,
    sideMap,
    anchoredOutside: sourcePatch.outside,
  };
}

function buildMarkUnit(analysis, mark, patchUnit) {
  const mapping = patchUnit.sideMap[mark.side];
  if (!mapping) throw new Error(`mark ${mark.id} refers to unmapped side ${mark.side}`);
  const renderedSide = mapping.rendered;
  const position = mapping.reversed
    ? complementFraction(mark.positionFromStart)
    : mark.positionFromStart;

  let across = null;
  if (mark.across) {
    const neighborPatch = analysis.patches[mark.across.patch];
    const neighborSide = neighborPatch.sides.find(side => side.label === mark.across.side);
    // The physical point is at the same fraction from the same anchor vertex.
    // Which end of the neighbour's directed side that is decides its sign.
    const sameStart = neighborSide.from === mark.anchorVertex;
    across = {
      sourceSeamId: mark.across.seamId,
      cut: mark.across.cut,
      patch: mark.across.patch,
      side: neighborSide.label,
      anchorVertex: mark.anchorVertex,
      fraction: mark.anchorFraction,
      direction: {
        sideSign: sameStart ? 1 : -1,
        from: mark.anchorVertex,
        to: sameStart ? neighborSide.to : neighborSide.from,
      },
    };
  }

  return {
    sourceMarkId: mark.id,
    sourcePatchIndex: analysis.patchOrder.indexOf(mark.patch),
    sourceSideIndex: mark.sideIndex,
    patch: mark.patch,
    sourceSide: mark.side,
    renderedSide: renderedSide.label,
    reversed: mapping.reversed,
    attribution: 'read from source annotation; source index preserved',
    endpoints: [renderedSide.from, renderedSide.to],
    position: formatFraction(position),
    positionFraction: position,
    anchorVertex: renderedSide.from,
    source: {
      endpoints: [mark.sideFrom, mark.sideTo],
      position: mark.sourceFraction,
      anchorVertex: mark.anchorVertex,
      direction: mark.direction,
      readDirection: mark.readDirection,
    },
    direction: {
      sideSign: mapping.reversed ? -1 : 1,
      from: renderedSide.from,
      to: renderedSide.to,
    },
    across,
  };
}

function buildSeamUnit(analysis, seam, patchUnits) {
  const leftUnit = patchUnits[seam.leftPatch];
  const rightUnit = patchUnits[seam.rightPatch];
  return {
    sourceSeamId: seam.id,
    left: seam.left,
    right: seam.right,
    leftPatch: seam.leftPatch,
    rightPatch: seam.rightPatch,
    endpoints: seam.endpoints,
    parity: seam.parity,
    directions: [leftUnit.orientation, rightUnit.orientation],
    rendered: [
      { patch: seam.leftPatch, side: leftUnit.sideMap[seam.left.split('.')[1]].rendered.label },
      { patch: seam.rightPatch, side: rightUnit.sideMap[seam.right.split('.')[1]].rendered.label },
    ],
    sourceSides: [seam.left.split('.')[1], seam.right.split('.')[1]],
  };
}

export function buildHandoff(analysis, {
  device = 'indexed',
  fit = 1,
  surfaceId = null,
  source = null,
  rotate = null,
} = {}) {
  if (device !== 'indexed' && device !== 'ordered') throw new Error(`unknown device ${device}`);
  if (device === 'indexed' && fit !== 1) throw new Error('indexed viewer has a single fit');
  if (device === 'ordered' && fit !== 1 && fit !== 2) throw new Error('ordered viewer fits are 1 and 2');

  const basis = device === 'indexed'
    ? 'orientation'
    : fit === 2 ? 'winding-oriented' : 'winding-declared';

  const surfaces = surfaceId
    ? analysis.surfaces.filter(surface => surface.id === surfaceId)
    : analysis.surfaces.filter(surface => surface.status !== 'conflict');
  if (surfaceId && surfaces.length === 0) {
    throw new Error(`unknown surface ${surfaceId}`);
  }

  const digest = source === null ? null : sourceDigest(source);
  const units = [];
  for (const surface of surfaces) {
    const patchUnits = {};
    for (const name of surface.patches) {
      const sign = surface.selected?.signs[name] ?? 1;
      const rotation = rotate?.[name] ?? 0;
      patchUnits[name] = buildPatchUnit(analysis, name, sign, basis, rotation);
    }
    const marks = analysis.marks
      .filter(mark => surface.patches.includes(mark.patch))
      .map(mark => buildMarkUnit(analysis, mark, patchUnits[mark.patch]));
    const seams = analysis.seams
      .filter(seam => !seam.cut && surface.patches.includes(seam.leftPatch))
      .map(seam => buildSeamUnit(analysis, seam, patchUnits));

    units.push({
      version: HANDOFF_VERSION,
      sourceDigest: digest,
      device,
      fit,
      basis,
      surface: surface.id,
      surfaceStatus: surface.status,
      anchorOutside: surface.anchored,
      independent: true,
      patches: surface.patches.map(name => patchUnits[name]),
      seams,
      marks,
      provenance: {
        patchOrder: surface.patches,
        marks: marks.map(mark => ({
          sourceMarkId: mark.sourceMarkId,
          patch: mark.patch,
          sourceSide: mark.sourceSide,
          renderedSide: mark.renderedSide,
          reversed: mark.reversed,
          sourcePosition: mark.source.position,
          renderedPosition: mark.position,
          note: mark.reversed
            ? 'vertex order reversed: side label and fraction complemented, source index unchanged'
            : 'side order preserved',
        })),
        seams: seams.map(seam => ({
          sourceSeamId: seam.sourceSeamId,
          left: seam.left,
          right: seam.right,
          rendered: seam.rendered,
          parity: seam.parity,
        })),
        excludedMarks: analysis.marks.filter(mark => !surface.patches.includes(mark.patch)).map(mark => mark.id),
      },
    });
  }

  return {
    version: HANDOFF_VERSION,
    device,
    fit,
    basis,
    sourceDigest: digest,
    units,
    blockedSurfaces: analysis.surfaces
      .filter(surface => surface.status === 'conflict')
      .map(surface => ({
        surface: surface.id,
        patches: surface.patches,
        reason: surface.conflicts.map(conflict => conflict.message),
        reSew: surface.conflicts.flatMap(conflict => conflict.seamIds.map(id => ({
          seamId: id,
          left: analysis.seams[id].left,
          right: analysis.seams[id].right,
          key: `${analysis.seams[id].left}+${analysis.seams[id].right}`,
        }))),
      })),
  };
}

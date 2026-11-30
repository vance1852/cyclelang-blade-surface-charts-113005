// Acceptance of a receiver's read, and sign-off.
//
// Acceptance is never taken from what a handoff unit *claims*.  It is derived
// from what the receiver actually shows:
//
//   * the loaded vertex cycle plus, on an indexed viewer, the orientation
//     marker; an ordered viewer has no marker, so only the cycle counts;
//   * the seam samples: a technician reads the direction of each drawn side;
//   * the crack samples: endpoints, side direction, and position on that side.
//
// A seam is closed only when both sides are real displayed edges covering the
// same physical endpoints, traversed in opposite directions, and any sample
// agrees with that display.  A crack is accepted only when its displayed side
// is a real edge and the sample's endpoints, direction and exact position map
// back to the source annotation (the declared fraction, complemented if the
// traversal is reversed).  Anything not displayed AND annotated is out of
// scope, never closed.

import { complement, sameFraction, parseFraction, formatFraction } from './rational.mjs';

export const CHANNEL = 'events';

// Unit-side view of what a viewer draws for one patch:
//   indexed  -> orientation marker applied to the loaded cycle
//   ordered  -> the loaded cycle, literally
export function drawnEdges(device, patch) {
  const vertices = patch.vertices;
  const cycle = vertices.map((from, index) => {
    const to = vertices[(index + 1) % vertices.length];
    return { from, to, label: `${from}${to}` };
  });
  if (device === 'ordered') return cycle;
  if (patch.orientation !== 1 && patch.orientation !== -1) {
    throw new Error(`indexed patch ${patch.patch} has no valid orientation marker`);
  }
  return patch.orientation === 1
    ? cycle
    : cycle.map(edge => ({ from: edge.to, to: edge.from, label: `${edge.to}${edge.from}`, reversed: true }));
}

function findEdge(edges, a, b) {
  return edges.find(edge => (edge.from === a && edge.to === b) || (edge.from === b && edge.to === a)) ?? null;
}

function signOnEndpoints(edge, endpoints) {
  if (edge.from === endpoints[0] && edge.to === endpoints[1]) return 1;
  if (edge.from === endpoints[1] && edge.to === endpoints[0]) return -1;
  return null;
}

function loadDisplay(unit, loadedPatches) {
  const display = new Map();
  for (const entry of loadedPatches) {
    const unitPatch = unit.patches.find(patch => patch.name === entry.patch);
    if (!unitPatch) throw new Error(`loaded patch ${entry.patch} is not part of surface ${unit.surface}`);
    if (unit.device === 'indexed' && entry.orientation !== 1 && entry.orientation !== -1) {
      // Never substitute the unit's own marker: what is displayed is what the
      // receiver reported.
      throw new Error(`indexed load of ${entry.patch} has no orientation marker`);
    }
    const patch = {
      patch: entry.patch,
      vertices: [...entry.vertices],
      orientation: unit.device === 'indexed' ? entry.orientation : null,
    };
    display.set(entry.patch, { ...patch, edges: drawnEdges(unit.device, patch) });
  }
  return display;
}

function emptySummary() {
  return { seamsDisplayed: 0, seamsClosed: 0, marksDisplayed: 0, marksAccepted: 0, outOfScope: 0 };
}

// `loadedPatches` is mandatory for a certified closure.  When it is absent (a
// capture that never carried the receiver's edge order) only the samples can be
// checked for internal agreement, and the result is explicitly labelled
// uncertified rather than inferred from the unit.
export function acceptReadings(unit, {
  loadedPatches,
  seamReads = [],
  markReads = [],
  attested = false,
  derived = false,
  evidence = loadedPatches ? 'loaded-order' : 'samples-only',
} = {}) {
  if (evidence === 'loaded-order' && !loadedPatches) evidence = 'samples-only';
  if (!loadedPatches) {
    return acceptSamplesOnly(unit, { seamReads, markReads, attested, derived });
  }
  const loaded = loadedPatches;
  let display;
  try {
    display = loadDisplay(unit, loaded);
  } catch (error) {
    return {
      surface: unit.surface,
      device: unit.device,
      fit: unit.fit,
      basis: unit.basis,
      sourceDigest: unit.sourceDigest,
      attested,
      derived,
      accepted: false,
      reason: error.message,
      items: [],
      outOfScope: [{ kind: 'load', reason: error.message }],
      summary: emptySummary(),
    };
  }

  const items = [];
  const outOfScope = [];

  const seamSamples = new Map();
  for (const sample of seamReads) {
    if (sample.kind !== undefined && sample.kind !== 'seam-read') continue;
    const seam = sample.seamId !== undefined
      ? unit.seams.find(entry => entry.sourceSeamId === sample.seamId)
      : unit.seams.find(entry => sameFaces(entry, sample.faces));
    if (!seam) {
      outOfScope.push({ kind: 'seam-sample', reason: 'sample does not match any seam of this surface', sample });
      continue;
    }
    seamSamples.set(seam.sourceSeamId, sample);
  }

  for (const seam of unit.seams) {
    const left = display.get(seam.leftPatch);
    const right = display.get(seam.rightPatch);
    if (!left || !right) {
      outOfScope.push({ kind: 'seam', seamId: seam.sourceSeamId, reason: 'seam patch was not loaded' });
      continue;
    }
    const endpoints = seam.endpoints;
    const leftDrawn = findEdge(left.edges, endpoints[0], endpoints[1]);
    const rightDrawn = findEdge(right.edges, endpoints[0], endpoints[1]);
    if (!leftDrawn || !rightDrawn) {
      outOfScope.push({
        kind: 'seam',
        seamId: seam.sourceSeamId,
        reason: 'seam side is not a displayed edge; closure not certified',
        missing: [
          leftDrawn ? null : seam.leftPatch,
          rightDrawn ? null : seam.rightPatch,
        ].filter(Boolean),
      });
      continue;
    }
    const opposite = leftDrawn.from === rightDrawn.to && leftDrawn.to === rightDrawn.from;
    const leftSign = signOnEndpoints(leftDrawn, endpoints);
    const rightSign = signOnEndpoints(rightDrawn, endpoints);
    const sample = seamSamples.get(seam.sourceSeamId) ?? null;
    const sampleAgrees = sample
      ? Array.isArray(sample.directions) &&
        sample.directions.length === 2 &&
        sample.directions[0] === leftSign &&
        sample.directions[1] === rightSign
      : null;
    const accepted = opposite && (sampleAgrees === null || sampleAgrees === true);
    items.push({
      kind: 'seam',
      seamId: seam.sourceSeamId,
      left: seam.left,
      right: seam.right,
      faces: [seam.leftPatch, seam.rightPatch],
      displayed: [
        { patch: seam.leftPatch, from: leftDrawn.from, to: leftDrawn.to, sign: leftSign },
        { patch: seam.rightPatch, from: rightDrawn.from, to: rightDrawn.to, sign: rightSign },
      ],
      sample: sample ? { directions: sample.directions, endpoints: sample.endpoints ?? null } : null,
      sampled: sample !== null,
      opposite,
      sampleAgrees,
      accepted,
      reason: accepted
        ? (sampleAgrees === null
          ? 'both sides displayed and opposite; no sample, closure from loaded order'
          : 'both sides displayed opposite and the sample agrees')
        : !opposite
          ? 'both sides displayed but traversed in the same direction; closure cannot be certified'
          : 'the seam sample contradicts the loaded edge order',
    });
  }

  const exclusions = new Set(unit.provenance?.excludedMarks ?? []);

  for (const mark of unit.marks) {
    if (exclusions.has(mark.sourceMarkId)) continue;
    const patchDisplay = display.get(mark.patch);
    const shown = patchDisplay && findEdge(patchDisplay.edges, mark.source.endpoints[0], mark.source.endpoints[1]);
    if (!shown) {
      outOfScope.push({
        kind: 'mark',
        markId: mark.sourceMarkId,
        reason: 'crack side is not a displayed edge in the loaded order; not accepted',
        claimed: mark.endpoints,
      });
      continue;
    }
    const sample = findMarkSample(markReads, mark);
    if (!sample) {
      outOfScope.push({
        kind: 'mark',
        markId: mark.sourceMarkId,
        reason: 'no crack sample was received; a mark is only accepted from an actual read',
        face: mark.patch,
      });
      continue;
    }
    const sourceFraction = parseFraction(mark.source.position);
    const expectedPosition = shown.from === mark.source.endpoints[0]
      ? sourceFraction
      : complement(sourceFraction);
    const expectedEndpoints = [shown.from, shown.to];
    const sampleFraction = safeFraction(sample.position);
    const positionMatches = sampleFraction !== null && sameFraction(expectedPosition, sampleFraction);
    const endpointsMatch = Array.isArray(sample.endpoints) &&
      sample.endpoints.length === 2 &&
      sample.endpoints[0] === expectedEndpoints[0] &&
      sample.endpoints[1] === expectedEndpoints[1];
    const directionMatches = sample.direction &&
      sample.direction.from === shown.from && sample.direction.to === shown.to;
    const claimedPosition = safeFraction(mark.position);
    const claimIntact = claimedPosition !== null &&
      sameFraction(expectedPosition, claimedPosition) &&
      mark.renderedSide === shown.label;
    const accepted = positionMatches && endpointsMatch && directionMatches && claimIntact;
    items.push({
      kind: 'mark',
      markId: mark.sourceMarkId,
      patch: mark.patch,
      face: mark.patch,
      source: mark.source,
      displayed: { endpoints: expectedEndpoints, position: formatFraction(expectedPosition), side: shown.label },
      renderedClaim: { endpoints: mark.endpoints, position: mark.position, side: mark.renderedSide },
      observed: { endpoints: sample.endpoints ?? null, position: sample.position ?? null, direction: sample.direction ?? null },
      belongsTo: {
        patch: mark.patch,
        surface: unit.surface,
        side: mark.renderedSide,
        acrossSeam: mark.across
          ? { seamId: mark.across.sourceSeamId, patch: mark.across.patch, side: mark.across.side }
          : null,
      },
      accepted,
      reason: accepted
        ? 'displayed crack maps back to the source annotation'
        : !claimIntact
          ? 'handoff side/position claim no longer matches the loaded edges'
          : !endpointsMatch
            ? 'displayed crack endpoints were silently re-oriented'
            : !positionMatches
              ? 'displayed crack position does not complement the source annotation'
              : 'displayed crack direction does not match the loaded edge',
    });
  }

  for (const sample of markReads) {
    if (sample.kind !== undefined && sample.kind !== 'mark-read') continue;
    if (sample.markId === undefined) continue;
    if (unit.marks.some(mark => mark.sourceMarkId === sample.markId)) continue;
    outOfScope.push({ kind: 'mark-sample', reason: 'sample does not match any mark of this surface', sample });
  }
  if (exclusions.size > 0) {
    outOfScope.push({ kind: 'marks', reason: 'marks belong to other surfaces', markIds: [...exclusions] });
  }

  const accepted = items.length > 0 && items.every(item => item.accepted);
  return {
    surface: unit.surface,
    device: unit.device,
    fit: unit.fit,
    basis: unit.basis,
    sourceDigest: unit.sourceDigest,
    attested,
    derived,
    evidence,
    certified: accepted,
    accepted,
    items,
    outOfScope,
    summary: {
      seamsDisplayed: items.filter(item => item.kind === 'seam').length,
      seamsClosed: items.filter(item => item.kind === 'seam' && item.accepted).length,
      marksDisplayed: items.filter(item => item.kind === 'mark').length,
      marksAccepted: items.filter(item => item.kind === 'mark' && item.accepted).length,
      outOfScope: outOfScope.length,
    },
  };
}

function sameFaces(seam, faces) {
  if (!Array.isArray(faces)) return false;
  const expected = [seam.leftPatch, seam.rightPatch].sort().join('|');
  return [...faces].sort().join('|') === expected;
}

function findMarkSample(markReads, mark) {
  const candidates = markReads.filter(sample => sample.kind === undefined || sample.kind === 'mark-read');
  const byId = candidates.find(sample => sample.markId === mark.sourceMarkId);
  if (byId) return byId;
  const want = [...mark.source.endpoints].sort().join('|');
  return candidates.find(sample => {
    if (sample.patch !== undefined && sample.patch !== mark.patch) return false;
    if (sample.sourceSide !== undefined && sample.sourceSide !== mark.sourceSide) return false;
    if (sample.renderedSide !== undefined && sample.renderedSide !== mark.renderedSide) return false;
    if (!Array.isArray(sample.endpoints) || sample.endpoints.length !== 2) return false;
    return [...sample.endpoints].sort().join('|') === want;
  }) ?? null;
}

function safeFraction(text) {
  try {
    return parseFraction(text);
  } catch {
    return null;
  }
}

// Samples-only evidence: the capture never carried the receiver's loaded edge
// order, so closure cannot be certified.  We still check each sample for
// internal consistency and say exactly what it does establish.
function acceptSamplesOnly(unit, { seamReads, markReads, attested, derived }) {
  const items = [];
  const outOfScope = [];
  const seamById = new Map(unit.seams.map(seam => [seam.sourceSeamId, seam]));

  const seenSeams = new Set();
  for (const sample of seamReads) {
    if (sample.kind !== undefined && sample.kind !== 'seam-read') continue;
    const seam = sample.seamId !== undefined
      ? seamById.get(sample.seamId)
      : unit.seams.find(entry => sameFaces(entry, sample.faces));
    if (!seam) {
      outOfScope.push({ kind: 'seam-sample', reason: 'sample does not match any seam of this surface', sample });
      continue;
    }
    if (seenSeams.has(seam.sourceSeamId)) {
      outOfScope.push({ kind: 'seam-sample', reason: 'duplicate sample for the same seam', sample });
      continue;
    }
    seenSeams.add(seam.sourceSeamId);
    const directions = Array.isArray(sample.directions) ? sample.directions : [];
    const wellFormed = directions.length === 2 && directions.every(value => value === 1 || value === -1);
    const consistent = wellFormed && directions[0] !== directions[1];
    const displayedPatches = sample.endpoints ? seam.endpoints : null;
    items.push({
      kind: 'seam',
      seamId: seam.sourceSeamId,
      left: seam.left,
      right: seam.right,
      faces: [seam.leftPatch, seam.rightPatch],
      sample: { directions, endpoints: sample.endpoints ?? null },
      displayed: null,
      evidence: 'sample-only',
      accepted: false,
      sampleConsistent: consistent,
      anchoredToEndpoints: displayedPatches !== null,
      reason: !wellFormed
        ? 'malformed seam sample'
        : consistent
          ? 'sample reports opposite directions, but without the loaded edge order the closed region cannot be verified'
          : 'sample reports the same direction on both sides; the seam is not closed',
    });
  }

  for (const mark of unit.marks) {
    const sample = findMarkSample(markReads, mark);
    if (!sample) {
      outOfScope.push({
        kind: 'mark',
        markId: mark.sourceMarkId,
        reason: 'no crack sample was received',
        face: mark.patch,
      });
      continue;
    }
    // Without a loaded order the sample may legitimately be reversed.  We can
    // check that it lies on the annotated side at a valid fraction and that its
    // position is the declared one or its complement; we cannot say which.
    const sourceFraction = parseFraction(mark.source.position);
    const sampleFraction = safeFraction(sample.position);
    const positionMatches = sampleFraction !== null &&
      (sameFraction(sourceFraction, sampleFraction) || sameFraction(complement(sourceFraction), sampleFraction));
    const endpointsMatch = Array.isArray(sample.endpoints) &&
      sample.endpoints.length === 2 &&
      [...sample.endpoints].sort().join('|') === [...mark.source.endpoints].sort().join('|');
    const orientation = sampleFraction === null
      ? null
      : sameFraction(sourceFraction, sampleFraction) ? 'declared' : 'complemented';
    const sampleSideMatches = typeof sample.patch === 'string' &&
      sample.patch === mark.patch &&
      (sample.sourceSide === undefined || sample.sourceSide === mark.sourceSide);
    items.push({
      kind: 'mark',
      markId: mark.sourceMarkId,
      patch: mark.patch,
      face: mark.patch,
      source: mark.source,
      displayed: null,
      observed: {
        endpoints: sample.endpoints ?? null,
        position: sample.position ?? null,
        orientation,
        side: sample.sourceSide ?? null,
      },
      evidence: 'sample-only',
      accepted: false,
      sampleConsistent: positionMatches && endpointsMatch && sampleSideMatches,
      belongsTo: { patch: mark.patch, surface: unit.surface, side: mark.side, acrossSeam: mark.across },
      reason: !sampleSideMatches
        ? 'sample names a different patch than the annotated crack'
        : positionMatches && endpointsMatch
          ? 'sample lies on the annotated crack side at the declared or complemented fraction, but without the loaded edge order the shown orientation cannot be certified'
          : 'sample does not lie on the annotated crack side at the declared fraction',
    });
  }

  for (const sample of markReads) {
    if (sample.kind !== undefined && sample.kind !== 'mark-read') continue;
    if (sample.markId !== undefined && unit.marks.some(mark => mark.sourceMarkId === sample.markId)) continue;
    if (sample.patch !== undefined && !unit.patches.some(patch => patch.name === sample.patch)) continue;
    if (sample.markId === undefined && findMarkSample([sample], unit.marks[0]) !== null && unit.marks.length > 0) {
      const matchedAny = unit.marks.some(mark => findMarkSample([sample], mark) !== null);
      if (matchedAny) continue;
    }
    outOfScope.push({ kind: 'mark-sample', reason: 'sample does not match any mark of this surface', sample });
  }

  return {
    surface: unit.surface,
    device: unit.device,
    fit: unit.fit,
    basis: unit.basis,
    sourceDigest: unit.sourceDigest,
    attested,
    derived,
    evidence: 'samples-only',
    certified: false,
    accepted: false,
    reason: 'the receiver never sent its loaded edge order; no closure can be certified from samples alone',
    items,
    outOfScope,
    summary: {
      seamsDisplayed: items.filter(item => item.kind === 'seam').length,
      seamsClosed: 0,
      marksDisplayed: items.filter(item => item.kind === 'mark').length,
      marksAccepted: 0,
      outOfScope: outOfScope.length,
    },
  };
}

export function signOff(report, { signer = 'repair-station' } = {}) {
  return {
    channel: 'events',
    session: signer,
    record: {
      device: report.device,
      kind: 'sign-off',
      fit: report.fit,
      surface: report.surface,
      sourceDigest: report.sourceDigest,
      attested: report.attested,
      accepted: report.accepted,
      items: report.items.map(item => ({
        kind: item.kind,
        id: item.kind === 'seam' ? item.seamId : item.markId,
        accepted: item.accepted,
        reason: item.reason,
      })),
      outOfScope: report.outOfScope.length,
    },
  };
}

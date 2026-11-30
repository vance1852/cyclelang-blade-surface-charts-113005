// Wire rehearsal: decode a captured session and reconcile it against the
// compiled blade group.
//
// Only regions that arrived as an actual read AND match a displayed edge of the
// source annotation are accepted.  A `loaded` record identifies the target
// (device + fit) and therefore which compiled unit the session is about; the
// unit's own materialised vertex order is then the only thing on screen.  A
// session that sends a seam sample but no crack sample gets its seam checked
// and its crack reported out of scope — silence is not a pass.

import { decodeWireSession } from './wire.mjs';
import { buildHandoff } from './handoff.mjs';
import { acceptReadings } from './accept.mjs';

function keyOf(device, fit) {
  return `${device}:${fit}`;
}

export function reconcileWireSession(analysis, session, { source = null } = {}) {
  const records = session.envelopes.map(envelope => envelope.record);
  const groups = new Map();
  for (const record of records) {
    const key = keyOf(record.device, record.fit);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }

  const results = [];
  for (const [key, group] of groups) {
    const [device, rawFit] = key.split(':');
    const fit = Number(rawFit);
    let handoff;
    try {
      handoff = buildHandoff(analysis, { device, fit, source });
    } catch (error) {
      results.push({ key, device, fit, matched: false, reason: error.message });
      continue;
    }
    const loadedRecords = group.filter(record => record.kind === 'loaded');
    const seamRecords = group.filter(record => record.kind === 'seam-read');
    const markRecords = group.filter(record => record.kind === 'mark-read');
    const signOffs = group.filter(record => record.kind === 'sign-off');

    const units = handoff.units.filter(unit => {
      if (loadedRecords.length === 0) return true;
      return loadedRecords.some(record => record.surface === unit.surface);
    });

    for (const unit of units) {
      // Surface filtering only applies with a loaded order.  Without one the
      // samples speak for themselves and are matched by faces/endpoints.
      const surfaceMatches = record => loadedRecords.length === 0 ||
        record.surface === undefined || record.surface === unit.surface;
      const seams = seamRecords.filter(surfaceMatches);
      const marks = markRecords.filter(surfaceMatches);
      const unknownSeams = seams.filter(record => record.seamId !== undefined &&
        !unit.seams.some(seam => seam.sourceSeamId === record.seamId));
      const unknownMarks = marks.filter(record => record.markId !== undefined &&
        !unit.marks.some(mark => mark.sourceMarkId === record.markId));
      const loadedPatches = loadedRecordFor(unit, device, group);
      const report = acceptReadings(unit, {
        loadedPatches,
        seamReads: seams.filter(record => !unknownSeams.includes(record)),
        markReads: marks.filter(record => !unknownMarks.includes(record)),
        attested: true,
        derived: false,
      });
      results.push({
        key,
        device,
        fit,
        surface: unit.surface,
        matched: true,
        received: {
          loaded: loadedRecords.length > 0,
          seams: seams.length,
          marks: marks.length,
          signOffs: signOffs.length,
        },
        unknown: [
          ...unknownSeams.map(record => ({ kind: 'seam', seamId: record.seamId })),
          ...unknownMarks.map(record => ({ kind: 'mark', markId: record.markId })),
        ],
        report,
      });
    }
  }
  return results;
}

function loadedRecordFor(unit, device, group) {
  const loaded = group.find(record => record.kind === 'loaded' && record.surface === unit.surface);
  if (!loaded) return null;
  const seen = new Map(loaded.patches.map(patch => [patch.patch, patch]));
  return unit.patches.map(patch => {
    const present = seen.get(patch.name);
    if (!present) {
      // A load that omitted a patch cannot prove that patch's edges are shown.
      return { patch: patch.name, vertices: [], orientation: null };
    }
    return {
      patch: patch.name,
      // Only the bytes the receiver says it loaded count; never the unit.
      vertices: Array.isArray(present.vertices) ? [...present.vertices] : [],
      orientation: device === 'indexed' ? (present.orientation ?? null) : null,
    };
  });
}

export function rehearsal(analysis, sessions, options = {}) {
  return sessions.map((envelopes, index) => ({
    session: index,
    labels: [...new Set(envelopes.map(envelope => envelope.session))],
    results: reconcileWireSession(analysis, { envelopes }, options),
  }));
}

export { decodeWireSession };

// Technician replay.
//
// A blade group is compiled once, then handed to one or more target viewers.
// Each viewer loads a unit, samples the regions the technician asks about, and
// acceptance decides what is actually closed.  The report answers, per blade
// group and target:
//
//   * which surfaces can be handed over independently (unique / flippable),
//   * which closures need a seam re-sewn (witness cycles, anchor flips),
//   * which face each read crack belongs to after reordering,
//   * and whether the original annotation indices and cross-patch marks kept
//     their meaning through the handoff.

import { analyze } from './compile.mjs';
import { buildHandoff } from './handoff.mjs';
import { acceptReadings, signOff } from './accept.mjs';
import { createViewer } from './receiver.mjs';

const DEFAULT_TARGETS = [
  { device: 'indexed', fit: 1 },
  { device: 'ordered', fit: 1 },
  { device: 'ordered', fit: 2 },
];

export function replayUnit(unit, {
  target = null,
  seamIds = null,
  markIds = null,
  signer = 'repair-station',
  indifferentToDirection = false,
} = {}) {
  const fit = target?.fit ?? unit.fit;
  const viewer = createViewer(unit.device, { fit });
  const loaded = viewer.load(unit);
  const seams = seamIds ?? unit.seams.map(seam => seam.sourceSeamId);
  const marks = markIds ?? unit.marks.map(mark => mark.sourceMarkId);
  const seamReads = seams.map(seamId => viewer.readSeam(unit, seamId, { indifferentToDirection }).record);
  const markReads = marks.map(markId => viewer.readMark(unit, markId).record);
  const report = acceptReadings(unit, {
    loadedPatches: loaded.record.patches,
    seamReads,
    markReads,
    derived: true,
  });
  const receipt = signOff(report, { signer });
  viewer.signOff(unit, receipt.record);
  return { unit, viewer, loaded, seamReads, markReads, report, receipt };
}

export function buildTechnicianReport(analysis, {
  source = null,
  signer = 'repair-station',
  targets = DEFAULT_TARGETS,
  rotates = null,
} = {}) {
  const runs = [];
  for (const target of targets) {
    const handoff = buildHandoff(analysis, { ...target, source });
    for (const unit of handoff.units) {
      runs.push(replayUnit(unit, { target, signer }));
    }
  }
  if (rotates) {
    for (const target of targets) {
      const handoff = buildHandoff(analysis, { ...target, source, rotate: rotates });
      for (const unit of handoff.units) {
        runs.push(replayUnit(unit, { target, signer, rotated: true }));
      }
    }
  }

  const surfaces = analysis.surfaces.map(surface => ({
    surface: surface.id,
    patches: surface.patches,
    status: surface.status,
    deliverable: surface.status !== 'conflict',
    anchored: surface.anchored,
    selected: surface.selected,
    orientations: surface.orientations,
    flipReport: surface.flipReport,
    blockers: surface.conflicts.map(conflict => ({
      kind: conflict.kind,
      message: conflict.message,
      reSew: conflict.seamIds.map(id => ({
        seamId: id,
        left: analysis.seams[id].left,
        right: analysis.seams[id].right,
        key: `${analysis.seams[id].left}+${analysis.seams[id].right}`,
      })),
    })),
  }));

  const cracks = analysis.marks.map(mark => ({
    markId: mark.id,
    patch: mark.patch,
    surface: analysis.patches[mark.patch].surface,
    side: mark.side,
    anchorVertex: mark.anchorVertex,
    anchorFraction: mark.sourceFraction,
    direction: mark.direction,
    acrossSeam: mark.across,
    reads: runs
      .filter(run => run.unit.marks.some(entry => entry.sourceMarkId === mark.id))
      .map(run => {
        const unitMark = run.unit.marks.find(entry => entry.sourceMarkId === mark.id);
        const verdict = run.report.items.find(item => item.kind === 'mark' && item.markId === mark.id);
        return {
          device: run.unit.device,
          fit: run.unit.fit,
          renderedSide: unitMark.renderedSide,
          position: unitMark.position,
          accepted: verdict?.accepted ?? false,
          belongsTo: verdict?.belongsTo ?? null,
        };
      }),
  }));

  return {
    sourceDigest: runs[0]?.unit.sourceDigest ?? null,
    surfaces,
    cracks,
    runs: runs.map(run => ({
      device: run.unit.device,
      fit: run.unit.fit,
      basis: run.unit.basis,
      surface: run.unit.surface,
      accepted: run.report.accepted,
      summary: run.report.summary,
      loaded: run.loaded.record.patches.map(patch => ({
        patch: patch.patch,
        vertices: patch.vertices,
        orientation: patch.orientation ?? null,
        edges: patch.edges.map(edge => edge.label),
      })),
      seams: run.report.items.filter(item => item.kind === 'seam').map(item => ({
        seamId: item.seamId,
        accepted: item.accepted,
        displayed: item.displayed,
        sample: item.sample,
        reason: item.reason,
      })),
      marks: run.report.items.filter(item => item.kind === 'mark').map(item => ({
        markId: item.markId,
        accepted: item.accepted,
        displayed: item.displayed,
        belongsTo: item.belongsTo,
        reason: item.reason,
      })),
      outOfScope: run.report.outOfScope,
      receipt: run.receipt,
    })),
    reSew: analysis.reSew,
    blocked: analysis.surfaces.filter(surface => surface.status === 'conflict').map(surface => surface.id),
  };
}

export { analyze };

// Receiver simulation.
//
// Two synthetic viewers:
//   indexed  honours a per-patch orientation marker.  The unit's vertex order
//            stays as declared and the marker carries the compiled sign; a
//            negative marker reverses every drawn side.
//   ordered  has no marker and draws the vertex order literally.  A fit-1 unit
//            keeps declared winding; a fit-2 unit was reverse-wound by the
//            producer for patches whose sign is -1.
//
// A viewer emits messages on one channel: `loaded` (the edge order actually
// materialised), `seam-read` and `mark-read` (technician samples, one region at
// a time), and `sign-off` (the viewer's own claim).  The claim is never trusted
// by acceptance; it is kept so a mismatching claim stays visible.
//
// A sample is computed only from the loaded record — exactly what is on
// screen — while `indifferentToDirection` reproduces an old terminal that
// reports a seam as consistent whenever both sides exist, without checking
// their traversal.

import { CHANNEL, drawnEdges } from './accept.mjs';
import { parseFraction } from './rational.mjs';

function envelope(session, record) {
  return { channel: CHANNEL, session, record };
}

function findEdge(edges, a, b) {
  return edges.find(edge => (edge.from === a && edge.to === b) || (edge.from === b && edge.to === a)) ?? null;
}

class BaseViewer {
  constructor(device) {
    this.device = device;
    this.session = device;
    this.units = [];
    this.messages = [];
    this.loaded = null;
  }

  lastLoaded() {
    const message = this.messages.findLast(entry => entry.record.kind === 'loaded');
    if (!message) throw new Error('no unit loaded');
    return message;
  }

  readSeam(unit, seamId, { indifferentToDirection = false } = {}) {
    const loaded = this.lastLoaded();
    const seam = unit.seams.find(entry => entry.sourceSeamId === seamId);
    if (!seam) throw new Error(`surface ${unit.surface} has no seam ${seamId}`);
    const patches = new Map(loaded.record.patches.map(patch => [patch.patch, patch]));
    const endpoints = seam.endpoints;
    const left = findEdge(patches.get(seam.leftPatch).edges, endpoints[0], endpoints[1]);
    const right = findEdge(patches.get(seam.rightPatch).edges, endpoints[0], endpoints[1]);
    const leftSign = left ? (left.from === endpoints[0] ? 1 : -1) : null;
    const rightSign = right ? (right.from === endpoints[0] ? 1 : -1) : null;
    const directions = indifferentToDirection && leftSign !== null && rightSign !== null
      ? [1, -1]
      : [leftSign, rightSign];
    const message = envelope(this.session, {
      device: this.device,
      kind: 'seam-read',
      fit: loaded.record.fit,
      surface: unit.surface,
      sourceDigest: unit.sourceDigest,
      seamId: seam.sourceSeamId,
      faces: [seam.leftPatch, seam.rightPatch],
      directions,
      endpoints,
      sourceSides: seam.sourceSides,
      claimDerived: indifferentToDirection,
    });
    this.messages.push(message);
    return message;
  }

  readMark(unit, markId) {
    const loaded = this.lastLoaded();
    const mark = unit.marks.find(entry => entry.sourceMarkId === markId);
    if (!mark) throw new Error(`surface ${unit.surface} has no mark ${markId}`);
    const patch = loaded.record.patches.find(entry => entry.patch === mark.patch);
    if (!patch) throw new Error(`surface ${unit.surface} did not load patch ${mark.patch}`);
    const shown = findEdge(patch.edges, mark.source.endpoints[0], mark.source.endpoints[1]);
    if (!shown) throw new Error(`side of mark ${markId} is not displayed on patch ${mark.patch}`);
    const sourceFraction = parseFraction(mark.source.position);
    const fraction = shown.from === mark.source.endpoints[0]
      ? sourceFraction
      : { num: sourceFraction.den - sourceFraction.num, den: sourceFraction.den };
    const message = envelope(this.session, {
      device: this.device,
      kind: 'mark-read',
      fit: loaded.record.fit,
      surface: unit.surface,
      sourceDigest: unit.sourceDigest,
      markId: mark.sourceMarkId,
      patch: mark.patch,
      sourceSide: mark.sourceSide,
      renderedSide: shown.label,
      endpoints: [shown.from, shown.to],
      position: `${fraction.num}/${fraction.den}`,
      direction: { from: shown.from, to: shown.to },
    });
    this.messages.push(message);
    return message;
  }

  signOff(unit, claim) {
    const loaded = this.lastLoaded();
    const message = envelope(this.session, {
      device: this.device,
      kind: 'sign-off',
      fit: loaded.record.fit,
      surface: unit.surface,
      sourceDigest: unit.sourceDigest,
      accepted: claim.accepted,
      items: claim.items,
    });
    this.messages.push(message);
    return message;
  }
}

export class IndexedViewer extends BaseViewer {
  constructor() {
    super('indexed');
  }

  load(unit) {
    if (unit.device !== 'indexed') throw new Error(`indexed viewer cannot load a ${unit.device} unit`);
    const patches = unit.patches.map(patch => {
      const entry = {
        patch: patch.name,
        vertices: [...patch.vertices],
        orientation: patch.orientation,
      };
      return { ...entry, edges: drawnEdges('indexed', entry) };
    });
    this.units.push(unit);
    const message = envelope(this.session, {
      device: 'indexed',
      kind: 'loaded',
      fit: 1,
      surface: unit.surface,
      sourceDigest: unit.sourceDigest,
      patches,
    });
    this.messages.push(message);
    this.loaded = unit;
    return message;
  }
}

export class OrderedViewer extends BaseViewer {
  constructor({ fit = 1 } = {}) {
    super('ordered');
    this.fit = fit;
  }

  load(unit) {
    if (unit.device !== 'ordered') throw new Error(`ordered viewer cannot load a ${unit.device} unit`);
    if (unit.fit !== this.fit) throw new Error(`this viewer is a fit-${this.fit} viewer`);
    const patches = unit.patches.map(patch => {
      const entry = { patch: patch.name, vertices: [...patch.vertices] };
      return { ...entry, edges: drawnEdges('ordered', entry) };
    });
    this.units.push(unit);
    const message = envelope(this.session, {
      device: 'ordered',
      kind: 'loaded',
      fit: unit.fit,
      surface: unit.surface,
      sourceDigest: unit.sourceDigest,
      patches,
    });
    this.messages.push(message);
    this.loaded = unit;
    return message;
  }
}

export function createViewer(device, options = {}) {
  if (device === 'indexed') return new IndexedViewer();
  if (device === 'ordered') return new OrderedViewer({ fit: options.fit ?? 1 });
  throw new Error(`unknown device ${device}`);
}

// Source annotation language.
//
// Grammar (one statement per line, ';' ends a statement, '#' starts a comment):
//
//   patch <name> (<v1>,<v2>,...,<vn>) [outside]
//   anchor <patch> outside
//   seam <patch>.<side> <patch>.<side> opposite
//   mark crack on <patch>.<side> from <vertex> near <fraction>
//
// A side is named either by a vertex, or by the concatenation of its two
// endpoints in declared order (`bc` for the side b->c).  The keys "a", "bc" and
// "b-c" all name the same side b->c; however it is spelled, the directed side
// is b->c.  A vertex-name side is the side that *starts* at that vertex.  Sides
// are always read along the declared materialisation order; folding them into
// an undirected edge here is what lets an ordered reader see a reversed
// traversal and still line up endpoints.

const IDENT = '[A-Za-z_][A-Za-z0-9_]*';
const IDENT_RE = new RegExp(`^${IDENT}$`);

export class ProgramError extends Error {
  constructor(message, line) {
    super(line ? `line ${line}: ${message}` : message);
    this.name = 'ProgramError';
    if (line) this.line = line;
  }
}

function tokenizeLine(raw, lineNo) {
  const hash = raw.indexOf('#');
  const body = (hash >= 0 ? raw.slice(0, hash) : raw).trim();
  if (!body) return null;
  const semi = body.indexOf(';');
  const tail = semi >= 0 ? body.slice(semi + 1).trim() : '';
  if (tail && !tail.startsWith('#')) {
    throw new ProgramError(`unexpected text after ';': ${tail}`, lineNo);
  }
  const main = semi >= 0 ? body.slice(0, semi) : body;
  return main.replace(/[()]/g, ' ').trim().split(/[\s,]+/).filter(Boolean);
}

function parseVertexList(tokens, lineNo) {
  const seen = new Set();
  for (const name of tokens) {
    if (!IDENT_RE.test(name)) throw new ProgramError(`invalid vertex name: ${name}`, lineNo);
    if (seen.has(name)) throw new ProgramError(`duplicate vertex in patch: ${name}`, lineNo);
    seen.add(name);
  }
  if (tokens.length < 3) throw new ProgramError('a patch needs at least three vertices', lineNo);
  return tokens;
}

function parseSideRef(text, lineNo) {
  const dot = text.indexOf('.');
  if (dot <= 0 || dot === text.length - 1) {
    throw new ProgramError(`side reference must be <patch>.<side>: ${text}`, lineNo);
  }
  const patch = text.slice(0, dot);
  const side = text.slice(dot + 1);
  if (!IDENT_RE.test(patch) || !/^[A-Za-z0-9_-]+$/.test(side)) {
    throw new ProgramError(`invalid side reference: ${text}`, lineNo);
  }
  return { patch, side };
}

// Resolve a side label inside a patch to a directed side (from -> to along the
// declared cycle).  Accepts "a", "ab", "a-b", "ab-" (trailing dash allowed).
export function resolveSideLabel(patch, label, lineNo = 0) {
  const vertices = patch.vertices;
  const count = vertices.length;
  const cleaned = label.replace(/_/g, '-');
  const candidates = [];
  if (IDENT_RE.test(cleaned)) candidates.push(cleaned);
  if (cleaned.includes('-')) {
    const parts = cleaned.split('-').filter(Boolean);
    if (parts.length === 2) candidates.push(parts.join(''));
    if (parts.length === 1) candidates.push(parts[0]);
  }
  for (const candidate of candidates) {
    if (candidate.length === 0) continue;
    const single = vertices.indexOf(candidate);
    if (single >= 0) {
      return directedSide(patch, single, lineNo);
    }
    // Concatenated pair, e.g. "bc": try every split point.
    for (let i = 1; i < candidate.length; i += 1) {
      const left = candidate.slice(0, i);
      const right = candidate.slice(i);
      const fromIndex = vertices.indexOf(left);
      let matches = false;
      if (fromIndex >= 0) {
        const toVertex = vertices[(fromIndex + 1) % count];
        matches = toVertex === right;
      }
      if (matches) return directedSide(patch, fromIndex, lineNo);
    }
  }
  throw new ProgramError(`side ${label} is not an edge of patch ${patch.name}`, lineNo);
}

function directedSide(patch, fromIndex, lineNo) {
  const count = patch.vertices.length;
  const from = patch.vertices[fromIndex];
  const to = patch.vertices[(fromIndex + 1) % count];
  return {
    patch: patch.name,
    from,
    to,
    index: fromIndex,
    label: `${from}${to}`,
    key: `${patch.name}.${from}${to}`,
  };
}

export function parseProgram(source) {
  const text = typeof source === 'string' ? source : Buffer.from(source).toString('utf8');
  const patchDecls = [];
  const anchorDecls = [];
  const seamDecls = [];
  const markDecls = [];

  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const lineNo = index + 1;
    const tokens = tokenizeLine(raw, lineNo);
    if (!tokens) continue;
    const [head, ...rest] = tokens;
    switch (head) {
      case 'patch': {
        if (rest.length < 4) throw new ProgramError('patch needs a name and vertices', lineNo);
        const [name, ...vertices] = rest;
        if (!IDENT_RE.test(name)) throw new ProgramError(`invalid patch name: ${name}`, lineNo);
        let outside = false;
        if (vertices.length > 3 && vertices[vertices.length - 1] === 'outside') {
          vertices.pop();
          outside = true;
        }
        patchDecls.push({ name, vertices: parseVertexList(vertices, lineNo), outside, line: lineNo });
        break;
      }
      case 'anchor': {
        if (rest.length !== 2 || rest[1] !== 'outside') {
          throw new ProgramError('anchor needs: anchor <patch> outside', lineNo);
        }
        const [name] = rest;
        if (!IDENT_RE.test(name)) throw new ProgramError(`invalid patch name: ${name}`, lineNo);
        anchorDecls.push({ name, line: lineNo });
        break;
      }
      case 'seam': {
        if (rest.length !== 3) {
          throw new ProgramError('seam needs: seam <patch>.<side> <patch>.<side> opposite', lineNo);
        }
        const [left, right, relation] = rest;
        if (relation !== 'opposite') throw new ProgramError(`unsupported seam relation: ${relation}`, lineNo);
        seamDecls.push({ left: parseSideRef(left, lineNo), right: parseSideRef(right, lineNo), line: lineNo });
        break;
      }
      case 'mark': {
        if (rest.length !== 7 || rest[0] !== 'crack' || rest[1] !== 'on' || rest[3] !== 'from' || rest[5] !== 'near') {
          throw new ProgramError('mark needs: mark crack on <patch>.<side> from <vertex> near <fraction>', lineNo);
        }
        markDecls.push({ side: parseSideRef(rest[2], lineNo), from: rest[4], fraction: rest[6], line: lineNo });
        break;
      }
      default:
        throw new ProgramError(`unknown statement: ${head}`, lineNo);
    }
  }

  const byName = new Map();
  for (const decl of patchDecls) {
    if (byName.has(decl.name)) throw new ProgramError(`duplicate patch: ${decl.name}`, decl.line);
    byName.set(decl.name, { name: decl.name, vertices: [...decl.vertices], outside: decl.outside });
  }
  for (const anchor of anchorDecls) {
    const patch = byName.get(anchor.name);
    if (!patch) throw new ProgramError(`anchor for undeclared patch: ${anchor.name}`, anchor.line);
    if (patch.outside) throw new ProgramError(`patch already anchored: ${anchor.name}`, anchor.line);
    patch.outside = true;
  }

  const resolve = (ref, line) => {
    const patch = byName.get(ref.patch);
    if (!patch) throw new ProgramError(`unknown patch: ${ref.patch}`, line);
    return resolveSideLabel(patch, ref.side, line);
  };

  const seams = [];
  const seamsBySide = new Map();
  for (const [id, decl] of seamDecls.entries()) {
    const left = resolve(decl.left, decl.line);
    const right = resolve(decl.right, decl.line);
    if (left.key === right.key) throw new ProgramError('seam cannot join a side to itself', decl.line);
    for (const side of [left, right]) {
      if (seamsBySide.has(side.key)) {
        throw new ProgramError(`side ${side.key} is already seamed at line ${seamsBySide.get(side.key)}`, decl.line);
      }
      seamsBySide.set(side.key, decl.line);
    }
    const leftPair = [left.from, left.to].sort();
    const rightPair = [right.from, right.to].sort();
    if (leftPair[0] !== rightPair[0] || leftPair[1] !== rightPair[1]) {
      throw new ProgramError(
        `seam joins different edges: ${left.key} (${left.from}-${left.to}) vs ${right.key} (${right.from}-${right.to})`,
        decl.line,
      );
    }
    seams.push({ id, left, right, line: decl.line });
  }

  const marks = markDecls.map((decl, id) => {
    const side = resolve(decl.side, decl.line);
    if (decl.from !== side.from && decl.from !== side.to) {
      throw new ProgramError(`mark anchor ${decl.from} is not on ${side.key}`, decl.line);
    }
    return { id, patch: side.patch, side: side.label, sideFrom: side.from, sideTo: side.to, from: decl.from, fraction: decl.fraction };
  });

  return {
    patches: [...byName.values()].map(({ name, vertices, outside }) => ({ name, vertices: [...vertices], outside })),
    seams: seams.map(({ left, right }) => ({ left, right })),
    marks,
  };
}

// Wire decoding for the loopback receiver simulation.
//
// A wire session is an array of hex chunks.  The chunks have no message
// meaning: the concatenated bytes are UTF-8, newline-delimited JSON.  Every
// line is one envelope {channel, session, record}.  Decoding a whole session
// therefore never depends on where a chunk boundary fell, and records are
// grouped by the envelope's own channel/session fields rather than by chunk.

export const WIRE_CHANNEL = 'events';

export function decodeWireSession(chunks) {
  if (!Array.isArray(chunks)) throw new Error('a wire session is an array of hex chunks');
  const hex = chunks.join('');
  if (hex.length % 2 !== 0) throw new Error('odd-length hex payload');
  const text = Buffer.from(hex, 'hex').toString('utf8');
  const lines = text.split(/\r?\n/).filter(line => line.length > 0);
  return lines.map((line, index) => {
    let envelope;
    try {
      envelope = JSON.parse(line);
    } catch (error) {
      throw new Error(`wire line ${index + 1} is not JSON: ${error.message}`);
    }
    if (envelope.channel !== WIRE_CHANNEL) {
      throw new Error(`wire line ${index + 1} has unexpected channel ${envelope.channel}`);
    }
    if (typeof envelope.session !== 'string' || envelope.session.length === 0) {
      throw new Error(`wire line ${index + 1} has no session`);
    }
    if (envelope.record === null || typeof envelope.record !== 'object') {
      throw new Error(`wire line ${index + 1} has no record`);
    }
    return envelope;
  });
}

export function decodeWireFile(sessions) {
  return sessions.map(decodeWireSession);
}

export function groupBySession(envelopes) {
  const groups = new Map();
  for (const envelope of envelopes) {
    if (!groups.has(envelope.session)) groups.set(envelope.session, []);
    groups.get(envelope.session).push(envelope.record);
  }
  return groups;
}

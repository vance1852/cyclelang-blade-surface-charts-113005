// Wire encoding for the loopback rehearsal.
//
// Produces the same shape the fixture uses: a session is a list of hex string
// chunks whose concatenation is UTF-8, newline-delimited JSON.  Each chunk is a
// whole number of bytes, so any chunk boundary is a legal hex string; the split
// itself carries no message meaning.  The loopback test re-splits the payload
// at other byte boundaries and re-delivers it to show decoding is unaffected.

import { CHANNEL } from './accept.mjs';

export function encodeSession(envelopes, { chunkSizes = [5, 17, null] } = {}) {
  for (const envelope of envelopes) {
    if (envelope.channel !== CHANNEL) throw new Error(`cannot encode channel ${envelope.channel}`);
    if (typeof envelope.session !== 'string') throw new Error('cannot encode envelope without session');
  }
  // Compact JSON, one envelope per line, no embedded newlines.
  const payload = Buffer.from(
    envelopes.map(envelope => `${JSON.stringify(envelope)}\n`).join(''),
    'utf8',
  );
  const chunks = [];
  let offset = 0;
  for (const size of chunkSizes) {
    if (offset >= payload.length) break;
    const take = size === null ? payload.length - offset : size;
    chunks.push(payload.subarray(offset, offset + take).toString('hex'));
    offset += take;
  }
  if (offset < payload.length) chunks.push(payload.subarray(offset).toString('hex'));
  return chunks;
}

export function messageToEnvelope(message) {
  if (typeof message.channel !== 'string') throw new Error('message has no channel');
  if (typeof message.session !== 'string') throw new Error('message has no session');
  if (message.record === null || typeof message.record !== 'object') throw new Error('message has no record');
  return { channel: message.channel, session: message.session, record: message.record };
}

export function encodeMessages(messages, options) {
  return encodeSession(messages.map(messageToEnvelope), options);
}

// Re-split a session's concatenated bytes at arbitrary byte boundaries.  Used by
// the loopback test to prove chunking is meaningless.
export function resplit(chunks, sizes) {
  const bytes = Buffer.from(chunks.join(''), 'hex');
  const output = [];
  let offset = 0;
  for (const size of sizes) {
    if (offset >= bytes.length) break;
    const take = size === null ? bytes.length - offset : size;
    output.push(bytes.subarray(offset, offset + take).toString('hex'));
    offset += take;
  }
  if (offset < bytes.length) output.push(bytes.subarray(offset).toString('hex'));
  return output;
}

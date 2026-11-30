import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { readInput } from '../input.mjs';
import { analyze } from '../src/compile.mjs';
import { buildHandoff } from '../src/handoff.mjs';
import { createViewer } from '../src/receiver.mjs';
import { acceptReadings } from '../src/accept.mjs';
import { encodeMessages, messageToEnvelope, resplit } from '../src/wire-encode.mjs';
import { decodeWireSession } from '../src/wire.mjs';
import { reconcileWireSession } from '../src/wire-rehearsal.mjs';

const { source } = await readInput();
const analysis = analyze(source);

function capture(device, fit) {
  const unit = buildHandoff(analysis, { device, fit, source }).units[0];
  const viewer = createViewer(device, { fit });
  const loaded = viewer.load(unit);
  const seamReads = unit.seams.map(seam => viewer.readSeam(unit, seam.sourceSeamId));
  const markReads = unit.marks.map(mark => viewer.readMark(unit, mark.sourceMarkId));
  const report = acceptReadings(unit, {
    loadedPatches: loaded.record.patches,
    seamReads: seamReads.map(message => message.record),
    markReads: markReads.map(message => message.record),
  });
  return { unit, viewer, loaded, messages: [loaded, ...seamReads, ...markReads], report };
}

async function loopback(chunks) {
  const relay = createServer(socket => {
    for (const chunk of chunks) socket.write(Buffer.from(chunk, 'hex'));
    socket.end();
  });
  relay.listen({ host: '127.0.0.1', port: 0 });
  await once(relay, 'listening');
  try {
    const { port } = relay.address();
    const client = connect({ host: '127.0.0.1', port });
    const received = [];
    for await (const buffer of client) received.push(buffer);
    return Buffer.concat(received).toString('hex');
  } finally {
    relay.close();
    await once(relay, 'close');
  }
}

for (const [device, fit] of [['indexed', 1], ['ordered', 1], ['ordered', 2]]) {
  test(`${device} fit ${fit} 的接收报文经回环后仍可核对`, async () => {
    const { messages, report: local } = capture(device, fit);
    const chunks = encodeMessages(messages);
    const hex = await loopback(chunks);
    const envelopes = decodeWireSession([hex]);
    assert.equal(envelopes.length, messages.length);
    const results = reconcileWireSession(analysis, { envelopes }, { source });
    assert.equal(results.length, 1);
    const result = results[0];
    assert.equal(result.key, `${device}:${fit}`);
    assert.equal(result.received.loaded, true);
    assert.equal(result.report.evidence, 'loaded-order');
    assert.equal(result.report.accepted, local.accepted);
    assert.deepEqual(
      result.report.items.map(item => [item.kind, item.seamId ?? item.markId, item.accepted]),
      local.items.map(item => [item.kind, item.seamId ?? item.markId, item.accepted]),
    );
  });
}

test('随手改分片大小不影响回环核对结果', async () => {
  const { messages } = capture('ordered', 2);
  const coarse = await loopback(encodeMessages(messages, { chunkSizes: [null] }));
  const fine = await loopback(resplit([coarse], [3, 1, 7, null]));
  const odd = await loopback(resplit([coarse], [1001, null]));
  assert.deepEqual(decodeWireSession([fine]), decodeWireSession([coarse]));
  assert.deepEqual(decodeWireSession([odd]), decodeWireSession([coarse]));
});

test('报文中加载顺序被篡改时拒绝闭合', async () => {
  const { messages, unit } = capture('indexed', 1);
  const loaded = messages[0];
  const tampered = {
    ...loaded,
    record: {
      ...loaded.record,
      // Declare the deliberately un-oriented winding for rim.
      patches: loaded.record.patches.map(patch => patch.patch === 'rim' ? { ...patch, orientation: 1 } : patch),
    },
  };
  const envelopes = [tampered, ...messages.slice(1)].map(messageToEnvelope);
  const [result] = reconcileWireSession(analysis, { envelopes }, { source });
  assert.equal(result.report.accepted, false);
  assert.equal(result.report.summary.seamsClosed, 0);
  assert.ok(result.report.items.filter(item => item.kind === 'seam').every(item => !item.accepted));
});

test('跨片裂纹方向与锚点在回环后仍可追溯', async () => {
  const { messages } = capture('indexed', 1);
  const hex = await loopback(encodeMessages(messages));
  const envelopes = decodeWireSession([hex]);
  const markRecord = envelopes.find(envelope => envelope.record.kind === 'mark-read').record;
  assert.equal(markRecord.markId, 0);
  assert.deepEqual(markRecord.endpoints, ['c', 'b']);
  assert.equal(markRecord.position, '2/3');
  assert.equal(markRecord.sourceSide, 'bc');
  assert.equal(markRecord.renderedSide, 'cb');
  const [result] = reconcileWireSession(analysis, { envelopes }, { source });
  const mark = result.report.items.find(item => item.kind === 'mark');
  assert.equal(mark.accepted, true);
  assert.equal(mark.belongsTo.acrossSeam.patch, 'root');
  assert.equal(mark.belongsTo.acrossSeam.side, 'bc');
});

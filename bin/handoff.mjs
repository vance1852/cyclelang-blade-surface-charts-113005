#!/usr/bin/env node
// CLI entry point.
//
//   node bin/handoff.mjs [inputDir] compile [--flip name]... [--cut seam]...
//   node bin/handoff.mjs [inputDir] handoff --device indexed|ordered [--fit 1|2] [--surface S1]...
//   node bin/handoff.mjs [inputDir] rehearsal [--wire path] [--sign] [--json]
//
// The default (no command) prints a short summary, mirroring `input.mjs`.

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { readInput } from '../input.mjs';
import { analyze, CompileError } from '../src/compile.mjs';
import { buildHandoff } from '../src/handoff.mjs';
import { buildTechnicianReport } from '../src/technician.mjs';
import { decodeWireFile } from '../src/wire.mjs';
import { rehearsal } from '../src/wire-rehearsal.mjs';
import { ProgramError } from '../src/lang.mjs';

function parseArgs(argv) {
  const args = { _: [], flips: [], cuts: [], surfaces: [], sign: false, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case '--flip':
        args.flips.push(argv[++index]);
        break;
      case '--cut':
        args.cuts.push(argv[++index]);
        break;
      case '--surface':
        args.surfaces.push(argv[++index]);
        break;
      case '--device':
        args.device = argv[++index];
        break;
      case '--fit':
        args.fit = Number(argv[++index]);
        break;
      case '--wire':
        args.wire = argv[++index];
        break;
      case '--sign':
        args.sign = true;
        break;
      case '--json':
        args.json = true;
        break;
      default:
        if (arg.startsWith('--')) throw new Error(`unknown option ${arg}`);
        args._.push(arg);
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const inputs = args._.filter(value => value !== 'compile' && value !== 'handoff' && value !== 'rehearsal');
  const commands = args._.filter(value => value === 'compile' || value === 'handoff' || value === 'rehearsal');
  const command = commands.at(-1) ?? 'summary';
  const folder = inputs[0] ?? 'fixtures';

  const { source, records } = await readInput(folder);
  const analysis = analyze(source, { flips: args.flips, cuts: args.cuts });

  if (command === 'summary') {
    const summary = {
      patches: analysis.patchOrder.length,
      seams: analysis.seams.length,
      marks: analysis.marks.length,
      surfaces: analysis.surfaces.map(surface => ({
        id: surface.id,
        patches: surface.patches,
        status: surface.status,
      })),
      conflicts: analysis.conflicts.length,
    };
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  if (command === 'compile') {
    const output = {
      patchOrder: analysis.patchOrder,
      surfaces: analysis.surfaces.map(surface => ({
        id: surface.id,
        patches: surface.patches,
        anchored: surface.anchored,
        status: surface.status,
        selected: surface.selected,
        orientations: surface.orientations,
        flipReport: surface.flipReport,
        conflicts: surface.conflicts,
      })),
      marks: analysis.marks,
      reSew: analysis.reSew,
    };
    console.log(args.json ? JSON.stringify(output, null, 2) : renderCompile(output));
    return;
  }

  if (command === 'handoff') {
    const handoff = buildHandoff(analysis, {
      device: args.device ?? 'indexed',
      fit: args.fit ?? 1,
      source,
      surfaceId: args.surfaces[0] ?? null,
    });
    console.log(args.json ? JSON.stringify(handoff, null, 2) : renderHandoff(handoff));
    return;
  }

  if (command === 'rehearsal') {
    const report = buildTechnicianReport(analysis, { source });
    const lines = renderReport(report);
    if (args.wire) {
      const raw = JSON.parse(await readFile(resolve(args.wire), 'utf8'));
      const sessions = decodeWireFile(raw);
      lines.push(...renderRehearsal(rehearsal(analysis, sessions, { source })));
    }
    if (args.sign) {
      lines.push(...report.runs.map(run => JSON.stringify(run.receipt)));
    }
    console.log(args.json ? JSON.stringify({ report, records }, null, 2) : lines.join('\n'));
    return;
  }

  throw new Error(`unknown command ${command}`);
}

function renderCompile(output) {
  const lines = [];
  for (const surface of output.surfaces) {
    lines.push(`${surface.id} [${surface.status}] ${surface.patches.join(', ')}${surface.anchored ? ' (anchored)' : ''}`);
    if (surface.status === 'conflict') {
      for (const conflict of surface.conflicts) {
        lines.push(`  ! ${conflict.kind}: ${conflict.message}`);
        for (const seamId of conflict.seamIds) lines.push(`    re-sew seam #${seamId}`);
      }
    } else {
      const signs = surface.selected.signs;
      lines.push(`  signs: ${Object.entries(signs).map(([name, sign]) => `${name}${sign > 0 ? '+' : '-'}`).join(' ')}`);
    }
  }
  for (const mark of output.marks) {
    lines.push(`mark #${mark.id} ${mark.patch}.${mark.side} from ${mark.anchorVertex} @${mark.sourceFraction}${mark.across ? ` (across seam #${mark.across.seamId} to ${mark.across.patch}.${mark.across.side})` : ''}`);
  }
  return lines.join('\n');
}

function renderHandoff(handoff) {
  const lines = [`handoff ${handoff.device} fit ${handoff.fit} (${handoff.basis})`];
  for (const unit of handoff.units) {
    lines.push(`surface ${unit.surface} [${unit.surfaceStatus}]`);
    for (const patch of unit.patches) {
      lines.push(`  patch ${patch.name}: ${patch.vertices.join('')}${patch.reversed ? ' (reversed winding)' : ''}`);
    }
    for (const mark of unit.marks) {
      lines.push(`  mark #${mark.sourceMarkId}: ${mark.sourceSide}@${mark.source.position} -> ${mark.renderedSide}@${mark.position}`);
    }
    for (const seam of unit.seams) {
      lines.push(`  seam #${seam.sourceSeamId}: ${seam.left} / ${seam.right} directions ${seam.directions.join(',')}`);
    }
  }
  for (const blocked of handoff.blockedSurfaces) {
    lines.push(`blocked ${blocked.surface}: ${blocked.reason.join('; ')}`);
  }
  return lines.join('\n');
}

function renderReport(report) {
  const lines = [];
  for (const surface of report.surfaces) {
    lines.push(`${surface.surface} [${surface.status}] patches ${surface.patches.join(',')}`);
    for (const blocker of surface.blockers) {
      lines.push(`  ! ${blocker.kind}: ${blocker.message}`);
      lines.push(`    re-sew ${blocker.reSew.map(entry => entry.key).join(' or ')}`);
    }
  }
  for (const run of report.runs) {
    lines.push(`${run.device} fit ${run.fit}: ${run.accepted ? 'ACCEPTED' : 'NOT ACCEPTED'} ` +
      `(seams ${run.summary.seamsClosed}/${run.summary.seamsDisplayed}, marks ${run.summary.marksAccepted}/${run.summary.marksDisplayed})`);
  }
  for (const crack of report.cracks) {
    lines.push(`crack #${crack.markId} on ${crack.patch}.${crack.side}@${crack.anchorFraction}`
      + (crack.acrossSeam ? ` across seam #${crack.acrossSeam.seamId}` : ''));
    for (const read of crack.reads) {
      lines.push(`  ${read.device} fit ${read.fit}: ${read.renderedSide}@${read.position} ${read.accepted ? 'accepted' : 'rejected'}`);
    }
  }
  return lines;
}

function renderRehearsal(results) {
  const lines = ['wire rehearsal'];
  for (const session of results) {
    for (const result of session.results) {
      const label = result.matched ? `${result.key} surface ${result.surface}` : `${result.key} unmatched`;
      lines.push(`  session ${session.session} ${label}: ${result.report?.accepted ? 'ACCEPTED' : 'NOT ACCEPTED'} (${result.report?.evidence})`);
      for (const item of result.report?.items ?? []) {
        lines.push(`    ${item.kind} #${item.seamId ?? item.markId}: ${item.reason}`);
      }
    }
  }
  return lines;
}

main().catch(error => {
  if (error instanceof ProgramError || error instanceof CompileError) {
    console.error(error.message);
    process.exitCode = 2;
    return;
  }
  console.error(error);
  process.exitCode = 1;
});

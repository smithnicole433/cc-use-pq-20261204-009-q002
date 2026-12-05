import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { at, registry } from './sample.mjs';
import {
  assayEnvelope, buildStations, materialDigest, receiptEnvelope, splitEnvelope,
} from './sample-split.mjs';
import { hash } from '../lib/shape.mjs';

const command = fileURLToPath(new URL('../bin/desk.mjs', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'watershed-split-'));
try {
  const database = join(work, 'split.sqlite');
  const call = (args, input, code = 0) => {
    const result = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', command, database, ...args],
      { encoding: 'utf8', input: input === undefined ? '' : JSON.stringify(input) });
    assert.equal(result.status, code, result.stderr);
    return JSON.parse(code === 0 ? result.stdout : result.stderr);
  };
  const put = (request, actor, sec, input) => call(['submit', actor, at(sec), request, '-'], input).result;
  const read = (view, args, sec, who = 'auditor') =>
    call(['query', who, at(sec), '-'], { view, args });

  call(['init', 'registrar', at(0), 'init', '-'], registry());
  const kit = buildStations(put);

  // 1) 从新封一个合成样品开始。
  const sample = put('seal-sample-1', 'installer', 15, { kind: 'seal-sample', site: 'pool',
    channel: 'oxygen', material: materialDigest('cross-station'), note: '新封合成原水样' });

  // 2) 实际分份：交送柜对本次分份清单（p1、p2）签名。
  const splitResult = put('split-sample-1', 'installer', 16, splitEnvelope(kit.cabinet, sample, 2));
  const split = { ...splitResult, material: sample.material };

  // 3) 两站各自签收自己真正拿到的那一份。
  const digestP1 = hash('合成封装-p1');
  const digestP2 = hash('合成封装-p2');
  const recvA = put('receive-p1', 'receiver', 18, { kind: 'receive-portion', split: split.split,
    portion: 'p1', station: kit.stationA.stationKey, digest: digestP1, observed: at(17),
    envelope: receiptEnvelope(kit.stationA, split, 'p1', digestP1) });
  const recvB = put('receive-p2', 'receiver', 19, { kind: 'receive-portion', split: split.split,
    portion: 'p2', station: kit.stationB.stationKey, digest: digestP2, observed: at(18),
    envelope: receiptEnvelope(kit.stationB, split, 'p2', digestP2) });

  // 一站先测完：正式站内读数立即可用。
  const assayA = put('assay-p1', 'receiver', 20, { kind: 'record-assay', split: split.split, portion: 'p1',
    installation: kit.meterA.installation, calibration: kit.calA, value: 6000, note: '一站读数',
    envelope: assayEnvelope(kit.meterA, split, 'p1', recvA, 6000, kit.calA) });
  assert.equal(read('assay', { assay: assayA.assay }, 20).quality, 'eligible');
  // 但此时跨站比较凭证还不能发：另一份结果未确认。
  const early = call(['submit', 'publisher', at(20), 'cmp-early', '-'],
    { kind: 'draft-comparison', split: split.split, portions: ['p1', 'p2'], note: '过早对照' }, 1);
  assert.equal(early.code, 'comparison_pending');

  // 二站测完，两笔读数刻意接近——接近本身不构成配对证明，身份链才是。
  const assayB = put('assay-p2', 'receiver', 21, { kind: 'record-assay', split: split.split, portion: 'p2',
    installation: kit.meterB.installation, calibration: kit.calB, value: 6001, note: '二站读数（接近）',
    envelope: assayEnvelope(kit.meterB, split, 'p2', recvB, 6001, kit.calB) });

  // 4) 比较凭证：起草 -> 独立审核 -> 发布，固定当时的两份和两笔结果。
  const draft = put('cmp-draft', 'publisher', 23, { kind: 'draft-comparison', split: split.split,
    portions: ['p1', 'p2'], note: '跨站对照' });
  put('cmp-review', 'inspector', 24, { kind: 'review-comparison', comparison: draft.comparison,
    seal: draft.seal, decision: 'approved', note: '独立审核身份链与结果' });
  put('cmp-publish', 'publisher', 25, { kind: 'publish-comparison', comparison: draft.comparison });
  const packet = read('comparison-packet', { comparison: draft.comparison }, 25);

  // 5) 下游验真：从原始封样/分份/签收/仪器/校准逐环重算，当前可引用。
  const before = read('verify-comparison', { packet }, 26);
  assert.equal(before.authentic, true);
  assert.equal(before.current, true);
  assert.equal(before.applicable, true);

  // 6) 后来发现 p1 在交接时认错：停用比较，但他站合法读数保留。
  const dispute = put('dispute-p1', 'inspector', 30, { kind: 'dispute-portion', split: split.split,
    portion: 'p1', reason: '交接把隔日样瓶错认成 p1', note: '登记有误' });
  assert.deepEqual(dispute.affected, [draft.comparison]);
  const after = read('verify-comparison', { packet }, 31);
  assert.equal(after.authentic, true);
  assert.equal(after.current, false);
  assert.equal(after.status, 'restricted');
  assert.equal(after.applicable, false);
  // 另一站的合法站内读数仍可使用。
  assert.equal(read('assay', { assay: assayB.assay }, 31).portionDisputed, null);
  // 认错的份不能再据以测量。
  const blocked = call(['submit', 'receiver', at(32), 'assay-blocked', '-'],
    { kind: 'record-assay', split: split.split, portion: 'p1', installation: kit.meterA.installation,
      calibration: kit.calA, value: 6090, note: '认错后仍测',
      envelope: assayEnvelope(kit.meterA, split, 'p1', recvA, 6090, kit.calA) }, 1);
  assert.equal(blocked.code, 'portion_disputed');

  const state = call(['verify-state', 'auditor']);
  assert.equal(state.status, 'consistent');
  const audit = call(['audit', 'auditor']);
  assert.equal(audit.status, 'verified');
  console.log(JSON.stringify({
    sealed: sample.sample, split: split.split, receipts: [recvA.receipt, recvB.receipt],
    assays: [assayA.assay, assayB.assay], published: packet.id,
    beforeDispute: before.applicable, afterDispute: after.status,
    otherStationReading: read('assay', { assay: assayB.assay }, 31).quality,
    events: audit.sequence,
  }));
} finally {
  rmSync(work, { recursive: true, force: true });
}

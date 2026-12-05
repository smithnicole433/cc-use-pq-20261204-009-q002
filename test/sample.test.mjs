import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at } from '../demo/sample.mjs';
import {
  assayEnvelope, buildStations, materialDigest, receiptEnvelope, splitEnvelope,
} from '../demo/sample-split.mjs';
import { keyPair, seal } from '../lib/proof.mjs';
import { hash } from '../lib/shape.mjs';
import { setup } from './support.mjs';

// 一次完整办理的公共脚手架：封样 -> 分份 -> 两站各自签收 -> 两站各自测量。
function harness(t) {
  const f = setup(t);
  const kit = buildStations(f.put);
  const sample = f.put('seal-1', 'installer', 15, { kind: 'seal-sample', site: 'pool', channel: 'oxygen',
    material: materialDigest('first'), note: '新封合成水样' });
  const splitResult = f.put('split-1', 'installer', 16, splitEnvelope(kit.cabinet, sample, 2));
  const split = { ...splitResult, material: sample.material };
  const portion = (code) => f.db.state().splits[split.split].portions[code];
  const digestA = hash('封装摘要-p1');
  const digestB = hash('封装摘要-p2');
  const receiveA = f.put('recv-a', 'receiver', 18, {
    kind: 'receive-portion', split: split.split, portion: 'p1', station: kit.stationA.stationKey,
    digest: digestA, observed: at(17),
    envelope: receiptEnvelope(kit.stationA, split, 'p1', digestA),
  });
  const receiveB = f.put('recv-b', 'receiver', 19, {
    kind: 'receive-portion', split: split.split, portion: 'p2', station: kit.stationB.stationKey,
    digest: digestB, observed: at(18),
    envelope: receiptEnvelope(kit.stationB, split, 'p2', digestB),
  });
  const assayA = f.put('assay-a-1', 'receiver', 20, {
    kind: 'record-assay', split: split.split, portion: 'p1', installation: kit.meterA.installation,
    calibration: kit.calA, value: 6000, note: '一站首次测量',
    envelope: assayEnvelope(kit.meterA, split, 'p1', receiveA, 6000, kit.calA),
  });
  const assayB = f.put('assay-b-1', 'receiver', 21, {
    kind: 'record-assay', split: split.split, portion: 'p2', installation: kit.meterB.installation,
    calibration: kit.calB, value: 6002, note: '二站首次测量（读数接近）',
    envelope: assayEnvelope(kit.meterB, split, 'p2', receiveB, 6002, kit.calB),
  });
  return { f, kit, sample, split, portion, receiveA, receiveB, assayA, assayB };
}

function publishComparison(h, sec = 23) {
  const draft = h.f.put('cmp-draft', 'publisher', sec, { kind: 'draft-comparison',
    split: h.split.split, portions: ['p1', 'p2'], note: '跨站对照凭证' });
  h.f.put('cmp-review', 'inspector', sec + 1, { kind: 'review-comparison', comparison: draft.comparison,
    seal: draft.seal, decision: 'approved', note: '独立审核两份身份与结果' });
  const published = h.f.put('cmp-publish', 'publisher', sec + 2,
    { kind: 'publish-comparison', comparison: draft.comparison });
  const packet = h.f.read('comparison-packet', { comparison: draft.comparison }, sec + 2);
  return { draft, published, packet };
}

test('full synthetic custody: seal, split, two receipts, two assays, reviewed comparison and downstream verify', (t) => {
  const h = harness(t);
  const splitView = h.f.read('split', { split: h.split.split }, 21);
  assert.deepEqual(splitView.portions.map((row) => row.station),
    [h.kit.stationA.stationKey, h.kit.stationB.stationKey]);
  assert.deepEqual(h.assayA.quality, 'eligible');
  assert.equal(h.assayA.corrected, 6005);
  // 读数接近只是数值，绝不能代替身份链；凭证必须经过独立审核才发布。
  const { draft, packet } = publishComparison(h, 23);
  assert.equal(draft.count, 2);
  const checked = h.f.read('verify-comparison', { packet }, 26);
  assert.equal(checked.authentic, true);
  assert.equal(checked.current, true);
  assert.equal(checked.applicable, true);
  assert.deepEqual(checked.sources.map((row) => row.station),
    [h.kit.stationA.stationKey, h.kit.stationB.stationKey]);
  assert.equal(h.f.db.verify('auditor').status, 'consistent');
});

test('a comparison cannot be drafted while the other portion identity or result is missing', (t) => {
  const f = setup(t);
  const kit = buildStations(f.put);
  const sample = f.put('seal-1', 'installer', 15, { kind: 'seal-sample', site: 'pool', channel: 'oxygen',
    material: materialDigest('pending'), note: '只先到一份' });
  const split = { ...f.put('split-1', 'installer', 16, splitEnvelope(kit.cabinet, sample, 2)),
    material: sample.material };
  const digestA = hash('封装摘要-only');
  const receiveA = f.put('recv-a', 'receiver', 18, {
    kind: 'receive-portion', split: split.split, portion: 'p1', station: kit.stationA.stationKey,
    digest: digestA, observed: at(17), envelope: receiptEnvelope(kit.stationA, split, 'p1', digestA),
  });
  f.put('assay-a', 'receiver', 19, { kind: 'record-assay', split: split.split, portion: 'p1',
    installation: kit.meterA.installation, calibration: kit.calA, value: 6000, note: '一站先测完',
    envelope: assayEnvelope(kit.meterA, split, 'p1', receiveA, 6000, kit.calA) });
  // 一站先测完，其正式站内读数照常可查；但跨站比较凭证必须等另一份确认。
  assert.equal(f.read('assay', { assay: 'assay-a' }, 19).quality, 'eligible');
  assert.throws(() => f.put('too-early', 'publisher', 20, { kind: 'draft-comparison',
    split: split.split, portions: ['p1', 'p2'], note: '试图提前对照' }), { code: 'comparison_pending' });
});

test('an assay must sign the portion the station actually received', (t) => {
  const h = harness(t);
  // 一站仪器引用二站的签收身份出数：信封署名与真实签收链对不上，直接拒绝。
  const wrong = assayEnvelope(h.kit.meterA, h.split, 'p2', h.receiveB, 6001, h.kit.calA);
  assert.throws(() => h.f.put('cheat-a', 'receiver', 22, { kind: 'record-assay',
    split: h.split.split, portion: 'p2', installation: h.kit.meterA.installation,
    calibration: h.kit.calA, value: 6001, note: '冒测他站份', envelope: wrong }),
  { code: 'assay_station_instrument' });
  // 同站仪器若在签名后改动份摘要/数值，签名即刻失效，来源核验拒绝。
  const misbound = assayEnvelope(h.kit.meterA, h.split, 'p1', h.receiveA, 6001, h.kit.calA);
  misbound.body.digest = h.receiveB.digest;
  assert.throws(() => h.f.put('misbound', 'receiver', 23, { kind: 'record-assay',
    split: h.split.split, portion: 'p1', installation: h.kit.meterA.installation,
    calibration: h.kit.calA, value: 6001, note: '份摘要不符', envelope: misbound }),
  { code: 'signature' });
  // 仪器签名有效，但信封引用的是另一笔签收记录，来源链对不上本站真实签收。
  const swapped = assayEnvelope(h.kit.meterA, h.split, 'p1', h.receiveB, 6001, h.kit.calA);
  assert.throws(() => h.f.put('swapped', 'receiver', 24, { kind: 'record-assay',
    split: h.split.split, portion: 'p1', installation: h.kit.meterA.installation,
    calibration: h.kit.calA, value: 6001, note: '引用错签收', envelope: swapped }),
  { code: 'assay_source' });
  // 篡改签名值也会被仪器密钥核验拦下。
  const tampered = assayEnvelope(h.kit.meterA, h.split, 'p1', h.receiveA, 6000, h.kit.calA);
  tampered.body.value = 9999;
  assert.throws(() => h.f.put('tamper', 'receiver', 25, { kind: 'record-assay',
    split: h.split.split, portion: 'p1', installation: h.kit.meterA.installation,
    calibration: h.kit.calA, value: 9999, note: '改值', envelope: tampered }),
  { code: 'signature' });
});

test('an assay independently re-checks calibration window and withdrawal', (t) => {
  const h = harness(t);
  // 撤回一站校准后，再测量不能引用已失效校准。
  h.f.put('withdraw-cal', 'inspector', 22, { kind: 'withdraw-calibration',
    calibration: h.kit.calA, reason: '一站基准失效' });
  const again = assayEnvelope(h.kit.meterA, h.split, 'p1', h.receiveA, 6010, h.kit.calA);
  assert.throws(() => h.f.put('assay-stale-cal', 'receiver', 23, { kind: 'record-assay',
    split: h.split.split, portion: 'p1', installation: h.kit.meterA.installation,
    calibration: h.kit.calA, value: 6010, note: '引用撤回校准', envelope: again }),
  { code: 'assay_calibration' });
});

test('re-measurement is a new result but keeps citing the original actual split and delivery', (t) => {
  const h = harness(t);
  const second = h.f.put('assay-a-2', 'receiver', 22, { kind: 'record-assay',
    split: h.split.split, portion: 'p1', installation: h.kit.meterA.installation,
    calibration: h.kit.calA, value: 6020, note: '一站复测',
    envelope: assayEnvelope(h.kit.meterA, h.split, 'p1', h.receiveA, 6020, h.kit.calA) });
  assert.equal(second.attempt, 2);
  assert.equal(second.receipt, h.receiveA.receipt); // 仍引用原实际分份交付
  const portionView = h.f.read('split', { split: h.split.split }, 22).portions[0];
  assert.deepEqual(portionView.assays.map((row) => row.attempt), [1, 2]);
  const { packet } = publishComparison(h, 24);
  // 比较固定的是发布当时最新一笔（attempt 2）。
  const checked = h.f.read('verify-comparison', { packet }, 27);
  const p1 = checked.sources.find((row) => row.portion === 'p1');
  assert.equal(p1.assay, second.assay);
  assert.equal(checked.applicable, true);
});

test('a later handover mistake invalidates the published comparison while the other station reading stays valid', (t) => {
  const h = harness(t);
  const { packet } = publishComparison(h);
  const dispute = h.f.put('dispute-p1', 'inspector', 30, { kind: 'dispute-portion',
    split: h.split.split, portion: 'p1', reason: '交接时把隔日样瓶错认成 p1', note: '登记有误' });
  assert.deepEqual(dispute.affected, [packet.id]);
  const after = h.f.read('verify-comparison', { packet }, 31);
  assert.equal(after.authentic, true); // 历史凭证仍可验真
  assert.equal(after.current, false);
  assert.equal(after.status, 'restricted');
  assert.equal(after.applicable, false);
  assert.equal(after.sources.find((row) => row.portion === 'p1').applicable, false);
  // 另一站的合法站内读数仍可使用。
  const other = h.f.read('assay', { assay: h.assayB.assay }, 31);
  assert.equal(other.quality, 'eligible');
  assert.equal(other.portionDisputed, null);
  // 认错的份不能再据以测量或重新签收。
  assert.throws(() => h.f.put('no-more-assay', 'receiver', 32, { kind: 'record-assay',
    split: h.split.split, portion: 'p1', installation: h.kit.meterA.installation,
    calibration: h.kit.calA, value: 6030, note: '认错后仍测',
    envelope: assayEnvelope(h.kit.meterA, h.split, 'p1', h.receiveA, 6030, h.kit.calA) }),
  { code: 'portion_disputed' });  assert.equal(h.f.db.verify('auditor').status, 'consistent');
});

test('split and receipt envelopes are rejected when signed by the wrong registered key', (t) => {
  const f = setup(t);
  const kit = buildStations(f.put);
  const sample = f.put('seal-x', 'installer', 15, { kind: 'seal-sample', site: 'pool', channel: 'oxygen',
    material: materialDigest('wrong-key'), note: '密钥核验' });
  const forged = splitEnvelope(kit.cabinet, sample, 2);
  const otherKey = keyPair();
  forged.envelope = { ...forged.envelope,
    signature: seal(otherKey.priv, 'sample-split', kit.cabinet.cabinet, forged.envelope.body).signature };
  assert.throws(() => f.put('bad-split', 'installer', 16, forged), { code: 'signature' });
  const split = { ...f.put('split-x', 'installer', 16, splitEnvelope(kit.cabinet, sample, 2)),
    material: sample.material };
  const digestA = hash('封装摘要-x');
  const badReceipt = {
    kind: 'receive-portion', split: split.split, portion: 'p1', station: kit.stationA.stationKey,
    digest: digestA, observed: at(17), envelope: receiptEnvelope(kit.stationB, split, 'p1', digestA),
  };
  // 用二站私钥签的信封不能充当一站的签收。
  assert.throws(() => f.put('bad-receipt', 'receiver', 18, badReceipt), { code: 'key_binding' });
});

test('independent review cannot self-approve and a returned comparison cannot be published', (t) => {
  const h = harness(t);
  const draft = h.f.put('cmp-draft', 'publisher', 23, { kind: 'draft-comparison',
    split: h.split.split, portions: ['p1', 'p2'], note: '对照' });
  // 发布员没有审核职责，自审首先被职责范围拒绝。
  assert.throws(() => h.f.put('self', 'publisher', 24, { kind: 'review-comparison',
    comparison: draft.comparison, seal: draft.seal, decision: 'approved', note: '自审' }),
  { code: 'role_scope' });
  h.f.put('returned', 'inspector', 24, { kind: 'review-comparison', comparison: draft.comparison,
    seal: draft.seal, decision: 'returned', note: '退回补正' });
  assert.throws(() => h.f.put('cannot-publish', 'publisher', 25,
    { kind: 'publish-comparison', comparison: draft.comparison }), { code: 'comparison_publication' });
  assert.throws(() => h.f.read('comparison-packet', { comparison: draft.comparison }, 25),
    { code: 'not_published' });
});

test('state verification catches a broken sample chain and a comparison that should be restricted', (t) => {
  const h = harness(t);
  publishComparison(h);
  const state = h.f.db.state();
  const split = state.splits[h.split.split];
  split.envelope = { ...split.envelope,
    signature: seal(h.kit.stationB.priv, 'sample-split', split.cabinet, split.envelope.body).signature };
  // 写回被破坏的投影（模拟状态材料被改），verify 从该投影重核应识别签名问题。
  h.f.db.save({ sequence: h.f.db.tail().sequence, head: h.f.db.tail().head, state });
  const broken = h.f.db.verify('auditor');
  assert.equal(broken.status, 'inconsistent');
  assert.ok(broken.problems.some((row) => row.section === 'split' && row.id === h.split.split));
  // 重建投影后恢复一致。
  assert.equal(h.f.db.audit('auditor', true).status, 'rebuilt');
  assert.equal(h.f.db.verify('auditor').status, 'consistent');
});

test('two portions of one split cannot be signed for with the same physical digest', (t) => {
  const f = setup(t);
  const kit = buildStations(f.put);
  const sample = f.put('seal-dup', 'installer', 15, { kind: 'seal-sample', site: 'pool', channel: 'oxygen',
    material: materialDigest('duplicate-digest'), note: '摘要去重' });
  const split = { ...f.put('split-dup', 'installer', 16, splitEnvelope(kit.cabinet, sample, 2)),
    material: sample.material };
  const shared = hash('同一只瓶');
  f.put('recv-dup-a', 'receiver', 18, { kind: 'receive-portion', split: split.split, portion: 'p1',
    station: kit.stationA.stationKey, digest: shared, observed: at(17),
    envelope: receiptEnvelope(kit.stationA, split, 'p1', shared) });
  // p2 试图声明与 p1 完全相同的封装摘要：会把两份样拼成同一对照，必须拒绝。
  const colliding = receiptEnvelope(kit.stationB, split, 'p2', shared);
  assert.throws(() => f.put('digest-collision', 'receiver', 19, { kind: 'receive-portion',
    split: split.split, portion: 'p2', station: kit.stationB.stationKey,
    digest: shared, observed: at(18), envelope: colliding }), { code: 'portion_digest' });
});

test('verify-state flags a published comparison left un-restricted after a portion dispute', (t) => {
  const h = harness(t);
  publishComparison(h);
  h.f.put('dispute-p1', 'inspector', 30, { kind: 'dispute-portion', split: h.split.split,
    portion: 'p1', reason: '交接认错', note: '登记有误' });
  const state = h.f.db.state();
  const comparison = Object.values(state.comparisons)[0];
  // 人为清掉停用标记并写回投影，invariants 应识别该比较已不适用却仍在发布状态。
  comparison.invalidated = null;
  h.f.db.save({ sequence: h.f.db.tail().sequence, head: h.f.db.tail().head, state });
  const report = h.f.db.verify('auditor');
  assert.equal(report.status, 'inconsistent');
  assert.ok(report.problems.some((row) => row.section === 'comparison' && row.code === 'comparison_dispute'));
  assert.equal(report.comparisons, 1);
  assert.equal(h.f.db.audit('auditor', true).status, 'rebuilt');
});

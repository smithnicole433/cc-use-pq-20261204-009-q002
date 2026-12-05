import { object, own, requireValue } from '../../lib/shape.mjs';
import { staff } from '../asset/sites.mjs';
import { calibrationOf } from '../quality/calibration.mjs';
import { assayOf } from './assay.mjs';
import { comparisonOf, comparisonSeal, comparisonStatus, packetOfComparison } from './comparisons.mjs';
import { receiptKeyOf } from './receive.mjs';
import { sampleOf, splitOf, portionOf } from './splits.mjs';
import { verifyComparison } from './verify.mjs';

function sampleView(state, actor, args) {
  object(args, ['sample']);
  const sample = sampleOf(state, args.sample);
  staff(state, actor, ['installer', 'inspector', 'receiver', 'publisher', 'auditor'], sample.site);
  return { ...sample };
}

function splitView(state, actor, args) {
  object(args, ['split']);
  const split = splitOf(state, args.split);
  staff(state, actor, ['installer', 'inspector', 'receiver', 'publisher', 'auditor'], split.site);
  const portions = Object.values(split.portions).map((portion) => ({
    code: portion.code, digest: portion.digest, receipt: portion.receipt,
    station: portion.receipt ? state.portionReceipts[portion.receipt].station : null,
    assays: portion.assays.map((key) => {
      const assay = assayOf(state, key);
      return { id: assay.id, attempt: assay.attempt, quality: assay.quality, value: assay.value,
        corrected: assay.corrected, calibration: assay.calibration };
    }),
    disputed: portion.disputed,
  }));
  return { id: split.id, sample: split.sample, site: split.site, channel: split.channel,
    cabinet: split.cabinet, count: split.count, seal: split.seal, portions };
}

function receiptView(state, actor, args) {
  object(args, ['receipt']);
  const receipt = own(state.portionReceipts, args.receipt);
  requireValue(receipt, 'receipt', '没有该签收记录');
  staff(state, actor, ['inspector', 'receiver', 'auditor'], receipt.site);
  const station = receiptKeyOf(state, receipt.station);
  const portion = portionOf(state, receipt.split, receipt.portion);
  return { ...receipt, stationFingerprint: station.fingerprint, disputed: portion.disputed };
}

function assayView(state, actor, args) {
  object(args, ['assay']);
  const assay = assayOf(state, args.assay);
  requireValue(assay, 'assay', '没有该测量结果');
  staff(state, actor, ['inspector', 'receiver', 'auditor'], assay.site);
  const cal = calibrationOf(state, assay.calibration);
  const portion = portionOf(state, assay.split, assay.portion);
  return { ...assay, calibrationWithdrawn: cal.withdrawal, portionDisputed: portion.disputed };
}

function comparisonView(state, actor, args) {
  object(args, ['comparison']);
  const comparison = comparisonOf(state, args.comparison);
  requireValue(comparison, 'comparison', '跨站比较未登记');
  staff(state, actor, ['inspector', 'publisher', 'receiver', 'auditor'], comparison.site);
  return { ...comparison, status: comparisonStatus(comparison) };
}

function packetView(state, actor, args) {
  object(args, ['comparison']);
  const comparison = comparisonOf(state, args.comparison);
  requireValue(comparison, 'comparison', '跨站比较未登记');
  staff(state, actor, ['publisher', 'receiver', 'auditor'], comparison.site);
  return packetOfComparison(comparison);
}

function verifyView(state, actor, args) {
  return verifyComparison(state, actor, args);
}

// 下游使用方询问：固定的两份/两笔结果现在是否仍可引用。
function applicabilityView(state, actor, args) {
  object(args, ['comparison']);
  const comparison = comparisonOf(state, args.comparison);
  requireValue(comparison, 'comparison', '跨站比较未登记');
  staff(state, actor, ['receiver', 'publisher', 'auditor'], comparison.site);
  const packet = packetOfComparison(comparison);
  const checked = verifyComparison(state, actor, { packet });
  return { comparison: comparison.id, status: checked.status, applicable: checked.applicable,
    seal: comparisonSeal(comparison), sources: checked.sources.map((row) => ({
      portion: row.portion, station: row.station, applicable: row.applicable,
      disputed: row.disputed, calibrationWithdrawn: row.calibrationWithdrawn,
    })) };
}

export const sampleViews = new Map([
  ['sample', sampleView], ['split', splitView], ['portion-receipt', receiptView],
  ['assay', assayView], ['comparison', comparisonView], ['comparison-packet', packetView],
  ['verify-comparison', verifyView], ['comparison-applicability', applicabilityView],
]);

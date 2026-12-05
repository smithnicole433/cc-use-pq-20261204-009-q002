import { canonical, hash, object, own, requireValue } from '../../lib/shape.mjs';
import { installationOf } from '../asset/installations.mjs';
import { staff } from '../asset/sites.mjs';
import { calibrationOf } from '../quality/calibration.mjs';
import { openEnvelope } from './envelopes.mjs';
import { receiptKeyOf } from './receive.mjs';
import { portionOf, splitOf } from './splits.mjs';
import { comparisonOf, comparisonSeal, comparisonStatus, packetOfComparison } from './comparisons.mjs';

// 下游验真：不依赖发布时的结论，而是从原始封样/分份/签收/仪器/校准材料逐环重算。
export function verifyComparison(state, actor, raw) {
  object(raw, ['packet']);
  object(raw.packet, ['id', 'published', 'seal', 'scope']);
  const comparison = comparisonOf(state, raw.packet.id);
  requireValue(comparison, 'comparison', '跨站比较未登记');
  staff(state, actor, ['auditor', 'receiver', 'publisher'], comparison.site);
  requireValue(hash(raw.packet.scope) === raw.packet.seal &&
    canonical(raw.packet) === canonical(packetOfComparison(comparison)),
  'comparison_archive', '比较凭证与签发件不符');
  requireValue(comparisonSeal(comparison) === comparison.seal, 'comparison_seal', '比较固定摘要不一致');
  const split = splitOf(state, comparison.split);
  const sources = comparison.results.map((frozen) => {
    const portion = portionOf(state, split.id, frozen.portion);
    const receipt = own(state.portionReceipts, frozen.receipt);
    const assay = state.assays[frozen.assay];
    requireValue(receipt && assay && portion.receipt === receipt.id && assay.receipt === receipt.id &&
      portion.assays.includes(assay.id), 'comparison_lineage', '结果与真实分份/签收链不符');
    // 重核分份外信封（交送柜）与签收信封（站点）。
    openEnvelope(split.envelope, 'sample-split', split.cabinet, state.sampleCabinets[split.cabinet].pub);
    const station = receiptKeyOf(state, receipt.station);
    openEnvelope(receipt.envelope, 'portion-receipt', station.id, station.pub);
    // 重核仪器观测信封与校准。
    const install = installationOf(state, assay.installation);
    openEnvelope(assay.envelope, 'assay', install.id, install.pub);
    const cal = calibrationOf(state, assay.calibration);
    const applicable = portion.disputed === null && !cal.withdrawal &&
      receipt.digest === frozen.digest && assay.value === frozen.value;
    return { portion: frozen.portion, station: station.id, receipt: receipt.id, assay: assay.id,
      installation: install.id, instrument: install.instrument, calibration: cal.id,
      corrected: assay.corrected, quality: assay.quality, disputed: portion.disputed,
      calibrationWithdrawn: cal.withdrawal, applicable };
  });
  const status = comparisonStatus(comparison);
  return { comparison: comparison.id, seal: comparison.seal, authentic: true,
    current: status === 'published', status,
    applicable: status === 'published' && sources.every((row) => row.applicable),
    split: split.id, sample: comparison.sample, sources };
}

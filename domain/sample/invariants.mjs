import { openEnvelope } from './envelopes.mjs';
import { comparisonSeal, comparisonStatus } from './comparisons.mjs';
import { calibrationOf } from '../quality/calibration.mjs';
import { hash, own, requireValue } from '../../lib/shape.mjs';

function noteProblem(problems, section, key, visit) {
  try {
    visit();
  } catch (error) {
    if (!error.code) throw error;
    problems.push({ section, id: key, code: error.code });
  }
}

function verifySplits(state, problems) {
  for (const split of Object.values(state.splits)) {
    noteProblem(problems, 'split', split.id, () => {
      const sample = own(state.samples, split.sample);
      requireValue(sample && sample.split === split.id, 'split_sample', '分份未回指唯一封样');
      const cabinet = own(state.sampleCabinets, split.cabinet);
      requireValue(cabinet, 'split_cabinet', '分份交送柜缺失');
      openEnvelope(split.envelope, 'sample-split', cabinet.id, cabinet.pub);
      const codes = Object.keys(split.portions).sort();
      requireValue(codes.length === split.count && split.seal === hash(split.envelope.body),
        'split_seal', '分份摘要或份额数不符');
      for (const portion of Object.values(split.portions)) {
        if (portion.receipt === null) {
          requireValue(portion.digest === null && portion.assays.length === 0,
            'portion_state', '未签收份不应有摘要或测量');
          continue;
        }
        const receipt = own(state.portionReceipts, portion.receipt);
        requireValue(receipt && receipt.split === split.id && receipt.portion === portion.code &&
          receipt.digest === portion.digest, 'receipt_lineage', '签收与份身份不一致');
        const station = own(state.stationKeys, receipt.station);
        requireValue(station, 'station_key', '签收站点密钥缺失');
        openEnvelope(receipt.envelope, 'portion-receipt', station.id, station.pub);
        for (const assayId of portion.assays) {
          const assay = own(state.assays, assayId);
          requireValue(assay && assay.receipt === receipt.id && assay.portion === portion.code,
            'assay_lineage', '测量未绑定真实签收');
          const install = own(state.installations, assay.installation);
          requireValue(install, 'assay_installation', '测量仪器缺失');
          openEnvelope(assay.envelope, 'assay', install.id, install.pub);
          const cal = calibrationOf(state, assay.calibration);
          requireValue(cal.installation === install.id, 'assay_calibration', '校准不属于该仪器');
        }
      }
    });
  }
}

function verifyComparisons(state, problems) {
  for (const comparison of Object.values(state.comparisons)) {
    noteProblem(problems, 'comparison', comparison.id, () => {
      const split = own(state.splits, comparison.split);
      requireValue(split, 'comparison_split', '比较缺少分份登记');
      requireValue(comparisonSeal(comparison) === comparison.seal, 'comparison_seal', '比较固定摘要不符');
      const disputed = comparison.results.some((frozen) =>
        split.portions[frozen.portion]?.disputed !== null);
      if (disputed) requireValue(comparison.invalidated !== null, 'comparison_dispute', '认错份的比较应已停用');
      if (comparison.invalidated) requireValue(comparisonStatus(comparison) === 'restricted',
        'comparison_status', '停用比较状态不符');
      if (comparison.published) {
        requireValue(comparison.review?.status === 'approved', 'comparison_review', '发布比较缺少独立批准');
        for (const frozen of comparison.results) {
          const assay = own(state.assays, frozen.assay);
          requireValue(assay && assay.value === frozen.value && assay.corrected === frozen.corrected,
            'comparison_result', '比较固定的结果与原测量不符');
        }
      }
    });
  }
}

export function verifySamples(state, actor, problems) {
  verifySplits(state, problems);
  verifyComparisons(state, problems);
  return problems;
}

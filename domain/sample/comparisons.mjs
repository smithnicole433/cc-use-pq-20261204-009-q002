import { choice, digest, hash, id, note, object, own, requireValue } from '../../lib/shape.mjs';
import { siteOf, staff } from '../asset/sites.mjs';
import { calibrationOf } from '../quality/calibration.mjs';
import { portionOf, splitOf } from './splits.mjs';

export function comparisonOf(state, key) {
  return own(state.comparisons, key) ? state.comparisons[key] : null;
}

function frozenBody(comparison) {
  const { split, sample, site, portions: codes, results } = comparison;
  return { split, sample, site, portions: codes, results };
}

export function comparisonSeal(comparison) {
  return hash(frozenBody(comparison));
}

// 收集一笔分份结果的固定快照；身份链（封样→分份→签收→仪器→校准）在此逐环核验。
function freezeResult(state, split, portion) {
  requireValue(portion.disputed === null, 'portion_disputed', '其中一份交接身份已被认定认错');
  requireValue(portion.receipt !== null && portion.assays.length > 0,
    'comparison_pending', '该份尚未完成签收和本站测量');
  const receipt = own(state.portionReceipts, portion.receipt);
  const assay = state.assays[portion.assays.at(-1)];
  requireValue(receipt && assay && assay.receipt === receipt.id && assay.portion === portion.code &&
    assay.split === split.id, 'comparison_lineage', '结果未绑定该份的真实签收与测量');
  const install = state.installations[assay.installation];
  const cal = calibrationOf(state, assay.calibration);
  requireValue(install && cal.installation === install.id && !cal.withdrawal,
    'comparison_calibration', '结果的校准依据已失效');
  return { portion: portion.code, receipt: receipt.id, station: receipt.station, assay: assay.id,
    installation: install.id, instrument: install.instrument, calibration: cal.id,
    observed: assay.observed, value: assay.value, corrected: assay.corrected, quality: assay.quality,
    digest: receipt.digest };
}

export function draftComparison(state, actor, raw, ctx) {
  object(raw, ['kind', 'split', 'portions', 'note']);
  const split = splitOf(state, raw.split);
  const site = siteOf(state, split.site);
  staff(state, actor, 'publisher', site.id);
  const codes = raw.portions.map((code) => id(code));
  requireValue(codes.length >= 2 && new Set(codes).size === codes.length,
    'comparison_pair', '跨站比较至少需要两份且不能重复');
  requireValue(codes.every((code) => own(split.portions, code)), 'comparison_pair', '引用了不属于该分份登记的份');
  // 身份与结果由 freezeResult 逐份核验；这里先确保两份都已各自签收并测过，
  // 两站都测过、多次测过或数值接近本身并不构成"一对"，因此不做任何数值接近判断。
  const results = codes.map((code) => freezeResult(state, split, split.portions[code]))
    .sort((a, b) => (a.portion < b.portion ? -1 : 1));
  const stations = new Set(results.map((row) => row.station));
  requireValue(stations.size === codes.length,
    'comparison_station', '跨站比较的各份须由不同站点各自签收测量');
  const comparison = {
    id: ctx.id, split: split.id, sample: split.sample, site: site.id, portions: codes.slice().sort(),
    results, owner: actor, created: ctx.now, note: note(raw.note),
    review: null, published: null, invalidated: null, seal: null,
  };
  comparison.seal = comparisonSeal(comparison);
  state.comparisons[comparison.id] = comparison;
  return { comparison: comparison.id, split: split.id, seal: comparison.seal,
    portions: comparison.portions, count: results.length };
}

function intact(state, comparison) {
  requireValue(!comparison.invalidated && comparisonSeal(comparison) === comparison.seal,
    'comparison_seal', '比较凭证内容已变化或已被停用');
  for (const frozen of comparison.results) {
    const portion = portionOf(state, comparison.split, frozen.portion);
    requireValue(portion.disputed === null && portion.receipt === frozen.receipt,
      'comparison_identity', '比较所固定的份身份已不适用');
    const assay = state.assays[frozen.assay];
    requireValue(assay && portion.assays.includes(assay.id) && assay.receipt === frozen.receipt &&
      assay.value === frozen.value && assay.corrected === frozen.corrected,
      'comparison_result', '比较所固定的结果已无法对应原始测量');
    const cal = calibrationOf(state, assay.calibration);
    requireValue(!cal.withdrawal, 'comparison_calibration', '结果的校准依据已撤回');
  }
}

export function reviewComparison(state, actor, raw, ctx) {
  object(raw, ['kind', 'comparison', 'seal', 'decision', 'note']);
  const comparison = comparisonOf(state, raw.comparison);
  requireValue(comparison, 'comparison', '跨站比较未登记');
  staff(state, actor, 'inspector', comparison.site);
  requireValue(!comparison.review && actor !== comparison.owner &&
    digest(raw.seal) === comparison.seal, 'comparison_review', '应独立审核原比较范围');
  const decision = choice(raw.decision, ['approved', 'returned']);
  if (decision === 'approved') intact(state, comparison);
  comparison.review = { status: decision, actor, at: ctx.now, note: note(raw.note) };
  return { comparison: comparison.id, status: decision };
}

export function publishComparison(state, actor, raw, ctx) {
  object(raw, ['kind', 'comparison']);
  const comparison = comparisonOf(state, raw.comparison);
  requireValue(comparison, 'comparison', '跨站比较未登记');
  staff(state, actor, 'publisher', comparison.site);
  requireValue(comparison.owner === actor && comparison.review?.status === 'approved' &&
    !comparison.published, 'comparison_publication', '须原发起人发布经独立批准的比较');
  intact(state, comparison);
  comparison.published = { actor, at: ctx.now, request: ctx.id };
  return { comparison: comparison.id, seal: comparison.seal, status: 'published' };
}

export function packetOfComparison(comparison) {
  requireValue(comparison.published, 'not_published', '未发布的比较不提供凭证');
  return { id: comparison.id, published: comparison.published.at, seal: comparison.seal,
    scope: frozenBody(comparison) };
}

export function comparisonStatus(comparison) {
  if (comparison.invalidated) return 'restricted';
  if (comparison.published) return 'published';
  return comparison.review?.status ?? 'draft';
}

// 交接认错：固定凭证被标记不适用，但他站合法站内读数仍保留可用。
export function disputePortion(state, actor, raw, ctx) {
  object(raw, ['kind', 'split', 'portion', 'reason', 'note']);
  const split = splitOf(state, raw.split);
  const portion = portionOf(state, split.id, raw.portion);
  staff(state, actor, 'inspector', split.site);
  requireValue(portion.disputed === null, 'portion_disputed', '该份已认定认错');
  const fact = { at: ctx.now, actor, reason: note(raw.reason), note: note(raw.note) };
  portion.disputed = fact;
  const affected = [];
  for (const comparison of Object.values(state.comparisons)) {
    if (comparison.invalidated || !comparison.portions.includes(portion.code) ||
      comparison.split !== split.id) continue;
    comparison.invalidated = { ...fact, portion: portion.code };
    affected.push(comparison.id);
  }
  return { split: split.id, portion: portion.code, disputed: fact, affected: affected.sort() };
}

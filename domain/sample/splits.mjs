import { choice, digest, hash, integer, lookup, note, object, requireValue } from '../../lib/shape.mjs';
import { siteOf, staff } from '../asset/sites.mjs';
import { usableCabinet } from './cabinets.mjs';
import { envelopeKey, openEnvelope } from './envelopes.mjs';

export function sampleOf(state, key) {
  return lookup(state.samples, key, 'sample', '封样');
}

export function splitOf(state, key) {
  return lookup(state.splits, key, 'split', '分份登记');
}

export function portionOf(state, splitKey, code) {
  const split = splitOf(state, splitKey);
  return lookup(split.portions, code, 'portion', '该分份');
}

export function sealSample(state, actor, raw, ctx) {
  object(raw, ['kind', 'site', 'channel', 'material', 'note']);
  const site = siteOf(state, raw.site);
  staff(state, actor, 'installer', site.id);
  const channel = choice(raw.channel, site.channels);
  const material = digest(raw.material);
  requireValue(!Object.values(state.samples).some((row) => row.material === material),
    'material_used', '该原水材料摘要已登记封样');
  const sample = { id: ctx.id, site: site.id, channel, material, actor, sealedAt: ctx.now,
    note: note(raw.note), split: null };
  state.samples[sample.id] = sample;
  return { sample: sample.id, site: sample.site, channel: sample.channel, material: sample.material };
}

function splitBody(sample, codes) {
  return { sample: sample.id, site: sample.site, channel: sample.channel,
    material: sample.material, portions: codes };
}

export function splitSample(state, actor, raw, ctx) {
  object(raw, ['kind', 'sample', 'count', 'envelope']);
  const sample = sampleOf(state, raw.sample);
  staff(state, actor, 'installer', sample.site);
  requireValue(sample.split === null, 'sample_split', '该封样已经办理分份');
  const count = integer(raw.count, 2, 8);
  const codes = Array.from({ length: count }, (_, index) => 'p' + (index + 1));
  const cabinetId = envelopeKey(raw.envelope);
  const cabinet = usableCabinet(state, cabinetId, sample.site, ctx.now);
  // 交送柜对"本次实际分份"的全部份额身份签名，外信封绑定唯一分份清单。
  const body = openEnvelope(raw.envelope, 'sample-split', cabinet.id, cabinet.pub);
  const expected = splitBody(sample, codes);
  object(body, Object.keys(expected));
  requireValue(hash(body) === hash(expected), 'split_binding', '分份清单未对应原封样和实际份额');
  const split = {
    id: ctx.id, sample: sample.id, site: sample.site, channel: sample.channel, material: sample.material,
    count, cabinet: cabinet.id, actor, at: ctx.now, envelope: raw.envelope, seal: hash(body),
    portions: Object.fromEntries(codes.map((code) => [code, {
      code, split: ctx.id, sample: sample.id, digest: null, receipt: null,
      assays: [], disputed: null,
    }])),
  };
  state.splits[split.id] = split;
  sample.split = split.id;
  return { split: split.id, sample: sample.id, count, cabinet: cabinet.id, portions: codes, seal: split.seal };
}

import { identity } from '../../lib/proof.mjs';
import { digest, hash, id, lookup, note, object, requireValue, time } from '../../lib/shape.mjs';
import { siteOf, staff } from '../asset/sites.mjs';
import { usableCabinet } from './cabinets.mjs';
import { openEnvelope } from './envelopes.mjs';
import { portionOf, splitOf } from './splits.mjs';

export function receiptKeyOf(state, key) {
  return lookup(state.stationKeys, key, 'station_key', '站点签收密钥');
}

export function registerStationKey(state, actor, raw, ctx) {
  object(raw, ['kind', 'site', 'pub', 'name']);
  const site = siteOf(state, raw.site);
  staff(state, actor, 'registrar', site.id);
  const { fingerprint } = identity(raw.pub);
  requireValue(!Object.values(state.stationKeys).some((row) => row.fingerprint === fingerprint),
    'key_used', '此公钥已经登记为站点签收身份');
  const entry = { id: ctx.id, site: site.id, pub: raw.pub, fingerprint, name: note(raw.name),
    actor, registeredAt: ctx.now };
  state.stationKeys[entry.id] = entry;
  return { stationKey: entry.id, site: entry.site, fingerprint: entry.fingerprint };
}

function receiptBody(split, portion, digestValue) {
  return { split: split.id, sample: split.sample, portion: portion.code,
    material: split.material, digest: digestValue };
}

// 站点用自己登记的签收密钥，对实际收到的那一份及其封装摘要签名。
// 仪器观测必须引用该签收身份，从而证明测的是它真正签收的份。
export function receivePortion(state, actor, raw, ctx) {
  object(raw, ['kind', 'split', 'portion', 'station', 'digest', 'observed', 'envelope']);
  const split = splitOf(state, raw.split);
  const site = siteOf(state, split.site);
  staff(state, actor, 'receiver', site.id);
  const code = id(raw.portion);
  const portion = portionOf(state, split.id, code);
  requireValue(portion.receipt === null, 'portion_received', '该份已经办理签收');
  requireValue(portion.disputed === null, 'portion_disputed', '该份交接已被认定认错，不能再签收');
  const stationKey = receiptKeyOf(state, raw.station);
  requireValue(stationKey.site === site.id, 'station_scope', '签收密钥不属于该点位');
  const sealed = digest(raw.digest);
  // 同一分份登记里，两份不同份额不得登记相同封装摘要，否则等于把两份样拼成同一对照。
  requireValue(!Object.values(split.portions).some((row) => row.receipt !== null && row.digest === sealed),
    'portion_digest', '该封装摘要已被同批另一份签收占用');
  const observed = time(raw.observed);
  requireValue(observed <= ctx.now, 'receipt_time', '签收观测时刻不能晚于收录时刻');
  const body = openEnvelope(raw.envelope, 'portion-receipt', stationKey.id, stationKey.pub);
  const expected = receiptBody(split, portion, sealed);
  object(body, Object.keys(expected));
  requireValue(hash(body) === hash(expected), 'receipt_binding', '签收材料未对应实际交付的分份');
  // 交送柜在分份时的外信封身份必须与本次交付链路一致。
  usableCabinet(state, split.cabinet, site.id, ctx.now);
  const receipt = { id: ctx.id, split: split.id, sample: split.sample, portion: code, site: site.id,
    station: stationKey.id, digest: sealed, actor, observed, at: ctx.now, envelope: raw.envelope };
  state.portionReceipts[receipt.id] = receipt;
  portion.digest = sealed;
  portion.receipt = receipt.id;
  return { receipt: receipt.id, split: split.id, portion: code, station: stationKey.id,
    digest: sealed, observed };
}

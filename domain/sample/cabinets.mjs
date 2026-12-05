import { identity } from '../../lib/proof.mjs';
import { lookup, note, object, requireValue } from '../../lib/shape.mjs';
import { siteOf, staff, windowOf } from '../asset/sites.mjs';

export function cabinetOf(state, key) {
  return lookup(state.sampleCabinets, key, 'sample_cabinet', '分样交送柜');
}

export function assertNewCabinetKey(state, pub) {
  const { fingerprint } = identity(pub);
  requireValue(!Object.values(state.sampleCabinets).some((row) => row.fingerprint === fingerprint),
    'key_used', '此公钥已经登记为分样交送柜');
  return fingerprint;
}

export function registerCabinet(state, actor, raw, ctx) {
  object(raw, ['kind', 'site', 'pub', 'starts', 'ends', 'name']);
  const site = siteOf(state, raw.site);
  staff(state, actor, 'registrar', site.id);
  const span = windowOf(raw, ctx.now, 120 * 86400000);
  const cabinet = { id: ctx.id, site: site.id, pub: raw.pub, fingerprint: assertNewCabinetKey(state, raw.pub),
    ...span, name: note(raw.name), withdrawal: null };
  state.sampleCabinets[cabinet.id] = cabinet;
  return { cabinet: cabinet.id, site: cabinet.site, fingerprint: cabinet.fingerprint };
}

export function withdrawCabinet(state, actor, raw, ctx) {
  object(raw, ['kind', 'cabinet', 'reason']);
  const cabinet = cabinetOf(state, raw.cabinet);
  staff(state, actor, 'registrar', cabinet.site);
  requireValue(!cabinet.withdrawal, 'cabinet_withdrawn', '分样交送柜已经停止授权');
  cabinet.withdrawal = { at: ctx.now, actor, reason: note(raw.reason) };
  return { cabinet: cabinet.id, site: cabinet.site, withdrawal: cabinet.withdrawal };
}

export function usableCabinet(state, key, site, at) {
  const cabinet = cabinetOf(state, key);
  requireValue(cabinet.site === site && cabinet.starts <= at && at < cabinet.ends &&
    (cabinet.withdrawal === null || at < cabinet.withdrawal.at),
  'cabinet_scope', '分样交送柜在该点位或时刻无权交送');
  return cabinet;
}

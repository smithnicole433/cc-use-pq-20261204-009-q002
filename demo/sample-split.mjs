import { keyPair, seal } from '../lib/proof.mjs';
import { hash } from '../lib/shape.mjs';
import { at, enroll } from './sample.mjs';

// 合成材料：分样交送柜、两站签收身份、两份份额、两笔仪器观测的封装构造。
export function materialDigest(label) {
  return hash('合成原水样-' + label);
}

export function sampleCabinet(put, site = 'pool', key = keyPair()) {
  const entry = put('split-cabinet', 'registrar', 1, { kind: 'register-sample-cabinet', site,
    pub: key.pub, name: '合成分样交送柜', starts: at(1), ends: at(900) });
  return { cabinet: entry.cabinet, priv: key.priv, pub: key.pub, site };
}

export function stationKey(put, code, site = 'pool', sec = 8) {
  const key = keyPair();
  put(code + '-key', 'registrar', sec, { kind: 'register-station-key', site,
    pub: key.pub, name: '合成站点签收身份 ' + code });
  return { stationKey: code + '-key', priv: key.priv, pub: key.pub, site };
}

export function splitEnvelope(cabinet, sample, count) {
  const portions = Array.from({ length: count }, (_, i) => 'p' + (i + 1));
  const body = { sample: sample.sample, site: sample.site, channel: sample.channel,
    material: sample.material, portions };
  return { kind: 'split-sample', sample: sample.sample, count, envelope:
    seal(cabinet.priv, 'sample-split', cabinet.cabinet, body) };
}

export function receiptEnvelope(station, split, portionCode, digestValue) {
  const body = { split: split.split, sample: split.sample, portion: portionCode,
    material: split.material, digest: digestValue };
  return seal(station.priv, 'portion-receipt', station.stationKey, body);
}

export function assayEnvelope(inst, split, portionCode, receipt, value, calibration) {
  const body = { receipt: receipt.receipt, split: split.split, sample: split.sample,
    portion: portionCode, station: receipt.station, observed: receipt.observed, digest: receipt.digest,
    value, calibration };
  return seal(inst.priv, 'assay', inst.installation, body);
}

// 完整搭建：分样交送柜、两台仪器与各自校准、两个独立站点签收身份（时刻严格递增）。
export function buildStations(put, site = 'pool') {
  const cabinet = sampleCabinet(put, site);
  const meterA = enroll(put, 'station-a-meter', 'meter-a', 3);
  const meterB = enroll(put, 'station-b-meter', 'meter-b', 6);
  put('cal-a', 'inspector', 9, {
    kind: 'register-calibration', installation: meterA.installation, lower: 100, upper: 15000,
    offset: 5, starts: at(10), ends: at(600), reference: hash('合成校准-a'), note: '一站基准检查',
  });
  put('cal-b', 'inspector', 10, {
    kind: 'register-calibration', installation: meterB.installation, lower: 100, upper: 15000,
    offset: 5, starts: at(11), ends: at(600), reference: hash('合成校准-b'), note: '二站基准检查',
  });
  const stationA = stationKey(put, 'station-a', site, 11);
  const stationB = stationKey(put, 'station-b', site, 12);
  put('bind-a', 'inspector', 13, { kind: 'bind-station-instrument', station: stationA.stationKey,
    installation: meterA.installation, note: '核准一站仪器归属' });
  put('bind-b', 'inspector', 14, { kind: 'bind-station-instrument', station: stationB.stationKey,
    installation: meterB.installation, note: '核准二站仪器归属' });
  return { cabinet, stationA, stationB, meterA, meterB, calA: 'cal-a', calB: 'cal-b' };
}

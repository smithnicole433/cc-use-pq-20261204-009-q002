import { integer, note, object, own, requireValue } from '../../lib/shape.mjs';
import { activeInstallation } from '../asset/installations.mjs';
import { staff } from '../asset/sites.mjs';
import { calibrationOf } from '../quality/calibration.mjs';
import { assertStationInstrument } from './binding.mjs';
import { openEnvelope } from './envelopes.mjs';
import { receiptKeyOf } from './receive.mjs';
import { portionOf, splitOf } from './splits.mjs';

export function assayOf(state, key) {
  return own(state.assays, key) ? state.assays[key] : null;
}

function assayBody(split, portion, receipt) {
  return { receipt: receipt.id, split: split.id, sample: split.sample, portion: portion.code,
    station: receipt.station, observed: receipt.observed, digest: receipt.digest };
}

// 仪器用自己的安装密钥对观测签名，且观测材料必须逐字段引用该站真正签收的那一份。
// 台账独立重核来源（签收信封、份摘要）与校准（窗口、撤回、量程），不接受口头引用。
export function recordAssay(state, actor, raw, ctx) {
  object(raw, ['kind', 'split', 'portion', 'installation', 'calibration', 'value', 'note', 'envelope']);
  const split = splitOf(state, raw.split);
  const portion = portionOf(state, split.id, raw.portion);
  staff(state, actor, 'receiver', split.site);
  requireValue(portion.disputed === null, 'portion_disputed', '该份交接身份已被认定认错，不能再据此测量');
  requireValue(portion.receipt !== null, 'portion_unreceived', '该份尚未签收，不能测量');
  const receipt = own(state.portionReceipts, portion.receipt);
  requireValue(receipt && receipt.split === split.id && receipt.portion === portion.code,
    'receipt_binding', '观测未指向该份的真实签收记录');
  const install = activeInstallation(state, raw.installation, ctx.now);
  requireValue(install.site === split.site, 'assay_site', '仪器不属于办理点位');
  // 来源核验：信封由仪器安装密钥签署，且覆盖真实签收身份与份摘要。
  const body = openEnvelope(raw.envelope, 'assay', install.id, install.pub);
  const expected = assayBody(split, portion, receipt);
  object(body, [...Object.keys(expected), 'value', 'calibration']);
  for (const [key, value] of Object.entries(expected)) {
    requireValue(body[key] === value, 'assay_source', '观测来源与真实签收的分份不一致');
  }
  const station = receiptKeyOf(state, receipt.station);
  requireValue(station.site === split.site, 'assay_station', '签收站点身份不符');
  // 仪器必须是签收该份的站点所绑定的本站仪器，杜绝用他站仪器冒测。
  assertStationInstrument(state, receipt.station, install.id);
  const value = integer(raw.value, -200000, 200000);
  requireValue(body.value === value, 'assay_value', '签名观测值与提交值不一致');
  // 校准核验：独立确认校准归属、时间窗口、未撤回，并据此判定合格性。
  // 观测时点沿用该份真实签收时点（签收时已做时间核验），不接受另行声明。
  requireValue(body.observed === receipt.observed, 'assay_observed', '观测时点必须等于真实签收时点');
  const observed = receipt.observed;
  const cal = calibrationOf(state, raw.calibration);
  requireValue(cal.installation === install.id && cal.starts <= observed && observed < cal.ends &&
    !cal.withdrawal, 'assay_calibration', '观测缺少当前有效的本站仪器校准');
  requireValue(body.calibration === cal.id, 'assay_calibration', '签名材料未绑定所用校准');
  const corrected = value + cal.offset;
  const quality = corrected < cal.lower || corrected > cal.upper ? 'outside-range' : 'eligible';
  const attempt = portion.assays.length + 1;
  const assay = { id: ctx.id, split: split.id, sample: split.sample, portion: portion.code, site: split.site,
    installation: install.id, instrument: install.instrument, receipt: receipt.id, station: receipt.station,
    calibration: cal.id, observed, value, corrected, quality, attempt, actor, at: ctx.now,
    note: note(raw.note), envelope: raw.envelope };
  state.assays[assay.id] = assay;
  portion.assays.push(assay.id);
  return { assay: assay.id, split: split.id, portion: portion.code, attempt, installation: install.id,
    receipt: receipt.id, calibration: cal.id, value, corrected, quality };
}

import { note, object, own, requireValue } from '../../lib/shape.mjs';
import { installationOf } from '../asset/installations.mjs';
import { staff } from '../asset/sites.mjs';
import { receiptKeyOf } from './receive.mjs';

// 把站点签收身份与本站仪器安装绑定，由独立检查员核准。
// 这样一笔观测只能由"签收该份的那台本站仪器"产出，跨站冒测会被身份链拦下。
export function bindStationInstrument(state, actor, raw, ctx) {
  object(raw, ['kind', 'station', 'installation', 'note']);
  const station = receiptKeyOf(state, raw.station);
  const install = installationOf(state, raw.installation);
  staff(state, actor, 'inspector', station.site);
  requireValue(install.site === station.site, 'binding_site', '仪器与站点不属于同一点位');
  requireValue(station.installation === undefined, 'binding_exists', '该站点已经绑定仪器');
  requireValue(!Object.values(state.stationKeys).some((row) => row.installation === install.id),
    'instrument_bound', '该仪器已绑定其他站点');
  station.installation = install.id;
  station.boundAt = ctx.now;
  station.boundBy = actor;
  station.bindingNote = note(raw.note);
  return { station: station.id, installation: install.id, site: station.site };
}

export function assertStationInstrument(state, stationKey, installation) {
  const station = own(state.stationKeys, stationKey);
  requireValue(station && station.installation === installation,
    'assay_station_instrument', '观测仪器不是签收该份的站点所绑定的本站仪器');
  return station;
}

import { checkEnvelope } from '../../lib/proof.mjs';
import { id, object, requireValue } from '../../lib/shape.mjs';

// 先从外信封取出署名代号并登记查找，再用登记公钥核验签名，
// 保证材料只能由真正持有对应私钥的一方背书。
export function openEnvelope(raw, kind, expectedKey, pub) {
  object(raw, ['key', 'body', 'signature']);
  requireValue(id(raw.key) === expectedKey, 'key_binding', '签名人与所登记的身份不符');
  return checkEnvelope(raw, kind, expectedKey, pub);
}

export function envelopeKey(raw) {
  object(raw, ['key', 'body', 'signature']);
  return id(raw.key);
}

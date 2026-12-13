import { isCanonicalCardNumber } from './card-number.js';

// A display-only placeholder, not a translation. Existing clients already
// display these two fields; no manifest/schema upgrade is needed to find a card.
export const PENDING_OFFICIAL_EFFECT = '繁中效果待審校，請以官方原文為準。';
export const pendingOfficialName = (cardNumber) => `${cardNumber}（繁中卡名待審校）`;
const ka = /[\u3041-\u3096\u30a1-\u30fa]/u;
const jpEvidence = (v) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0;
const pendingEffect = (v) => v && typeof v === 'object' &&
  Object.keys(v).length === 1 && v.abilityText === PENDING_OFFICIAL_EFFECT;
const includesKana = (v) => typeof v === 'string' ? ka.test(v) :
  !!v && typeof v === 'object' && Object.values(v).some(includesKana);

export function withOfficialLocalizationStatus(row) {
  const { localizationPending: _old, ...out } = row;
  if (!jpEvidence(out.skillsJp) || !isCanonicalCardNumber(out.cardNumber)) return out;
  const pending = {};
  if (!out.nameZh || out.nameZh === pendingOfficialName(out.cardNumber)) {
    out.nameZh = pendingOfficialName(out.cardNumber);
    pending.name = true;
  }
  if (!out.skillsZh || pendingEffect(out.skillsZh)) {
    out.skillsZh = { abilityText: PENDING_OFFICIAL_EFFECT };
    pending.effects = true;
  }
  if (Object.keys(pending).length) out.localizationPending = pending;
  return out;
}

export function verifyOfficialLocalizationStatus(row) {
  const { localizationPending: marker } = row;
  const name = row.nameZh === pendingOfficialName(row.cardNumber);
  const effects = pendingEffect(row.skillsZh);
  if (!name && !effects && marker === undefined) return null;
  if (!jpEvidence(row.skillsJp) || !isCanonicalCardNumber(row.cardNumber)) {
    return 'pending localization requires official card number and source effects';
  }
  if (!marker || typeof marker !== 'object' || Array.isArray(marker) ||
    Object.keys(marker).some((k) => !['name', 'effects'].includes(k) || marker[k] !== true) ||
    Object.keys(marker).length === 0 || (marker.name === true) !== name || (marker.effects === true) !== effects) {
    return 'pending localization marker and visible labels do not match';
  }
  if ((!name && includesKana(row.nameZh)) || (!effects && includesKana(row.skillsZh))) {
    return 'pending localization cannot ship Japanese text as Traditional Chinese';
  }
  return null;
}

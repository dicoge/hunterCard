import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const labelsPath = fileURLToPath(new URL('../../data/official-artwork-labels.json', import.meta.url));
// Graphical art characters are not the official rules name. Keep them separate
// and bind only to the reviewed exact publisher image + stable printing ID.
export function applyOfficialArtworkLabels(cards, labels = fs.existsSync(labelsPath) ? JSON.parse(fs.readFileSync(labelsPath, 'utf8')) : {}) {
  for (const [id, row] of Object.entries(cards)) {
    const label = Object.hasOwn(labels,id) ? labels[id] : undefined;
    if (label && row.cardNumber === label.cardNumber && row.officialImage === label.officialImage) {
      row.artwork = { characterJp: label.characterJp, characterZh: label.characterZh, characterEn: label.characterEn, series: label.series, campaignJp: label.campaignJp, campaignZh: label.campaignZh, sourceUrl: label.sourceUrl };
    } else { delete row.artwork; }
  }
}

// Old imported snapshots may have a synthetic colorless fallback on Yell.
// Correct only when the independently acquired official Japanese skills and
// official name exactly agree, never infer from artwork tint or card number.
export function normalizeVerifiedYellColors(cards) {
  const colors={白:'white',赤:'red',緑:'green',青:'blue',紫:'purple',黄:'yellow'};
  for (const row of Object.values(cards)) {
    if (row.type !== 'Yell') continue;
    const nameColor=row.name?.match(/^([白赤緑青紫黄])エール$/u)?.[1];
    if (nameColor && row.skillsJp?.cardType==='エール' && row.skillsJp.color===nameColor) row.color=colors[nameColor];
  }
}

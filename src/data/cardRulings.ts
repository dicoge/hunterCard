/** Independently written factual summaries of publisher rulings, NOT translated copies.
 * Add new entries after checking the official Q number/date/card associations and
 * the complete answer. Preserve old entries until a source-backed correction;
 * never infer a ruling from a card's skills text or a competing site's translation.
 */
export type RulingCardRef = { number: string; nameZh: string; nameJp: string; aliases?: string[] };
export type CardRuling = {
  id: string; date: string; verifiedOn: string; topic: string;
  situation: string; resolution: string; cards: RulingCardRef[]; source: string;
};
const mer = { number: 'hBP10-071', nameZh: '熱千梅拉', nameJp: '熱千めら' };
const lui = { number: 'hBP10-066', nameZh: '鷹嶺琉衣', nameJp: '鷹嶺ルイ', aliases: ['Takane Lui', '鷹嶺琉依'] };
const aki = { number: 'hBP10-039', nameZh: '亞綺·羅森塔爾', nameJp: 'アキ・ローゼンタール', aliases: ['Aki Rosenthal'] };
const ayunda = { number: 'hBP10-086', nameZh: '亞菈妲模式', nameJp: 'アユンダモード' };
const rex = { number: 'hBP10-100', nameZh: '暴龍', nameJp: 'ティラノサウルス' };
const polka = { number: 'hBP01-071', nameZh: '尾丸波爾卡', nameJp: '尾丸ポルカ', aliases: ['Omaru Polka'] };
const polka2 = { ...polka, number: 'hBP07-044' };
const shishiroCup = { number: 'hBP10-092', nameZh: '獅白盃', nameJp: '獅白杯' };
const miko = { number: 'hBP05-035', nameZh: '櫻巫女', nameJp: 'さくらみこ', aliases: ['Sakura Miko'] };
const botan = { number: 'hBP03-021', nameZh: '獅白牡丹', nameJp: '獅白ぼたん', aliases: ['Shishiro Botan'] };
const risu = { number: 'hBP10-020', nameZh: '亞菈妲·麗絲', nameJp: 'アユンダ・リス', aliases: ['Ayunda Risu'] };
const risuBuzz = { ...risu, number: 'hBP10-023' };
const kronii = { number: 'hBP01-095', nameZh: '奧羅·克洛尼', nameJp: 'オーロ・クロニー', aliases: ['Ouro Kronii'] };
const iroha = { number: 'hBP06-027', nameZh: '風真伊呂波', nameJp: '風真いろは', aliases: ['Kazama Iroha'] };
const asmr = { number: 'hBP10-096', nameZh: '躲在存錢筒裡的ASMR', nameJp: '貯金箱籠城ASMR' };
const chicken = { number: 'hBP10-095', nameZh: '雞肉加熱會場', nameJp: 'チキン温め会場' };
const gigi = { number: 'hSD13-002', nameZh: '琪琪·沐恩', nameJp: 'ジジ・ムリン', aliases: ['Gigi Murin'] };
const sora = { number: 'hEB01-010', nameZh: '時乃空', nameJp: 'ときのそら', aliases: ['Tokino Sora'] };
const monday = { number: 'hBP10-091', nameZh: '星期一醬', nameJp: '月曜日ちゃん' };
const raden = { number: 'hBP10-004', nameZh: '儒烏風亭螺鈿', nameJp: '儒烏風亭らでん', aliases: ['Juufuutei Raden'] };
const radenMember = { ...raden, number: 'hBP10-052' };
const botanEncore = { ...botan, number: 'hBP10-007' };
const attendance = { number: 'hBP10-089', nameZh: '全勤獎', nameJp: '皆勤賞' };
const unsaid = { number: 'hBP10-087', nameZh: '說不出口', nameJp: '言えぬ' };
const origin = 'https://hololive-official-cardgame.com';
const detail = (id: string) => `${origin}/cardlist/?faq=&id=${id}`;
export const OFFICIAL_RULES = `${origin}/rules/`;
export const OFFICIAL_FAQ = `${origin}/rules/question/faq/`;
export function officialRulingSearch(keyword = ''): string {
  return `${origin}/rules/question/search/?expansion=&keyword=${encodeURIComponent(keyword)}&keyword_type%5B%5D=all&search_type=and`;
}
const date = '2026-12-11';
const verifiedOn = '2026-12-26';
const cupSource = officialRulingSearch('獅白杯');
export const CARD_RULINGS: CardRuling[] = [
  { id: 'Q819', date, verifiedOn, topic: '擊倒與位置交換',
    situation: '使用獅白盃後，己方獅白牡丹擊倒對手中央尾丸波爾卡（hBP01-071），並與對手後備 hBP07-044 交換；後者的 Gift 能否生效？',
    resolution: '可以。先交換位置，再處理擊倒。此時 hBP07-044 已在中央，其 Gift 使本次生命傷害降低 1 點。',
    cards: [shishiroCup, polka, polka2], source: cupSource },
  { id: 'Q818', date, verifiedOn, topic: '擊倒與位置交換',
    situation: '使用獅白盃後，己方獅白牡丹擊倒對手中央櫻巫女（hBP05-035），該成員與後備交換，原中央成員的 Gift 還能發動嗎？',
    resolution: '不能。位置交換先於擊倒處理，所以該 Gift 的發動條件不再成立。',
    cards: [shishiroCup, miko], source: cupSource },
  { id: 'Q817', date, verifiedOn, topic: '合計聲援與傷害',
    situation: 'hBP10-023 亞菈妲·麗絲附有 10 張綠色聲援，沒有藍或黃聲援；Arts 的額外傷害是否成立？',
    resolution: '成立，Arts 加 200。此條件計算綠、藍、黃三色聲援的合計張數，不要求三色都存在。',
    cards: [risuBuzz], source: detail('3274') },
  { id: 'Q816', date, verifiedOn, topic: '各色聲援條件',
    situation: 'hBP10-020 亞菈妲·麗絲發動聯動效果，舞台只有 1 張綠色聲援，能否從牌組放入 Debut？',
    resolution: '不能。此處不是合計；舞台必須各有至少 1 張綠、藍、黃聲援，否則效果不執行。',
    cards: [risu], source: detail('3099') },
  { id: 'Q815', date, verifiedOn, topic: '指定張數與存檔',
    situation: '熱千梅拉的 Arts 要把持有 Gift 的成員從存檔區洗回牌組，但存檔區只有 19 張以下符合條件的卡。',
    resolution: '不能執行洗回。必須返還正好 20 張符合條件的成員，少於 20 張不能支付這項條件。',
    cards: [mer], source: detail('3150') },
  { id: 'Q814', date, verifiedOn, topic: '同回合再次 Bloom',
    situation: '先由 hBP01-095 奧羅·克洛尼的 Arts 使本回合出場的 Debut Bloom，接著 hBP06-027 風真伊呂波用 Arts 擊倒對方。',
    resolution: '官方確認此情境可以再次 Bloom 先前由該卡效果升階的成員。', cards: [kronii, iroha], source: detail('1504') },
  { id: 'Q813', date, verifiedOn, topic: 'HP 與擊倒處理',
    situation: '附有暴龍的亞綺·羅森塔爾只剩 10 HP，亞菈妲模式移除暴龍後造成擊倒，生命會減少幾點？',
    resolution: '減少 1 點。工具先進入存檔區，之後才處理擊倒；被移除工具的額外生命傷害不再適用。',
    cards: [aki, ayunda, rex], source: detail('3179') },
  { id: 'Q812', date, verifiedOn, topic: 'HP 與工具移除',
    situation: '附有暴龍的亞綺·羅森塔爾只剩 10 HP，能否因亞菈妲模式的效果選擇移除該暴龍？',
    resolution: '可以選擇它並移入存檔區。', cards: [ayunda, rex], source: detail('3179') },
  { id: 'Q811', date, verifiedOn, topic: '回合階段',
    situation: '使用 hBP10-096 存錢筒 ASMR 的當回合，想直接結束回合以避開表演階段。',
    resolution: '不允許跳過表演階段直接結束回合。', cards: [asmr], source: detail('3175') },
  { id: 'Q810', date, verifiedOn, topic: '延遲效果與位置',
    situation: '雞肉加熱會場預先指定的中央成員被對手琪琪·沐恩的推技移至聯動位置。',
    resolution: '對手的表演階段開始時，不會按雞肉加熱會場的指定程序使該成員休息、移至後備，再在下一重置階段轉為活躍。',
    cards: [chicken, gigi], source: detail('3174') },
  { id: 'Q809', date, verifiedOn, topic: '延遲效果與位置',
    situation: '使用雞肉加熱會場後，時乃空的 Bloom 效果讓對方換掉原先指定的中央成員。',
    resolution: '新上中央的成員不能藉雞肉加熱會場的效果移入後備位置。', cards: [chicken, sora], source: detail('3174') },
  { id: 'Q808', date, verifiedOn, topic: '延遲效果與位置',
    situation: '使用雞肉加熱會場時有聯動成員，但該成員在對方表演階段開始前被擊倒。',
    resolution: '不能使指定中央成員休息並移入後備，因為觸發時聯動成員已不在場。', cards: [chicken], source: detail('3174') },
  { id: 'Q807', date, verifiedOn, topic: '延遲效果與位置',
    situation: '打出雞肉加熱會場時尚無聯動成員，但同回合稍後完成聯動；下一個對手表演階段能否移走指定中央成員？',
    resolution: '可以。聯動是否存在是在對手表演階段開始時檢查，而非打出事件時。', cards: [chicken], source: detail('3174') },
  { id: 'Q806', date, verifiedOn, topic: '擊倒與位置交換',
    situation: '使用獅白盃後，hBP03-021 獅白牡丹的 Arts「神エイム」擊倒剩 40 HP 的對方中央成員，能再用獅白盃交換對手的中央與後備嗎？',
    resolution: '此情境不能使用獅白盃交換對方中央及後備成員。', cards: [shishiroCup, botan], source: cupSource },
  { id: 'Q805', date, verifiedOn, topic: '聲援分配',
    situation: '星期一醬的能力要分配存檔區聲援，能否把 3 張全部給同一位音乃瀨奏？',
    resolution: '可以。這項分配不要求每張聲援都送給不同成員。', cards: [monday], source: detail('3170') },
  { id: 'Q804', date, verifiedOn: '2026-12-31', topic: 'Bloom 疊卡與抽牌',
    situation: '只有一位 2nd 成員，下方疊著同名的 Debut 和 1st，使用全勤獎能抽 2 張嗎？',
    resolution: '不能。這疊牌只算一位成員，不能當成三位同名的 Debut、1st、2nd 成員。', cards: [attendance], source: detail('3168') },
  { id: 'Q803', date, verifiedOn: '2026-12-31', topic: '粉絲與使用條件',
    situation: '自己舞台已有 3 張粉絲，存檔區沒有粉絲，能使用說不出口嗎？',
    resolution: '可以。此時存檔區沒有可分配的粉絲，仍可使用這張事件。', cards: [unsaid], source: detail('3166') },
  { id: 'Q797', date, verifiedOn, topic: '擊倒與存檔',
    situation: '熱千梅拉被擊倒時，能否立刻用自己的 Gift，把組成這位被擊倒成員的卡之一拿回手牌？',
    resolution: '不能。判定該 Gift 時，被擊倒的成員及其疊卡尚在舞台，並未進入存檔區。',
    cards: [mer], source: detail('3150') },
  { id: 'Q795', date, verifiedOn, topic: 'Bloom 時機',
    situation: '上一個對手回合自己的成員被擊倒；想用 hBP10-066 的 Gift，讓這回合才出場的 Debut 鷹嶺琉衣跨等級 Bloom。',
    resolution: '不能。無視 Bloom 等級不代表可無視出場回合限制；剛放上舞台的成員仍不能 Bloom。',
    cards: [lui], source: detail('3145') },
  { id: 'Q794', date, verifiedOn: '2026-12-31', topic: '特殊傷害與結算時機',
    situation: '主推為螺鈿，存檔區已有 4 張 #文化 支援。發動 hBP10-052 的招式，這次歸檔的 3 張能量中有 1 張 #文化 支援，算進門檻嗎？',
    resolution: '算。這次歸檔後已達 5 張，可對對手兩位非 Debut 成員各造成 100 點特殊傷害。', cards: [radenMember], source: detail('3131') },
  { id: 'Q782', date, verifiedOn: '2026-12-31', topic: '再次使用招式的時機',
    situation: '中央獅白牡丹用過「再來一發！」，再讓聯動成員使用招式，能回頭使用第二次嗎？',
    resolution: '不能。必須緊接著使用，不能穿插其他招式。', cards: [botanEncore], source: detail('3086') },
  { id: 'Q781', date, verifiedOn: '2026-12-31', topic: '再次選擇攻擊對象',
    situation: '第一次「再來一發！」攻擊中央成員，第二次可以換目標嗎？',
    resolution: '可以。第二次可改選對手的聯動成員。', cards: [botanEncore], source: detail('3086') },
  { id: 'Q780', date, verifiedOn: '2026-12-31', topic: '每回合一次',
    situation: '中央獅白牡丹的「再來一發！」第二次使用後，還能靠相同效果再攻擊嗎？',
    resolution: '不能。每回合只能追加一次，不能連鎖到第三次。', cards: [botanEncore], source: detail('3086') },
  { id: 'Q778', date, verifiedOn: '2026-12-31', topic: '主推技能的取牌範圍',
    situation: '有 #ReGLOSS 聯動成員時，儒烏風亭螺鈿的 −3 主推技能能拿回上回合歸檔的能量嗎？',
    resolution: '不能。只能從本次技能由能量區送入存檔區的牌選 1 張加入手牌。', cards: [raden], source: detail('3083') },
  { id: 'Q777', date, verifiedOn: '2026-12-31', topic: '準備與遊戲開始',
    situation: '儒烏風亭螺鈿的主推舞台技能何時放 10 張能量？',
    resolution: '雙方抽完起手、配置舞台成員及生命後，才將自己牌庫頂 10 張逐張放進能量區，然後開始遊戲。', cards: [raden], source: detail('3083') },
];
const normalized = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s/g, '');
const compactCard = (value: string) => normalized(value).replace(/-/g, '');
export function findCardRulings(query = '', cardNumber = ''): CardRuling[] {
  const input = normalized(query);
  const cardQuery = input.match(/^[a-z]+\d+-?\d{3}$/);
  return CARD_RULINGS.filter((item) => {
    if (cardNumber && !item.cards.some((c) => compactCard(c.number) === compactCard(cardNumber))) return false;
    if (!input) return true;
    if (cardQuery) return item.cards.some((c) => compactCard(c.number) === compactCard(input));
    return [item.id, item.topic, item.situation, item.resolution, item.date,
      ...item.cards.flatMap((c) => [c.number, c.nameZh, c.nameJp, ...(c.aliases ?? [])])]
      .some((value) => normalized(value).includes(input));
  });
}

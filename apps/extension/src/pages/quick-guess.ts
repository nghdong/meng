import { LIMITS, SAY_PHRASE_MAX, deriveKeys } from '@meng/domain';
import type { SayShape } from '@meng/domain';

/** What the person means by what they typed, worked out on the device while they type, with no AI call. The button at the end of the box says it before they ask.
 *  `word` and `passage`: English to explain or translate. `say`: Vietnamese to put in English. `soon`: something Meng cannot do yet, answered by the bird with
 *  what it can do instead. `topic`: the text to look up, without the question round it. */
export type Guess =
  | { kind: 'word' | 'passage'; topic: string; other: Other | null }
  | { kind: 'say'; shape: SayShape; topic: string; other: Other | null }
  | { kind: 'soon'; why: 'compare' | 'fix' | 'usage'; topics: string[] }
  | { kind: 'long' };
/** The other way to read the text, offered where the guess may be wrong: the whole question as a text of its own, or unmarked text as Vietnamese. */
export type Other = 'whole' | 'say';

export const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** Letters that Vietnamese writes and no language English borrows from does. */
const ONLY_VIETNAMESE = /[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/iu;
/** Letters Vietnamese shares with French, Spanish or Portuguese words that English borrows ("café", "pâté", "São Paulo"). */
const SHARED_MARK = /[àáâãèéêìíĩòóôõùúũý]/iu;
/** The shape of a Vietnamese syllable, written without its marks. A borrowed word rarely has it: "café" has two syllables and "crème" opens on two consonants. */
const SYLLABLE = /^(?:ngh|ng|nh|gh|gi|kh|ph|qu|th|tr|ch|[bcdghklmnpqrstvx])?[aeiouy]{1,3}(?:ch|ng|nh|[cmnpt])?$/;
const BORROWED = new Set(['à', 'são', 'tô', 'bố']);
/** Words of everyday Vietnamese typed without marks, none of which English has. */
const UNMARKED = new Set(['toi', 'khong', 'duoc', 'cua', 'nguoi', 'muon', 'biet', 'cai', 'roi', 'nhung', 'nhieu', 'ngay', 'viec', 'cung', 'thich', 'yeu', 'chua', 'noi', 'lam',
  'nghi', 'nghia', 'tieng', 'hoc', 'vui', 'buon', 'dep', 'nhu', 'gi', 'nao', 'vay', 'voi', 'hom', 'mot', 'nay', 'rat', 'minh', 'anh', 'em']);
/** Common English words that have the shape of a Vietnamese syllable: a text of these alone is English. Left out are the ones that everyday Vietnamese writes too, without
 *  its marks: "sang", "ban", "hang", "song", "con". */
const SHAPED_ENGLISH = new Set((
  'that you so him then such long doing seen trying young soon cup seem die seeing via beat seat loan gang thou ' +
  'a aim am an at bait bang bat bay be beach beam bean bee been being bet bin bio bit boat boo boom boot bout boy bun but buy buying by bye can cap cat chain chat cheap ' +
  'cheat chic chin chip coach coat coin cop cot couch coup cue cut dam day deep dem diet dip do doc doe doom dot due duo dye dying each eat eye gain gap gay gem get gin ' +
  'go goat going got gum gun gut guy gym ham hat he heat hey hi hip hit hop hot hum hut i in it keen keep key king kit lap lay laying lean leap let lie lion lip lit loop ' +
  'lot lung lying main man map mat may me mean meat meet men met min mom moon mop much mum my nap neat net no non noon not nun nut on out pain pan pay paying peach pee ' +
  'peep pen pet pie pin ping pit poem poet poop pop pot pun pup put queen queue quiet quit rain ram ran rap rat ray reach rich rim ring riot rip room root rot ruin rum ' +
  'run sat say saying sea see set sin sing sip sit soap soup suit sum sun tan tap tea teach team teen ten than the thee they thin thing tie tip to toe ton too top touch ' +
  'toy train trap tray treat tree trim trio trip troop true try tying um up vain van vat vein vet ya yay yep yet yo yup'
).split(' '));

/** The text without its marks, letter for letter, so that a place found in it is the same place in the text. */
const plain = (text: string): string => text.replace(/./gsu, (letter) => {
  const bare = letter.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace('đ', 'd');
  return bare.length === letter.length ? bare : letter;
});
const wordsOf = (text: string): string[] => text.split(' ').map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter((word) => word !== '');
const isMarked = (word: string): boolean =>
  ONLY_VIETNAMESE.test(word) || (SHARED_MARK.test(word) && SYLLABLE.test(plain(word)) && !BORROWED.has(word.toLowerCase()));
/** Words that hold a Vietnamese sentence together whatever it borrows: "deploy lên production", "check mail chưa". */
const GRAMMAR = new Set(['không', 'chưa', 'rồi', 'được', 'của', 'những', 'các', 'này', 'với', 'để', 'bị', 'đã', 'đang', 'sẽ', 'và', 'là', 'thì', 'nhé', 'lên', 'vào', 'xuống', 'đi', 'giúp', 'mình']);
/** English words that a Vietnamese syllable could be too. They speak for English only beside a word no Vietnamese syllable looks like. */
const COMMON_ENGLISH = new Set(['i', 'a', 'in', 'it', 'at', 'the', 'he', 'we', 'my', 'no', 'so', 'be', 'do', 'go', 'on', 'can', 'than', 'then']);
/** A text is Vietnamese when its Vietnamese words outweigh its English ones. Words that could be either, such as names and syllables with no mark, weigh nothing. */
export function isVietnamese(text: string): boolean {
  const words = wordsOf(squash(text.normalize('NFC'))).filter((word) => /\p{L}/u.test(word)).map((word) => word.toLowerCase());
  const marked = words.filter(isMarked);
  const unmarked = words.filter((word) => UNMARKED.has(word)).length;
  if (marked.length === 0) return unmarked >= 2 && unmarked / words.length >= 0.5;
  const grammar = marked.filter((word) => GRAMMAR.has(word)).length;
  const foreign = words.filter((word) => !isMarked(word) && !SYLLABLE.test(plain(word)) && !/\d/.test(word)).length;
  const english = foreign === 0 ? 0 : foreign + words.filter((word) => COMMON_ENGLISH.has(word)).length;
  const vietnamese = marked.length + grammar + unmarked;
  return vietnamese > english || (vietnamese === english && grammar > 0);
}

/** Text with no marks that could well be Vietnamese typed without them: "cam on", "xin chao". It is read as English, and the other reading is offered. */
const MAYBE_WORDS = 6;
function maybeVietnamese(text: string): boolean {
  const words = wordsOf(text).map((word) => word.toLowerCase());
  return words.length <= MAYBE_WORDS && words.every((word) => word.length > 1 && SYLLABLE.test(word)) && words.some((word) => !SHAPED_ENGLISH.has(word));
}

/** A question round a word is short. A longer text is never searched for one. */
const QUESTION_MAX = 200;
/** What a question compares, corrects or asks about: a few English words, not a sentence of their own. */
const COMPARED_WORDS = 3;
const ASIDE = '[ ,:"“”\'‘’]*';
/** What people put before a question ("cho mình hỏi") and after it ("vậy bạn"). The words without marks count only after a question word, since "the" and "do" are English too. */
const LEAD = /^(?:(?:ban|anh|chi|em|ad|meng|moi nguoi) oi[ ,]+)?(?:cho (?:(?:minh|em|toi|anh|chi) )?hoi(?: (?:chut|ti|ty|xiu))?(?: la)?[ ,:]+)?/;
const TAIL = /(?<=[ ,](?:gi|j|sao|nao|khong|ko|k|chua|dau|nhau))(?:[ ,?!.]+(?:vay|v|z|zay|za|the|nhi|nhe|nha|ha|a|ta|day|do|ban|ad|anh|chi|em|oi|moi nguoi))+$/;
const MARKED_TAIL = /(?:[ ,?!.]+(?:vậy|thế|nhỉ|nhé|hả|ạ|à))+$/iu;
const COMPARE = [
  /^(?:so sanh|phan biet|(?:su )?khac (?:nhau|biet) giua) (.+?) (?:va|voi|hay|vs\.?) (.+?)(?: (?:the nao|ra sao|la gi))?$/d,
  /^(.+?) (?:va|voi|hay|vs\.?) (.+?) (?:khac|(?:dung|hay|tot) hon).*$/d,
  /^(.+?) khac(?: gi)?(?: so)?(?: voi)? (?!nhau\b)(.+?)(?: (?:the nao|ra sao|(?:o )?cho nao|o dau|khong))?$/d,
  /^([^ ]+) vs\.? ([^ ]+)$/d,
];
/** "in on at khác nhau": the words stand side by side. */
const COMPARE_LIST = /^(.+?) khac (?:gi )?nhau(?: .*)?$/d;
const COMPARED_MAX = 5;
const FIX = [
  new RegExp(`^(.+?)${ASIDE}(?:co )?(?:dung|phai|on) (?:khong|ko|k|chua)$`, 'd'),
  new RegExp(`^(.+?)${ASIDE}(?:sai (?:o dau|cho nao)|sua (?:giup|ho|lai).*)$`, 'd'),
  new RegExp(`^(?:sua|chua) (?:(?:giup|ho) (?:minh|em|toi) )?(?:cau|loi)(?: nay)?${ASIDE}(.+)$`, 'd'),
];
const USAGE = [
  /^(?:khi nao (?:thi )?dung|cach (?:su )?dung) (.+)$/d,
  /^dung (.+) (?:nhu the nao|the nao|ra sao|khi nao)$/d,
  /^(.+) dung (?:nhu the nao|the nao|ra sao|khi nao|lam sao)$/d,
];
const HELP = '(?:(?:giup|ho|cho)(?: (?:minh|em|toi|anh|chi))?(?: voi)?)';
/** "câu này", "từ:" before the text itself. Without a sign after it, "từ" may open a word of its own ("từ chối"). */
const NAMED = '(?:(?:cau|doan|cum tu|chu|tu)(?: (?:nay|sau)|(?= ?[:"“‘\']))[ :]*)';
/** The text is asked for in so many words: in quotes, or after "dịch". `last`: it closes the request, so its own ending is part of it. */
const putIn = (language: string): { last: RegExp; inside: RegExp[] } => ({
  last: new RegExp(`^dich ${HELP}? ?${NAMED}?(?:sang|ra|qua|thanh) ${language}(?: ${HELP})?${ASIDE}${NAMED}?${ASIDE}(?![ :]|(?:(?:minh|em|toi|anh|chi) )?voi$|(?:giup|ho|cho|la|nhu|the nao|duoc|di|thi)(?: |$))(.+)$`, 'd'),
  inside: [
    new RegExp(`^(?:(?:lam sao (?:de )?|cach |muon )?(?:dich|noi|viet|goi)(?: [^"“‘']{0,30})?) ?["“‘'](.+)["”’'],? ?(?:(?:trong|bang|sang|ra|qua) )?${language}(?: [^"“”]*)?$`, 'd'),
    new RegExp(`^dich ${HELP}? ?${NAMED}?${ASIDE}(.+?)${ASIDE} (?:sang|ra|qua|thanh) ${language}(?: ${HELP})?$`, 'd'),
  ],
});
const PUT_IN_ENGLISH = putIn('(?:tieng anh|english)');
const PUT_IN_VIETNAMESE = putIn('(?:tieng viet|vietnamese)');
const IN_ENGLISH = [
  new RegExp(`^(.+?)${ASIDE}(?:(?:trong|bang|sang) )?(?:tieng anh|english) (?:(?:la|goi la|dich la|nghia la) (?:gi|j|tu gi|tu nao)|(?:noi|viet|dich|goi|thi|la) (?:sao|lam sao|the nao|nhu the nao|ra sao|nhu nao))$`, 'd'),
  /^(?:how (?:do you|do i|to|can i) say|what is|what's) (.+?) in english$/d,
  /^(.+) in english$/d,
];
/** "thật thà tiếng anh", with no question word, is a question only when what stands before is not a sentence about English itself. */
const ENGLISH_LAST = /^(.+?) (?:(?:trong|bang|sang) )?tieng anh$/d;
const ABOUT_ENGLISH = new Set(['học', 'hoc', 'nói', 'noi', 'dạy', 'day', 'viết', 'viet', 'đọc', 'doc', 'nghe', 'hiểu', 'hieu', 'biết', 'biet', 'giỏi', 'gioi', 'môn', 'mon', 'dịch', 'dich', 'thi',
  'luyện', 'luyen', 'lớp', 'lop', 'sách', 'sach', 'tiếp', 'tiep', 'lời', 'phim', 'thích', 'thich', 'bằng', 'bang', 'là', 'la']);
const MEANING_OF = /^(?:y )?nghia (?:cua(?: tu| chu)?|tu|chu) (.+?)(?: (?:trong tieng viet )?la (?:gi|j))?$/d;
const MEANS = [
  /^(.+?)(?: (?:co|nghia|dich|trong|sang|ra|bang|qua))* tieng viet (?:(?:co )?nghia )?(?:(?:la|thi|noi) )?(?:gi|j|sao|(?:nhu )?the nao)$/d, /^(.+?) dich (?:(?:la|ra) )?(?:gi|j|sao|(?:nhu )?the nao)$/d,
  /^(.+?) (?:co )?nghia (?:la )?(?:gi|j|sao|la sao)$/d, /^(.+?) la (?:gi|j)$/d,
];
/** "Tên bạn là gì" is a sentence to put in English, not a question about the word "tên bạn". */
const PERSON_OR_THING = new Set(['bạn', 'anh', 'em', 'chị', 'tôi', 'mình', 'cậu', 'mày', 'ông', 'bà', 'nó', 'họ', 'đây', 'đó', 'này', 'kia', 'ấy', 'tên']);

/** The parts of `text` that the first pattern to match its unmarked form holds. */
function partsIn(patterns: readonly RegExp[], text: string, unmarked: string): string[] | null {
  for (const pattern of patterns) {
    const found = pattern.exec(unmarked)?.indices?.slice(1).map((place) => bareOf(text.slice(...(place ?? [0, 0]))));
    if (found !== undefined && found.every((part) => LETTER_OR_DIGIT.test(part))) return found;
  }
  return null;
}
/** `unmarked`: the question without the "ạ" or "vậy" after it, which alone is no text to translate. */
function lastIn(pattern: RegExp, text: string, unmarked: string): string | undefined {
  const from = pattern.test(unmarked) ? pattern.exec(plain(text))?.indices?.[1]?.[0] : undefined;
  const last = from === undefined ? '' : text.slice(from).replace(/["“”'‘’]+$/, '').trim();
  return LETTER_OR_DIGIT.test(last) ? last : undefined;
}
/** A quoted word without its quotes, and without the "từ" or "chữ" that introduces an English one. */
function bareOf(text: string): string {
  const unquoted = (part: string): string => squash(part).replace(/^["“”'‘’]+|["“”'‘’?!.,:]+$/g, '');
  const bare = unquoted(text);
  const named = /^(?:từ|chữ|câu) (.+)$/iu.exec(bare)?.[1];
  return named === undefined || isVietnamese(named) ? bare : unquoted(named);
}
const isShort = (text: string): boolean => !isVietnamese(text) && wordsOf(text).length <= COMPARED_WORDS;
const isWord = (text: string): boolean =>
  deriveKeys({ id: '' as never, text, context: { sentence: '', paragraph: '', before: '', after: '' }, page: { kind: 'web', url: '', title: '' }, anchor: null, capturedAt: 0 as never }).mode === 'word';

const SAY_WORDS = 4;
export function sayGuess(text: string, other: Other | null = null): Guess {
  const topic = text.replace(/[.,]$/, '');
  const phrase = topic.split(' ').length <= SAY_WORDS && [...topic].length <= SAY_PHRASE_MAX && !/[.!?;:]/.test(topic);
  return { kind: 'say', shape: phrase ? 'phrase' : 'sentence', topic: phrase ? topic : text, other };
}
const englishGuess = (topic: string, other: Other | null = null): Guess => ({ kind: isWord(topic) ? 'word' : 'passage', topic, other });
/** The text read as it stands, with no question looked for in it. */
export const wholeGuess = (text: string): Guess => (isVietnamese(text) ? { kind: 'say', shape: 'sentence', topic: text, other: null } : englishGuess(text));

function comparedIn(asked: string, unmarked: string): string[] | null {
  const two = partsIn(COMPARE, asked, unmarked)?.flatMap((part) => part.split(/[,/]/)).map(bareOf).filter((part) => part !== '');
  const list = two === undefined ? partsIn([COMPARE_LIST], asked, unmarked)?.[0] : undefined;
  const words = two ?? (list === undefined || maybeVietnamese(list) ? [] : list.split(/[ ,/]+/).map(bareOf));
  return words.length >= 2 && words.length <= COMPARED_MAX && words.every((word) => isShort(word) && !wordsOf(word).some(isMarked)) && !isVietnamese(words.join(' ')) ? words : null;
}
const endsOnPersonOrThing = (text: string): boolean => PERSON_OR_THING.has(wordsOf(text).at(-1)!.toLowerCase());

function questionIn(text: string): Guess | null {
  const whole = text.replace(/[\s?.!]+$/, '').replace(MARKED_TAIL, '');
  const lead = LEAD.exec(plain(whole))![0].length;
  const unmarked = plain(whole).slice(lead).replace(TAIL, '');
  const asked = whole.slice(lead, lead + unmarked.length);
  const compared = comparedIn(asked, unmarked);
  if (compared !== null) return { kind: 'soon', why: 'compare', topics: compared };
  for (const [why, patterns] of [['fix', FIX], ['usage', USAGE]] as const) {
    const about = partsIn(patterns, asked, unmarked);
    if (about !== null && !isVietnamese(about[0]!) && (why === 'fix' || isShort(about[0]!))) return { kind: 'soon', why, topics: about };
  }
  const put = lastIn(PUT_IN_ENGLISH.last, text.slice(lead), unmarked) ?? partsIn(PUT_IN_ENGLISH.inside, asked, unmarked)?.[0];
  if (put !== undefined) return endsOnPersonOrThing(put) ? null : sayGuess(put, 'whole');
  const said = partsIn(IN_ENGLISH, asked, unmarked)?.[0];
  if (said !== undefined && (!/english$/.test(unmarked) || isVietnamese(said) || /^how/.test(unmarked))) return sayGuess(said, /^how/.test(unmarked) ? null : 'whole');
  const last = partsIn([ENGLISH_LAST], asked, unmarked)?.[0];
  if (last !== undefined && isVietnamese(last) && wordsOf(last).length <= SAY_WORDS) {
    const words = wordsOf(last).map((word) => ABOUT_ENGLISH.has(word.toLowerCase()));
    if (!(/ bang tieng anh$/.test(unmarked) ? words.includes(true) : words.at(-1)!)) return sayGuess(last, 'whole');
  }
  const named = lastIn(PUT_IN_VIETNAMESE.last, text.slice(lead), unmarked) ?? partsIn([...PUT_IN_VIETNAMESE.inside, MEANING_OF], asked, unmarked)?.[0];
  if (named !== undefined && !isVietnamese(named)) return englishGuess(named);
  const meant = partsIn(MEANS, asked, unmarked)?.[0];
  if (meant === undefined) return null;
  if (!isVietnamese(meant)) return englishGuess(meant);
  return endsOnPersonOrThing(meant) ? null : sayGuess(meant, 'whole');
}

export function guessOf(raw: string): Guess | null {
  const text = squash(raw.normalize('NFC'));
  if (!LETTER_OR_DIGIT.test(text)) return null;
  if (text.length > LIMITS.text) return { kind: 'long' };
  const question = text.length <= QUESTION_MAX ? questionIn(text) : null;
  if (question !== null) return question;
  if (isVietnamese(text)) return sayGuess(text);
  return englishGuess(text, maybeVietnamese(text) ? 'say' : null);
}

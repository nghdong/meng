import type { Server } from 'node:http';
import { createServer } from 'node:http';
import type { ProviderAdapter, ProviderEvent } from '@meng/providers';
import { anthropicAdapter } from '@meng/providers';
import { askedFor } from './provider.ts';

// The dev server's worst case (`bun run dev --worst`): an AI and dictionaries that answer the way real ones do on a bad day.
// Long meanings, a wrong lemma, markdown and HTML left in the text, a word that cannot break, a passage as long as the longest text a lookup takes, five parts of speech with seven terms each.
// A screen that holds this holds what users send it.
const WORD = [
  'Nghĩa: sự kiên cường, bền bỉ; khả năng hồi phục nhanh sau khó khăn, mất mát hoặc một biến cố lớn (nghĩa bóng, dùng cho cả người lẫn cộng đồng, tổ chức)\n',
  'Từ gốc: counter-revolutionary\n',
  'Giải thích: "resilient" ở đây không chỉ sức khoẻ thể chất mà là **tinh thần** không chịu khuất phục của người dân thị trấn cảng. So sánh: resilient ≠ <b>stubborn</b> (cứng đầu) & ≠ tough (cứng rắn). Đường dẫn tham khảo: https://example.com/tu-dien/anh-viet/resilient-resilience-resiliently?nguon=tu-dien-mo&phien-ban=2026-12. Trong văn viết trang trọng, từ này hay đi với "remarkably", "surprisingly", "economically". Đặng Thị Ngọc Hân dịch câu này là "bền gan vững chí", một cách nói xưa hơn.\n\nLưu ý thêm: danh từ là "resilience" /rɪˈzɪliəns/, trạng từ là "resiliently". Đừng nhầm với "resistant" (kháng lại) hay "persistent" (dai dẳng). Ví dụ khác: "Children are often remarkably resilient." 🦊\n',
  'Dịch câu: Du khách cũng gọi người dân nơi đây là kiên cường, dù họ chỉ thấy thị trấn vào mùa hè, khi biển lặng và những con thuyền đánh cá nằm phơi mình trên bãi cát dài suốt cả buổi chiều.',
];
const PASSAGE = [...Array.from({ length: 6 }, () => 'Thị trấn cảng nhỏ đã quen với những mùa đông dài; '.repeat(10)), '\n\nĐoạn thứ hai: ', 'Pneumonoultramicroscopicsilicovolcanoconiosis-và-một-từ-không-thể-ngắt-dòng-được-ở-bất-cứ-đâu-cả '.repeat(3)];
const WAY = [
  'Phiên âm: /ˌnjuːmənoʊˌʌltrəˌmaɪkrəˈskɒpɪkˌsɪlɪkoʊvɒlˌkeɪnoʊˌkoʊniˈoʊsɪs/\nNghĩa: bệnh bụi phổi do hít phải bụi silic rất mịn, thường gặp ở thợ mỏ và người sống gần núi lửa\n',
  'Khi dùng: Chỉ dùng khi muốn khoe một từ thật dài với bạn bè, vì bác sĩ ở bất cứ bệnh viện nào cũng nói "silicosis", còn sách giáo khoa thì viết tắt.\n',
  'Ví dụ: The doctor told the retired miner that he had **pneumonoultramicroscopicsilicovolcanoconiosis**, and then wrote it down twice because nobody in the room could spell it.\n',
  'Dịch ví dụ: Bác sĩ bảo người thợ mỏ đã nghỉ hưu rằng ông bị bệnh bụi phổi, rồi viết ra giấy hai lần vì không ai trong phòng đánh vần nổi.\n',
];
const TIP = 'Lưu ý: **Đừng** dịch từng chữ; xem https://example.com/tu-dien/anh-viet/pneumonoultramicroscopicsilicovolcanoconiosis?nguon=tu-dien-mo&phien-ban=2026-12, ở đó có đủ cách viết, cách đọc và cả lịch sử của từ này từ năm 1935.';
const PHRASE = [...['pneumonoultramicroscopicsilicovolcanoconiosis', 'a lung disease caused by breathing in very fine dust', 'silicosis'].flatMap((way) => [`Cách nói: ${way}\n`, ...WAY]), TIP];
const SENTENCE = [0, 1].flatMap((version) => [
  `Bản tiếng Anh: ${'The small harbour town had grown used to long winters, and nobody there complained about the wind any more; '.repeat(version === 0 ? 8 : 4)}pneumonoultramicroscopicsilicovolcanoconiosis.\n`,
  'Khi dùng: Hợp với một bài đăng dài trên mạng, một bài luận ở trường, hoặc khi kể lại chuyện cũ cho người chưa từng đến đó.\n',
]).concat(TIP);
const USAGE = { input: 40, output: 12, cacheRead: 0, cacheWrite: 0 };

export function worstProvider(options: { delayMs: number; log: (line: string) => void }): ProviderAdapter {
  return {
    ...anthropicAdapter,
    async *stream(request): AsyncIterable<ProviderEvent> {
      const kind = askedFor(request.system);
      options.log(`worst-provider contract=${kind}`);
      for (const text of { word: WORD, passage: PASSAGE, phrase: PHRASE, sentence: SENTENCE }[kind]) {
        await new Promise((resolve) => setTimeout(resolve, Math.max(options.delayMs, 120)));
        yield { type: 'text', text };
      }
      yield { type: 'end', usage: USAGE, stop: 'complete' };
    },
  };
}

const POS = ['ngoại động từ', 'nội động từ', 'danh từ không đếm được', 'tính từ', 'thành ngữ'];

export function worstDictionaryServer(): Server {
  return createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://fake.dictionary');
  const [, source, rest] = url.pathname.split('/');
  const word = decodeURIComponent(source === 'free_dictionary' ? rest ?? '' : url.searchParams.get('q') ?? '');
  const send = (body: unknown): void => { response.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); response.end(JSON.stringify(body)); };
  const long = `có khả năng phục hồi, kiên cường, bền bỉ, dẻo dai, mau lấy lại tinh thần sau cú sốc (${word})`;
  const terms = ['kiên cường', 'bền bỉ', 'dẻo dai', 'đàn hồi', 'mau phục hồi', 'không chịu khuất phục trước nghịch cảnh', 'co giãn'];
  if (source === 'google_gtx') return send([[[long, word, null, null], [null, null, null, `ˌnjuːmənoʊˌʌltrəˌmaɪkrəˈskɒpɪkˌsɪlɪkoʊvɒlˌkeɪnoʊˌkoʊniˈoʊsɪs`]], POS.map((pos) => [pos, terms])]);
  if (source === 'google_dict') return send({ sentences: [{ trans: long, orig: word }], dict: POS.map((pos) => ({ pos, terms })) });
  return send([{ word, phonetic: '/ˌnjuːmənoʊˌʌltrəˌmaɪkrəˈskɒpɪkˌsɪlɪkoʊvɒlˌkeɪnoʊˌkoʊniˈoʊsɪs/', meanings: POS.map((partOfSpeech) => ({ partOfSpeech, definitions: [{ definition: 'Able to withstand or recover quickly from difficult conditions, used of a person, an animal, a community, a material or an entire economy after a shock.', example: null }, { definition: 'Able to recoil or spring back into shape after bending, stretching, or being compressed.', example: null }] })) }]);
  });
}

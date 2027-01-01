import type { KeyCheck, ProviderAdapter, ProviderEvent } from '@meng/providers';
import { ProviderError, anthropicAdapter } from '@meng/providers';

const WORD = ['Nghĩa: chạy\n', 'Từ gốc: run\n', 'Giải thích: "ran" là quá khứ của "run".\n', 'Dịch câu: Con chó chạy về nhà.'];
const PASSAGE = ['Con chó ', 'chạy về nhà ', 'khi trời đã tối.'];
const PHRASE = [
  'Cách nói: honest\nPhiên âm: /ˈɒnɪst/\nNghĩa: thật thà, trung thực\nKhi dùng: Nói về người không nói dối, không gian lận.\n', "Ví dụ: She's **honest**, so people trust her with money.\nDịch ví dụ: Cô ấy thật thà nên ai cũng yên tâm giao tiền.\n",
  'Cách nói: truthful\nPhiên âm: /ˈtruːθfəl/\nNghĩa: nói đúng sự thật, chân thật\nKhi dùng: Nhấn vào lời nói: kể đúng sự thật.\n', 'Ví dụ: Be **truthful** with me: did you break it?\nDịch ví dụ: Nói thật đi: bạn làm vỡ nó à?\n',
  'Cách nói: sincere\nPhiên âm: /sɪnˈsɪər/\nNghĩa: chân thành, thành thật\nKhi dùng: Nhấn vào tấm lòng: nghĩ sao nói vậy, không giả tạo.\n', 'Ví dụ: He gave me a **sincere** apology.\nDịch ví dụ: Anh ấy xin lỗi tôi một cách chân thành.\n',
  'Lưu ý: “Thật thà” là tính từ. Danh từ “sự thật thà” mới là honesty.',
];
const SENTENCE = [
  "Bản tiếng Anh: I need to take tomorrow morning off for a doctor's appointment.\n", 'Khi dùng: Nhắn đồng nghiệp, hoặc sếp đã thân.\n',
  "Bản tiếng Anh: May I take tomorrow morning off? I have a doctor's appointment.\n", 'Khi dùng: Lịch sự hơn, hợp với email xin phép.\n', 'Lưu ý: “Xin nghỉ” cả buổi hay cả ngày là take … off.',
];
/** The answer a prompt asks for, told by the names of its lines. */
export const askedFor = (system: string): 'word' | 'passage' | 'phrase' | 'sentence' =>
  (system.includes('Cách nói:') ? 'phrase' : system.includes('Bản tiếng Anh:') ? 'sentence' : system.includes('Nghĩa:') ? 'word' : 'passage');
const USAGE = { input: 40, output: 12, cacheRead: 0, cacheWrite: 0 };

/** How a key held at Meng behaves in the fake, by its last four letters: `dead` and `poor` pass the check and then fail a lookup, as a key that worked once. */
const HELD_KEYS: Record<string, { check?: KeyCheck; lookup?: () => ProviderError }> = {
  nope: { check: 'key_rejected' }, away: { check: 'unreachable' },
  dead: { lookup: () => new ProviderError('key_rejected', false, 'fake: HTTP 401') }, poor: { lookup: () => new ProviderError('provider_refused', false, 'fake: HTTP 400', true) },
  busy: { lookup: () => new ProviderError('provider_unavailable', false, 'fake: HTTP 529') },
};
/** `adapter` for keys held at Meng: it never asks the real vendor whether a key works. */
export function fakeHeldProvider(adapter: ProviderAdapter): ProviderAdapter {
  const planOf = (apiKey: string) => HELD_KEYS[apiKey.slice(-4)] ?? {};
  return {
    ...adapter,
    check: async ({ apiKey }) => planOf(apiKey).check ?? 'ok',
    async *stream(request, credentials, signal) {
      const failure = planOf(credentials.apiKey).lookup?.();
      if (failure !== undefined) throw failure;
      yield* adapter.stream(request, credentials, signal);
    },
  };
}

export function fakeProvider(options: { delayMs: number; log: (line: string) => void }): ProviderAdapter & { requests: Array<{ model: string; effort: string }> } {
  const requests: Array<{ model: string; effort: string }> = [];
  return {
    ...anthropicAdapter,
    requests,
    async *stream(request, _credentials, signal): AsyncIterable<ProviderEvent> {
      requests.push({ model: request.model, effort: request.effort });
      const call = requests.length;
      const kind = askedFor(request.system);
      options.log(`fake-provider call ${call} model=${request.model} effort=${request.effort} contract=${kind}`);
      for (const text of { word: WORD, passage: PASSAGE, phrase: PHRASE, sentence: SENTENCE }[kind]) {
        if (options.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
        if (signal.aborted) {
          options.log(`fake-provider call ${call} aborted`);
          throw new ProviderError('provider_unavailable', true, 'aborted after the request left');
        }
        yield { type: 'text', text };
      }
      yield { type: 'end', usage: USAGE, stop: 'complete' };
    },
  };
}

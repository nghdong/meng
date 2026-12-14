import type { ProviderAdapter, ProviderEvent } from '@meng/providers';
import { ProviderError, anthropicAdapter } from '@meng/providers';

const WORD = ['Nghĩa: chạy\n', 'Từ gốc: run\n', 'Giải thích: "ran" là quá khứ của "run".\n', 'Dịch câu: Con chó chạy về nhà.'];
const PASSAGE = ['Con chó ', 'chạy về nhà ', 'khi trời đã tối.'];
const USAGE = { input: 40, output: 12, cacheRead: 0, cacheWrite: 0 };

export function fakeProvider(options: { delayMs: number; log: (line: string) => void }): ProviderAdapter & { requests: Array<{ model: string; effort: string }> } {
  const requests: Array<{ model: string; effort: string }> = [];
  return {
    ...anthropicAdapter,
    requests,
    async *stream(request, _credentials, signal): AsyncIterable<ProviderEvent> {
      requests.push({ model: request.model, effort: request.effort });
      const call = requests.length;
      const word = request.system.includes('Nghĩa:');
      options.log(`fake-provider call ${call} model=${request.model} effort=${request.effort} contract=${word ? 'word' : 'passage'}`);
      for (const text of word ? WORD : PASSAGE) {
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

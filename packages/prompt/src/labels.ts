export const WORD_LABELS = { meaning: 'Nghĩa', lemma: 'Từ gốc', explanation: 'Giải thích', translation: 'Dịch câu' } as const;
export const PASSAGE_LABEL = 'Bản dịch';
export const SAID_LABELS = {
  phrase: { text: 'Cách nói', ipa: 'Phiên âm', meaning: 'Nghĩa', use: 'Khi dùng', example: 'Ví dụ', exampleTranslation: 'Dịch ví dụ', tip: 'Lưu ý' },
  sentence: { text: 'Bản tiếng Anh', use: 'Khi dùng', tip: 'Lưu ý' },
} as const;
/** Before the answer about a text typed without marks, the text with them. It is the model's working and is not read back. */
export const MARKED_LABEL = 'Có dấu';

/**
 * The lookups the eval asks every model about. Each case is one selection in one sentence, as the extension would send it.
 * `book` cases are sentences taken word for word from public-domain Project Gutenberg texts; `written` cases were written for the eval,
 * most to hit a known trap and the `plain` ones to check that everyday words still get a full gloss. `good` and `wrong` are Vietnamese glosses a person checked; the judge reads them as a guide, not as the only answers.
 */
export type CaseKind = 'plain' | 'polysemy' | 'phrasal' | 'inflection' | 'idiom' | 'archaic' | 'split' | 'lone';
export type CaseSource =
  | { kind: 'book'; title: string; author: string; gutenberg: number }
  | { kind: 'written' };
export interface EvalCase {
  id: string;
  kind: CaseKind;
  text: string;
  sentence: string;
  /** Defaults to the sentence. */
  paragraph?: string;
  before?: string;
  after?: string;
  title: string;
  source: CaseSource;
  /** Accepted dictionary forms, lowercase. */
  lemmas: string[];
  /** The intended sense, in English, for the judge. */
  sense: string;
  good: string[];
  wrong: string[];
}

const PRIDE = { kind: 'book', title: 'Pride and Prejudice', author: 'Jane Austen', gutenberg: 1342 } as const;
const HOLMES = { kind: 'book', title: 'The Adventures of Sherlock Holmes', author: 'Arthur Conan Doyle', gutenberg: 1661 } as const;
const EXPECTATIONS = { kind: 'book', title: 'Great Expectations', author: 'Charles Dickens', gutenberg: 1400 } as const;
const CAROL = { kind: 'book', title: 'A Christmas Carol', author: 'Charles Dickens', gutenberg: 46 } as const;
const SAWYER = { kind: 'book', title: 'The Adventures of Tom Sawyer', author: 'Mark Twain', gutenberg: 74 } as const;
const WRITTEN = { kind: 'written' } as const;

export const CASES: readonly EvalCase[] = [
  {
    id: 'pride-struck', kind: 'polysemy', text: 'struck', source: PRIDE, title: 'Pride and Prejudice, Chapter 57',
    sentence: 'It suddenly struck her that it might be from Lady Catherine; and she anticipated with dismay all the consequent explanations.',
    paragraph: 'She followed him thither; and her curiosity to know what he had to tell her was heightened by the supposition of its being in some manner connected with the letter he held. It suddenly struck her that it might be from Lady Catherine; and she anticipated with dismay all the consequent explanations.',
    lemmas: ['strike'], sense: 'an idea suddenly came into her mind', good: ['chợt nghĩ ra', 'chợt nảy ra trong đầu', 'chợt nhận ra'], wrong: ['đánh', 'đập', 'gây ấn tượng'],
  },
  {
    id: 'pride-match', kind: 'polysemy', text: 'match', source: PRIDE, title: 'Pride and Prejudice, Chapter 23',
    sentence: 'In the first place, she persisted in disbelieving the whole of the matter; secondly, she was very sure that Mr. Collins had been taken in; thirdly, she trusted that they would never be happy together; and fourthly, that the match might be broken off.',
    lemmas: ['match'], sense: 'the planned marriage between two people', good: ['cuộc hôn nhân', 'mối hôn sự', 'chuyện cưới xin'], wrong: ['trận đấu', 'que diêm', 'đối thủ'],
  },
  {
    id: 'pride-condescension', kind: 'archaic', text: 'condescension', source: PRIDE, title: 'Pride and Prejudice, Chapter 29',
    sentence: 'Her ladyship, with great condescension, arose to receive them; and as Mrs. Collins had settled it with her husband that the office of introduction should be hers, it was performed in a proper manner, without any of those apologies and thanks which he would have thought necessary.',
    lemmas: ['condescension'], sense: 'gracious courtesy shown by a person of high rank to people below her (the older, not openly negative sense)',
    good: ['sự hạ cố', 'sự ân cần hạ mình', 'vẻ nhã nhặn bề trên'], wrong: ['thái độ khinh khỉnh', 'sự coi thường'],
  },
  {
    id: 'holmes-engaged', kind: 'polysemy', text: 'engaged', source: HOLMES, title: 'The Adventure of the Speckled Band',
    sentence: 'Julia went there at Christmas two years ago, and met there a half-pay major of marines, to whom she became engaged.',
    paragraph: 'We had, however, an aunt, my mother\'s maiden sister, Miss Honoria Westphail, who lives near Harrow, and we were occasionally allowed to pay short visits at this lady\'s house. Julia went there at Christmas two years ago, and met there a half-pay major of marines, to whom she became engaged. My stepfather learned of the engagement when my sister returned and offered no objection to the marriage.',
    lemmas: ['engaged', 'engage'], sense: 'promised to marry someone', good: ['đính hôn', 'hứa hôn'], wrong: ['bận', 'tham gia', 'thuê'],
  },
  {
    id: 'holmes-match', kind: 'polysemy', text: 'match', source: HOLMES, title: 'The Adventure of the Speckled Band',
    sentence: 'The instant that we heard it, Holmes sprang from the bed, struck a match, and lashed furiously with his cane at the bell-pull.',
    paragraph: 'Then suddenly another sound became audible--a very gentle, soothing sound, like that of a small jet of steam escaping continually from a kettle. The instant that we heard it, Holmes sprang from the bed, struck a match, and lashed furiously with his cane at the bell-pull.',
    lemmas: ['match'], sense: 'a small stick that makes a flame when rubbed', good: ['que diêm', 'diêm'], wrong: ['trận đấu', 'cuộc hôn nhân'],
  },
  {
    id: 'holmes-spirits', kind: 'polysemy', text: 'spirits', source: HOLMES, title: 'The Adventure of the Noble Bachelor',
    sentence: 'Was she in good spirits?',
    paragraph: '"Very naturally not. Did you see Miss Doran on the day before the wedding?" "Yes." "Was she in good spirits?" "Never better. She kept talking of what we should do in our future lives."',
    lemmas: ['spirit', 'spirits', 'in good spirits'], sense: 'her mood (in good spirits = cheerful)', good: ['tâm trạng', 'tinh thần', 'vui vẻ, phấn chấn'], wrong: ['linh hồn', 'rượu mạnh', 'ma'],
  },
  {
    id: 'holmes-on-account-of', kind: 'phrasal', text: 'on account of', source: HOLMES, title: 'The Adventure of the Beryl Coronet',
    sentence: 'Your boy, Arthur, went to bed after his interview with you but he slept badly on account of his uneasiness about his club debts.',
    lemmas: ['on account of'], sense: 'because of', good: ['vì', 'do', 'bởi vì'], wrong: ['tài khoản', 'trên tài khoản'],
  },
  {
    id: 'holmes-figure', kind: 'polysemy', text: 'figure', source: HOLMES, title: 'The Adventure of Silver Blaze',
    sentence: 'Sherlock Holmes was pacing up and down the platform, his tall, gaunt figure made even gaunter and taller by his long grey travelling-cloak and close-fitting cloth cap.',
    lemmas: ['figure'], sense: "the shape of a person's body", good: ['dáng người', 'vóc dáng', 'thân hình'], wrong: ['con số', 'hình vẽ', 'nhân vật'],
  },
  {
    id: 'holmes-present', kind: 'polysemy', text: 'present', source: HOLMES, title: 'The Adventure of the Noble Bachelor',
    sentence: 'Some ten or twelve, but none which present any feature of interest.',
    paragraph: '"Some ten or twelve, but none which present any feature of interest. They are important, you understand, without being interesting."',
    lemmas: ['present'], sense: 'verb: to have or show (a feature)', good: ['có', 'cho thấy', 'thể hiện'], wrong: ['món quà', 'hiện tại', 'có mặt', 'trình bày'],
  },
  {
    id: 'expectations-on-any-account', kind: 'idiom', text: 'on any account', source: EXPECTATIONS, title: 'Great Expectations, Chapter 14',
    sentence: 'Now it was all coarse and common, and I would not have had Miss Havisham and Estella see it on any account.',
    paragraph: 'Within a single year all this was changed. Now it was all coarse and common, and I would not have had Miss Havisham and Estella see it on any account.',
    lemmas: ['on any account'], sense: '(not) for any reason at all, under no circumstances', good: ['dù thế nào đi nữa', 'vì bất cứ lý do gì', 'nhất định không'], wrong: ['tài khoản', 'bất kỳ tài khoản nào'],
  },
  {
    id: 'expectations-charge', kind: 'archaic', text: 'charge', source: EXPECTATIONS, title: 'Great Expectations, Chapter 18',
    sentence: 'If you mean to take a present that I have it in charge to make you, speak out, and you shall have it.',
    paragraph: '"Now, Joseph Gargery, I warn you this is your last chance. No half measures with me. If you mean to take a present that I have it in charge to make you, speak out, and you shall have it."',
    lemmas: ['charge', 'in charge'], sense: 'a duty given to him (he has been instructed to make the present)', good: ['được giao nhiệm vụ', 'trách nhiệm được giao', 'được ủy thác'], wrong: ['phí', 'sạc', 'buộc tội', 'tấn công'],
  },
  {
    id: 'expectations-still', kind: 'polysemy', text: 'still', source: EXPECTATIONS, title: 'Great Expectations, Chapter 57',
    sentence: 'Long after I ought to have heard it, and long after I had fancied I heard it and found it but a fancy, all was still.',
    paragraph: "But the forge was a very short distance off, and I went towards it under the sweet green limes, listening for the clink of Joe's hammer. Long after I ought to have heard it, and long after I had fancied I heard it and found it but a fancy, all was still.",
    lemmas: ['still'], sense: 'adjective: silent and not moving', good: ['im lặng', 'tĩnh lặng', 'yên ắng'], wrong: ['vẫn', 'vẫn còn'],
  },
  {
    id: 'expectations-fancied', kind: 'inflection', text: 'fancied', source: EXPECTATIONS, title: 'Great Expectations, Chapter 57',
    sentence: 'Long after I ought to have heard it, and long after I had fancied I heard it and found it but a fancy, all was still.',
    lemmas: ['fancy'], sense: 'imagined, believed without good reason', good: ['tưởng', 'ngỡ', 'tưởng tượng'], wrong: ['thích', 'ưa', 'sang trọng'],
  },
  {
    id: 'carol-tight-fisted', kind: 'idiom', text: 'tight-fisted', source: CAROL, title: 'A Christmas Carol, Stave One',
    sentence: 'Oh! But he was a tight-fisted hand at the grind-stone, Scrooge! a squeezing, wrenching, grasping, scraping, clutching, covetous, old sinner!',
    lemmas: ['tight-fisted'], sense: 'very unwilling to spend or give money', good: ['keo kiệt', 'bủn xỉn', 'hà tiện'], wrong: ['nắm chặt tay', 'chặt chẽ'],
  },
  {
    id: 'sawyer-hollow', kind: 'polysemy', text: 'hollow', source: SAWYER, title: 'The Adventures of Tom Sawyer, Chapter 2',
    sentence: 'Tom said to himself that it was not such a hollow world, after all.',
    paragraph: 'Tom said to himself that it was not such a hollow world, after all. He had discovered a great law of human action, without knowing it--namely, that in order to make a man or a boy covet a thing, it is only necessary to make the thing difficult to attain.',
    lemmas: ['hollow'], sense: 'empty of value or meaning, dreary', good: ['vô nghĩa', 'trống rỗng', 'tẻ nhạt'], wrong: ['rỗng ruột', 'lõm', 'hốc'],
  },

  {
    id: 'plane-bank', kind: 'polysemy', text: 'bank', source: WRITTEN, title: 'Flight lesson notes',
    sentence: 'As we approached the airport, the plane began to bank sharply to the left.',
    lemmas: ['bank'], sense: 'verb: (of an aircraft) tilt to one side when turning', good: ['nghiêng', 'nghiêng cánh', 'chao nghiêng'], wrong: ['ngân hàng', 'bờ sông', 'gửi tiền'],
  },
  {
    id: 'run-for-mayor', kind: 'phrasal', text: 'run', source: WRITTEN, title: 'Local news',
    sentence: 'After ten years on the city council, she has decided to run for mayor next year.',
    lemmas: ['run', 'run for'], sense: 'to be a candidate in an election', good: ['ra tranh cử', 'tranh cử'], wrong: ['chạy', 'điều hành'],
  },
  {
    id: 'put-off', kind: 'phrasal', text: 'put off', source: WRITTEN, title: 'Team update',
    sentence: 'The meeting was put off until Friday because the manager was ill.',
    lemmas: ['put off'], sense: 'postponed', good: ['hoãn', 'dời lại', 'lùi lại'], wrong: ['làm mất hứng', 'cởi ra', 'tắt'],
  },
  {
    id: 'put-up-with', kind: 'phrasal', text: 'put up with', source: WRITTEN, title: 'Advice column',
    sentence: "I don't know how you put up with his rudeness every single day.",
    lemmas: ['put up with'], sense: 'tolerate something unpleasant', good: ['chịu đựng', 'chịu được', 'nhẫn nhịn'], wrong: ['dựng lên', 'cho ở nhờ'],
  },
  {
    id: 'broke-down-tears', kind: 'phrasal', text: 'broke down', source: WRITTEN, title: 'Short story',
    sentence: 'When the doctor told her the news, she broke down and cried for an hour.',
    lemmas: ['break down'], sense: 'lost control of her emotions', good: ['suy sụp', 'oà khóc', 'không kìm được xúc động'], wrong: ['hỏng', 'phân tích', 'đập vỡ'],
  },
  {
    id: 'broke-down-laptop', kind: 'phrasal', text: 'broke down', source: WRITTEN, title: 'Student forum',
    sentence: 'My laptop broke down the night before the exam, so I studied from my notes.',
    lemmas: ['break down'], sense: 'stopped working', good: ['bị hỏng', 'hỏng', 'chết máy'], wrong: ['suy sụp', 'oà khóc'],
  },
  {
    id: 'saw-off', kind: 'split', text: 'saw', source: WRITTEN, title: 'Travel diary',
    sentence: 'We saw my brother off at the airport before his flight to Melbourne.',
    lemmas: ['see off', 'see'], sense: 'see off: went with him to say goodbye as he left', good: ['tiễn', 'đưa tiễn'], wrong: ['thấy', 'nhìn thấy', 'cưa'],
  },
  {
    id: 'double-edged', kind: 'idiom', text: 'double-edged sword', source: WRITTEN, title: 'Business blog',
    sentence: 'For small shops, social media is a double-edged sword: it brings customers, but one bad review spreads fast.',
    lemmas: ['double-edged sword'], sense: 'something with both good and bad effects', good: ['con dao hai lưỡi'], wrong: ['thanh kiếm hai lưỡi'],
  },
  {
    id: 'piece-of-cake', kind: 'idiom', text: 'piece of cake', source: WRITTEN, title: 'Chat with a friend',
    sentence: "Don't worry about the driving test, it's a piece of cake.",
    lemmas: ['a piece of cake', 'piece of cake'], sense: 'very easy', good: ['dễ ợt', 'dễ như ăn kẹo', 'rất dễ'], wrong: ['một miếng bánh'],
  },
  {
    id: 'under-the-weather', kind: 'idiom', text: 'under the weather', source: WRITTEN, title: 'Email to a teacher',
    sentence: "Sorry I missed class today, I've been feeling a bit under the weather since Monday.",
    lemmas: ['under the weather'], sense: 'slightly ill', good: ['hơi mệt', 'không khỏe', 'hơi ốm'], wrong: ['dưới thời tiết', 'buồn'],
  },
  {
    id: 'touch-base', kind: 'idiom', text: 'touch base', source: WRITTEN, title: 'Work email',
    sentence: "Let's touch base next week to see how the budget is going.",
    lemmas: ['touch base'], sense: 'briefly contact each other to share updates', good: ['trao đổi nhanh', 'liên lạc lại', 'cập nhật cho nhau'], wrong: ['chạm vào căn cứ'],
  },
  {
    id: 'fired', kind: 'inflection', text: 'fired', source: WRITTEN, title: 'Business news',
    sentence: 'The company fired twenty workers after the factory lost its biggest client.',
    lemmas: ['fire'], sense: 'dismissed from their jobs', good: ['sa thải', 'đuổi việc'], wrong: ['bắn', 'đốt', 'cháy'],
  },
  {
    id: 'mice', kind: 'inflection', text: 'mice', source: WRITTEN, title: 'Children\'s story',
    sentence: 'At night, mice ran across the floor of the empty kitchen looking for crumbs.',
    lemmas: ['mouse'], sense: 'small rodents (plural of mouse)', good: ['chuột', 'những con chuột'], wrong: ['chuột máy tính'],
  },
  {
    id: 'better', kind: 'inflection', text: 'better', source: WRITTEN, title: 'School report',
    sentence: 'Lan writes better essays than anyone else in her class.',
    lemmas: ['good', 'better'], sense: 'comparative of good: of higher quality', good: ['hay hơn', 'tốt hơn', 'giỏi hơn'], wrong: ['khỏe hơn', 'đặt cược'],
  },
  {
    id: 'lead-paint', kind: 'polysemy', text: 'lead', source: WRITTEN, title: 'Health guide',
    sentence: 'Old houses may still have lead paint, which is dangerous for young children.',
    lemmas: ['lead'], sense: 'noun: the heavy metal Pb', good: ['chì', 'có chứa chì'], wrong: ['dẫn dắt', 'lãnh đạo', 'dây dắt'],
  },
  {
    id: 'bill-passed', kind: 'polysemy', text: 'bill', source: WRITTEN, title: 'Politics news',
    sentence: 'The bill was passed by the national assembly on Tuesday after a long debate.',
    lemmas: ['bill'], sense: 'a proposed law', good: ['dự luật', 'dự thảo luật'], wrong: ['hoá đơn', 'tờ tiền', 'mỏ chim'],
  },
  {
    id: 'address-nation', kind: 'polysemy', text: 'address', source: WRITTEN, title: 'Evening news',
    sentence: 'The president will address the nation tonight on television.',
    lemmas: ['address'], sense: 'verb: speak formally to an audience', good: ['phát biểu trước', 'nói chuyện với', 'phát biểu'], wrong: ['địa chỉ', 'giải quyết'],
  },
  {
    id: 'cell-spreadsheet', kind: 'polysemy', text: 'cell', source: WRITTEN, title: 'Spreadsheet tutorial',
    sentence: 'Type the total into the cell at the bottom of the column.',
    lemmas: ['cell'], sense: 'one box of a spreadsheet grid', good: ['ô', 'ô tính', 'ô trong bảng tính'], wrong: ['tế bào', 'phòng giam', 'pin', 'điện thoại di động'],
  },
  {
    id: 'parking-fine', kind: 'polysemy', text: 'fine', source: WRITTEN, title: 'Daily life',
    sentence: 'I got a parking fine for leaving my car outside the hospital.',
    lemmas: ['fine'], sense: 'money paid as a punishment', good: ['tiền phạt', 'vé phạt'], wrong: ['tốt', 'ổn', 'mịn'],
  },
  {
    id: 'plain-happy', kind: 'plain', text: 'happy', source: WRITTEN, title: 'Message to a friend',
    sentence: "I'm so happy you could come to my birthday party.",
    lemmas: ['happy'], sense: 'feeling pleased and glad', good: ['vui', 'vui mừng', 'hạnh phúc'], wrong: ['may mắn', 'sẵn lòng'],
  },
  {
    id: 'plain-table', kind: 'plain', text: 'table', source: WRITTEN, title: 'Classroom rules',
    sentence: 'Please put your books on the table before the test starts.',
    lemmas: ['table'], sense: 'a piece of furniture with a flat top', good: ['bàn', 'cái bàn'], wrong: ['bảng', 'bảng biểu'],
  },
  {
    id: 'plain-quickly', kind: 'plain', text: 'quickly', source: WRITTEN, title: 'Diary',
    sentence: 'She finished her homework quickly and went outside to play.',
    lemmas: ['quickly'], sense: 'fast, in a short time', good: ['nhanh', 'nhanh chóng'], wrong: ['sớm'],
  },
  {
    id: 'plain-went', kind: 'inflection', text: 'went', source: WRITTEN, title: 'Weekend story',
    sentence: 'Last Sunday we went to the beach with our cousins.',
    lemmas: ['go'], sense: 'travelled to a place (past of go)', good: ['đi', 'đã đi'], wrong: ['trở nên'],
  },
  {
    id: 'plain-cheap', kind: 'plain', text: 'cheap', source: WRITTEN, title: 'Shopping tips',
    sentence: 'The food at this market is cheap and very tasty.',
    lemmas: ['cheap'], sense: 'low in price', good: ['rẻ', 'giá rẻ'], wrong: ['kém chất lượng', 'keo kiệt'],
  },
  {
    id: 'plain-neighbours', kind: 'inflection', text: 'neighbours', source: WRITTEN, title: 'Community newsletter',
    sentence: 'Our neighbours helped us carry the new sofa upstairs.',
    lemmas: ['neighbour', 'neighbor'], sense: 'people who live next to or near us', good: ['hàng xóm', 'người hàng xóm'], wrong: ['khu phố'],
  },
  {
    id: 'lone-ambition', kind: 'lone', text: 'ambition', source: WRITTEN, title: 'Tra nhanh', sentence: 'ambition',
    lemmas: ['ambition'], sense: 'a strong wish to achieve something', good: ['tham vọng', 'khát vọng', 'hoài bão'], wrong: ['chính sách'],
  },
  {
    id: 'lone-relentless', kind: 'lone', text: 'relentless', source: WRITTEN, title: 'Tra nhanh', sentence: 'relentless',
    lemmas: ['relentless'], sense: 'never stopping or getting weaker', good: ['không ngừng nghỉ', 'bền bỉ', 'dai dẳng', 'không khoan nhượng'], wrong: ['tàn ác'],
  },
  {
    id: 'lone-bank', kind: 'lone', text: 'bank', source: WRITTEN, title: 'Tra nhanh', sentence: 'bank',
    lemmas: ['bank'], sense: 'the place that keeps money (the most common sense); the side of a river is another common one', good: ['ngân hàng'], wrong: ['nghiêng cánh'],
  },
  {
    id: 'lone-went', kind: 'lone', text: 'went', source: WRITTEN, title: 'Tra nhanh', sentence: 'went',
    lemmas: ['go'], sense: 'past of go', good: ['đi', 'đã đi'], wrong: ['muốn'],
  },
  {
    id: 'lone-bucket', kind: 'lone', text: 'kick the bucket', source: WRITTEN, title: 'Tra nhanh', sentence: 'kick the bucket',
    lemmas: ['kick the bucket'], sense: 'informal idiom: to die', good: ['chết', 'ngỏm', 'qua đời', 'toi đời'], wrong: ['đá cái xô'],
  },
  {
    id: 'lone-give-up', kind: 'lone', text: 'Give up', source: WRITTEN, title: 'Tra nhanh', sentence: 'Give up!',
    lemmas: ['give up'], sense: 'stop trying', good: ['bỏ cuộc', 'từ bỏ'], wrong: ['cho lên'],
  },
  {
    id: 'lone-bought', kind: 'lone', text: 'bought', source: WRITTEN, title: 'Tra nhanh', sentence: 'bought',
    lemmas: ['buy'], sense: 'past of buy: got something by paying', good: ['mua', 'đã mua'], wrong: ['mang', 'bán'],
  },
  {
    id: 'lone-mice', kind: 'lone', text: 'mice', source: WRITTEN, title: 'Tra nhanh', sentence: 'mice',
    lemmas: ['mouse'], sense: 'plural of mouse, the small animal', good: ['chuột', 'những con chuột'], wrong: ['gạo'],
  },
  {
    id: 'lone-match', kind: 'lone', text: 'match', source: WRITTEN, title: 'Tra nhanh', sentence: 'match',
    lemmas: ['match'], sense: 'a game between two sides, or to go well with or be the same as something; a stick that makes fire is another common one', good: ['trận đấu', 'khớp', 'phù hợp'], wrong: ['cuộc hôn nhân'],
  },
  {
    id: 'lone-subtle', kind: 'lone', text: 'subtle', source: WRITTEN, title: 'Tra nhanh', sentence: 'subtle',
    lemmas: ['subtle'], sense: 'not obvious, hard to notice, delicate', good: ['tinh tế', 'khó nhận ra', 'tế nhị'], wrong: ['lặng lẽ'],
  },
  {
    id: 'lone-look-after', kind: 'lone', text: 'look after', source: WRITTEN, title: 'Tra nhanh', sentence: 'look after',
    lemmas: ['look after'], sense: 'take care of someone or something', good: ['chăm sóc', 'trông nom'], wrong: ['nhìn theo', 'tìm kiếm'],
  },
  {
    id: 'lone-draft-button', kind: 'lone', text: 'Draft', source: WRITTEN, title: 'New message - Mail', sentence: 'Draft', before: 'Inbox 12 Sent', after: 'Spam Trash Compose a new email',
    lemmas: ['draft'], sense: 'an email that is written but not sent yet (a folder of a mail program)', good: ['bản nháp', 'thư nháp'], wrong: ['gió lùa', 'nhập ngũ', 'tuyển chọn'],
  },
  {
    id: 'lone-fire-page', kind: 'lone', text: 'Fire', source: WRITTEN, title: 'The Last Stand - Chapter 9', sentence: 'Fire!', paragraph: 'The captain raised his hand. "Fire!" Forty rifles cracked at once.',
    lemmas: ['fire'], sense: 'the order to shoot', good: ['bắn', 'khai hỏa', 'nổ súng'], wrong: ['lửa', 'cháy', 'đám cháy'],
  },
  {
    id: 'lone-current-page', kind: 'lone', text: 'Current', source: WRITTEN, title: 'Electricity - Physics for beginners', sentence: 'Current', before: 'Voltage Resistance', after: 'Current is the flow of electric charge through a wire. It is measured in amperes.',
    lemmas: ['current'], sense: 'the flow of electricity', good: ['dòng điện', 'cường độ dòng điện'], wrong: ['hiện tại', 'hiện nay', 'dòng nước'],
  },
  {
    id: 'lone-table-page', kind: 'lone', text: 'Table', source: WRITTEN, title: 'Insert - Document editor', sentence: 'Table', before: 'Insert Picture Chart', after: 'Rows 3 Columns 4 Insert Cancel',
    lemmas: ['table'], sense: 'rows and columns of data in a document', good: ['bảng', 'bảng biểu'], wrong: ['cái bàn', 'bàn'],
  },
  {
    id: 'lone-spring-page', kind: 'lone', text: 'Springs', source: WRITTEN, title: 'Vehicle suspension - Workshop manual', sentence: 'Springs', before: 'Shock absorbers Axles', after: 'Coil and leaf types. Replace them when they are cracked or sagging.',
    lemmas: ['spring'], sense: 'metal coils that give way and come back', good: ['lò xo'], wrong: ['mùa xuân', 'con suối'],
  },
  {
    id: 'lone-crane-page', kind: 'lone', text: 'Crane', source: WRITTEN, title: 'Birds of the wetland - Nature guide', sentence: 'Crane', before: 'Heron Stork', after: 'A tall bird with long legs, known for its dance. It nests in marshes.',
    lemmas: ['crane'], sense: 'a tall long-legged bird', good: ['sếu', 'con sếu', 'chim sếu'], wrong: ['cần cẩu', 'cần trục'],
  },
  {
    id: 'lone-charge-page', kind: 'lone', text: 'Charge', source: WRITTEN, title: 'Battery - Phone settings', sentence: 'Charge', before: 'Battery health 91%', after: 'Plug in the cable until the light turns green. A full charge takes two hours.',
    lemmas: ['charge'], sense: 'fill a battery with electricity', good: ['sạc', 'sạc pin', 'sạc điện'], wrong: ['tính phí', 'buộc tội', 'cáo buộc'],
  },
  {
    id: 'lone-pitcher-page', kind: 'lone', text: 'Pitcher', source: WRITTEN, title: 'Meet the team - Riverside Baseball Club', sentence: 'Pitcher', before: 'Catcher First base', after: 'Throws the ball to the batter. Number 17 this season.',
    lemmas: ['pitcher'], sense: 'the baseball player who throws the ball to the batter', good: ['cầu thủ ném bóng', 'người ném bóng'], wrong: ['bình nước', 'cái bình'],
  },
  {
    id: 'lone-book-page', kind: 'lone', text: 'Book', source: WRITTEN, title: 'Hotel Aurora - Rooms', sentence: 'Book', before: 'Double room, 2 nights, breakfast included', after: 'Free cancellation until Friday',
    lemmas: ['book'], sense: 'reserve a room', good: ['đặt phòng', 'đặt', 'đặt chỗ'], wrong: ['sách', 'quyển sách'],
  },
];

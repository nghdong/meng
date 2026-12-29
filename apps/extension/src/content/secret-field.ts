/** A text field whose selection Meng can look up. Its text lives in `value`, outside the DOM, so the page's selection never holds it. */
export type Field = HTMLInputElement | HTMLTextAreaElement;

/** What a field's `autocomplete` names it for when it holds a secret: a password, a one-time code, or a card's number, code or expiry date. */
const SECRET_FILLS = new Set(['current-password', 'new-password', 'one-time-code', 'cc-number', 'cc-csc', 'cc-exp', 'cc-exp-month', 'cc-exp-year']);
/** Whether a field holds a secret whatever its type says: a page may draw a password or a card number in a plain text field, naming it by `autocomplete`
 *  or hiding its letters with `-webkit-text-security`. */
export const secretField = (autocomplete: string, textSecurity: string): boolean =>
  (textSecurity !== '' && textSecurity !== 'none') || autocomplete.toLowerCase().split(/\s+/).some((token) => SECRET_FILLS.has(token));

/** The names of a secret in lower case. The first ones are part of no other word, so "loginpassword" counts too; the others are whole words: "shipping" and
 *  "opinion" hold no "pin". */
const SECRET_WORDS = /password|passwd|passcode|passphrase|m[aậ]t ?kh[aẩ]u|(?<![\p{L}\p{N}])(?:pwd|secrets?|tokens?|api ?keys?|(?:private|access) keys?|(?:seed|recovery) phrases?|security codes?|t?otp|pin|cvv2?|cvc2?|csc)(?!\p{L})/u;
/** In the page's own name for a field, "pass" is a password too; in a label people read, it may be a verb. */
const SECRET_NAME = /(?<![\p{L}\p{N}])(?:user)?pass(?!\p{L})/u;
const spaced = (text: string): string =>
  text.normalize('NFC').replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2').replace(/[\s_-]+/g, ' ').toLowerCase();
/** Whether a field is named like a secret: `names` are the page's own (`name`, `id`), `labels` what the reader sees (the label, the placeholder). */
export const secretNamed = (names: readonly string[], labels: readonly string[]): boolean =>
  names.some((name) => SECRET_WORDS.test(spaced(name)) || SECRET_NAME.test(spaced(name))) || labels.some((label) => SECRET_WORDS.test(spaced(label)));
const namedSecret = (field: Field): boolean => {
  const root = field.getRootNode() as Document | ShadowRoot;
  const by = (field.getAttribute('aria-labelledby') ?? '').split(/\s+/).flatMap((id) => (id === '' ? [] : root.getElementById(id) ?? []));
  // A label around a textarea holds the field's own text too, which names nothing.
  const own = field.textContent ?? '';
  return secretNamed([field.name, field.id], [field.placeholder, field.getAttribute('aria-label') ?? '', ...[...(field.labels ?? []), ...by].map((label) => (label.textContent ?? '').replace(own, ''))]);
};

/** The fields known to hold a secret. A field never leaves: what was a password once is a password when the page shows it. */
const secrets = new WeakSet<Element>();
/** The password fields last typed in or focused. Some pages show a password by putting a new text field in the place of the old one, which keeps its value
 *  after it left the page. */
const typed: HTMLInputElement[] = [];
const TYPED_KEPT = 4;
const isPassword = (target: EventTarget | null): target is HTMLInputElement => target instanceof HTMLInputElement && target.type === 'password';
const keep = (field: HTMLInputElement): void => {
  secrets.add(field);
  const at = typed.indexOf(field);
  if (at !== -1) typed.splice(at, 1);
  typed.unshift(field);
  typed.length = Math.min(typed.length, TYPED_KEPT);
};
/** Whether a password field of the page, or one gone from it, holds the same text as `field`. */
const sameAsPassword = (field: Field): boolean =>
  field.value !== '' && [...typed, ...document.querySelectorAll<HTMLInputElement>('input[type="password" i]')].some((one) => one !== field && one.value === field.value);

/** Whether a field holds a secret, or ever did. */
export function holdsSecret(field: Field): boolean {
  if (secrets.has(field)) return true;
  const secret = secretField(field.getAttribute('autocomplete') ?? '', getComputedStyle(field).getPropertyValue('-webkit-text-security')) || namedSecret(field) || sameAsPassword(field);
  if (secret) secrets.add(field);
  return secret;
}
/** Remembers the fields that hold a secret before the page shows them. It runs in every frame from the start of the content script, also in a frame that does
 *  nothing else yet: a password shown before Meng looked can no longer be told from other text. The observer hears only of a `type` that changes. */
export function watchSecrets(): void {
  new MutationObserver((records) => {
    for (const { oldValue, target } of records) if (oldValue?.toLowerCase() === 'password') secrets.add(target as Element);
  }).observe(document, { subtree: true, attributes: true, attributeFilter: ['type'], attributeOldValue: true });
  const see = ({ target }: Event): void => {
    if (isPassword(target)) keep(target);
    else if (target instanceof HTMLInputElement) holdsSecret(target);
  };
  window.addEventListener('focusin', see, true);
  window.addEventListener('input', ({ target }) => { if (isPassword(target)) keep(target); }, true);
}

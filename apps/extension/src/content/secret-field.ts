import { life, onEnd } from './life.ts';

/** A text field whose selection Meng can look up. Its text lives in `value`, outside the DOM, so the page's selection never holds it. */
export type Field = HTMLInputElement | HTMLTextAreaElement;

/** What a field's `autocomplete` names it for when it holds a secret: a password, a one-time code, or a card's number, code or expiry date. */
const SECRET_FILLS = new Set(['current-password', 'new-password', 'one-time-code', 'cc-number', 'cc-csc', 'cc-exp', 'cc-exp-month', 'cc-exp-year']);
/** Whether a field holds a secret whatever its type says: a page may draw a password or a card number in a plain text field, naming it by `autocomplete`
 *  or hiding its letters with `-webkit-text-security`. */
export const secretField = (autocomplete: string, textSecurity: string): boolean =>
  (textSecurity !== '' && textSecurity !== 'none') || autocomplete.toLowerCase().split(/\s+/).some((token) => SECRET_FILLS.has(token));

/** The names of a secret, whole words in lower case: "shipping" and "opinion" hold no "pin". `KEYS` are the ones a page shows in a box of several lines too. */
const KEYS = (): RegExp => /(?<![\p{L}\p{N}])(?:(?:api|private|access|secret|recovery|licen[cs]e) ?keys?|(?:seed|recovery|secret) phrases?|(?:client|app|shared) secret)(?!\p{L})/u;
const LABELS = (): RegExp => /passwor[dt]|passwd|passcode|passphrase|mot de passe|contrase[nñ]a|m[aậ]t ?kh[aẩ]u|m[aã] ?x[aá]c ?(?:th[uự]c|nh[aậ]n|minh)|(?:verification|mfa|2fa) ?codes?|card ?number|s[oố] ?th[eẻ](?!\p{L})|(?<![\p{L}\p{N}])(?:pwd|secret|token(?! input)|security codes?|t?otp|cvv2?|cvc2?|csc)(?!\p{L})/u;
/** In a name the page gives a field, "pass" and "pin" are secrets too; in a label people read, they may be verbs. */
const NAMES = (): RegExp => /(?<![\p{L}\p{N}])(?:(?:user|new|old|login|confirm|my)?pass|pin|pw|psk|(?:wifi|network) key|secrets|tokens)(?!\p{L})/u;
/** Names written with no break between their words, such as "txtpwd". No other name holds these. */
const GLUED = /pwd|(?:api|secret|private|access)key/;
/** A label longer than this is a hint or a question about something else ("Never send us your password by mail"). */
const LABEL_TEXT = 30;
/** Labels that ask for the secret, however long they are, and labels that are its name and nothing more. */
const ASKS = (): RegExp => /^(?:please )?(?:re ?)?(?:enter|type|paste|create|choose|set|confirm|repeat|nhập|dán|tạo|đặt|xác nhận)(?!\p{L})/u;
const WHOLE = (): RegExp => /^(?:(?:your|access|api|personal|client|app|shared|auth|bearer) )*(?:secrets?|tokens?|pin)(?: (?:value|code))?$/u;
const ASK_TEXT = 60;
const spaced = (text: string): string =>
  text.normalize('NFC').replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2').replace(/[\s_-]+/g, ' ').trim().toLowerCase();
/** What a name holds, its spaces, dashes and underscores aside, when one of the patterns above can match it. Most fields of a page hold none of these, and the
 *  patterns, which take the browser about 2 ms to build, are then never built: this runs on the first press on a page. */
const HINT = /pass|p[iw]|psk|key|phrase|secret|token|otp|cv[cv]|csc|code|contrase|number|tkh|x[aá]c|th[eẻ]/;
const hinted = (text: string): boolean => HINT.test(text.normalize('NFC').toLowerCase().replace(/[\s_-]/g, ''));
/** Whether a field is named like a secret: `names` are the page's own (`name`, `id`), `labels` what the reader sees (the label, the placeholder). In a box of
 *  several lines (`area`) a label counts only when it asks for a key: nobody types a password there. */
export const secretNamed = (names: readonly string[], labels: readonly string[], area = false): boolean =>
  names.some((name) => GLUED.test(name.toLowerCase().replace(/[\s_-]/g, '')) || (hinted(name) && (LABELS().test(spaced(name)) || NAMES().test(spaced(name)) || KEYS().test(spaced(name)))))
  || labels.some((label) => {
    if (!hinted(label)) return false;
    // What follows the first stop or bracket says how, not what: "Password (at least 8 characters)".
    const said = label.split(/[(.!?:\n]/).find((part) => /\p{L}/u.test(part)) ?? '';
    return [label, said].some((one) => {
      const text = spaced(one);
      return WHOLE().test(text) || (text.length <= (one === said && ASKS().test(text) ? ASK_TEXT : LABEL_TEXT)
        && (KEYS().test(text) || (!area && (LABELS().test(text) || /(?<!\p{L})PIN(?!\p{L})/u.test(one)))));
    });
  });
const namedSecret = (field: Field): boolean => {
  const root = field.getRootNode() as Document | ShadowRoot;
  const by = (field.getAttribute('aria-labelledby') ?? '').split(/\s+/).flatMap((id) => (id === '' ? [] : root.getElementById(id) ?? []));
  // A label around a textarea holds the field's own text too, which names nothing.
  const own = field.textContent ?? '';
  const labels = [field.placeholder, field.getAttribute('aria-label') ?? '', ...[...(field.labels ?? []), ...by].map((label) => (label.textContent ?? '').replace(own, ''))];
  return secretNamed([field.name, field.id], field.type === 'search' ? [] : labels, field instanceof HTMLTextAreaElement);
};

/** The fields known to hold a secret. A field never leaves: what was a password once is a password when the page shows it. */
const secrets = new WeakSet<Element>();
/** The password fields the page last held. Some pages show a password by putting a new text field in the place of the old one, which keeps its value
 *  after it left the page. */
const typed: HTMLInputElement[] = [];
const TYPED_KEPT = 4;
const PASSWORDS = 'input[type="password" i]';
/** A page with more fields than this is a table to fill in, too many to look at on each press: there only its password fields are. */
const FIELDS_LOOKED = 60;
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
  field.value !== '' && [...typed, ...document.querySelectorAll<HTMLInputElement>(PASSWORDS)].some((one) => one !== field && one.value === field.value);

/** Whether a field holds a secret, or ever did. */
export function holdsSecret(field: Field): boolean {
  if (secrets.has(field)) return true;
  const secret = secretField(field.getAttribute('autocomplete') ?? '', getComputedStyle(field).getPropertyValue('-webkit-text-security')) || namedSecret(field) || sameAsPassword(field);
  if (secret) secrets.add(field);
  return secret;
}
/** Remembers the fields that hold a secret before the page shows them. It runs in every frame from the start of the content script, also in a frame that does
 *  nothing else yet: a password shown before Meng looked can no longer be told from other text. The observer hears only of a `type` that changes.
 *  At its end it names those fields to the newer version that takes over, with an event on each: that version sees only a text field where the page showed
 *  a password before it came. */
export function watchSecrets(): void {
  for (const field of life().secrets) secrets.add(field);
  const observer = new MutationObserver((records) => {
    for (const { oldValue, target } of records) if (oldValue?.toLowerCase() === 'password') secrets.add(target as Element);
  });
  observer.observe(document, { subtree: true, attributes: true, attributeFilter: ['type'], attributeOldValue: true });
  // A press on a button may show a password: the page's fields are looked at before the page hears of it.
  const look = (): void => {
    const fields = document.querySelectorAll('input');
    for (const field of fields.length <= FIELDS_LOOKED ? fields : document.querySelectorAll<HTMLInputElement>(PASSWORDS)) {
      if (field.type === 'password') keep(field);
      else if (field.type === 'text') holdsSecret(field);
    }
  };
  window.addEventListener('pointerdown', look, true);
  window.addEventListener('focusin', look, true);
  window.addEventListener('input', ({ target }) => { if (isPassword(target)) keep(target); }, true);
  onEnd(() => {
    observer.disconnect();
    look();
    for (const field of document.querySelectorAll('input, textarea')) if (secrets.has(field)) field.dispatchEvent(new Event('meng-secret', { bubbles: true }));
  });
}

/** Meng is a guest on someone else's page (Đông, 19/12/2026, canvas "Meng làm khách trên trang"). Everything Meng draws on a page is one act of this stage,
 *  declared below with its tier and its seat, and the stage alone decides which acts may show together. It holds no element and listens to no event (its one timer runs only while a silenced notice of a lasting state waits): each
 *  surface tells it what it opens, and the stage closes what must give way. It lives on the global object of the extension's isolated world, so `content.js`,
 *  `layers.js` and `youtube.js`, three files of one page, share one stage.
 *
 *  Four tiers, from the bottom: ink (underlines, subtitles), which is part of the text and never gives way; invitations (the M dot, a red dot on an image);
 *  answers (the lookup card, the reading frame of an image); boards (Meng's panel on a player). Above them, one voice for every notice. The six rules:
 *  1. The host comes first: a menu of the page's own that opens closes every act of Meng's but ink, and a board that opens where the host's menu sits closes
 *     that menu.
 *  2. One act at a time: an act that opens closes every other act but ink, save an act that holds (the reading frame), which stays under the acts of its
 *     tier and below that open over it.
 *  3. Nothing shows by itself on what is not Meng's: an act that would appear without a press (the hover card, a red dot under the pointer, the M dot of a
 *     selection) asks `may` first, which says no while a host menu or an act of a higher tier is open, save an act that holds.
 *  4. One act per seat, which rule 2 keeps. An act that holds keeps only what it holds: a reading frame holds its own image, and a red dot goes on another
 *     one, since an image shows one mark of Meng's at a time (`ReadingUi.set`).
 *  5. One way out: Esc closes the top answer or board only, the highest tier first and then the newest, and reaches the page only when Meng has none open.
 *     An invitation does not hold an Esc back: it goes with the next press, and the page's own Esc (its lightbox) must still work.
 *  6. A new feature declares its act in `ACTS` before it can join, and the pair test (`stage.test.ts`) opens every pair.
 *  7. Nothing of Meng's and no menu of the host is in a picture Meng takes of the page to read an image: its words would be read as the image's.
 *  8. An act that opens over an act that holds keeps out of what it holds while it can (`kept`): the card of a word beside a reading frame opens off the
 *     frame's image. Where it cannot, it covers that act whole, and the act that holds stays under it, never over it nor blended with it (Đông's hand test
 *     of 0.4.0, 20/12/2026, on Wikipedia). */

export const TIERS = ['ink', 'invite', 'answer', 'board'] as const;
export type Tier = typeof TIERS[number];
export interface ActSpec {
  tier: Tier;
  /** Where the act shows. Two acts of one seat never show together. */
  seat: 'text' | 'player-foot' | 'selection' | 'image' | 'word' | 'player-menu';
  /** An act that stays open under acts of its tier and below that open over it: the reading frame keeps its image while the reader looks its words up. */
  holds?: true;
}
/** Every act Meng draws on a page. */
export const ACTS = {
  marks: { tier: 'ink', seat: 'text' },
  subtitles: { tier: 'ink', seat: 'player-foot' },
  mDot: { tier: 'invite', seat: 'selection' },
  imageDot: { tier: 'invite', seat: 'image' },
  card: { tier: 'answer', seat: 'word' },
  frame: { tier: 'answer', seat: 'image', holds: true },
  videoPanel: { tier: 'board', seat: 'player-menu' },
} as const satisfies Record<string, ActSpec>;
export type ActName = keyof typeof ACTS;
/** Every way Meng says something on a page. One speaks at a time: a new notice takes the place of the one before. */
export const VOICES = ['bird', 'toast', 'chip', 'pill'] as const;
export type VoiceName = typeof VOICES[number];

/** A box in the window, in CSS px. */
export interface Box { left: number; top: number; right: number; bottom: number }
/** What a surface lends the stage: whether its act shows now, and how to close it. `close` is called only while `open` says true. */
export interface Part {
  open(): boolean;
  close(): void;
  /** Where an act that holds shows now, such as the images of open reading frames: what an act that opens over it keeps out of (rule 8). */
  held?(): Box[];
}
/** A voice. One that tells of a state that lasts (subtitles being prepared) has `resume`: silenced by another notice, it speaks again once no voice speaks,
 *  if its state still holds, which `resume` checks. */
export interface VoicePart extends Part { resume?(): void }
/** A menu or a dialog of the page's own, where the page has one Meng knows of (YouTube's ⚙ menu). */
export interface HostPart extends Part {
  seat: ActSpec['seat'];
  /** Whether any of it still shows: a menu that closes may fade out after `open` says false. Without it, `open`. */
  shown?(): boolean;
}

/** Takes a part off the stage, unless a later part took its place. */
export type Leave = () => void;

export interface Stage {
  /** A surface takes the part of a declared act. A later call for the same act replaces the part, as a page moves to another video. The answer leaves the
   *  stage: a surface that goes away, as Meng's player on a page that is no longer a watch page, takes its part with it. */
  join(name: ActName, part: Part): Leave;
  /** A surface speaks with one of the voices. */
  voice(name: VoiceName, part: VoicePart): Leave;
  /** The page's own menus that Meng knows of, by the script that knows them. A later call with the same name replaces the part. */
  host(name: string, part: HostPart): Leave;
  /** An act opens on a press of the reader's: what must give way closes first (rules 1, 2 and 4). */
  opening(name: ActName): void;
  /** A menu of the host's opened: every act of Meng's but ink closes (rule 1). */
  hostOpened(): void;
  /** Whether an act may appear by itself, with no press of the reader's (rule 3). */
  may(name: ActName): boolean;
  /** Esc: closes the top answer or board (rule 5). The answer is whether one was open. */
  escape(): boolean;
  /** A voice is about to speak: the others fall silent. */
  saying(name: VoiceName): void;
  /** A surface hides what it draws while Meng takes a picture of the page, and shows it again after. */
  veil(hide: (hidden: boolean) => void): Leave;
  /** Meng takes a picture of the page, to read an image or a video (`true`), or has taken it (`false`). Every menu of the host closes and every surface hides
   *  what it draws, so neither is read as the image's words (rule 7). The answer settles once no menu of the host shows any more, a fading one included,
   *  or after `GONE_MS`. */
  picturing(on: boolean): Promise<void>;
  /** The boxes an act keeps out of as it opens around `around`, its text: those of the open acts that hold, save the one that holds its text, as the frame
   *  of the image a word was read in (rule 8). */
  kept(name: ActName, around: Box): Box[];
  /** The acts open now, the top one first, for tests and for the order of Esc. */
  open(): ActName[];
}

const rank = (name: ActName): number => TIERS.indexOf(ACTS[name].tier);
/** How often a silenced voice of a lasting state looks whether the voices are quiet again. */
export const RESUME_MS = 500;
/** The longest a picture waits for a menu of the host to finish fading out; YouTube's fades in about 100 ms. */
export const GONE_MS = 400;
const GONE_STEP_MS = 20;

export interface StageOptions {
  /** Where a part that throws is told of. A broken surface must not stop the others, nor go unseen. */
  report?: (error: unknown) => void;
  /** The timer, which tests replace. */
  later?: (run: () => void, ms: number) => void;
}

export function createStage(options: StageOptions = {}): Stage {
  const report = options.report ?? ((error: unknown) => console.error('Meng: a part of the stage failed', error));
  const later = options.later ?? ((run: () => void, ms: number) => { setTimeout(run, ms); });
  const parts = new Map<ActName, Part>();
  const voices = new Map<VoiceName, VoicePart>();
  const hosts = new Map<string, HostPart>();
  /** When each act last opened, to tell the newest of a tier. */
  const opened = new Map<ActName, number>();
  let clock = 0;
  /** Each part that threw is told of once: `may` asks on every move of the pointer. */
  const told = new WeakSet<object>();
  /** Runs one call of a part: a part that throws counts as closed and stops nothing else. */
  const guard = <T>(part: object, call: () => T, fallback: T): T => {
    try {
      return call();
    } catch (error) {
      if (!told.has(part)) report(error);
      told.add(part);
      return fallback;
    }
  };
  const isOpen = (name: ActName): boolean => {
    const part = parts.get(name);
    return part !== undefined && guard(part, () => part.open(), false);
  };
  const shut = (part: Part): void => {
    guard(part, () => { if (part.open()) part.close(); }, undefined);
  };
  const open = (): ActName[] => [...parts.keys()].filter((name) => ACTS[name].tier !== 'ink' && isOpen(name))
    .sort((a, b) => rank(b) - rank(a) || (opened.get(b) ?? 0) - (opened.get(a) ?? 0));
  const hostOpen = (): boolean => [...hosts.values()].some((host) => guard(host, () => host.open(), false));
  const veils = new Set<{ hide: (hidden: boolean) => void }>();
  /** Voices of a lasting state that another notice silenced, the newest last. Only the newest speaks again, and the older ones are dropped. */
  const waiting: VoiceName[] = [];
  let looking = false;
  const quiet = (): boolean => ![...voices.values()].some((part) => guard(part, () => part.open(), false));
  const look = (): void => {
    if (looking || waiting.length === 0) return;
    looking = true;
    later(() => {
      looking = false;
      if (!quiet()) {
        look();
        return;
      }
      const name = waiting.pop();
      waiting.length = 0;
      const part = name === undefined ? undefined : voices.get(name);
      if (part?.resume !== undefined) guard(part, () => part.resume!(), undefined);
    }, RESUME_MS);
  };
  return {
    join(name, part) {
      parts.set(name, part);
      return () => {
        if (parts.get(name) === part) parts.delete(name);
      };
    },
    voice(name, part) {
      voices.set(name, part);
      return () => {
        if (voices.get(name) !== part) return;
        voices.delete(name);
        if (waiting.includes(name)) waiting.splice(waiting.indexOf(name), 1);
      };
    },
    host(name, part) {
      hosts.set(name, part);
      return () => {
        if (hosts.get(name) === part) hosts.delete(name);
      };
    },
    veil(hide) {
      const one = { hide };
      veils.add(one);
      return () => {
        veils.delete(one);
      };
    },
    picturing(on) {
      if (on) for (const host of hosts.values()) shut(host);
      for (const one of veils) guard(one, () => one.hide(on), undefined);
      if (!on) return Promise.resolve();
      const showing = (): boolean => [...hosts.values()].some((host) => guard(host, () => (host.shown ?? host.open).call(host), false));
      return new Promise((resolve) => {
        let waited = 0;
        const look = (): void => {
          if (!showing() || waited >= GONE_MS) {
            resolve();
            return;
          }
          waited += GONE_STEP_MS;
          later(look, GONE_STEP_MS);
        };
        // The host closes its menus once the press is done (`HostPart.close`), so the first look waits a step.
        later(look, 0);
      });
    },
    opening(name) {
      const act = ACTS[name];
      if (act.tier === 'ink') return;
      opened.set(name, ++clock);
      for (const other of open()) {
        if (other === name) continue;
        const spec: ActSpec = ACTS[other];
        if (spec.holds === true && rank(other) >= rank(name)) continue;
        shut(parts.get(other)!);
      }
      for (const host of hosts.values()) if (host.seat === act.seat) shut(host);
    },
    hostOpened() {
      for (const name of open()) shut(parts.get(name)!);
    },
    may(name) {
      if (ACTS[name].tier === 'ink') return true;
      if (hostOpen()) return false;
      // An act that holds lets acts of its tier and below show over it: the M dot of a word picked in a reading frame, the card of a word read there.
      return !open().some((other) => other !== name && rank(other) > rank(name) && (ACTS[other] as ActSpec).holds !== true);
    },
    escape() {
      const top = open().find((name) => rank(name) > TIERS.indexOf('invite'));
      if (top === undefined) return false;
      shut(parts.get(top)!);
      return true;
    },
    kept(name, around) {
      const x = (around.left + around.right) / 2;
      const y = (around.top + around.bottom) / 2;
      const boxes: Box[] = [];
      for (const other of open()) {
        if (other === name || (ACTS[other] as ActSpec).holds !== true) continue;
        const part = parts.get(other)!;
        for (const box of guard(part, () => part.held?.() ?? [], [])) {
          if (x < box.left || x > box.right || y < box.top || y > box.bottom) boxes.push(box);
        }
      }
      return boxes;
    },
    saying(name) {
      const at = waiting.indexOf(name);
      if (at >= 0) waiting.splice(at, 1);
      for (const [other, part] of voices) {
        if (other === name || !guard(part, () => part.open(), false)) continue;
        shut(part);
        if (part.resume === undefined) continue;
        if (waiting.includes(other)) waiting.splice(waiting.indexOf(other), 1);
        waiting.push(other);
      }
      look();
    },
    open,
  };
}

const KEY = '__mengStage';
const shared = globalThis as unknown as Record<string, Stage | undefined>;
/** The page's one stage, made by the first script of the page that asks for it. */
export const stageOf = (): Stage => (shared[KEY] ??= createStage());
const leave: Leave = () => {};
/** Stands in where Meng's content script does not run, so nothing of Meng's is on the page to give way to. */
const ALONE: Stage = {
  join: () => leave,
  voice: () => leave,
  host: () => leave,
  opening: () => {},
  hostOpened: () => {},
  may: () => true,
  escape: () => false,
  saying: () => {},
  veil: () => leave,
  picturing: () => Promise.resolve(),
  kept: () => [],
  open: () => [],
};
/** The stage `content.js` made, for a script the manifest loads after it on the same page (`youtube.js`), which so carries no second copy of the stage. */
export const pageStage = (): Stage => shared[KEY] ?? ALONE;

import { createMeng } from '@meng/client/extension';
import type { RemoteConfig } from '@meng/domain';
import { DICTIONARY_SOURCES } from '@meng/domain';
import { anthropicAdapter, googleAdapter } from '@meng/providers';
import { openIdbStore } from '@meng/store-idb';
import { translator } from '@meng/ui/i18n';
import type { ExtensionPrefs } from '../protocol.ts';
import { QUICK_COMMAND } from '../protocol.ts';
import { KEYS, appendErrorLog, clearKeyRefused, askNewsView, changeNews, readNews, countMTip, countOcrTip, markKeyRefused, extensionPrefsOf, forgetOcrLayers, forgetTranslations, keepTranslation, pruneOcrPages, putReportOpening, readDevicePrefs, readPayer, readSecrets, writePayer, readSigningOut, writeSigningOut, readExtensionPrefs, readTranslations, readOcrLayers, writeExtensionPrefs, writeOcrLayer, writeVideoPrefs } from '../storage.ts';
import { GOOGLE_GLOSS_URLS, GOOGLE_SOURCE_URLS, dictionaryPort, dictionarySources, glossSources, glossUrlsAt, sourceUrlsAt } from './dictionary.ts';
import { chromeAuth, chromePrefs } from './drivers.ts';
import { createHub, senderOf } from './hub.ts';
import { createOcr } from './ocr.ts';
import { createPayer } from './payer.ts';
import { openQuick, watchQuick } from './quick.ts';
import { afterInstall } from '../news.ts';
import { paintDot } from './dot.ts';
import type { TakeoverChrome } from './takeover.ts';
import { arrive, resume, takeOver } from './takeover.ts';

const BUNDLED: RemoteConfig = {
  api: { version: 1, features: [] }, server: { version: 'bundled' }, minClient: { extension: '0.0.0' }, payers: { project: true },
  dictionary: Object.fromEntries(DICTIONARY_SOURCES.map((id, order) => [id, { enabled: true, order }])) as RemoteConfig['dictionary'],
  contracts: { word: 'word@1', passage: 'passage@1' }, quota: null,
};

const [SOURCE_URLS, GLOSS_URLS] = __MENG_DICTIONARY__ === null ? [GOOGLE_SOURCE_URLS, GOOGLE_GLOSS_URLS] : [sourceUrlsAt(__MENG_DICTIONARY__), glossUrlsAt(__MENG_DICTIONARY__)];

void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});
const meng = createMeng({
  store: () => openIdbStore(),
  auth: chromeAuth(async () => (await readExtensionPrefs()).locale),
  prefs: chromePrefs(),
  dictionary: dictionaryPort(() => meng.config(), dictionarySources(SOURCE_URLS, (input, init) => fetch(input, init)), glossSources(GLOSS_URLS, (input, init) => fetch(input, init))),
  providers: { anthropic: anthropicAdapter, google: googleAdapter },
  version: __MENG_VERSION__,
  config: BUNDLED,
});
const ocr = createOcr();
const payer = createPayer({
  user: async () => (await readSecrets()).grant?.user ?? null,
  features: async () => (await meng.config()).api.features,
  held: async () => (await meng.heldKey.status()).key,
  group: () => meng.group.status(),
  read: readPayer,
  write: writePayer,
  translate: async () => translator((await readExtensionPrefs()).locale),
});
const hub = createHub(meng, {
  ocr,
  payer,
  keepOcr: writeOcrLayer,
  ocrLayers: readOcrLayers,
  forgetOcr: forgetOcrLayers,
  pruneOcr: pruneOcrPages,
  translations: async (video) => ({ lines: await readTranslations(video), own: (await readDevicePrefs()).byok.length > 0 }),
  keepTranslation,
  forgetTranslations,
  signingOut: readSigningOut,
  setSigningOut: writeSigningOut,
  tabIds: async () => (await chrome.tabs.query({})).flatMap((tab) => (tab.id === undefined ? [] : [tab.id])),
  toTab: (tabId, notice) => { chrome.tabs.sendMessage(tabId, notice).catch(() => {}); },
  toPages: (notice) => { chrome.runtime.sendMessage(notice).catch(() => {}); },
  openPanel: (tabId) => { chrome.sidePanel.open({ tabId }).catch(() => {}); },
  openOptions: (section) => {
    if (section === null) void chrome.runtime.openOptionsPage();
    else void chrome.tabs.create({ url: chrome.runtime.getURL(`options.html#${section}`) });
  },
  savePin: (pinned) => writeExtensionPrefs({ pinned }),
  countMTip,
  countOcrTip,
  keyRefused: markKeyRefused,
  keyAnswered: clearKeyRefused,
  saveVideo: writeVideoPrefs,
  update: () => {
    void chrome.runtime.requestUpdateCheck().then(({ status }) => {
      if (status === 'update_available') chrome.runtime.reload();
      else void chrome.tabs.create({ url: `https://chromewebstore.google.com/detail/${chrome.runtime.id}` });
    }, () => {});
  },
  logError: appendErrorLog,
  openReport: async (opening, tabId) => {
    const id = crypto.randomUUID();
    await putReportOpening(id, opening);
    const url = chrome.runtime.getURL(`report.html#${id}`);
    const opener = tabId === null ? null : await chrome.tabs.get(tabId).catch(() => null);
    await chrome.tabs.create({ url, ...(opener === null ? {} : { index: opener.index + 1, openerTabId: tabId! }) });
  },
  relay: (tabId, frameId, message) => chrome.tabs.sendMessage(tabId, message, frameId === null ? {} : { frameId }).catch(() => undefined),
  openQuick: () => { void openQuick().catch(() => {}); },
  news: changeNews,
  panelOpen: async (windowId) => (await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.SIDE_PANEL], ...(windowId === null ? {} : { windowIds: [windowId] }) }).catch(() => [])).length > 0,
  showNews: async () => {
    await askNewsView();
    chrome.runtime.sendMessage({ type: 'show_news' }).catch(() => {});
  },
}, readExtensionPrefs);

const ours = { id: chrome.runtime.id, root: chrome.runtime.getURL('') };
/** Every listener registers synchronously on the worker's first run, because Chrome wakes the worker only for events that had a listener then. */
chrome.runtime.onMessage.addListener((message, sender, respond) => hub.message(message, senderOf(sender, ours), respond));
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'ocr' && port.sender?.url === chrome.runtime.getURL('ocr.html')) ocr.connect(port);
  if (port.name !== 'lookup') return;
  hub.connect({
    onMessage: (listener) => port.onMessage.addListener(listener),
    onDisconnect: (listener) => port.onDisconnect.addListener(listener),
    post: (event) => port.postMessage(event),
    close: () => port.disconnect(),
  });
});
/** The menu item on images, titled in the interface language. Chrome keeps menu items across restarts, so they are made again only on install and update. */
const MENU = 'ocr';
/** Where the content script runs: elsewhere the menu could not read the image. */
const MENU_PAGES = chrome.runtime.getManifest().content_scripts?.[0]?.matches ?? [];
const openTabs: TakeoverChrome = {
  scripts: chrome.runtime.getManifest().content_scripts ?? [],
  tabs: (url) => chrome.tabs.query({ url, discarded: false }),
  arrive: async (tabId, allFrames) => {
    const answers = await chrome.scripting.executeScript({ target: { tabId, allFrames }, func: arrive });
    return answers.find(({ frameId }) => frameId === 0)?.result === true;
  },
  run: async (tabId, { js = [], all_frames: allFrames = false, world = 'ISOLATED' }) => {
    await chrome.scripting.executeScript({ target: { tabId, allFrames }, files: js, world: world as chrome.scripting.ExecutionWorld });
  },
  resume: async (tabId) => {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: resume });
  },
};
const menuTitle = (prefs: ExtensionPrefs): string => translator(prefs.locale)('ocr.menu');
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install' || reason === 'update') {
    void changeNews((state, now) => afterInstall(state, reason, now)).catch(() => {});
    void takeOver(openTabs).catch(() => {});
  }
  void readExtensionPrefs().then((prefs) => {
    chrome.contextMenus.removeAll(() => chrome.contextMenus.create({ id: MENU, title: menuTitle(prefs), contexts: ['image'], documentUrlPatterns: MENU_PAGES }, () => void chrome.runtime.lastError));
  });
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU || tab?.id === undefined || info.srcUrl === undefined) return;
  ocr.menu(tab.id);
  chrome.tabs.sendMessage(tab.id, { type: 'ocr_image', src: info.srcUrl, frame: info.frameId ?? 0 }, { frameId: 0 }).catch(() => {});
});
/** Chrome's Alt+M. Synchronous up to the side panel, which needs the shortcut's user gesture. */
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'look-up' && tab?.id !== undefined) ocr.command(tab.id);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[KEYS.news] !== undefined) void readNews().then(({ dot }) => paintDot(dot)).catch(() => {});
  const changed = changes[KEYS.extension];
  if (area !== 'local' || changed === undefined) return;
  const prefs = extensionPrefsOf(changed.newValue as never);
  hub.prefsChanged(prefs);
  chrome.contextMenus.update(MENU, { title: menuTitle(prefs) }, () => void chrome.runtime.lastError);
});
chrome.commands.onCommand.addListener((command) => {
  if (command !== QUICK_COMMAND) return;
  void openQuick().catch(() => {});
  hub.used('quick');
});
watchQuick();
/** Chrome forgets an icon set at run time when it restarts, so the worker paints the dot again each time it starts. */
void readNews().then(({ dot }) => { if (dot) return paintDot(true); }).catch(() => {});
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === 'sync') meng.sync().catch(() => {}); });
void chrome.alarms.get('sync').then((alarm) => { if (alarm === undefined) return chrome.alarms.create('sync', { periodInMinutes: 30 }); });

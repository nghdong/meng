import { createMeng } from '@meng/client/extension';
import type { RemoteConfig } from '@meng/domain';
import { DICTIONARY_SOURCES } from '@meng/domain';
import { anthropicAdapter, googleAdapter } from '@meng/providers';
import { openIdbStore } from '@meng/store-idb';
import { QUICK_COMMAND } from '../protocol.ts';
import { KEYS, appendErrorLog, countMTip, extensionPrefsOf, putReportOpening, readExtensionPrefs, writeExtensionPrefs } from '../storage.ts';
import { GOOGLE_SOURCE_URLS, dictionaryPort, dictionarySources, sourceUrlsAt } from './dictionary.ts';
import { chromeAuth, chromePrefs } from './drivers.ts';
import { createHub, senderOf } from './hub.ts';
import { openQuick } from './quick.ts';

const BUNDLED: RemoteConfig = {
  api: { version: 1, features: [] }, server: { version: 'bundled' }, minClient: { extension: '0.0.0' }, payers: { project: true },
  dictionary: Object.fromEntries(DICTIONARY_SOURCES.map((id, order) => [id, { enabled: true, order }])) as RemoteConfig['dictionary'],
  contracts: { word: 'word@1', passage: 'passage@1' }, quota: null,
};

void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }).catch(() => {});
const meng = createMeng({
  store: () => openIdbStore(),
  auth: chromeAuth(async () => (await readExtensionPrefs()).locale),
  prefs: chromePrefs(),
  dictionary: dictionaryPort(() => meng.config(), dictionarySources(__MENG_DICTIONARY__ === null ? GOOGLE_SOURCE_URLS : sourceUrlsAt(__MENG_DICTIONARY__), (input, init) => fetch(input, init))),
  providers: { anthropic: anthropicAdapter, google: googleAdapter },
  version: __MENG_VERSION__,
  config: BUNDLED,
});
const hub = createHub(meng, {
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
}, readExtensionPrefs);

const ours = { id: chrome.runtime.id, root: chrome.runtime.getURL('') };
/** Every listener registers synchronously on the worker's first run, because Chrome wakes the worker only for events that had a listener then. */
chrome.runtime.onMessage.addListener((message, sender, respond) => hub.message(message, senderOf(sender, ours), respond));
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'lookup') return;
  hub.connect({
    onMessage: (listener) => port.onMessage.addListener(listener),
    onDisconnect: (listener) => port.onDisconnect.addListener(listener),
    post: (event) => port.postMessage(event),
  });
});
chrome.storage.onChanged.addListener((changes, area) => {
  const changed = changes[KEYS.extension];
  if (area === 'local' && changed !== undefined) hub.prefsChanged(extensionPrefsOf(changed.newValue as never));
});
chrome.commands.onCommand.addListener((command) => { if (command === QUICK_COMMAND) void openQuick().catch(() => {}); });
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === 'sync') meng.sync().catch(() => {}); });
void chrome.alarms.get('sync').then((alarm) => { if (alarm === undefined) return chrome.alarms.create('sync', { periodInMinutes: 30 }); });

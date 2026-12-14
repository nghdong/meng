// Cài đặt người dùng trong chrome.storage.local. Dùng chung cho background và trang Options.

const DEFAULTS = { apiKey: "", aiForWords: true, underlineAll: false, snapToWord: true };

export const getSettings = () => chrome.storage.local.get(DEFAULTS);

export const saveSettings = (settings) => chrome.storage.local.set(settings);

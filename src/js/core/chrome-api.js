export const HISTORY_REFRESH_STORAGE_KEY = "historyManagerRefreshToken";

function callChromeApi(invoke) {
  return new Promise((resolve, reject) => {
    invoke((result) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve(result);
    });
  });
}

export function searchHistory(query) {
  return callChromeApi((callback) => chrome.history.search(query, callback));
}

export function deleteHistoryUrl(url) {
  return callChromeApi((callback) => chrome.history.deleteUrl({ url }, callback));
}

export function createBookmark(details) {
  return callChromeApi((callback) => chrome.bookmarks.create(details, callback));
}

export function getBookmarkTree() {
  return callChromeApi((callback) => chrome.bookmarks.getTree(callback));
}

export function readLocalValue(key) {
  return callChromeApi((callback) => {
    chrome.storage.local.get(key, (result) => callback(result?.[key]));
  });
}

export function writeLocalValues(values) {
  return callChromeApi((callback) => chrome.storage.local.set(values, callback));
}

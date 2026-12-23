import { readLocalValue, writeLocalValues } from "../core/chrome-api.js";
import { normalizeDomainPattern } from "../core/domain.js";
import { _ } from "../i18n/index.js";

export const BLACKLIST_STORAGE_KEY = "historyCleanupBlacklist";

export function createBlacklistFeature({
  elements,
  showStatus,
  confirmAction,
  renderHistory,
  getLocale,
}) {
  let blacklist = new Set();
  let busy = false;
  let editorMode = "view";
  let fileDirty = false;

  function save() {
    return writeLocalValues({ [BLACKLIST_STORAGE_KEY]: [...blacklist].sort() });
  }

  function render() {
    const {
      list,
      count,
      filterInput,
    } = elements;
    list.replaceChildren();
    count.textContent = blacklist.size.toLocaleString(getLocale());
    const query = filterInput.value.trim().toLocaleLowerCase();
    const rules = [...blacklist].sort().filter((pattern) => pattern.includes(query));
    if (!rules.length) {
      const empty = document.createElement("div");
      empty.className = "blacklist-empty";
      const strong = document.createElement("strong");
      strong.textContent = blacklist.size ? _("blacklist.noMatchingRules") : _("blacklist.empty");
      if (!blacklist.size) {
        empty.append(strong, document.createTextNode(_("blacklist.emptyHint")));
      } else {
        empty.append(strong);
      }
      list.append(empty);
      return;
    }

    for (const pattern of rules) {
      const chip = document.createElement("span");
      chip.className = "blacklist-chip";
      const name = document.createElement("span");
      name.textContent = pattern;
      name.dataset.noI18n = "";
      const removeButton = document.createElement("button");
      removeButton.type = "button";
      removeButton.className = "rule-chip-remove";
      removeButton.textContent = "×";
      removeButton.setAttribute("aria-label", _("blacklist.removeRuleAria", { pattern }));
      removeButton.title = _("blacklist.removeRuleTitle", { pattern });
      removeButton.disabled = busy;
      removeButton.addEventListener("click", () => remove(pattern));
      chip.append(name, removeButton);
      list.append(chip);
    }
  }

  async function load() {
    try {
      const saved = await readLocalValue(BLACKLIST_STORAGE_KEY);
      blacklist = new Set(
        (Array.isArray(saved) ? saved : [])
          .filter((host) => typeof host === "string")
          .map((host) => host.trim().toLowerCase())
          .filter(Boolean)
      );
      render();
      renderHistory();
    } catch (error) {
      showStatus(_("error.loadCleanupList", { error: error.message }), true);
    }
  }

  async function updateRules(hosts, shouldAdd) {
    const previous = new Set(blacklist);
    for (const host of hosts) {
      if (shouldAdd) blacklist.add(host);
      else blacklist.delete(host);
    }
    if (previous.size === blacklist.size && [...previous].every((host) => blacklist.has(host))) return true;
    try {
      await save();
      render();
      renderHistory();
      showStatus(shouldAdd
        ? _("blacklist.addedWebsites", { count: hosts.length })
        : _("blacklist.removedWebsites", { count: hosts.length }));
      return true;
    } catch (error) {
      blacklist = previous;
      render();
      renderHistory();
      showStatus(_("error.saveCleanupList", { error: error.message }), true);
      return false;
    }
  }

  function add(host) {
    return updateRules([host], true);
  }

  function addMany(hosts) {
    return updateRules([...new Set(hosts)], true);
  }

  function remove(host) {
    return updateRules([host], false);
  }

  async function setEditorMode(mode) {
    if (mode === editorMode) return;
    if (editorMode === "file" && fileDirty &&
        !await confirmAction("blacklist.unsavedConfirm")) return;

    fileDirty = false;
    editorMode = mode;
    if (mode === "file") {
      elements.fileContent.value = [...blacklist].sort().join("\n");
    }
    const isFile = mode === "file";
    elements.viewPanel.hidden = isFile;
    elements.filePanel.hidden = !isFile;
    render();
  }

  function parseFile(content) {
    const patterns = new Set();
    const invalidLines = [];
    content.replace(/^\uFEFF/, "").split(/\r?\n/).forEach((line, index) => {
      const value = line.trim();
      if (!value || value.startsWith("#")) return;
      try {
        patterns.add(normalizeDomainPattern(value));
      } catch {
        invalidLines.push(index + 1);
      }
    });
    return { patterns, invalidLines };
  }

  async function applyFile() {
    const { patterns, invalidLines } = parseFile(elements.fileContent.value);
    if (invalidLines.length) {
      const shownLines = invalidLines.slice(0, 5).join(", ");
      const messageKey = invalidLines.length > 5 ? "blacklist.invalidLinesMany" : "blacklist.invalidLines";
      showStatus(_(messageKey, { lines: shownLines, count: invalidLines.length }), true);
      return;
    }

    const previous = blacklist;
    blacklist = patterns;
    try {
      await save();
      fileDirty = false;
      render();
      renderHistory();
      elements.fileContent.value = [...blacklist].sort().join("\n");
      showStatus(_("blacklist.appliedRules", { count: blacklist.size }));
    } catch (error) {
      blacklist = previous;
      showStatus(_("error.saveCleanupRules", { error: error.message }), true);
    }
  }

  async function importFile(file) {
    try {
      elements.fileContent.value = await file.text();
      fileDirty = true;
      showStatus(_("blacklist.fileLoaded", { file: file.name }));
    } catch (error) {
      showStatus(_("error.importFile", { error: error.message }), true);
    }
  }

  function exportFile() {
    const blob = new Blob([elements.fileContent.value], { type: "text/plain;charset=utf-8" });
    const downloadUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = downloadUrl;
    link.download = "history-cleanup-rules.txt";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
  }

  elements.addForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const pattern = normalizeDomainPattern(elements.patternInput.value);
      if (blacklist.has(pattern)) {
        showStatus(_("blacklist.alreadyAdded", { pattern }));
        return;
      }
      if (await add(pattern)) elements.patternInput.value = "";
    } catch (error) {
      showStatus(error.message, true);
    }
  });
  elements.editFileButton.addEventListener("click", () => setEditorMode("file"));
  elements.backButton.addEventListener("click", () => setEditorMode("view"));
  elements.fileContent.addEventListener("input", () => {
    fileDirty = true;
  });
  elements.filterInput.addEventListener("input", render);
  elements.importButton.addEventListener("click", async () => {
    if (fileDirty && !await confirmAction("blacklist.importOverwriteConfirm")) return;
    elements.fileInput.click();
  });
  elements.fileInput.addEventListener("change", async () => {
    const [file] = elements.fileInput.files;
    if (file) await importFile(file);
    elements.fileInput.value = "";
  });
  elements.exportButton.addEventListener("click", exportFile);
  elements.applyButton.addEventListener("click", applyFile);

  return {
    add,
    addMany,
    load,
    render,
    remove,
    get rules() {
      return blacklist;
    },
    get busy() {
      return busy;
    },
    get fileDirty() {
      return fileDirty;
    },
    setBusy(value) {
      busy = value;
      render();
    },
  };
}

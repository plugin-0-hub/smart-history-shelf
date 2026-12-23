import {
  createBookmark as createChromeBookmark,
  getBookmarkTree,
} from "../core/chrome-api.js";
import { webHostFor } from "../core/domain.js";

const FOLDER_INDENT = "\u3000";
const BOOKMARKS_BAR_ID = "1";

export function createBookmarksFeature({ showStatus, _ }) {
  let ui = null;
  let pending = null;

  function refreshTexts() {
    ui.title.textContent = _("bookmarks.dialogTitle");
    ui.nameLabel.textContent = _("bookmarks.name");
    ui.folderLabel.textContent = _("bookmarks.folder");
    ui.cancelButton.textContent = _("common.cancel");
    ui.submitButton.textContent = _("bookmarks.submit");
  }

  function makeField(tagName, className) {
    const field = document.createElement("label");
    field.className = "bookmark-field";
    const label = document.createElement("span");
    const control = document.createElement(tagName);
    control.className = className;
    field.append(label, control);
    return { field, label, control };
  }

  function buildUi() {
    const dialog = document.createElement("dialog");
    dialog.className = "bookmark-dialog";

    const form = document.createElement("form");
    form.className = "bookmark-form";

    const title = document.createElement("strong");
    title.className = "bookmark-dialog-title";

    const nameField = makeField("input", "bookmark-input");
    nameField.control.type = "text";
    nameField.control.maxLength = 512;
    nameField.control.autocomplete = "off";

    const folderField = makeField("select", "bookmark-select");

    const actions = document.createElement("div");
    actions.className = "bookmark-actions";
    const cancelButton = document.createElement("button");
    cancelButton.type = "button";
    cancelButton.className = "bookmark-cancel";
    const submitButton = document.createElement("button");
    submitButton.type = "submit";
    submitButton.className = "bookmark-submit";
    actions.append(cancelButton, submitButton);

    form.append(title, nameField.field, folderField.field, actions);
    dialog.append(form);
    document.body.append(dialog);

    ui = {
      dialog,
      title,
      nameLabel: nameField.label,
      nameInput: nameField.control,
      folderLabel: folderField.label,
      folderSelect: folderField.control,
      cancelButton,
      submitButton,
    };

    cancelButton.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
      pending = null;
    });
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!pending) return;
      const bookmark = pending;
      const bookmarkTitle = ui.nameInput.value.trim() || bookmark.fallbackTitle;
      ui.submitButton.disabled = true;
      try {
        await createChromeBookmark({
          parentId: ui.folderSelect.value,
          title: bookmarkTitle,
          url: bookmark.url,
        });
        dialog.close();
        showStatus(_("bookmarks.created"));
      } catch (error) {
        dialog.close();
        showStatus(_("bookmarks.createFailed", { error: error.message }), true);
      } finally {
        ui.submitButton.disabled = false;
      }
    });

    return ui;
  }

  function fillFolderOptions(folders) {
    ui.folderSelect.replaceChildren();
    const appendFolders = (nodes, depth) => {
      for (const node of nodes || []) {
        if (node.url) continue;
        const option = document.createElement("option");
        option.value = node.id;
        option.textContent = `${FOLDER_INDENT.repeat(depth)}${node.title || _("bookmarks.untitledFolder")}`;
        ui.folderSelect.append(option);
        appendFolders(node.children, depth + 1);
      }
    };
    appendFolders(folders, 0);
    if (!ui.folderSelect.options.length) return false;
    const preferred = [...ui.folderSelect.options].find((option) =>
      option.value === BOOKMARKS_BAR_ID
    ) || ui.folderSelect.options[0];
    preferred.selected = true;
    return true;
  }

  async function createForSite(site) {
    const latestVisit = site.entries[0];
    if (!latestVisit || !webHostFor(latestVisit.url)) {
      showStatus(_("bookmarks.noUrl"), true);
      return;
    }

    if (!ui) buildUi();
    refreshTexts();

    let tree;
    try {
      tree = await getBookmarkTree();
    } catch (error) {
      showStatus(_("bookmarks.foldersFailed", { error: error.message }), true);
      return;
    }
    if (!fillFolderOptions(tree?.[0]?.children)) {
      showStatus(_("bookmarks.noFolders"), true);
      return;
    }

    const fallbackTitle = latestVisit.title || site.host;
    ui.nameInput.value = fallbackTitle;
    pending = { url: latestVisit.url, fallbackTitle };
    ui.dialog.showModal();
    ui.nameInput.focus();
    ui.nameInput.select();
  }

  return { createForSite };
}

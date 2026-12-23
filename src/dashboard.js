import {
  HISTORY_REFRESH_STORAGE_KEY,
  readLocalValue,
  searchHistory as historySearch,
  writeLocalValues,
} from "./js/core/chrome-api.js";
import {
  HISTORY_LIMIT,
  HISTORY_START_TIME,
  grouped,
  groupedSitesForView,
  hostFor,
  matchingBlacklistRule,
  matchesDomainPattern,
  normalizeDomainPattern,
  parseSiteGroupRule,
  rangeStart,
  safeUrl,
  siteGroupForHostnames,
  webHostFor,
} from "./js/core/domain.js";
import {
  createCleanupFeature,
} from "./js/features/cleanup.js";
import {
  BLACKLIST_STORAGE_KEY,
  createBlacklistFeature,
} from "./js/features/blacklist.js";
import {
  createSiteGroupsFeature,
  getQuickGroupAlias,
  SITE_GROUP_RULES_STORAGE_KEY,
  SITE_GROUP_COLOR_PRESETS,
} from "./js/features/site-groups.js";
import { createBookmarksFeature } from "./js/features/bookmarks.js";
import { enhanceSelect, refreshCustomSelect, syncCustomSelect } from "./js/ui/custom-select.js";
import { getLocale, initializeLanguage, _ } from "./js/i18n/index.js";
const groupsElement = document.querySelector("#groups");
const searchInput = document.querySelector("#search-input");
const viewRange = document.querySelector("#view-range");
const cleanupRange = document.querySelector("#cleanup-range");
const keepLatest = document.querySelector("#keep-latest");
const cleanupListOnly = document.querySelector("#cleanup-list-only");
const cleanupListCount = document.querySelector("#cleanup-list-count");
const cleanupButton = document.querySelector("#cleanup-button");
const refreshButton = document.querySelector("#refresh-button");
const statusMessage = document.querySelector("#status-message");
const cleanupDialog = document.querySelector("#cleanup-dialog");
const blacklistDialog = document.querySelector("#blacklist-dialog");
const confirmDialog = document.querySelector("#confirm-dialog");
const confirmMessage = document.querySelector("#confirm-message");
const confirmOkButton = document.querySelector("#confirm-ok");
const confirmCancelButton = document.querySelector("#confirm-cancel");
const openCleanupDialogButton = document.querySelector("#open-cleanup-dialog");
const openBlacklistDialogButton = document.querySelector("#open-blacklist-dialog");
const groupRowsSelect = document.querySelector("#group-rows");
const siteGroupEditor = document.querySelector("#site-group-editor");
const siteGroupEditorHome = siteGroupEditor.parentElement;
const pageSizeSelect = document.querySelector("#page-size");
const customPageSizeControl = document.querySelector("#custom-page-size-control");
const customPageSizeInput = document.querySelector("#custom-page-size");
const showDetailsCheckbox = document.querySelector("#show-details");
const columnsPerRowSelect = document.querySelector("#columns-per-row");
const historyViewGroupsButton = document.querySelector("#history-view-groups");
const historyViewWebsitesButton = document.querySelector("#history-view-websites");
const paginationBottom = document.querySelector("#pagination-bottom");
const languageSelect = document.querySelector("#language-select");
const selectionBar = document.querySelector("#selection-bar");
const selectionCount = document.querySelector("#selection-count");
const selectionSelectAllButton = document.querySelector("#selection-select-all");
const selectionMergeButton = document.querySelector("#selection-merge");
const selectionDeleteGroupsButton = document.querySelector("#selection-delete-groups");
const selectionCleanGroupsButton = document.querySelector("#selection-clean-groups");
const selectionAddGroupsListButton = document.querySelector("#selection-add-groups-list");
const selectionCleanButton = document.querySelector("#selection-clean");
const selectionAddListButton = document.querySelector("#selection-add-list");
const selectionJoinButton = document.querySelector("#selection-join");
const selectionQuickGroupButton = document.querySelector("#selection-quick-group");
const selectionGroupPicker = document.querySelector("#selection-group-picker");

let historyItems = [];
let historyGroups = new Map();
let pageSize = 20;
let showDetails = false;
let columnsPerRow = 1;
let historyViewMode = "group";
let groupRowLimit = 3;
let currentPage = 1;
let jumpToLastPagePending = false;
let selectionMode = false;
// 快速分组流程进行中：编辑器由选择操作条打开，保存后清空选择
let quickGroupSelectionActive = false;
const selectedGroupKeys = new Set();
const selectedSiteKeys = new Set();
const expandedCounts = new Map();
const expandedGroups = new Map();
let activeActionsControl = null;
let inlineGroupCreateEntry = null;
let pendingConfirmResolve = null;
let statusTimer;
let pageSaveTimer;
const DISPLAY_PREFERENCES_KEY = "historyDisplayPreferences";
const PAGE_SIZE_PRESETS = [10, 20, 50, 100];
const MAX_PAGE_SIZE = 500;

function loadDisplayPreferencesStorage() {
  return readLocalValue(DISPLAY_PREFERENCES_KEY);
}

function saveDisplayPreferencesStorage() {
  return writeLocalValues({
    [DISPLAY_PREFERENCES_KEY]: {
      showDetails,
      pageSize,
      columnsPerRow,
      viewMode: historyViewMode,
      currentPage,
      groupRowLimit,
    },
  });
}

function formatDate(timestamp) {
  if (!timestamp) return _("history.timeUnknown");
  return new Intl.DateTimeFormat(getLocale(), {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(timestamp));
}

function showStatus(message, isError = false) {
  window.clearTimeout(statusTimer);
  const activeDialog = [cleanupDialog, blacklistDialog].find((dialog) => dialog.open);
  const target = activeDialog?.querySelector(".dialog-status") || statusMessage;
  target.textContent = message;
  target.classList.toggle("error", isError);
  target.hidden = false;
  statusTimer = window.setTimeout(() => {
    target.hidden = true;
  }, 5000);
}

function finishConfirm(approved) {
  const resolve = pendingConfirmResolve;
  pendingConfirmResolve = null;
  if (confirmDialog.open) confirmDialog.close();
  resolve?.(approved);
}

// 用主题内确认弹窗替代浏览器原生 confirm（原生弹窗会带扩展程序名称且不可定制）。
function confirmAction(message, params) {
  if (pendingConfirmResolve) finishConfirm(false);
  confirmMessage.textContent = _(message, params);
  confirmDialog.showModal();
  confirmCancelButton.focus();
  return new Promise((resolve) => {
    pendingConfirmResolve = resolve;
  });
}

function syncCleanupListOption() {
  const count = blacklistFeature.rules.size;
  cleanupListCount.textContent = count.toLocaleString(getLocale());
  cleanupListOnly.disabled = count === 0;
  if (cleanupListOnly.disabled) cleanupListOnly.checked = false;
}

function makeButton(label, className, handler) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = label;
  button.addEventListener("click", handler);
  return button;
}

// 站点/分组操作触发按钮的竖排三点图标
const SITE_ACTIONS_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>';

// 清理名单标记图标：扫帚图形，悬浮提示“已在名单”
function createCleanupListIcon(title) {
  const mark = document.createElement("span");
  mark.className = "cleanup-list-icon";
  mark.title = title;
  mark.setAttribute("aria-label", title);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3");
  svg.append(path);
  mark.append(svg);
  return mark;
}

function createSelectionCheck(checked, ariaLabel, onChange) {
  const check = document.createElement("input");
  check.type = "checkbox";
  check.className = "selection-check";
  check.checked = checked;
  check.setAttribute("aria-label", ariaLabel);
  check.addEventListener("change", onChange);
  return check;
}

// 无标题记录的展示名：域名 + 路径（去掉协议与查询参数），避免整串原始 URL 直接外露
function entryDisplayName(item) {
  if (item.title) return item.title;
  const raw = item.url || "";
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return raw;
  }
  const path = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "");
  const label = `${parsed.hostname}${path}`;
  return label.length > 60 ? `${label.slice(0, 60)}…` : label;
}

function createHistoryRow(item, host) {
  const row = document.createElement("div");
  row.className = "history-item";
  const main = document.createElement("div");
  main.className = "item-main";
  const link = document.createElement("a");
  const href = safeUrl(item.url);
  link.textContent = entryDisplayName(item);
  link.dataset.noI18n = "";
  if (href) {
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  } else {
    link.removeAttribute("href");
  }
  link.title = item.title || item.url;
  const address = document.createElement("span");
  address.textContent = item.url;
  address.dataset.noI18n = "";
  main.append(link, address);

  const timeBlock = document.createElement("div");
  timeBlock.className = "item-time";
  const time = document.createElement("time");
  time.dateTime = item.lastVisitTime ? new Date(item.lastVisitTime).toISOString() : "";
  time.textContent = formatDate(item.lastVisitTime);
  timeBlock.append(time);
  const removeButton = document.createElement("button");
  removeButton.type = "button";
  removeButton.className = "remove-item";
  removeButton.setAttribute("aria-label", _("history.removeItemAria", { name: item.title || item.url }));
  removeButton.title = _("history.deleteUrlTitle");
  removeButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
  removeButton.addEventListener("click", () => cleanupFeature.removeOne(item, host));
  timeBlock.append(removeButton);
  row.append(main, timeBlock);
  return row;
}

function createSitePreview(item) {
  const preview = document.createElement("div");
  preview.className = "site-preview";
  const link = document.createElement("a");
  const href = safeUrl(item.url);
  link.textContent = entryDisplayName(item);
  link.dataset.noI18n = "";
  if (href) {
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  link.title = item.title || item.url;
  const time = document.createElement("span");
  time.textContent = _("history.lastVisited", { date: formatDate(item.lastVisitTime) });
  preview.append(link, time);
  return preview;
}

function renderPagination(container, totalSites, totalPages) {
  container.replaceChildren();
  container.hidden = totalSites === 0;
  if (!totalSites) return;

  const previous = makeButton(_("pagination.previous"), "page-button", () => {
    currentPage -= 1;
    render();
    saveCurrentPage();
  });
  previous.disabled = currentPage <= 1;
  container.append(previous);

  const firstPage = Math.max(1, Math.min(currentPage - 2, totalPages - 4));
  const lastPage = Math.min(totalPages, firstPage + 4);
  for (let page = firstPage; page <= lastPage; page += 1) {
    const pageButton = makeButton(String(page), "page-button", () => {
      currentPage = page;
      render();
      saveCurrentPage();
    });
    if (page === currentPage) {
      pageButton.classList.add("is-current");
      pageButton.setAttribute("aria-current", "page");
    }
    container.append(pageButton);
  }

  const next = makeButton(_("pagination.next"), "page-button", () => {
    currentPage += 1;
    render();
    saveCurrentPage();
  });
  next.disabled = currentPage >= totalPages;
  container.append(next);

  const summary = document.createElement("span");
  summary.className = "page-summary";
  summary.textContent = _("pagination.summary", {
    page: currentPage,
    pages: totalPages,
    sites: totalSites,
  });
  container.append(summary);

  const jumpForm = document.createElement("form");
  jumpForm.className = "page-jump-form";
  jumpForm.noValidate = true;
  const jumpLabel = document.createElement("label");
  jumpLabel.className = "page-jump-label";
  jumpLabel.textContent = _("pagination.jumpTo");
  const jumpInput = document.createElement("input");
  jumpInput.id = "history-page-jump";
  jumpInput.type = "number";
  jumpInput.min = "1";
  jumpInput.max = String(totalPages);
  jumpInput.step = "1";
  jumpInput.value = String(currentPage);
  jumpLabel.htmlFor = jumpInput.id;
  jumpInput.setAttribute("aria-label", _("pagination.jumpTo"));
  const jumpButton = document.createElement("button");
  jumpButton.type = "submit";
  jumpButton.className = "page-jump-button";
  jumpButton.textContent = _("pagination.go");
  jumpForm.append(jumpLabel, jumpInput, jumpButton);
  jumpForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const targetPage = Number(jumpInput.value);
    if (!Number.isInteger(targetPage) || targetPage < 1 || targetPage > totalPages) {
      showStatus(_("pagination.invalidPage", { total: totalPages }), true);
      jumpInput.value = String(currentPage);
      return;
    }
    currentPage = targetPage;
    render();
    saveCurrentPage();
  });
  container.append(jumpForm);
}

async function saveCurrentPage() {
  try {
    await saveDisplayPreferencesStorage();
  } catch (error) {
    showStatus(_("error.saveDisplaySettings", { error: error.message }), true);
  }
}

function scheduleCurrentPageSave() {
  window.clearTimeout(pageSaveTimer);
  pageSaveTimer = window.setTimeout(saveCurrentPage, 300);
}

function makeSiteActionSection(title) {
  const section = document.createElement("section");
  section.className = "site-actions-menu-section";
  const heading = document.createElement("strong");
  heading.className = "site-actions-menu-heading";
  heading.textContent = title;
  section.append(heading);
  return section;
}

// 分组弹层通用结构：顶部检索框 + 可过滤的分组列表；
// 多选「加入分组」弹层与站点卡片「加入分组」二级弹层共用。
// options 为分组选项按钮数组，需在 button.dataset.searchKeyword 上提供检索关键词。
function createGroupSearchList(options) {
  const searchSection = document.createElement("div");
  searchSection.className = "site-actions-menu-section selection-group-search";
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.placeholder = _("selection.searchGroupPlaceholder");
  searchSection.append(searchInput);
  const listSection = document.createElement("div");
  listSection.className = "site-actions-menu-section selection-group-list";
  const emptyNote = document.createElement("p");
  emptyNote.className = "site-actions-menu-note";
  emptyNote.hidden = true;
  emptyNote.textContent = _("groups.noMatchingGroups");
  searchInput.addEventListener("input", () => {
    const keyword = searchInput.value.trim().toLocaleLowerCase();
    let shown = 0;
    for (const option of options) {
      const hit = !keyword || option.dataset.searchKeyword.toLocaleLowerCase().includes(keyword);
      option.hidden = !hit;
      if (hit) shown += 1;
    }
    emptyNote.hidden = shown > 0;
  });
  for (const option of options) listSection.append(option);
  listSection.append(emptyNote);
  return { searchSection, listSection, searchInput };
}

function positionGroupFlyout(control, menu, picker) {
  const controlRect = control.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  const pickerWidth = Math.min(230, document.documentElement.clientWidth - 24);
  const spaceRight = document.documentElement.clientWidth - menuRect.right - 6;
  picker.style.top = `${menuRect.top - controlRect.top}px`;
  // 高度与主菜单保持一致不缩减，内容超出时面板内部滚动（滚动条已隐藏）
  picker.style.height = `${menuRect.height}px`;
  picker.style.maxHeight = "none";
  if (spaceRight >= pickerWidth) {
    picker.style.left = `${menuRect.right - controlRect.left + 6}px`;
    picker.style.right = "auto";
  } else {
    picker.style.right = `${controlRect.right - menuRect.left + 6}px`;
    picker.style.left = "auto";
  }
}

function createSiteActionsControl(site) {
  const control = document.createElement("div");
  control.className = "site-actions-control";

  // 二级分组弹层：与主菜单同位的独立浮出面板，点击「加入分组」时替换主菜单显示
  const groupPicker = document.createElement("div");
  groupPicker.className = "site-actions-group-picker";
  groupPicker.hidden = true;
  let groupSearchInput = null;

  const trigger = makeButton("", "site-actions-trigger", () => {
    const isOpen = trigger.getAttribute("aria-expanded") === "true";
    closeActiveSiteActionsMenu();
    menu.hidden = isOpen;
    trigger.setAttribute("aria-expanded", String(!isOpen));
    if (!isOpen) {
      menu.classList.remove("opens-left");
      const menuWidth = menu.getBoundingClientRect().width;
      const controlRect = control.getBoundingClientRect();
      const shouldOpenLeft = controlRect.right - menuWidth < 8 &&
        controlRect.left + menuWidth <= document.documentElement.clientWidth - 8;
      menu.classList.toggle("opens-left", shouldOpenLeft);
      activeActionsControl = control;
      control.classList.add("is-open");
      control.closest(".site-group")?.classList.add("has-open-actions");
      control.closest(".history-group")?.classList.add("has-open-actions");
    }
  });
  trigger.innerHTML = SITE_ACTIONS_ICON;
  // 选择模式下临时禁用操作菜单，避免与勾选冲突
  if (selectionMode) trigger.disabled = true;
  trigger.setAttribute("aria-label", _("site.moreActions"));
  trigger.setAttribute("aria-expanded", "false");
  trigger.title = _("site.moreActions");

  const menu = document.createElement("div");
  menu.className = "site-actions-menu";
  menu.hidden = true;

  if (site.hostnames.length) {
    const groupSection = makeSiteActionSection(_("groups.section"));
    const joinButton = makeButton(_("groups.addToGroup"), "site-actions-menu-item site-actions-join", () => {
      const willShow = groupPicker.hidden;
      groupPicker.hidden = !willShow;
      joinButton.setAttribute("aria-expanded", String(willShow));
      if (willShow) {
        // 二级弹层在主菜单侧边浮出，主菜单保持打开
        positionGroupFlyout(control, menu, groupPicker);
        groupSearchInput?.focus();
      }
    });
    joinButton.setAttribute("aria-expanded", "false");
    if (!siteGroupFeature.rules.length) {
      const empty = document.createElement("p");
      empty.className = "site-actions-menu-note";
      empty.textContent = _("groups.noGroups");
      groupPicker.append(empty);
    } else {
      // 与多选「加入分组」弹层共用检索式分组列表
      const exactPattern = normalizeDomainPattern(site.host);
      const options = siteGroupFeature.rules.map((group) => {
        const hasExactRule = group.patterns.some((rule) => {
          const parsed = parseSiteGroupRule(rule);
          return parsed.pattern === exactPattern &&
            !parsed.exclusions.some((pattern) => matchesDomainPattern(pattern, exactPattern));
        });
        const isCurrentGroup = group.alias === site.groupAlias;
        const label = hasExactRule
          ? group.alias
          : isCurrentGroup ? _("groups.optionAddExact", { group: group.alias }) : group.alias;
        const option = makeButton(label, "site-actions-menu-item site-actions-group-option", async () => {
          closeActiveSiteActionsMenu();
          if (!hasExactRule) await siteGroupFeature.addWebsiteToGroup(site.host, group.alias);
        });
        option.dataset.searchKeyword = group.alias;
        // 分组名超长时由样式截断，悬浮提示完整文案
        option.title = label;
        if (hasExactRule) option.disabled = true;
        if (isCurrentGroup) {
          option.classList.add("is-current");
          option.setAttribute("aria-current", "true");
          if (!hasExactRule) {
            option.title = _("groups.exactRuleHint", { pattern: exactPattern });
          }
        }
        return option;
      });
      const groupList = createGroupSearchList(options);
      groupSearchInput = groupList.searchInput;
      groupPicker.append(groupList.searchSection, groupList.listSection);
    }
    groupSection.append(joinButton);

    const quickGroup = makeButton(_("groups.quickGroup"), "site-actions-menu-item site-actions-menu-quick", async () => {
      closeActiveSiteActionsMenu();
      await siteGroupFeature.createQuickSiteGroup(site);
    });
    const quickGroupNote = document.createElement("span");
    quickGroupNote.className = "site-actions-menu-note";
    quickGroupNote.textContent = _("groups.quickCreateNote", {
      group: getQuickGroupAlias(site.host, siteGroupFeature.rules),
    });
    quickGroup.append(quickGroupNote);
    groupSection.append(quickGroup);
    menu.append(groupSection);

    const bookmarkSection = makeSiteActionSection(_("bookmarks.section"));
    bookmarkSection.append(makeButton(_("bookmarks.create"), "site-actions-menu-item", async () => {
      closeActiveSiteActionsMenu();
      await bookmarksFeature.createForSite(site);
    }));
    menu.append(bookmarkSection);
  }

  const historySection = makeSiteActionSection(_("history.section"));
  const ageCleanup = document.createElement("div");
  ageCleanup.className = "site-actions-age-cleanup";
  const ageLabel = document.createElement("label");
  ageLabel.className = "site-actions-age-label";
  const ageInput = document.createElement("input");
  ageInput.type = "number";
  ageInput.min = "1";
  ageInput.max = "36500";
  ageInput.step = "1";
  ageInput.value = "30";
  ageInput.setAttribute("aria-label", _("history.inactiveDaysLabel"));
  ageLabel.append(
    document.createTextNode(_("history.agePrefix")),
    ageInput,
    document.createTextNode(_("history.ageSuffix"))
  );
  const ageCleanupButton = makeButton(_("common.clean"), "site-actions-age-button", async () => {
    closeActiveSiteActionsMenu();
    await cleanupFeature.cleanSiteOlderThan(site, ageInput.value);
  });
  ageCleanup.append(ageLabel, ageCleanupButton);
  historySection.append(ageCleanup);
  historySection.append(makeButton(_("history.cleanWebsite"), "site-actions-menu-item site-actions-menu-danger", () => {
    closeActiveSiteActionsMenu();
    cleanupFeature.cleanGroup(site, false, "website");
  }));
  menu.append(historySection);

  if (site.hostnames.length) {
    const listSection = makeSiteActionSection(_("blacklist.title"));
    const matchingRule = matchingBlacklistRule(site.host, blacklistFeature.rules);
    const isExactRule = blacklistFeature.rules.has(site.host);
    const listButton = makeButton(
      isExactRule
        ? _("blacklist.remove")
        : matchingRule ? _("blacklist.alreadyOnList") : _("blacklist.add"),
      "site-actions-menu-item",
      () => {
        closeActiveSiteActionsMenu();
        if (isExactRule) blacklistFeature.remove(site.host);
        else if (!matchingRule) blacklistFeature.add(site.host);
      }
    );
    listButton.disabled = blacklistFeature.busy || Boolean(matchingRule && !isExactRule);
    listSection.append(listButton);
    menu.append(listSection);
  }

  control.append(trigger, menu, groupPicker);
  return control;
}

function closeActiveSiteActionsMenu() {
  if (!activeActionsControl) return;
  const trigger = activeActionsControl.querySelector(".site-actions-trigger");
  const menu = activeActionsControl.querySelector(".site-actions-menu");
  const joinButton = menu?.querySelector(".site-actions-join");
  // 二级分组弹层挂在 control 下，不在菜单内部
  const groupPicker = activeActionsControl.querySelector(".site-actions-group-picker");
  if (menu) menu.hidden = true;
  menu?.classList.remove("opens-left");
  if (groupPicker) groupPicker.hidden = true;
  joinButton?.setAttribute("aria-expanded", "false");
  trigger?.setAttribute("aria-expanded", "false");
  activeActionsControl.classList.remove("is-open");
  activeActionsControl.closest(".site-group")?.classList.remove("has-open-actions");
  activeActionsControl.closest(".history-group")?.classList.remove("has-open-actions");
  activeActionsControl = null;
}

function createHistoryGroupActionsControl(group, record) {
  const control = document.createElement("div");
  control.className = "site-actions-control group-actions-control";

  const trigger = makeButton("", "site-actions-trigger", () => {
    const isOpen = trigger.getAttribute("aria-expanded") === "true";
    closeActiveSiteActionsMenu();
    menu.hidden = isOpen;
    trigger.setAttribute("aria-expanded", String(!isOpen));
    if (!isOpen) {
      menu.classList.remove("opens-left");
      const menuWidth = menu.getBoundingClientRect().width;
      const controlRect = control.getBoundingClientRect();
      const shouldOpenLeft = controlRect.right - menuWidth < 8 &&
        controlRect.left + menuWidth <= document.documentElement.clientWidth - 8;
      menu.classList.toggle("opens-left", shouldOpenLeft);
      activeActionsControl = control;
      control.classList.add("is-open");
      control.closest(".history-group")?.classList.add("has-open-actions");
    }
  });
  trigger.innerHTML = SITE_ACTIONS_ICON;
  // 选择模式下临时禁用操作菜单，避免与勾选冲突
  if (selectionMode) trigger.disabled = true;
  trigger.setAttribute("aria-label", _("groups.moreActions"));
  trigger.setAttribute("aria-expanded", "false");
  trigger.title = _("groups.moreActions");

  const menu = document.createElement("div");
  menu.className = "site-actions-menu";
  menu.hidden = true;

  // 分组管理分区置顶
  if (group.key !== "other") {
    const groupSection = makeSiteActionSection(_("groups.management"));
    groupSection.append(makeButton(_("groups.edit"), "site-actions-menu-item", () => {
      closeActiveSiteActionsMenu();
      siteGroupFeature.beginEdit(group.label);
    }));
    groupSection.append(makeButton(_("groups.delete"), "site-actions-menu-item site-actions-menu-danger", async () => {
      closeActiveSiteActionsMenu();
      if (await confirmAction("groups.deleteConfirm", { group: group.label })) {
        await siteGroupFeature.removeGroup(group.label);
      }
    }));
    menu.append(groupSection);
  }

  // 历史记录与清理名单合并为同一分区
  const historySection = makeSiteActionSection(_("history.section"));
  historySection.append(makeButton(_("history.cleanGroup"), "site-actions-menu-item site-actions-menu-danger", () => {
    closeActiveSiteActionsMenu();
    cleanupFeature.cleanGroup(record, false, "group");
  }));

  if (record.sites.some((site) => site.hostnames.length)) {
    const sitesToAdd = record.sites.filter((site) =>
      site.hostnames.length && !matchingBlacklistRule(site.host, blacklistFeature.rules)
    );
    const addToList = makeButton(
      sitesToAdd.length ? _("blacklist.addGroupSites") : _("blacklist.alreadyOnList"),
      "site-actions-menu-item",
      async () => {
        closeActiveSiteActionsMenu();
        const hosts = record.sites
          .filter((site) =>
            site.hostnames.length && !matchingBlacklistRule(site.host, blacklistFeature.rules)
          )
          .map((site) => site.host);
        await blacklistFeature.addMany(hosts);
      }
    );
    addToList.disabled = blacklistFeature.busy || sitesToAdd.length === 0;
    historySection.append(addToList);
  }

  // 仅在合并分区含实际菜单项时展示（首个子元素为分区标题）
  if (historySection.childElementCount > 1) menu.append(historySection);

  control.append(trigger, menu);
  return control;
}

function siteGroupColor(alias) {
  const index = siteGroupFeature.rules.findIndex((group) =>
    group.alias.toLocaleLowerCase() === alias.toLocaleLowerCase()
  );
  const color = index >= 0 ? siteGroupFeature.rules[index].color : null;
  return color || SITE_GROUP_COLOR_PRESETS[Math.max(index, 0) % SITE_GROUP_COLOR_PRESETS.length];
}

function applyGroupColor(element, color) {
  const match = color.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i);
  if (!match) return;
  const [, red, green, blue] = match;
  element.style.setProperty("--group-accent", color);
  element.style.setProperty("--group-tint", `rgba(${parseInt(red, 16)}, ${parseInt(green, 16)}, ${parseInt(blue, 16)}, .1)`);
  element.style.setProperty("--group-border", `rgba(${parseInt(red, 16)}, ${parseInt(green, 16)}, ${parseInt(blue, 16)}, .24)`);
  element.style.setProperty("--group-count-bg", `rgba(${parseInt(red, 16)}, ${parseInt(green, 16)}, ${parseInt(blue, 16)}, .14)`);
}

// 判断网站是否属于指定分组；未分组网站归入 other 组
function siteInGroup(site, isOther, label) {
  return isOther ? !site.groupAlias : site.groupAlias === label;
}

// 网站视图：按主机名哈希从精选色相中取色，为卡片提供稳定的主题色
const HOST_HUES = [8, 28, 45, 100, 145, 170, 195, 215, 250, 285, 320, 348];

function applyHostHue(element, host) {
  let hash = 0;
  for (let i = 0; i < host.length; i += 1) hash = (hash * 31 + host.charCodeAt(i)) >>> 0;
  const hue = HOST_HUES[hash % HOST_HUES.length];
  element.style.setProperty("--group-accent", `hsl(${hue}, 36%, 42%)`);
  element.style.setProperty("--group-tint", `hsl(${hue}, 46%, 95%)`);
  element.style.setProperty("--group-border", `hsl(${hue}, 30%, 86%)`);
  element.style.setProperty("--group-count-bg", `hsl(${hue}, 40%, 91%)`);
}

function siteGroupRecord(group) {
  const isOther = group.key === "other";
  const sites = [...historyGroups.values()].filter((site) => siteInGroup(site, isOther, group.label));
  const entries = sites.flatMap((site) => site.entries)
    .sort((a, b) => (b.lastVisitTime || 0) - (a.lastVisitTime || 0));
  return {
    key: isOther ? "other" : `alias:${group.label.toLocaleLowerCase()}`,
    label: group.label,
    sites,
    entries,
  };
}

function renderSiteCard(visibleSite, showMembership) {
  const site = historyGroups.get(visibleSite.key) || visibleSite;
  const { host, entries } = visibleSite;
  const section = document.createElement("article");
  section.className = "site-group";
  // 网站视图：按主机名生成稳定主题色；分组视图继承所在分组的配色
  if (historyViewMode === "website") {
    applyHostHue(section, host);
  }
  if (selectionMode && historyViewMode === "website") {
    section.dataset.siteKey = visibleSite.key;
    section.classList.toggle("is-selected", selectedSiteKeys.has(visibleSite.key));
  }
  const header = document.createElement("div");
  header.className = "group-header";
  const identity = document.createElement("div");
  identity.className = "site-identity";
  if (selectionMode && historyViewMode === "website") {
    identity.append(createSelectionCheck(
      selectedSiteKeys.has(visibleSite.key),
      _("selection.selectSiteAria", { name: host }),
      (event) => handleSelectionCheckChange(event, selectedSiteKeys, visibleSite.key, section)
    ));
  }
  const avatar = document.createElement("span");
  avatar.className = "site-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = host === _("history.localFiles") ? "L" : host.charAt(0);
  const meta = document.createElement("div");
  meta.className = "site-meta";
  const titleLine = document.createElement("div");
  titleLine.className = "site-title-line";
  const name = document.createElement("strong");
  name.textContent = host;
  name.title = host;
  name.dataset.noI18n = "";
  const count = document.createElement("span");
  count.className = "site-visit-count";
  count.textContent = _("history.entryCount", { count: entries.length });
  count.title = count.textContent;
  titleLine.append(name);
  // 快速清理名单标记：图标置于访问数前，位于标题行右侧
  if (matchingBlacklistRule(visibleSite.host, blacklistFeature.rules)) {
    titleLine.append(createCleanupListIcon(_("blacklist.onCleanupList")));
    section.classList.add("is-on-cleanup-list");
  }
  titleLine.append(count);
  // 标签行：所属分组（网站视图展示归属）
  const groupSlot = document.createElement("span");
  groupSlot.className = "site-group-slot";
  if (showMembership && site.groupAlias) {
    const badge = document.createElement("span");
    badge.className = "site-group-tag";
    applyGroupColor(badge, siteGroupColor(site.groupAlias));
    badge.textContent = site.groupAlias;
    badge.title = site.groupAlias;
    badge.dataset.noI18n = "";
    groupSlot.append(badge);
  } else if (showMembership) {
    const unassigned = document.createElement("span");
    unassigned.className = "site-group-unassigned";
    unassigned.textContent = _("groups.unassigned");
    groupSlot.append(unassigned);
  }
  if (!groupSlot.childElementCount) groupSlot.setAttribute("aria-hidden", "true");
  meta.append(titleLine, groupSlot);
  identity.append(avatar, meta);
  identity.append(createSiteActionsControl(site));
  header.append(identity);
  section.append(header);
  // 网站视图：点击网站卡片头部进入/切换选择（与悬浮范围一致）；分组视图中站点卡片不单独绑定
  if (historyViewMode === "website") {
    bindCardSelection(section, visibleSite.key, selectedSiteKeys, header);
  }

  if (showDetails) {
    const list = document.createElement("div");
    list.className = "history-list";
    // 每行超过两个卡片时默认只保留 1 条记录即折叠，保证卡片高度一致
    const defaultVisible = columnsPerRow >= 2 ? 1 : 5;
    const visibleCount = expandedCounts.get(site.key) ?? defaultVisible;
    entries.slice(0, visibleCount).forEach((item) => {
      list.append(createHistoryRow(item, host));
    });
    if (entries.length > visibleCount) {
      const more = makeButton(_("history.showAll", { count: entries.length }), "text-button", () => {
        expandedCounts.set(site.key, entries.length);
        render();
      });
      more.classList.add("show-more");
      list.append(more);
    } else if (visibleCount > defaultVisible) {
      // 展开超过 5 条后提供收起，恢复默认折叠状态
      const collapse = makeButton(_("groups.showFewerSites"), "text-button show-more", () => {
        expandedCounts.delete(site.key);
        render();
      });
      list.append(collapse);
    }
    section.append(list);
  } else if (entries[0]) {
    section.append(createSitePreview(entries[0]));
  }
  return section;
}

function renderHistoryGroup(group, matchingSites) {
  const section = document.createElement("section");
  section.className = "history-group";
  const isOther = group.key === "other";  if (isOther) section.classList.add("history-group--other");
  else applyGroupColor(section, siteGroupColor(group.label));
  if (selectionMode) {
    section.dataset.groupKey = group.key;
    if (!isOther) section.dataset.groupAlias = group.label;
    section.classList.toggle("is-selected", selectedGroupKeys.has(group.key));
  }
  const header = document.createElement("div");
  header.className = "history-group-heading";
  if (selectionMode) {
    const groupCheck = createSelectionCheck(
      selectedGroupKeys.has(group.key),
      _("selection.selectGroupAria", { name: group.label }),
      (event) => handleSelectionCheckChange(event, selectedGroupKeys, group.key, section)
    );
    groupCheck.classList.add("group-selection-check");
    header.append(groupCheck);
  }
  bindCardSelection(section, group.key, selectedGroupKeys, header);
  const info = document.createElement("div");
  info.className = "history-group-info";
  const record = siteGroupRecord(group);
  const title = document.createElement("strong");
  title.textContent = group.label;
  title.title = group.label;
  if (!isOther) title.dataset.noI18n = "";
  // 快速清理名单标记：分组内全部有主机名的网站均已在名单时，标题行显示扫帚图标
  const hasHostSites = record.sites.some((site) => site.hostnames.length);
  const onCleanupList = hasHostSites && record.sites.every((site) =>
    !site.hostnames.length || matchingBlacklistRule(site.host, blacklistFeature.rules)
  );
  info.append(title);
  if (onCleanupList) info.append(createCleanupListIcon(_("blacklist.onCleanupList")));
  const count = document.createElement("span");
  const matchingGroupSites = matchingSites.filter((site) =>
    siteInGroup(site, isOther, group.label)
  );
  count.textContent = _("history.groupSiteCount", {
    matched: group.sites.length,
    total: matchingGroupSites.length,
  });
  info.append(count);
  if (group.patterns.length) {
    const ruleSummary = document.createElement("small");
    ruleSummary.textContent = group.patterns.join(" · ");
    info.append(ruleSummary);
  }
  header.append(info);
  if (record.sites.length || !isOther) {
    const actions = document.createElement("div");
    actions.className = "group-actions";
    actions.append(createHistoryGroupActionsControl(group, record));
    header.append(actions);
  }
  section.append(header);

  const siteList = document.createElement("div");
  siteList.className = "history-group-sites";
  if (!group.sites.length) {
    const empty = document.createElement("p");
    empty.className = "history-group-empty";
    empty.textContent = _("groups.noMatchingSites");
    siteList.append(empty);
  } else {
    // 每组默认只显示前 N 行网站，超出部分折叠；点“显示全部”展开该组。
    const maxRows = groupRowLimit > 0 ? groupRowLimit : Number.POSITIVE_INFINITY;
    const expanded = expandedGroups.get(group.key) === true;
    const maxSites = expanded ? Number.POSITIVE_INFINITY : maxRows * columnsPerRow;
    const visibleSites = maxSites === Number.POSITIVE_INFINITY
      ? group.sites
      : group.sites.slice(0, maxSites);
    for (const site of visibleSites) {
      // 分组视图下组标题已表明归属，组内网站不再显示“未分组”徽标
      siteList.append(renderSiteCard(site, false));
    }
    if (visibleSites.length < group.sites.length) {
      const showAll = makeButton(
        _("groups.showAllSites", { count: group.sites.length }),
        "text-button history-group-more",
        () => {
          expandedGroups.set(group.key, true);
          render();
        }
      );
      siteList.append(showAll);
    } else if (expanded && groupRowLimit > 0) {
      const collapse = makeButton(_("groups.showFewerSites"), "text-button history-group-more", () => {
        expandedGroups.delete(group.key);
        render();
      });
      siteList.append(collapse);
    }
  }
  section.append(siteList);
  return section;
}

// 分组视图尾部的“新建分组”占位卡片：卡片颜色沿用下一个新建分组将获得的推荐颜色，
// 卡片中央是圆形“+”按钮，点击后原地展开为创建表单。
function mountGroupCreateFace(entry) {
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "group-create-icon";
  trigger.title = _("groups.create");
  trigger.setAttribute("aria-label", _("groups.create"));
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M12 5v14M5 12h14");
  icon.append(path);
  trigger.append(icon);
  // 选择模式下临时禁用新建分组入口，避免与批量选择操作冲突
  if (selectionMode) trigger.disabled = true;
  trigger.addEventListener("click", () => {
    inlineGroupCreateEntry = entry;
    entry.classList.add("is-editor");
    entry.replaceChildren(siteGroupEditor);
    siteGroupFeature.beginCreate();
  });
  entry.append(trigger);
}

// 编辑器关闭（取消/保存/触发重渲染）时还原为“+”占位卡片。
function unmountInlineGroupCreate() {
  const entry = inlineGroupCreateEntry;
  if (!entry) return;
  inlineGroupCreateEntry = null;
  siteGroupEditorHome.append(siteGroupEditor);
  if (entry.isConnected) {
    entry.classList.remove("is-editor");
    entry.replaceChildren();
    mountGroupCreateFace(entry);
  }
}

function appendGroupCreateEntry() {
  const entry = document.createElement("div");
  entry.className = "group-create-entry";
  applyGroupColor(entry, SITE_GROUP_COLOR_PRESETS[siteGroupFeature.rules.length % SITE_GROUP_COLOR_PRESETS.length]);
  mountGroupCreateFace(entry);
  groupsElement.append(entry);
}

// —— 选择模式：多选分组/网站后的批量操作 ——
// 选择模式下勾选选框：更新选中态并同步底部控件条
function handleSelectionCheckChange(event, selectedKeys, key, card) {
  const checked = event.target.checked;
  if (checked) selectedKeys.add(key);
  else selectedKeys.delete(key);
  card.classList.toggle("is-selected", checked);
  syncSelectionBar();
}

// 点击卡片头部直接进入选择模式并选中该卡片；选择模式下点击头部切换选中。
// 点击范围与悬浮一致（仅头部）；头内的链接、按钮、复选框、菜单等交互元素不触发选中。
function bindCardSelection(card, key, selectedKeys, head) {
  head.addEventListener("click", (event) => {
    if (event.target.closest("a, button, input, select, textarea, .site-actions-menu")) return;
    if (card.classList.contains("is-selected")) selectedKeys.delete(key);
    else selectedKeys.add(key);
    selectionMode = true;
    render();
  });
}

function activeSelectionSet() {
  return historyViewMode === "group" ? selectedGroupKeys : selectedSiteKeys;
}

function displayedSelectionKeys() {
  const selector = historyViewMode === "group" ? "[data-group-key]" : "[data-site-key]";
  return [...groupsElement.querySelectorAll(selector)]
    .map((element) => element.dataset.groupKey || element.dataset.siteKey);
}

function selectedGroupAliases() {
  return [...groupsElement.querySelectorAll(".history-group.is-selected[data-group-alias]")]
    .map((element) => element.dataset.groupAlias);
}

function selectedSites() {
  return [...groupsElement.querySelectorAll(".site-group.is-selected[data-site-key]")]
    .map((element) => historyGroups.get(element.dataset.siteKey))
    .filter(Boolean);
}

// 所选分组对应的站点记录（用于批量清理分组 / 加入清理名单）
function selectedGroupRecords() {
  const aliases = new Set(selectedGroupAliases());
  return grouped(historyItems, siteGroupFeature.rules)
    .filter((group) => aliases.has(group.label))
    .map((group) => siteGroupRecord(group));
}

function toggleSelectionAll() {
  const keys = displayedSelectionKeys();
  const selected = activeSelectionSet();
  const allSelected = keys.length > 0 && keys.every((key) => selected.has(key));
  for (const key of keys) {
    if (allSelected) selected.delete(key);
    else selected.add(key);
  }
  for (const element of groupsElement.querySelectorAll("[data-group-key], [data-site-key]")) {
    const key = element.dataset.groupKey || element.dataset.siteKey;
    const check = element.querySelector("input.selection-check");
    if (check) check.checked = selected.has(key);
    element.classList.toggle("is-selected", selected.has(key));
  }
  syncSelectionBar();
}

function closeSelectionGroupPicker() {
  selectionGroupPicker.hidden = true;
  selectionJoinButton.setAttribute("aria-expanded", "false");
}

function buildSelectionGroupPicker() {
  selectionGroupPicker.replaceChildren();
  const hosts = selectedSites()
    .filter((site) => site.hostnames?.length)
    .map((site) => site.host);
  if (!siteGroupFeature.rules.length) {
    const empty = document.createElement("p");
    empty.className = "site-actions-menu-note";
    empty.textContent = _("groups.noGroups");
    selectionGroupPicker.append(empty);
    return;
  }
  // 检索分组：按名称过滤下方分组列表（与站点卡片二级弹层共用构建器）
  const options = siteGroupFeature.rules.map((group) => {
    const option = makeButton(group.alias, "site-actions-menu-item site-actions-group-option", async () => {
      closeSelectionGroupPicker();
      const saved = await siteGroupFeature.addWebsitesToGroup(hosts, group.alias);
      if (saved) {
        selectedSiteKeys.clear();
        render();
      }
    });
    option.dataset.searchKeyword = group.alias;
    option.title = group.alias;
    return option;
  });
  const groupList = createGroupSearchList(options);
  selectionGroupPicker.append(groupList.searchSection, groupList.listSection);
  groupList.searchInput.focus();
}

function syncSelectionBar() {
  selectionBar.hidden = !selectionMode;
  selectionBar.classList.toggle("is-group-view", historyViewMode === "group");
  selectionBar.classList.toggle("is-website-view", historyViewMode === "website");
  const selected = activeSelectionSet();
  selectionCount.textContent = _("selection.selectedCount", { count: selected.size });
  const groupAliases = selectedGroupAliases();
  const sites = selectedSites();
  selectionMergeButton.disabled = groupAliases.length < 2;
  selectionDeleteGroupsButton.disabled = groupAliases.length === 0;
  selectionCleanGroupsButton.disabled = groupAliases.length === 0;
  selectionAddGroupsListButton.disabled = groupAliases.length === 0;
  selectionCleanButton.disabled = sites.length === 0;
  selectionAddListButton.disabled = sites.length === 0;
  selectionJoinButton.disabled = sites.length === 0;
  selectionQuickGroupButton.disabled = sites.length === 0;
  const keys = displayedSelectionKeys();
  const allSelected = keys.length > 0 && keys.every((key) => selected.has(key));
  selectionSelectAllButton.textContent = _(allSelected ? "selection.clearAll" : "selection.selectAll");
}

function exitSelectionMode() {
  if (!selectionMode) return;
  selectionMode = false;
  selectedGroupKeys.clear();
  selectedSiteKeys.clear();
  closeSelectionGroupPicker();
  // 快速分组表单依附于选择流程，退出选择时一并收起
  if (quickGroupSelectionActive) siteGroupFeature.cancelEdit();
  render();
}

function render() {
  closeActiveSiteActionsMenu();
  // 列表即将重建，先把原地展开的创建表单收回顶部原位
  if (inlineGroupCreateEntry) siteGroupFeature.cancelEdit();
  const query = searchInput.value.trim().toLocaleLowerCase();
  const hasActiveFilters = query.length > 0 || viewRange.value !== "all";
  const start = rangeStart(viewRange.value);
  const filtered = historyItems.filter((item) => {
    const matchesTime = viewRange.value === "all" || (item.lastVisitTime || 0) >= start;
    const groupAlias = query
      ? siteGroupForHostnames([webHostFor(item.url)], siteGroupFeature.rules)?.alias || ""
      : "";
    const matchesText = !query ||
      `${item.title || ""} ${item.url} ${hostFor(item.url)} ${groupAlias}`.toLocaleLowerCase().includes(query);
    return matchesTime && matchesText;
  });
  const sites = grouped(filtered, siteGroupFeature.rules);
  const visits = filtered.reduce((count, item) => {
    const visitCount = Number.isFinite(item.visitCount) ? Math.trunc(item.visitCount) : 0;
    return count + Math.max(visitCount, 1);
  }, 0);
  // 分组的“页”是分组（每页 N 个分组卡片），网站视图的“页”是网站
  let pageItems;
  if (historyViewMode === "group") {
    // 有筛选时只显示命中的分组；无筛选时全部分组参与分页
    const matchedAliases = new Set(
      sites.map((site) => site.groupAlias?.toLocaleLowerCase()).filter(Boolean)
    );
    const rulesForView = hasActiveFilters
      ? siteGroupFeature.rules.filter((rule) =>
        matchedAliases.has(rule.alias.toLocaleLowerCase())
      )
      : siteGroupFeature.rules;
    pageItems = groupedSitesForView(sites, rulesForView, _("groups.unassigned"));
  } else {
    pageItems = sites;
  }
  const totalPages = Math.ceil(pageItems.length / pageSize);
  let jumpedToLastPage = false;
  if (jumpToLastPagePending) {
    jumpToLastPagePending = false;
    jumpedToLastPage = currentPage < Math.max(totalPages, 1);
    currentPage = Math.max(totalPages, 1);
  }
  currentPage = Math.min(currentPage, Math.max(totalPages, 1));
  const visibleItems = pageItems.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  document.querySelector("#visit-count").textContent = visits.toLocaleString(getLocale());
  document.querySelector("#record-count").textContent = filtered.length.toLocaleString(getLocale());
  document.querySelector("#site-count").textContent = sites.length.toLocaleString(getLocale());
  groupsElement.className = `groups ${historyViewMode === "group" ? "groups--group-view" : "groups--grid"}${selectionMode ? " selection-mode" : ""}`;
  groupsElement.style.setProperty("--grid-columns", String(columnsPerRow));
  renderPagination(paginationBottom, pageItems.length, totalPages);
  groupsElement.replaceChildren();

  if (!sites.length && (
    hasActiveFilters || historyViewMode !== "group" || !siteGroupFeature.rules.length
  )) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const title = document.createElement("strong");
    title.textContent = hasActiveFilters ? _("history.noMatches") : _("history.emptyTitle");
    const detail = document.createElement("span");
    detail.textContent = hasActiveFilters
      ? _("history.noMatchesHint")
      : _("history.emptyHint");
    empty.append(title, detail);
    groupsElement.append(empty);
    syncSelectionBar();
    if (historyViewMode === "group") appendGroupCreateEntry();
    return;
  }

  if (historyViewMode === "group") {
    for (const group of visibleItems) {
      groupsElement.append(renderHistoryGroup(group, sites));
    }
    appendGroupCreateEntry();
    if (jumpedToLastPage) {
      // 滚动到列表尾部的“新建分组”入口，露出其上方的新分组卡片
      groupsElement.lastElementChild?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  } else {
    for (const site of visibleItems) groupsElement.append(renderSiteCard(site, true));
  }
  syncSelectionBar();
}

async function loadDisplayPreferences() {
  try {
    const saved = await loadDisplayPreferencesStorage();
    if (saved && Number.isInteger(Number(saved.pageSize)) &&
        Number(saved.pageSize) >= 1 && Number(saved.pageSize) <= MAX_PAGE_SIZE) {
      pageSize = Number(saved.pageSize);
    }
    if (saved && Number.isInteger(Number(saved.currentPage)) && Number(saved.currentPage) >= 1) {
      currentPage = Number(saved.currentPage);
    }
    if (saved && typeof saved.showDetails === "boolean") {
      showDetails = saved.showDetails;
    }
    if (saved && [1, 2, 3, 4, 5].includes(Number(saved.columnsPerRow))) {
      columnsPerRow = Number(saved.columnsPerRow);
    }
    if (saved && [3, 5, 0].includes(Number(saved.groupRowLimit))) {
      groupRowLimit = Number(saved.groupRowLimit);
    }
    if (saved && ["group", "website"].includes(saved.viewMode)) {
      historyViewMode = saved.viewMode;
    }
    pageSizeSelect.value = PAGE_SIZE_PRESETS.includes(pageSize) ? String(pageSize) : "custom";
    customPageSizeInput.value = String(pageSize);
    customPageSizeControl.hidden = PAGE_SIZE_PRESETS.includes(pageSize);
    groupRowsSelect.value = groupRowLimit === 0 ? "all" : String(groupRowLimit);
    syncCustomSelect(groupRowsSelect);
    showDetailsCheckbox.checked = showDetails;
    columnsPerRowSelect.value = String(columnsPerRow);
    syncCustomSelect(pageSizeSelect);
    syncCustomSelect(columnsPerRowSelect);
    syncHistoryViewButtons();
    render();
  } catch (error) {
    showStatus(_("error.loadDisplaySettings", { error: error.message }), true);
  }
}

function syncHistoryViewButtons() {
  const isGroupView = historyViewMode === "group";
  historyViewGroupsButton.setAttribute("aria-pressed", String(isGroupView));
  historyViewWebsitesButton.setAttribute("aria-pressed", String(!isGroupView));
  groupRowsSelect.closest(".select-wrap").hidden = !isGroupView;
}

async function setHistoryViewMode(mode) {
  if (!["group", "website"].includes(mode) || historyViewMode === mode) return;
  if (mode === "website") siteGroupFeature.cancelEdit();
  historyViewMode = mode;
  currentPage = 1;
  selectedGroupKeys.clear();
  selectedSiteKeys.clear();
  closeSelectionGroupPicker();
  syncHistoryViewButtons();
  render();
  try {
    await saveDisplayPreferencesStorage();
  } catch (error) {
    showStatus(_("error.saveDisplaySettings", { error: error.message }), true);
  }
}

async function updateDisplayPreferences() {
  if (pageSizeSelect.value === "custom") {
    const customPageSize = Number(customPageSizeInput.value);
    if (!Number.isInteger(customPageSize) || customPageSize < 1 || customPageSize > MAX_PAGE_SIZE) {
      showStatus(_("pagination.invalidPageSize", { max: MAX_PAGE_SIZE }), true);
      return;
    }
    pageSize = customPageSize;
    customPageSizeControl.hidden = false;
  } else {
    pageSize = Number(pageSizeSelect.value);
    customPageSizeInput.value = String(pageSize);
    customPageSizeControl.hidden = true;
  }
  showDetails = showDetailsCheckbox.checked;
  columnsPerRow = Number(columnsPerRowSelect.value);
  groupRowLimit = groupRowsSelect.value === "all" ? 0 : Number(groupRowsSelect.value);
  expandedGroups.clear();
  currentPage = 1;
  render();
  try {
    await saveDisplayPreferencesStorage();
  } catch (error) {
    showStatus(_("error.saveDisplaySettings", { error: error.message }), true);
  }
}

async function loadHistory() {
  refreshButton.disabled = true;
  try {
    historyItems = await historySearch({
      text: "",
      maxResults: HISTORY_LIMIT,
      startTime: HISTORY_START_TIME,
    });
    historyGroups = new Map(grouped(historyItems, siteGroupFeature.rules).map((group) => [group.key, group]));
    expandedCounts.clear();
    expandedGroups.clear();
    render();
    return true;
  } catch (error) {
    showStatus(_("error.loadHistory", { error: error.message }), true);
    return false;
  } finally {
    refreshButton.disabled = false;
  }
}

const bookmarksFeature = createBookmarksFeature({ showStatus, _ });

const siteGroupFeature = createSiteGroupsFeature({  form: document.querySelector("#site-group-form"),
  aliasInput: document.querySelector("#site-group-alias"),
  colorOptions: document.querySelector("#site-group-color-options"),
  customColorInput: document.querySelector("#site-group-custom-color"),
  ruleInput: document.querySelector("#site-group-rule-input"),
  ruleListElement: document.querySelector("#site-group-rule-list"),
  addRuleButton: document.querySelector("#add-site-group-rule"),
  cancelRuleEditButton: document.querySelector("#cancel-site-group-rule-edit"),
  copyRulesButton: document.querySelector("#copy-site-group-rules"),
  editor: siteGroupEditor,
  editorTitle: document.querySelector("#site-group-editor-title"),
  submitButton: document.querySelector("#save-site-group"),
  cancelButton: document.querySelector("#cancel-site-group-edit"),
  showStatus,
  confirmAction,
  applyGroupColor,
  onRulesChanged: (rules) => {
    historyGroups = new Map(grouped(historyItems, rules).map((group) => [group.key, group]));
    render();
  },
  onGroupCreated: () => {
    // 快速分组流程保持当前页，不跳转到分组列表尾部
    if (!quickGroupSelectionActive) jumpToLastPagePending = true;
    render();
  },
  onSaved: () => {
    // 快速分组保存成功：清空选择并重渲染，与其他批量操作行为一致
    if (quickGroupSelectionActive) {
      selectedSiteKeys.clear();
      render();
    }
  },
  onEditorClosed: () => {
    unmountInlineGroupCreate();
    quickGroupSelectionActive = false;
  },
});

const blacklistFeature = createBlacklistFeature({
  elements: {
    list: document.querySelector("#blacklist-list"),
    count: document.querySelector("#blacklist-count"),
    filterInput: document.querySelector("#blacklist-filter"),
    addForm: document.querySelector("#blacklist-add-form"),
    patternInput: document.querySelector("#blacklist-pattern-input"),
    viewPanel: document.querySelector("#blacklist-view-panel"),
    filePanel: document.querySelector("#blacklist-file-panel"),
    fileContent: document.querySelector("#blacklist-file-content"),
    fileInput: document.querySelector("#blacklist-file-input"),
    editFileButton: document.querySelector("#edit-blacklist-file"),
    backButton: document.querySelector("#back-to-blacklist-list"),
    importButton: document.querySelector("#import-blacklist-file"),
    exportButton: document.querySelector("#export-blacklist-file"),
    applyButton: document.querySelector("#save-blacklist-file"),
  },
  showStatus,
  confirmAction,
  renderHistory: () => render(),
  getLocale,
});

const cleanupFeature = createCleanupFeature({
  cleanupButton,
  cleanupRange,
  cleanupListOnly,
  keepLatest,
  confirmKeepLatestOption: document.querySelector("#confirm-keep-latest-option"),
  confirmKeepLatest: document.querySelector("#confirm-keep-latest"),
  confirmTimeRangeOption: document.querySelector("#confirm-time-range-option"),
  confirmTimeRange: document.querySelector("#confirm-time-range"),
  confirmMessage: document.querySelector("#confirm-message"),
  getBlacklist: () => blacklistFeature.rules,
  getSiteGroupRules: () => siteGroupFeature.rules,
  showStatus,
  confirmAction,
  translate: _,
  formatDate,
  loadHistory,
});

searchInput.addEventListener("input", () => {
  currentPage = 1;
  render();
  scheduleCurrentPageSave();
});
viewRange.addEventListener("change", () => {
  currentPage = 1;
  render();
  scheduleCurrentPageSave();
});
pageSizeSelect.addEventListener("change", updateDisplayPreferences);
customPageSizeInput.addEventListener("change", updateDisplayPreferences);
showDetailsCheckbox.addEventListener("change", updateDisplayPreferences);
columnsPerRowSelect.addEventListener("change", updateDisplayPreferences);
groupRowsSelect.addEventListener("change", updateDisplayPreferences);
historyViewGroupsButton.addEventListener("click", () => setHistoryViewMode("group"));
historyViewWebsitesButton.addEventListener("click", () => setHistoryViewMode("website"));
selectionSelectAllButton.addEventListener("click", toggleSelectionAll);
// 选择模式下点击其他操作区域自动退出；分页、每行/每列/每页数量与检索等展示控件除外。
// 用捕获阶段判断：此时 DOM 未被卡片处理器重建，事件目标的容器匹配仍然有效
document.addEventListener("click", (event) => {
  if (!selectionMode) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  // 选择操作本身与卡片交互不退出
  if (target.closest("#selection-bar, #groups, #pagination-bottom")) return;
  if (target.closest(
    ".select-wrap:has(#group-rows), .select-wrap:has(#columns-per-row), " +
    ".select-wrap:has(#page-size), #custom-page-size-control, label.search-box, .detail-option, " +
    "#site-group-editor"
  )) return;
  exitSelectionMode();
}, true);
selectionMergeButton.addEventListener("click", async () => {
  const aliases = selectedGroupAliases();
  if (aliases.length < 2) {
    showStatus(_("groups.mergeNeedTwo"), true);
    return;
  }
  const saved = await siteGroupFeature.mergeGroups(aliases);
  if (saved) {
    selectedGroupKeys.clear();
    render();
  }
});
selectionDeleteGroupsButton.addEventListener("click", async () => {
  const aliases = selectedGroupAliases();
  if (!aliases.length) return;
  const saved = await siteGroupFeature.deleteGroups(aliases);
  if (saved) {
    selectedGroupKeys.clear();
    render();
  }
});
// 批量清理所选分组的全部历史（弹窗内可勾选“每站保留最新”）；完成后退出选择模式
selectionCleanGroupsButton.addEventListener("click", async () => {
  const records = selectedGroupRecords();
  if (!records.length) return;
  if (await cleanupFeature.cleanGroups(records)) exitSelectionMode();
});
// 将所选分组包含的网站批量加入清理名单；完成后退出选择模式
selectionAddGroupsListButton.addEventListener("click", async () => {
  const hosts = selectedGroupRecords()
    .flatMap((record) => record.sites)
    .filter((site) => site.hostnames?.length && !matchingBlacklistRule(site.host, blacklistFeature.rules))
    .map((site) => site.host);
  if (!hosts.length) {
    showStatus(_("selection.alreadyOnList"), true);
    return;
  }
  await blacklistFeature.addMany(hosts);
  exitSelectionMode();
});
selectionCleanButton.addEventListener("click", async () => {
  const sites = selectedSites();
  if (!sites.length) return;
  if (await cleanupFeature.cleanSites(sites)) {
    selectedSiteKeys.clear();
    render();
  }
});
selectionAddListButton.addEventListener("click", async () => {
  const hosts = selectedSites()
    .filter((site) => site.hostnames?.length)
    .map((site) => site.host)
    .filter((host) => !matchingBlacklistRule(host, blacklistFeature.rules));
  if (!hosts.length) {
    showStatus(_("selection.alreadyOnList"), true);
    return;
  }
  await blacklistFeature.addMany(hosts);
  selectedSiteKeys.clear();
  render();
});
selectionJoinButton.addEventListener("click", () => {
  const willOpen = selectionGroupPicker.hidden;
  if (willOpen) buildSelectionGroupPicker();
  selectionGroupPicker.hidden = !willOpen;
  selectionJoinButton.setAttribute("aria-expanded", String(willOpen));
});
// 快速分组：打开创建分组表单，所选网站主机名预填为规则，保存即新建分组并批量加入
selectionQuickGroupButton.addEventListener("click", () => {
  const hosts = selectedSites()
    .filter((site) => site.hostnames?.length)
    .map((site) => site.host);
  if (!hosts.length) return;
  quickGroupSelectionActive = true;
  closeSelectionGroupPicker();
  siteGroupFeature.beginQuickCreate(hosts);
});
await initializeLanguage(languageSelect, () => {
  blacklistFeature.render();
  syncCleanupListOption();
  siteGroupFeature.renderRules();
  siteGroupFeature.renderColorOptions();
  render();
  for (const select of document.querySelectorAll("select")) refreshCustomSelect(select);
}, (error, operation) => showStatus(
  _(operation === "load" ? "error.loadLanguage" : "error.saveLanguage", { error: error.message }),
  true
));

for (const select of document.querySelectorAll("select")) {
  if (select.id === "page-size") select.closest(".select-wrap").classList.add("select-page-size");
  if (select.id === "columns-per-row") select.closest(".select-wrap").classList.add("select-columns-per-row");
  enhanceSelect(select);
}
cleanupButton.addEventListener("click", cleanupFeature.cleanByTime);
refreshButton.addEventListener("click", loadHistory);
openCleanupDialogButton.addEventListener("click", () => cleanupDialog.showModal());
openBlacklistDialogButton.addEventListener("click", () => blacklistDialog.showModal());
document.addEventListener("pointerdown", (event) => {
  if (activeActionsControl && !activeActionsControl.contains(event.target)) {
    closeActiveSiteActionsMenu();
  }
  if (!selectionGroupPicker.hidden && !event.target.closest(".selection-join-wrap")) {
    closeSelectionGroupPicker();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (activeActionsControl) {
    closeActiveSiteActionsMenu();
    return;
  }
  if (!selectionGroupPicker.hidden) {
    closeSelectionGroupPicker();
    return;
  }
  if (selectionMode) exitSelectionMode();
});

for (const button of document.querySelectorAll("[data-close-dialog]")) {
  button.addEventListener("click", () => {
    document.getElementById(button.dataset.closeDialog).close();
  });
}
for (const dialog of [cleanupDialog, blacklistDialog]) {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
}
confirmOkButton.addEventListener("click", () => finishConfirm(true));
confirmCancelButton.addEventListener("click", () => finishConfirm(false));
confirmDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  finishConfirm(false);
});
confirmDialog.addEventListener("click", (event) => {
  if (event.target === confirmDialog) finishConfirm(false);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (changes[HISTORY_REFRESH_STORAGE_KEY]) loadHistory();
  if (changes[BLACKLIST_STORAGE_KEY]) blacklistFeature.load().then(() => {
    syncCleanupListOption();
    // 清理名单变化时重渲染列表，刷新站点卡片的名单徽标
    render();
  });
  if (changes[SITE_GROUP_RULES_STORAGE_KEY]) siteGroupFeature.load();
});

syncHistoryViewButtons();
loadHistory();
blacklistFeature.load().then(() => {
  syncCleanupListOption();
  render();
});
loadDisplayPreferences();
siteGroupFeature.load();

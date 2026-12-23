import {
  HISTORY_LIMIT,
  HISTORY_START_TIME,
  grouped,
  matchesDomainPattern,
  matchingBlacklistRule,
  normalizeDomainPattern,
  parseSiteGroupRule,
  safeUrl,
} from "./js/core/domain.js";
import {
  HISTORY_REFRESH_STORAGE_KEY,
  readLocalValue,
  searchHistory,
  writeLocalValues,
} from "./js/core/chrome-api.js";
import {
  BLACKLIST_STORAGE_KEY,
} from "./js/features/blacklist.js";
import {
  createCleanupFeature,
  groupHasMultipleEntriesForSite,
} from "./js/features/cleanup.js";
import { createBookmarksFeature } from "./js/features/bookmarks.js";
import {
  addWebsiteToGroupRules,
  createQuickSiteGroupRules,
  getQuickGroupAlias,
  normalizeSiteGroupRules,
  SITE_GROUP_RULES_STORAGE_KEY,
} from "./js/features/site-groups.js";
import {
  getLocale,
  initializeLanguage,
  _,
} from "./js/i18n/index.js";
import { enhanceSelect, refreshCustomSelect } from "./js/ui/custom-select.js";

const cleanupButton = document.querySelector("#cleanup-button");
const cleanupRange = document.querySelector("#cleanup-range");
const cleanupListOnly = document.querySelector("#cleanup-list-only");
const keepLatest = document.querySelector("#keep-latest");
const blacklistCount = document.querySelector("#blacklist-count");
const recentSitesElement = document.querySelector("#recent-sites");
const statusMessage = document.querySelector("#status-message");
const confirmDialog = document.querySelector("#confirm-dialog");
const confirmMessage = document.querySelector("#confirm-message");
const confirmOkButton = document.querySelector("#confirm-ok");
const confirmCancelButton = document.querySelector("#confirm-cancel");
let blacklist = new Set();
let siteGroupRules = [];
let historyItems = [];
let recentSites = [];
let activeSiteActionsControl = null;
let pendingConfirmResolve = null;
const POPUP_SITE_LIMIT = 8;
const MENU_MAX_HEIGHT = 430;
const MENU_MIN_HEIGHT = 160;
const MENU_ANCHOR = 31;
const MENU_GAP = 4;
const MENU_BORDER = 2;

function showStatus(message, isError = false) {
  statusMessage.textContent = message;
  statusMessage.classList.toggle("error", isError);
  statusMessage.hidden = false;
}

function finishConfirm(approved) {
  const resolve = pendingConfirmResolve;
  pendingConfirmResolve = null;
  if (confirmDialog.open) confirmDialog.close();
  resolve?.(approved);
}

// 弹窗内不能使用 window.confirm：Chrome 会屏蔽原生对话框，直接返回 false。
function confirmAction(message, params) {
  if (pendingConfirmResolve) finishConfirm(false);
  confirmMessage.textContent = _(message, params);
  confirmDialog.showModal();
  confirmCancelButton.focus();
  return new Promise((resolve) => {
    pendingConfirmResolve = resolve;
  });
}

function formatDate(timestamp) {
  return new Intl.DateTimeFormat(getLocale(), {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(timestamp));
}

function normalizeBlacklist(saved) {
  return new Set(
    (Array.isArray(saved) ? saved : [])
      .filter((host) => typeof host === "string")
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean)
  );
}

function renderBlacklistSummary() {
  blacklistCount.textContent = blacklist.size.toLocaleString(getLocale());
  cleanupListOnly.disabled = blacklist.size === 0;
  if (cleanupListOnly.disabled) cleanupListOnly.checked = false;
}

function updateRecentSites() {
  recentSites = grouped(historyItems, siteGroupRules).slice(0, POPUP_SITE_LIMIT);
  renderRecentSites();
}

function renderRecentSites() {
  closeActiveSiteActionsMenu();
  recentSitesElement.replaceChildren();
  if (!recentSites.length) {
    const empty = document.createElement("p");
    empty.className = "recent-sites-empty";
    empty.textContent = _("history.emptyTitle");
    recentSitesElement.append(empty);
    return;
  }
  for (const site of recentSites) {
    recentSitesElement.append(createRecentSiteCard(site));
  }
}

function makeMenuSection(title) {
  const section = document.createElement("section");
  section.className = "site-actions-menu-section";
  const heading = document.createElement("strong");
  heading.className = "site-actions-menu-heading";
  heading.textContent = title;
  section.append(heading);
  return section;
}

function makeMenuButton(label, className, handler) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `site-actions-menu-item ${className || ""}`.trim();
  button.textContent = label;
  button.addEventListener("click", handler);
  return button;
}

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

function closeActiveSiteActionsMenu() {
  if (!activeSiteActionsControl) return;
  const trigger = activeSiteActionsControl.querySelector(".site-actions-trigger");
  const menu = activeSiteActionsControl.querySelector(".site-actions-menu");
  // 二级分组弹层挂在 control 下，不在菜单内部
  const groupPicker = activeSiteActionsControl.querySelector(".site-actions-group-picker");
  if (menu) menu.hidden = true;
  if (groupPicker) groupPicker.hidden = true;
  trigger?.setAttribute("aria-expanded", "false");
  activeSiteActionsControl.classList.remove("is-open");
  activeSiteActionsControl = null;
}

// 分组弹层通用结构：顶部检索框 + 可过滤的分组列表（与 dashboard 的加入分组弹层一致）
function createGroupSearchList(options) {
  const searchSection = document.createElement("div");
  searchSection.className = "site-actions-menu-section site-actions-group-search";
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.placeholder = _("selection.searchGroupPlaceholder");
  searchSection.append(searchInput);
  const listSection = document.createElement("div");
  listSection.className = "site-actions-menu-section site-actions-group-list";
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

// 二级分组视图与一级内容在菜单内部互斥切换，无需独立定位

// 弹窗窗口会裁掉溢出内容，面板按剩余空间上翻；只有放不下时才限制高度并滚动。
// menu 与二级分组弹层共用同一套定位逻辑，各自按自身高度独立计算。
function positionSiteActionsPanel(control, panel) {
  panel.classList.remove("is-above");
  panel.style.maxHeight = "";
  const rect = control.querySelector(".site-actions-trigger").getBoundingClientRect();
  const naturalHeight = Math.min(panel.scrollHeight + MENU_BORDER, MENU_MAX_HEIGHT);
  const spaceBelow = window.innerHeight - rect.bottom - MENU_ANCHOR - MENU_GAP;
  const spaceAbove = rect.top - MENU_ANCHOR - MENU_GAP;
  if (spaceBelow < naturalHeight) {
    if (spaceAbove >= naturalHeight) {
      panel.classList.add("is-above");
      return;
    }
    const openAbove = spaceAbove > spaceBelow;
    panel.classList.toggle("is-above", openAbove);
    panel.style.maxHeight = `${Math.max(openAbove ? spaceAbove : spaceBelow, MENU_MIN_HEIGHT)}px`;
  }
}

function positionSiteActionsMenu(control) {
  positionSiteActionsPanel(control, control.querySelector(".site-actions-menu"));
}

async function saveSiteGroupRules(nextRules, message) {
  const previous = siteGroupRules;
  siteGroupRules = nextRules;
  try {
    await writeLocalValues({ [SITE_GROUP_RULES_STORAGE_KEY]: siteGroupRules });
    updateRecentSites();
    showStatus(message);
    return true;
  } catch (error) {
    siteGroupRules = previous;
    updateRecentSites();
    showStatus(_("error.saveGroupRules", { error: error.message }), true);
    return false;
  }
}

async function addSiteToGroup(site, alias) {
  try {
    const result = addWebsiteToGroupRules(siteGroupRules, site.host, alias);
    await saveSiteGroupRules(result.rules, _("groups.addedToGroup", {
      host: result.host,
      group: result.alias,
    }));
  } catch (error) {
    showStatus(error.message, true);
  }
}

async function createQuickSiteGroup(site) {
  try {
    const result = createQuickSiteGroupRules(siteGroupRules, site);
    if (!result) return;
    await saveSiteGroupRules(result.rules, _("groups.createdAndAdded", {
      group: result.alias,
      host: result.host,
    }));
  } catch (error) {
    showStatus(error.message, true);
  }
}

async function updateBlacklist(host, shouldAdd) {
  const previous = blacklist;
  const next = new Set(blacklist);
  if (shouldAdd) next.add(host);
  else next.delete(host);
  if (next.size === previous.size) return;

  blacklist = next;
  renderBlacklistSummary();
  renderRecentSites();
  try {
    await writeLocalValues({ [BLACKLIST_STORAGE_KEY]: [...blacklist].sort() });
    showStatus(shouldAdd
      ? _("blacklist.addedWebsites", { count: 1 })
      : _("blacklist.removedWebsites", { count: 1 }));
  } catch (error) {
    blacklist = previous;
    renderBlacklistSummary();
    renderRecentSites();
    showStatus(_("error.saveCleanupList", { error: error.message }), true);
  }
}

function createSiteActionsControl(site) {
  const control = document.createElement("div");
  control.className = "site-actions-control";

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "site-actions-trigger";
  trigger.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>';
  trigger.title = _("site.moreActions");
  trigger.setAttribute("aria-label", trigger.title);
  trigger.setAttribute("aria-expanded", "false");

  const menu = document.createElement("div");
  menu.className = "site-actions-menu";
  menu.hidden = true;
  // 一级内容容器：与二级分组视图互斥显示，同一面板内切换（结构上不可能重叠）
  const menuBody = document.createElement("div");
  menuBody.className = "site-actions-menu-body";
  const groupPicker = document.createElement("div");
  groupPicker.className = "site-actions-group-picker";
  groupPicker.hidden = true;
  let groupSearchInput = null;

  trigger.addEventListener("click", () => {
    const isOpen = trigger.getAttribute("aria-expanded") === "true";
    closeActiveSiteActionsMenu();
    menu.hidden = isOpen;
    trigger.setAttribute("aria-expanded", String(!isOpen));
    if (!isOpen) {
      // 每次打开都回到一级视图
      menuBody.hidden = false;
      groupPicker.hidden = true;
      activeSiteActionsControl = control;
      control.classList.add("is-open");
      positionSiteActionsMenu(control);
    }
  });

  if (site.hostnames.length) {
    const groupSection = makeMenuSection(_("groups.section"));
    const joinButton = makeMenuButton(_("groups.addToGroup"), "site-actions-join", () => {
      const willShow = groupPicker.hidden;
      menuBody.hidden = willShow;
      groupPicker.hidden = !willShow;
      joinButton.setAttribute("aria-expanded", String(willShow));
      if (willShow) {
        // 切换为二级视图：沿用菜单打开时的定位与尺寸，不重新计算，避免面板变小出现滚动条
        groupSearchInput?.focus();
      }
    });
    joinButton.setAttribute("aria-expanded", "false");
    groupSection.append(joinButton);
    if (!siteGroupRules.length) {
      const empty = document.createElement("p");
      empty.className = "site-actions-menu-note";
      empty.textContent = _("groups.noGroups");
      groupPicker.append(empty);
    } else {
      // 与 dashboard 的加入分组弹层共用检索式分组列表
      const exactPattern = normalizeDomainPattern(site.host);
      const options = siteGroupRules.map((group) => {
        const hasExactRule = group.patterns.some((rule) => {
          const parsed = parseSiteGroupRule(rule);
          return parsed.pattern === exactPattern &&
            !parsed.exclusions.some((pattern) => matchesDomainPattern(pattern, exactPattern));
        });
        const isCurrentGroup = group.alias === site.groupAlias;
        const label = hasExactRule
          ? group.alias
          : isCurrentGroup ? _("groups.optionAddExact", { group: group.alias }) : group.alias;
        const option = makeMenuButton(label, "site-actions-group-option", async () => {
          closeActiveSiteActionsMenu();
          if (!hasExactRule) await addSiteToGroup(site, group.alias);
        });
        option.dataset.searchKeyword = group.alias;
        // 分组名超长时由样式截断，悬浮提示完整文案
        option.title = label;
        if (hasExactRule) option.disabled = true;
        if (isCurrentGroup) option.classList.add("is-current");
        return option;
      });
      const groupList = createGroupSearchList(options);
      // 二级视图头部：返回按钮收起二级视图，回到一级内容
      const flyoutHeading = document.createElement("div");
      flyoutHeading.className = "site-actions-group-flyout-heading";
      const flyoutBack = makeMenuButton("", "site-actions-group-back", () => {
        groupPicker.hidden = true;
        menuBody.hidden = false;
        joinButton.setAttribute("aria-expanded", "false");
      });
      flyoutBack.title = _("common.back");
      flyoutBack.setAttribute("aria-label", _("common.back"));
      const flyoutTitle = document.createElement("span");
      flyoutTitle.className = "site-actions-group-flyout-title";
      flyoutTitle.textContent = _("groups.addToGroup");
      flyoutHeading.append(flyoutBack, flyoutTitle);
      groupSearchInput = groupList.searchInput;
      groupPicker.append(flyoutHeading, groupList.searchSection, groupList.listSection);
    }

    const quickGroup = makeMenuButton(_("groups.quickGroup"), "site-actions-menu-quick", async () => {
      closeActiveSiteActionsMenu();
      await createQuickSiteGroup(site);
    });
    const quickGroupNote = document.createElement("span");
    quickGroupNote.className = "site-actions-menu-note";
    quickGroupNote.textContent = _("groups.quickCreateNote", {
      group: getQuickGroupAlias(site.host, siteGroupRules),
    });
    quickGroup.append(quickGroupNote);
    groupSection.append(quickGroup);
    menuBody.append(groupSection);

    const bookmarkSection = makeMenuSection(_("bookmarks.section"));
    bookmarkSection.append(makeMenuButton(_("bookmarks.create"), "", async () => {
      closeActiveSiteActionsMenu();
      await bookmarksFeature.createForSite(site);
    }));
    menuBody.append(bookmarkSection);
  }

  const historySection = makeMenuSection(_("history.section"));
  if (groupHasMultipleEntriesForSite(site)) {
    historySection.append(makeMenuButton(_("history.keepLatest"), "", () => {
      closeActiveSiteActionsMenu();
      cleanupFeature.cleanGroup(site, true, "website");
    }));
  }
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
  const ageCleanupButton = makeMenuButton(_("common.clean"), "site-actions-age-button", async () => {
    closeActiveSiteActionsMenu();
    await cleanupFeature.cleanSiteOlderThan(site, ageInput.value);
  });
  ageCleanup.append(ageLabel, ageCleanupButton);
  historySection.append(ageCleanup);
  historySection.append(makeMenuButton(_("history.cleanWebsite"), "site-actions-menu-danger", () => {
    closeActiveSiteActionsMenu();
    cleanupFeature.cleanGroup(site, false, "website");
  }));
  menuBody.append(historySection);

  if (site.hostnames.length) {
    const listSection = makeMenuSection(_("blacklist.title"));
    const matchingRule = matchingBlacklistRule(site.host, blacklist);
    const isExactRule = blacklist.has(site.host);
    const listButton = makeMenuButton(
      isExactRule
        ? _("blacklist.remove")
        : matchingRule ? _("blacklist.alreadyOnList") : _("blacklist.add"),
      "",
      async () => {
        closeActiveSiteActionsMenu();
        if (isExactRule) await updateBlacklist(site.host, false);
        else if (!matchingRule) await updateBlacklist(site.host, true);
      }
    );
    listButton.disabled = Boolean(matchingRule && !isExactRule);
    listSection.append(listButton);
    menuBody.append(listSection);
  }

  menu.append(menuBody, groupPicker);
  control.append(trigger, menu);
  return control;
}

function createRecentSiteCard(site) {
  const card = document.createElement("article");
  card.className = "recent-site";
  const avatar = document.createElement("span");
  avatar.className = "recent-site-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = site.host.charAt(0).toLocaleUpperCase();

  const latestVisit = site.entries[0];
  const link = document.createElement("a");
  link.className = "recent-site-main";
  const url = latestVisit ? safeUrl(latestVisit.url) : null;
  if (url) {
    link.href = url;
    link.target = "_blank";
    link.rel = "noreferrer";
  }
  const host = document.createElement("strong");
  host.className = "recent-site-host";
  host.textContent = site.host;
  host.title = site.host;
  host.dataset.noI18n = "";
  const meta = document.createElement("span");
  meta.className = "recent-site-meta";
  const lastVisit = latestVisit?.lastVisitTime
    ? _("history.lastVisited", { date: formatDate(latestVisit.lastVisitTime) })
    : _("history.timeUnknown");
  meta.textContent = _("popup.recentMeta", {
    count: site.entries.length.toLocaleString(getLocale()),
    lastVisit,
  });
  // 标题行：[已在名单图标] 网站名 [所属分组标签]
  const titleRow = document.createElement("span");
  titleRow.className = "recent-site-title";
  if (matchingBlacklistRule(site.host, blacklist)) {
    titleRow.append(createCleanupListIcon(_("blacklist.onCleanupList")));
    card.classList.add("is-on-cleanup-list");
  }
  titleRow.append(host);
  if (site.groupAlias) {
    const groupTag = document.createElement("span");
    groupTag.className = "recent-site-group-tag";
    groupTag.textContent = site.groupAlias;
    groupTag.title = site.groupAlias;
    groupTag.dataset.noI18n = "";
    titleRow.append(groupTag);
  }
  link.append(titleRow, meta);

  card.append(avatar, link, createSiteActionsControl(site));
  return card;
}

async function loadBlacklist() {
  try {
    blacklist = normalizeBlacklist(await readLocalValue(BLACKLIST_STORAGE_KEY));
    renderBlacklistSummary();
  } catch (error) {
    cleanupListOnly.disabled = true;
    showStatus(_("error.loadCleanupList", { error: error.message }), true);
  }
}

async function loadSiteGroupRules() {
  try {
    siteGroupRules = normalizeSiteGroupRules(
      await readLocalValue(SITE_GROUP_RULES_STORAGE_KEY)
    );
    updateRecentSites();
  } catch (error) {
    showStatus(_("error.loadGroupRules", { error: error.message }), true);
  }
}

async function loadRecentHistory() {
  try {
    historyItems = await searchHistory({
      text: "",
      maxResults: HISTORY_LIMIT,
      startTime: HISTORY_START_TIME,
    });
    updateRecentSites();
    return true;
  } catch (error) {
    showStatus(_("error.loadHistory", { error: error.message }), true);
    return false;
  }
}

async function loadHistory() {
  if (!await loadRecentHistory()) return false;
  try {
    await writeLocalValues({
      [HISTORY_REFRESH_STORAGE_KEY]: `${Date.now()}-${Math.random()}`,
    });
    return true;
  } catch (error) {
    showStatus(_("error.refreshHistory", { error: error.message }), true);
    return false;
  }
}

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
  getBlacklist: () => blacklist,
  getSiteGroupRules: () => siteGroupRules,
  showStatus,
  confirmAction,
  translate: _,
  formatDate,
  loadHistory,
});

const bookmarksFeature = createBookmarksFeature({ showStatus, _ });

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[BLACKLIST_STORAGE_KEY]) {
    blacklist = normalizeBlacklist(changes[BLACKLIST_STORAGE_KEY].newValue);
    renderBlacklistSummary();
    renderRecentSites();
  }
  if (areaName === "local" && changes[SITE_GROUP_RULES_STORAGE_KEY]) {
    try {
      siteGroupRules = normalizeSiteGroupRules(changes[SITE_GROUP_RULES_STORAGE_KEY].newValue);
      updateRecentSites();
    } catch (error) {
      showStatus(_("error.loadGroupRules", { error: error.message }), true);
    }
  }
});

document.addEventListener("pointerdown", (event) => {
  if (activeSiteActionsControl && !activeSiteActionsControl.contains(event.target)) {
    closeActiveSiteActionsMenu();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeActiveSiteActionsMenu();
});
confirmOkButton.addEventListener("click", () => finishConfirm(true));
confirmCancelButton.addEventListener("click", () => finishConfirm(false));
confirmDialog.addEventListener("cancel", (event) => {
  event.preventDefault();
  finishConfirm(false);
});
confirmDialog.addEventListener("click", (event) => {
  if (event.target === confirmDialog) finishConfirm(false);
});

document.querySelector("#open-dashboard").addEventListener("click", (event) => {
  event.preventDefault();
  chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
});
cleanupButton.addEventListener("click", cleanupFeature.cleanByTime);

await initializeLanguage(
  document.querySelector("#language-select"),
  () => {
    renderBlacklistSummary();
    renderRecentSites();
    // 语言切换后同步自定义下拉的触发器文案与选项文本
    for (const select of document.querySelectorAll("select")) refreshCustomSelect(select);
  },
  (error, operation) => showStatus(
    _(operation === "load" ? "error.loadLanguage" : "error.saveLanguage", { error: error.message }),
    true
  )
);

// 下拉控件升级为自定义选择器：需在 i18n 填充选项文本之后执行，否则菜单为空
for (const select of document.querySelectorAll("select")) enhanceSelect(select);

await Promise.all([loadBlacklist(), loadSiteGroupRules()]);
await loadRecentHistory();

import {
  HISTORY_LIMIT,
  grouped,
  hostFor,
  matchingBlacklistRule,
  rangeStart,
  webHostFor,
} from "../core/domain.js";
import { deleteHistoryUrl, searchHistory } from "../core/chrome-api.js";

export function itemsToDeleteForGroup(group, preserveLatest) {
  if (!preserveLatest) return group.entries;
  const newestByHost = new Map();
  for (const item of group.entries) {
    const host = hostFor(item.url);
    if (!newestByHost.has(host)) newestByHost.set(host, item);
  }
  return group.entries.filter((item) => newestByHost.get(hostFor(item.url)) !== item);
}

export function groupHasMultipleEntriesForSite(group) {
  const counts = new Map();
  for (const item of group.entries) {
    const host = hostFor(item.url);
    counts.set(host, (counts.get(host) || 0) + 1);
    if (counts.get(host) > 1) return true;
  }
  return false;
}

export function filterItemsByBlacklist(items, blacklist) {
  return items.filter((item) => {
    const hostname = webHostFor(item.url);
    return hostname && (
      matchingBlacklistRule(hostname, blacklist) ||
      matchingBlacklistRule(hostFor(item.url), blacklist)
    );
  });
}

export function createCleanupFeature({
  cleanupButton,
  cleanupRange,
  cleanupListOnly,
  keepLatest,
  confirmKeepLatestOption,
  confirmKeepLatest,
  confirmTimeRangeOption,
  confirmTimeRange,
  getBlacklist,
  getSiteGroupRules,
  showStatus,
  confirmAction,
  confirmMessage,
  translate,
  formatDate,
  loadHistory,
}) {
  async function deleteItems(items) {
    const urls = [...new Set(items.map((item) => item.url))];
    const failures = [];
    for (let index = 0; index < urls.length; index += 50) {
      const batch = urls.slice(index, index + 50);
      const results = await Promise.allSettled(batch.map(deleteHistoryUrl));
      for (const result of results) {
        if (result.status === "rejected") failures.push(result.reason);
      }
    }
    const refreshed = await loadHistory();
    if (!refreshed) throw new Error(translate("cleanup.refreshFailed"));
    if (failures.length) {
      throw new Error(translate("cleanup.deleteFailed", {
        count: failures.length,
        error: failures[0].message,
      }));
    }
  }

  // 确认弹窗内的“保留最新”复选框：显示并设置默认勾选与文案
  function showConfirmKeepLatest(checked, messageKey) {
    if (!confirmKeepLatestOption || !confirmKeepLatest) return false;
    confirmKeepLatest.checked = checked;
    const text = confirmKeepLatestOption.querySelector("span[data-i18n]");
    if (text) text.textContent = translate(messageKey);
    confirmKeepLatestOption.hidden = false;
    return true;
  }

  function hideConfirmKeepLatest() {
    if (confirmKeepLatestOption) confirmKeepLatestOption.hidden = true;
  }

  // 确认弹窗内的时间范围选择：默认全部历史，逻辑与快速清理一致
  function showConfirmTimeRange() {
    if (!confirmTimeRangeOption || !confirmTimeRange) return false;
    confirmTimeRange.value = "all";
    confirmTimeRangeOption.hidden = false;
    return true;
  }

  function hideConfirmTimeRange() {
    if (confirmTimeRangeOption) confirmTimeRangeOption.hidden = true;
  }

  function filterEntriesByRange(entries) {
    if (!confirmTimeRangeOption || confirmTimeRangeOption.hidden) return entries;
    const start = rangeStart(confirmTimeRange.value);
    if (!start) return entries;
    return entries.filter((item) => (item.lastVisitTime || 0) >= start);
  }

  // 扁平记录列表的“每站保留最新”：按主机保留最新一条
  function keepLatestForItems(items) {
    const newestByHost = new Map();
    for (const item of items) {
      const host = hostFor(item.url);
      if (!newestByHost.has(host)) newestByHost.set(host, item);
    }
    return items.filter((item) => newestByHost.get(hostFor(item.url)) !== item);
  }

  // 确认文案随时间范围与“保留最新”的选择动态刷新：recompute 按当前控件状态返回最新参数
  let confirmContext = null;

  function refreshConfirmMessage() {
    if (!confirmContext || !confirmMessage) return;
    confirmMessage.textContent = translate(confirmContext.key, {
      ...confirmContext.params,
      ...confirmContext.recompute(),
    });
  }

  if (confirmTimeRange) confirmTimeRange.addEventListener("change", refreshConfirmMessage);
  if (confirmKeepLatest) confirmKeepLatest.addEventListener("change", refreshConfirmMessage);

  async function cleanGroup(group, preserveLatest, scope = "website") {
    if (!group.entries.length) return;
    const showKeepLatest = showConfirmKeepLatest(
      preserveLatest,
      scope === "group" ? "history.keepLatestPerSite" : "history.keepLatest"
    );
    showConfirmTimeRange();
    const scopedEntries = filterEntriesByRange(group.entries);
    const itemsToDelete = itemsToDeleteForGroup({ ...group, entries: scopedEntries }, preserveLatest);
    if (!itemsToDelete.length) {
      hideConfirmKeepLatest();
      hideConfirmTimeRange();
      showStatus(translate("cleanup.noHistoryInRange"));
      return;
    }
    const action = preserveLatest
      ? scope === "group"
        ? translate("cleanup.keepLatestGroupAction")
        : translate("cleanup.keepLatestWebsiteAction")
      : scope === "group"
        ? translate("cleanup.cleanAllGroupAction")
        : translate("cleanup.cleanAllWebsiteAction");
    const scopeLabel = translate(scope === "group" ? "common.group" : "common.website");
    // 确认文案随时间范围/保留最新勾选动态刷新（含待删除条数与操作描述）
    confirmContext = {
      key: "cleanup.confirmGroupCleanup",
      params: { label: group.label, scope: scopeLabel },
      recompute: () => {
        const keep = showKeepLatest && confirmKeepLatest.checked;
        const entries = filterEntriesByRange(group.entries);
        const items = itemsToDeleteForGroup({ ...group, entries }, keep);
        return {
          action: translate(keep
            ? scope === "group" ? "cleanup.keepLatestGroupAction" : "cleanup.keepLatestWebsiteAction"
            : scope === "group" ? "cleanup.cleanAllGroupAction" : "cleanup.cleanAllWebsiteAction"),
          count: items.length,
        };
      },
    };
    const approved = confirmAction(
      "cleanup.confirmGroupCleanup",
      { action, label: group.label, count: itemsToDelete.length, scope: scopeLabel }
    );
    refreshConfirmMessage();
    const result = await approved;
    const keepLatest = showKeepLatest && confirmKeepLatest.checked;
    confirmContext = null;
    hideConfirmKeepLatest();
    hideConfirmTimeRange();
    if (!result) return;
    const finalEntries = filterEntriesByRange(group.entries);
    const finalItems = itemsToDeleteForGroup({ ...group, entries: finalEntries }, keepLatest);
    if (!finalItems.length) {
      showStatus(translate("cleanup.noHistoryInRange"));
      return;
    }
    try {
      await deleteItems(finalItems);
      showStatus(translate("cleanup.cleanedScope", {
        label: group.label,
        scope: translate(scope === "group" ? "common.group" : "common.website"),
        count: new Set(finalItems.map((item) => item.url)).size,
      }));
    } catch (error) {
      showStatus(translate("cleanup.failed", { error: error.message }), true);
    }
  }

  async function cleanSiteOlderThan(site, daysValue) {
    const days = Number(daysValue);
    if (!Number.isInteger(days) || days < 1 || days > 36500) {
      showStatus(translate("cleanup.invalidDays"), true);
      return;
    }
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const itemsToDelete = site.entries.filter((item) =>
      Number.isFinite(item.lastVisitTime) && item.lastVisitTime < cutoff
    );
    const urls = [...new Set(itemsToDelete.map((item) => item.url))];
    if (!urls.length) {
      showStatus(translate("cleanup.noInactiveUrls", { site: site.label, days }));
      return;
    }
    if (!await confirmAction(
      "cleanup.confirmAgeCleanup",
      { site: site.label, days, date: formatDate(cutoff), count: urls.length }
    )) return;
    try {
      await deleteItems(itemsToDelete);
      showStatus(translate("cleanup.cleanedAgeCleanup", {
        site: site.label,
        days,
        count: urls.length,
      }));
    } catch (error) {
      showStatus(translate("cleanup.failed", { error: error.message }), true);
    }
  }

  // 选择模式批量清除：删除所选网站的历史；确认弹窗内提供时间范围与“每站保留最新”选项。
  async function cleanSites(sites) {
    const items = sites.flatMap((site) => site.entries);
    const urlCount = new Set(items.map((item) => item.url)).size;
    if (!sites.length || !urlCount) return false;
    const showKeepLatest = showConfirmKeepLatest(false, "history.keepLatestPerSite");
    showConfirmTimeRange();
    // 确认文案随时间范围/保留最新勾选动态刷新（urls 为按当前条件计算的待删除网址数）
    confirmContext = {
      key: "cleanup.confirmSitesCleanup",
      params: { count: sites.length },
      recompute: () => {
        const keep = showKeepLatest && confirmKeepLatest.checked;
        const range = filterEntriesByRange(items);
        const itemsToDelete = keep ? keepLatestForItems(range) : range;
        return { urls: new Set(itemsToDelete.map((item) => item.url)).size };
      },
    };
    const approved = confirmAction(
      "cleanup.confirmSitesCleanup",
      { count: sites.length, urls: urlCount }
    );
    refreshConfirmMessage();
    const result = await approved;
    const keepLatestPerSite = showKeepLatest && confirmKeepLatest.checked;
    confirmContext = null;
    hideConfirmKeepLatest();
    hideConfirmTimeRange();
    if (!result) return false;
    const rangeItems = filterEntriesByRange(items);
    const itemsToDelete = keepLatestPerSite ? keepLatestForItems(rangeItems) : rangeItems;
    const deletedUrls = new Set(itemsToDelete.map((item) => item.url)).size;
    if (!itemsToDelete.length) {
      showStatus(translate("cleanup.noHistoryInRange"));
      return true;
    }
    try {
      await deleteItems(itemsToDelete);
      showStatus(translate("cleanup.cleanedSites", {
        count: sites.length,
        urls: deletedUrls,
      }));
      return true;
    } catch (error) {
      showStatus(translate("cleanup.failed", { error: error.message }), true);
      return false;
    }
  }

  // 选择模式批量清理分组：合并所选分组的记录，确认弹窗列出各分组名称并提供时间范围与“每站保留最新”选项。
  async function cleanGroups(groups) {
    const items = groups.flatMap((group) => group.entries);
    const urlCount = new Set(items.map((item) => item.url)).size;
    if (!groups.length || !urlCount) return false;
    const showKeepLatest = showConfirmKeepLatest(false, "history.keepLatestPerSite");
    showConfirmTimeRange();
    const groupLabels = groups.map((group) => group.label).join("、");
    // 确认文案随时间范围/保留最新勾选动态刷新（urls 为按当前条件计算的待删除网址数）
    confirmContext = {
      key: "cleanup.confirmGroupsCleanup",
      params: { groups: groupLabels },
      recompute: () => {
        const keep = showKeepLatest && confirmKeepLatest.checked;
        const range = filterEntriesByRange(items);
        const itemsToDelete = keep ? keepLatestForItems(range) : range;
        return { urls: new Set(itemsToDelete.map((item) => item.url)).size };
      },
    };
    const approved = confirmAction(
      "cleanup.confirmGroupsCleanup",
      { groups: groupLabels, urls: urlCount }
    );
    refreshConfirmMessage();
    const result = await approved;
    const keepLatestPerSite = showKeepLatest && confirmKeepLatest.checked;
    confirmContext = null;
    hideConfirmKeepLatest();
    hideConfirmTimeRange();
    if (!result) return false;
    const rangeItems = filterEntriesByRange(items);
    const itemsToDelete = keepLatestPerSite ? keepLatestForItems(rangeItems) : rangeItems;
    const deletedUrls = new Set(itemsToDelete.map((item) => item.url)).size;
    if (!itemsToDelete.length) {
      showStatus(translate("cleanup.noHistoryInRange"));
      return true;
    }
    try {
      await deleteItems(itemsToDelete);
      showStatus(translate("cleanup.cleanedGroups", {
        groups: groups.map((group) => group.label).join("、"),
        urls: deletedUrls,
      }));
      return true;
    } catch (error) {
      showStatus(translate("cleanup.failed", { error: error.message }), true);
      return false;
    }
  }

  async function removeOne(item, host) {
    if (!await confirmAction(
      "cleanup.confirmRemoveOne",
      { host, url: item.url }
    )) return;
    try {
      await deleteHistoryUrl(item.url);
      if (!await loadHistory()) {
        throw new Error(translate("cleanup.refreshFailed"));
      }
      showStatus(translate("cleanup.deletedUrl"));
    } catch (error) {
      showStatus(translate("cleanup.deleteOneFailed", { error: error.message }), true);
    }
  }

  async function cleanByTime() {
    cleanupButton.disabled = true;
    try {
      const listOnly = cleanupListOnly?.checked === true;
      const blacklist = getBlacklist();
      if (listOnly && !blacklist.size) {
        showStatus(translate("cleanup.emptyList"));
        return;
      }

      const startTime = rangeStart(cleanupRange.value);
      const rangeMatches = await searchHistory({
        text: "",
        startTime,
        maxResults: HISTORY_LIMIT,
      });
      const matches = listOnly
        ? filterItemsByBlacklist(rangeMatches, blacklist)
        : rangeMatches;
      if (!matches.length) {
        showStatus(translate(listOnly
          ? "cleanup.noListHistoryInRange"
          : "cleanup.noHistoryInRange"));
        return;
      }

      const groupedMatches = grouped(matches, getSiteGroupRules());
      const itemsToDelete = [];
      for (const group of groupedMatches) {
        itemsToDelete.push(...itemsToDeleteForGroup(group, keepLatest.checked));
      }
      const retainedCount = matches.length - itemsToDelete.length;
      if (!itemsToDelete.length) {
        showStatus(translate("cleanup.noChanges", { count: matches.length }));
        return;
      }

      const rangeLabel = cleanupRange.selectedOptions[0].textContent;
      const scope = listOnly
        ? translate("cleanup.listScope", { range: rangeLabel })
        : rangeLabel;
      const keepNotice = keepLatest.checked
        ? translate("cleanup.keepLatestNotice", { count: retainedCount })
        : translate("cleanup.removeAllNotice");
      const approved = await confirmAction(
        "cleanup.confirmTimeRange",
        {
          scope,
          count: itemsToDelete.length,
          keepNotice,
          urlNotice: translate("cleanup.urlDeletionNotice"),
        }
      );
      if (!approved) return;
      await deleteItems(itemsToDelete);
      showStatus(translate("cleanup.completedTimeRange", {
        scope,
        deletedCount: itemsToDelete.length,
        retainedNotice: keepLatest.checked
          ? translate("cleanup.retainedCount", { count: retainedCount })
          : "",
      }));
    } catch (error) {
      showStatus(translate("cleanup.timeRangeFailed", { error: error.message }), true);
    } finally {
      cleanupButton.disabled = false;
    }
  }

  return { cleanGroup, cleanGroups, cleanSites, cleanSiteOlderThan, cleanByTime, removeOne };
}

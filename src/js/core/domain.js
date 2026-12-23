import { _ } from "../i18n/index.js";

export const HISTORY_LIMIT = 50000;
// 全量历史查询的追溯起点（epoch 毫秒）。chrome.history.search 不传 startTime 时默认只回溯 24 小时，
// 必须显式传 0 才能读取全部历史；调整追溯范围只改这一处。
export const HISTORY_START_TIME = 0;
export const DAY_MS = 24 * 60 * 60 * 1000;

export function rangeStart(value) {
  if (value === "all") return HISTORY_START_TIME;
  return Date.now() - Number(value) * DAY_MS;
}

export function hostFor(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return _("history.otherPages");
  }
  if (parsed.protocol === "file:") return _("history.localFiles");
  if (["http:", "https:"].includes(parsed.protocol)) {
    const hostname = parsed.hostname.toLowerCase();
    return hostname.startsWith("www.") ? hostname.slice(4) : hostname || _("history.localFiles");
  }
  // 浏览器内部页面（chrome://*、chrome-extension://*、about:* 等）
  // 不按页面名/扩展 ID 拆分，默认聚合为同一个站点卡片
  return _("history.internalPages");
}

export function webHostFor(url) {
  try {
    const parsed = new URL(url);
    return ["http:", "https:"].includes(parsed.protocol) ? parsed.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function normalizeDomainPattern(value) {
  const raw = value.trim().toLowerCase()
    .replace(/^https?:\/\//, "")
    .split(/[/?#]/, 1)[0];
  if (!raw || !/^[\p{L}\p{N}*.-]+$/u.test(raw)) {
    throw new Error(_("domain.invalidRule"));
  }

  let marker = "wildcardmarker";
  while (raw.includes(marker)) marker += "x";
  try {
    const hostname = new URL(`http://${raw.replace(/\*/g, marker)}`).hostname;
    const pattern = hostname.replaceAll(marker, "*").replace(/\.$/, "");
    if (!pattern || pattern.startsWith(".") || pattern.endsWith(".")) {
      throw new Error(_("domain.invalidFormat"));
    }
    return pattern;
  } catch {
    throw new Error(_("domain.invalidRule"));
  }
}

export function parseSiteGroupRule(value) {
  const raw = value.trim();
  const openIndex = raw.indexOf("[");
  const closeIndex = raw.indexOf("]");
  if (openIndex === -1 && closeIndex === -1) {
    return { pattern: normalizeDomainPattern(raw), exclusions: [] };
  }
  if (openIndex <= 0 || closeIndex !== raw.length - 1 ||
      raw.indexOf("[", openIndex + 1) !== -1 || raw.indexOf("]", closeIndex + 1) !== -1) {
    throw new Error(_("groups.invalidRuleSyntax"));
  }
  const exclusionParts = raw.slice(openIndex + 1, closeIndex).split(/[,;\s]+/);
  if (!exclusionParts.length || exclusionParts.some((part) => !part)) {
    throw new Error(_("groups.emptyExclusions"));
  }
  return {
    pattern: normalizeDomainPattern(raw.slice(0, openIndex)),
    exclusions: [...new Set(exclusionParts.map(normalizeDomainPattern))],
  };
}

export function normalizeSiteGroupRule(value) {
  const { pattern, exclusions } = parseSiteGroupRule(value);
  return exclusions.length ? `${pattern}[${exclusions.join(",")}]` : pattern;
}

export function parseSiteGroupRuleInput(value) {
  const expressions = [];
  let current = "";
  let inExclusions = false;
  for (const character of value) {
    if (character === "[") {
      if (inExclusions) throw new Error(_("groups.invalidRuleSyntax"));
      inExclusions = true;
      current += character;
    } else if (character === "]") {
      if (!inExclusions) throw new Error(_("groups.invalidRuleSyntax"));
      inExclusions = false;
      current += character;
    } else if (!inExclusions && /[,;\s]/.test(character)) {
      if (current.trim()) expressions.push(current.trim());
      current = "";
    } else {
      current += character;
    }
  }
  if (inExclusions) throw new Error(_("groups.invalidRuleSyntax"));
  if (current.trim()) expressions.push(current.trim());
  return [...new Set(expressions.map(normalizeSiteGroupRule))];
}

export function domainPatternRegex(pattern) {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`, "i");
}

export function matchesDomainPattern(pattern, hostname) {
  return domainPatternRegex(pattern).test(hostname);
}

export function matchingBlacklistRule(hostname, blacklist) {
  return [...blacklist].find((pattern) => matchesDomainPattern(pattern, hostname));
}

export function siteGroupForHostnames(hostnames, siteGroupRules) {
  const candidates = new Set();
  for (const hostname of hostnames) {
    if (!hostname) continue;
    candidates.add(hostname);
    candidates.add(hostname.startsWith("www.") ? hostname.slice(4) : hostname);
  }
  const matches = siteGroupRules.flatMap((group, groupIndex) =>
    group.patterns.map((rule) => {
      const { pattern, exclusions } = parseSiteGroupRule(rule);
      return {
        alias: group.alias,
        regex: domainPatternRegex(pattern),
        exclusionRegexes: exclusions.map(domainPatternRegex),
        specificity: pattern.includes("*")
          ? pattern.replaceAll("*", "").length
          : 1_000_000 + pattern.length,
        groupIndex,
      };
    })
  ).filter(({ regex, exclusionRegexes }) =>
    [...candidates].some((hostname) =>
      regex.test(hostname) && !exclusionRegexes.some((exclusion) => exclusion.test(hostname))
    )
  );
  matches.sort((a, b) => b.specificity - a.specificity || a.groupIndex - b.groupIndex);
  return matches[0] || null;
}

export function grouped(items, siteGroupRules) {
  const result = new Map();
  for (const item of items) {
    const host = hostFor(item.url);
    if (!result.has(host)) {
      result.set(host, {
        key: host,
        host,
        label: host,
        entries: [],
        hostnames: new Set(),
        hosts: [host],
        groupAlias: null,
      });
    }
    const group = result.get(host);
    group.entries.push(item);
    const hostname = webHostFor(item.url);
    if (hostname) group.hostnames.add(hostname);
  }
  for (const group of result.values()) {
    group.entries.sort((a, b) => (b.lastVisitTime || 0) - (a.lastVisitTime || 0));
    group.hostnames = [...group.hostnames];
    group.groupAlias = siteGroupForHostnames(group.hostnames, siteGroupRules)?.alias || null;
  }
  return [...result.values()].sort((a, b) =>
    (b.entries[0]?.lastVisitTime || 0) - (a.entries[0]?.lastVisitTime || 0)
  );
}

export function groupedSitesForView(sites, siteGroupRules, unassignedLabel = _("groups.unassigned")) {
  const groups = new Map(siteGroupRules.map((group) => [
    `alias:${group.alias.toLocaleLowerCase()}`,
    { key: `alias:${group.alias.toLocaleLowerCase()}`, label: group.alias, patterns: group.patterns, sites: [] },
  ]));
  const unassigned = { key: "other", label: unassignedLabel, patterns: [], sites: [] };
  for (const site of sites) {
    if (site.groupAlias) {
      groups.get(`alias:${site.groupAlias.toLocaleLowerCase()}`)?.sites.push(site);
    } else {
      unassigned.sites.push(site);
    }
  }
  const configuredGroups = [...groups.values()];
  if (unassigned.sites.length || !configuredGroups.length) configuredGroups.push(unassigned);
  return configuredGroups;
}

export function searchTextForPattern(pattern) {
  return pattern.split("*").sort((left, right) => right.length - left.length)[0];
}

export function safeUrl(url) {
  try {
    const parsed = new URL(url);
    return ["http:", "https:", "file:"].includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

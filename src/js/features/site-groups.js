import { readLocalValue, writeLocalValues } from "../core/chrome-api.js";
import {
  matchesDomainPattern,
  normalizeDomainPattern,
  normalizeSiteGroupRule,
  parseSiteGroupRule,
  parseSiteGroupRuleInput,
} from "../core/domain.js";
import { _, translatePage } from "../i18n/index.js";

export const SITE_GROUP_RULES_STORAGE_KEY = "historySiteGroupRules";
export const SITE_GROUP_COLOR_PRESETS = [
  "#4f7f58",
  "#4d6f9e",
  "#a46b3c",
  "#825b9a",
  "#b24f55",
  "#3e8790",
  "#9a833a",
];

export function getQuickGroupAlias(host, rules) {
  const aliases = new Set(rules.map((group) => group.alias.toLocaleLowerCase()));
  const baseAlias = normalizeDomainPattern(host);
  if (!aliases.has(baseAlias.toLocaleLowerCase())) return baseAlias;
  for (let suffix = 2; ; suffix += 1) {
    const alias = `${baseAlias} (${suffix})`;
    if (!aliases.has(alias.toLocaleLowerCase())) return alias;
  }
}

export function normalizeSiteGroupRules(saved) {
  if (saved == null) return [];
  if (!Array.isArray(saved)) throw new Error(_("groups.invalidData"));
  const groups = [];
  for (const entry of saved) {
    if (!entry || typeof entry.alias !== "string" || !Array.isArray(entry.patterns)) {
      throw new Error(_("groups.invalidData"));
    }
    const alias = entry.alias.trim();
    if (!alias || !entry.patterns.length) throw new Error(_("groups.emptyAliasOrRules"));
    const patterns = [...new Set(entry.patterns.map(normalizeSiteGroupRule))];
    const existing = groups.find((group) => group.alias.toLocaleLowerCase() === alias.toLocaleLowerCase());
    if (existing) existing.patterns = [...new Set([...existing.patterns, ...patterns])];
    else {
      if (entry.color !== undefined &&
          (typeof entry.color !== "string" || !/^#[\da-f]{6}$/i.test(entry.color))) {
        throw new Error(_("groups.invalidColor"));
      }
      const color = entry.color
        ? entry.color.toLowerCase()
        : SITE_GROUP_COLOR_PRESETS[groups.length % SITE_GROUP_COLOR_PRESETS.length];
      groups.push({ alias, patterns, color });
    }
  }
  return groups;
}

export function addWebsiteToGroupRules(rules, host, alias) {
  const targetGroup = rules.find((group) =>
    group.alias.toLocaleLowerCase() === alias.toLocaleLowerCase()
  );
  if (!targetGroup) throw new Error(_("groups.missingGroup", { group: alias }));

  const normalizedHost = normalizeDomainPattern(host);
  const hasExactRule = targetGroup.patterns.some((rule) => {
    const parsed = parseSiteGroupRule(rule);
    return parsed.pattern === normalizedHost &&
      !parsed.exclusions.some((pattern) => matchesDomainPattern(pattern, normalizedHost));
  });
  const nextRules = rules
    .map((group) => {
      let patterns = group === targetGroup
        ? group.patterns
        : group.patterns.filter((rule) => parseSiteGroupRule(rule).pattern !== normalizedHost);
      if (group === targetGroup && !hasExactRule) {
        patterns = [...patterns, normalizedHost];
      }
      return { ...group, patterns };
    })
    .filter((group) => group.patterns.length);
  return { rules: nextRules, alias: targetGroup.alias, host: normalizedHost };
}

export function createQuickSiteGroupRules(rules, site) {
  if (!site.hostnames.length) return null;
  const pattern = normalizeDomainPattern(site.host);
  const alias = getQuickGroupAlias(pattern, rules);
  const nextRules = rules
    .map((group) => ({
      ...group,
      patterns: group.patterns.filter((entry) => parseSiteGroupRule(entry).pattern !== pattern),
    }))
    .filter((group) => group.patterns.length);
  nextRules.push({
    alias,
    patterns: [pattern],
    color: SITE_GROUP_COLOR_PRESETS[rules.length % SITE_GROUP_COLOR_PRESETS.length],
  });
  return { rules: nextRules, alias, host: pattern };
}

export function createSiteGroupsFeature({
  form,
  aliasInput,
  colorOptions,
  customColorInput,
  ruleInput,
  ruleListElement,
  addRuleButton,
  cancelRuleEditButton,
  copyRulesButton,
  editor,
  editorTitle,
  submitButton,
  cancelButton,
  showStatus,
  confirmAction,
  applyGroupColor,
  onRulesChanged,
  onGroupCreated,
  onSaved,
  onEditorClosed,
}) {
  let rules = [];
  let editingAlias = null;
  // 快速分组模式：表单允许覆盖其他分组的同名主机规则（冲突主机统一并入目标分组）
  let quickCreateMode = false;
  let draftPatterns = [];
  let editingRuleIndex = null;
  let draftColor = SITE_GROUP_COLOR_PRESETS[0];

  function renderColorOptions() {
    colorOptions.replaceChildren();
    SITE_GROUP_COLOR_PRESETS.forEach((color, index) => {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "site-group-color-option";
      option.style.backgroundColor = color;
      option.title = _("groups.recommendedColor", { number: index + 1 });
      option.setAttribute("aria-label", option.title);
      option.setAttribute("aria-pressed", String(draftColor === color));
      option.classList.toggle("is-selected", draftColor === color);
      option.addEventListener("click", () => {
        draftColor = color;
        customColorInput.value = color;
        renderColorOptions();
      });
      colorOptions.append(option);
    });
    customColorInput.value = draftColor;
    // 编辑器卡片实时跟随所选颜色；新建时初始值即推荐颜色
    applyGroupColor?.(editor, draftColor);
  }

  function renderRules() {
    ruleListElement.replaceChildren();
    draftPatterns.forEach((rule, index) => {
      const chip = document.createElement("div");
      chip.className = "site-group-rule-chip";
      const text = document.createElement("button");
      text.type = "button";
      text.className = "site-group-rule-text";
      text.textContent = rule;
      text.title = rule;
      text.dataset.noI18n = "";
      text.addEventListener("click", () => beginRuleEdit(index));
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "site-group-rule-edit";
      edit.textContent = "✎";
      edit.title = _("groups.editRule", { rule });
      edit.setAttribute("aria-label", edit.title);
      edit.addEventListener("click", () => beginRuleEdit(index));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "site-group-rule-remove";
      remove.textContent = "×";
      remove.title = _("groups.deleteRule", { rule });
      remove.setAttribute("aria-label", remove.title);
      remove.addEventListener("click", () => removeRule(index));
      chip.append(text, edit, remove);
      ruleListElement.append(chip);
    });

    if (!draftPatterns.length) {
      const empty = document.createElement("span");
      empty.className = "site-group-rules-empty";
      empty.textContent = _("groups.emptyRules");
      ruleListElement.append(empty);
    }

    copyRulesButton.disabled = draftPatterns.length === 0;
    cancelRuleEditButton.hidden = editingRuleIndex === null;
    addRuleButton.textContent = editingRuleIndex === null ? "+" : "✓";
    addRuleButton.title = _(editingRuleIndex === null ? "groups.addRule" : "groups.saveRule");
    addRuleButton.setAttribute("aria-label", addRuleButton.title);
  }

  function beginRuleEdit(index) {
    editingRuleIndex = index;
    ruleInput.value = draftPatterns[index];
    renderRules();
    ruleInput.focus();
  }

  function cancelRuleEdit() {
    editingRuleIndex = null;
    ruleInput.value = "";
    renderRules();
  }

  function removeRule(index) {
    draftPatterns = draftPatterns.filter((_rule, ruleIndex) => ruleIndex !== index);
    if (editingRuleIndex === index) {
      editingRuleIndex = null;
      ruleInput.value = "";
    } else if (editingRuleIndex !== null && index < editingRuleIndex) {
      editingRuleIndex -= 1;
    }
    renderRules();
  }

  function applyRuleInput() {
    try {
      const nextPatterns = parseSiteGroupRuleInput(ruleInput.value);
      if (!nextPatterns.length) throw new Error(_("groups.enterRule"));
      if (editingRuleIndex !== null) {
        if (nextPatterns.length !== 1) throw new Error(_("groups.editOneRule"));
        if (draftPatterns.some((rule, index) => index !== editingRuleIndex && rule === nextPatterns[0])) {
          throw new Error(_("groups.duplicateRule"));
        }
        draftPatterns[editingRuleIndex] = nextPatterns[0];
      } else {
        draftPatterns = [...new Set([...draftPatterns, ...nextPatterns])];
      }
      editingRuleIndex = null;
      ruleInput.value = "";
      renderRules();
    } catch (error) {
      showStatus(error.message, true);
    }
  }

  async function copyRules() {
    if (!draftPatterns.length) return;
    try {
      await navigator.clipboard.writeText(draftPatterns.join("\n"));
      showStatus(_("groups.rulesCopied"));
    } catch (error) {
      showStatus(_("groups.copyRulesFailed", { error: error.message }), true);
    }
  }

  function beginCreate() {
    editingAlias = null;
    quickCreateMode = false;
    aliasInput.value = "";
    draftPatterns = [];
    editingRuleIndex = null;
    draftColor = SITE_GROUP_COLOR_PRESETS[rules.length % SITE_GROUP_COLOR_PRESETS.length];
    ruleInput.value = "";
    editorTitle.dataset.i18n = "groups.create";
    editorTitle.textContent = _("groups.create");
    submitButton.dataset.i18n = "common.confirm";
    submitButton.textContent = _("common.confirm");
    renderRules();
    renderColorOptions();
    editor.hidden = false;
    translatePage(editor);
    aliasInput.focus();
  }

  // 快速分组：以所选网站主机名预填创建表单，保存即“新建分组并批量加入”；
  // 分组名预填推荐值（首个网站域名，重名时自动加序号）
  function beginQuickCreate(patterns) {
    beginCreate();
    quickCreateMode = true;
    draftPatterns = [...new Set(patterns.map(normalizeDomainPattern))];
    aliasInput.value = getQuickGroupAlias(draftPatterns[0], rules);
    editorTitle.dataset.i18n = "selection.quickGroup";
    editorTitle.textContent = _("selection.quickGroup");
    renderRules();
  }

  function beginEdit(alias) {
    const group = rules.find((entry) => entry.alias.toLocaleLowerCase() === alias.toLocaleLowerCase());
    if (!group) {
      showStatus(_("groups.missingGroup", { group: alias }), true);
      return;
    }
    editingAlias = group.alias;
    quickCreateMode = false;
    aliasInput.value = group.alias;
    draftPatterns = [...group.patterns];
    editingRuleIndex = null;
    draftColor = group.color;
    ruleInput.value = "";
    editorTitle.dataset.i18n = "groups.edit";
    editorTitle.textContent = _("groups.edit");
    submitButton.dataset.i18n = "common.confirm";
    submitButton.textContent = _("common.confirm");
    renderRules();
    renderColorOptions();
    editor.hidden = false;
    translatePage(editor);
    editor.scrollIntoView({ behavior: "smooth", block: "nearest" });
    aliasInput.focus();
  }

  function cancelEdit() {
    editingAlias = null;
    quickCreateMode = false;
    aliasInput.value = "";
    draftPatterns = [];
    editingRuleIndex = null;
    draftColor = SITE_GROUP_COLOR_PRESETS[0];
    ruleInput.value = "";
    renderRules();
    editor.hidden = true;
    onEditorClosed?.();
  }

  async function load() {
    try {
      const saved = await readLocalValue(SITE_GROUP_RULES_STORAGE_KEY);
      rules = normalizeSiteGroupRules(saved);
      onRulesChanged(rules);
    } catch (error) {
      showStatus(_("error.loadGroupRules", { error: error.message }), true);
    }
  }

  async function saveRules(nextRules, message) {
    const previous = rules;
    rules = nextRules;
    try {
      await writeLocalValues({ [SITE_GROUP_RULES_STORAGE_KEY]: rules });
      onRulesChanged(rules);
      showStatus(message);
      return true;
    } catch (error) {
      // 保存失败时规则回退为原值，界面无需重渲染，保持编辑器展开以便修改
      rules = previous;
      showStatus(_("error.saveGroupRules", { error: error.message }), true);
      return false;
    }
  }

  async function removeGroup(alias) {
    const group = rules.find((entry) => entry.alias.toLocaleLowerCase() === alias.toLocaleLowerCase());
    if (!group) {
      showStatus(_("groups.missingGroup", { group: alias }), true);
      return;
    }
    const saved = await saveRules(
      rules.filter((entry) => entry !== group),
      _("groups.removedGroup", { group: group.alias })
    );
    if (saved && editingAlias?.toLocaleLowerCase() === group.alias.toLocaleLowerCase()) {
      cancelEdit();
    }
  }

  async function addWebsiteToGroup(host, alias) {
    try {
      const result = addWebsiteToGroupRules(rules, host, alias);
      await saveRules(result.rules, _("groups.addedToGroup", {
        host: result.host,
        group: result.alias,
      }));
    } catch (error) {
      showStatus(error.message, true);
    }
  }

  // 批量把多个网站加入同一分组；逐个复用单站加入逻辑以处理去重与冲突。
  async function addWebsitesToGroup(hosts, alias) {
    try {
      let nextRules = rules;
      const addedHosts = [];
      for (const host of hosts) {
        const result = addWebsiteToGroupRules(nextRules, host, alias);
        nextRules = result.rules;
        addedHosts.push(result.host);
      }
      if (!addedHosts.length) return false;
      await saveRules(nextRules, _("groups.addedManyToGroup", {
        count: addedHosts.length,
        group: alias,
      }));
      return true;
    } catch (error) {
      showStatus(error.message, true);
      return false;
    }
  }

  // 合并所选分组：规则去重并入第一个分组，保留第一个分组的颜色，删除其余分组。
  async function mergeGroups(aliases) {
    const ordered = aliases
      .map((alias) =>
        rules.find((group) => group.alias.toLocaleLowerCase() === alias.toLocaleLowerCase())
      )
      .filter(Boolean);
    const target = ordered[0];
    const others = ordered.slice(1);
    if (!target || !others.length) {
      showStatus(_("groups.mergeNeedTwo"), true);
      return false;
    }
    if (!await confirmAction("groups.mergeConfirm", {
      count: others.length,
      group: target.alias,
    })) return false;
    const mergedPatterns = [
      ...new Set([...target.patterns, ...others.flatMap((group) => group.patterns)]),
    ];
    const nextRules = rules
      .filter((group) => !others.includes(group))
      .map((group) => group === target ? { ...group, patterns: mergedPatterns } : group);
    return saveRules(
      nextRules,
      _("groups.mergedGroups", { count: others.length, group: target.alias })
    );
  }

  async function deleteGroups(aliases) {
    const lowerAliases = new Set(aliases.map((alias) => alias.toLocaleLowerCase()));
    const targets = rules.filter((group) => lowerAliases.has(group.alias.toLocaleLowerCase()));
    if (!targets.length) return false;
    if (!await confirmAction("groups.deleteGroupsConfirm", { count: targets.length })) return false;
    const nextRules = rules.filter((group) => !targets.includes(group));
    return saveRules(nextRules, _("groups.removedGroups", { count: targets.length }));
  }

  async function createQuickSiteGroup(site) {
    try {
      const result = createQuickSiteGroupRules(rules, site);
      if (!result) return;
      await saveRules(
        result.rules,
        _("groups.createdAndAdded", { group: result.alias, host: result.host })
      );
    } catch (error) {
      showStatus(error.message, true);
    }
  }

  cancelButton.addEventListener("click", cancelEdit);
  customColorInput.addEventListener("input", () => {
    draftColor = customColorInput.value.toLowerCase();
    renderColorOptions();
  });
  addRuleButton.addEventListener("click", applyRuleInput);
  cancelRuleEditButton.addEventListener("click", cancelRuleEdit);
  copyRulesButton.addEventListener("click", copyRules);
  ruleInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      applyRuleInput();
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const alias = aliasInput.value.trim();
    if (!alias) {
      showStatus(_("groups.enterAlias"), true);
      return;
    }
    try {
      if (!draftPatterns.length) throw new Error(_("groups.enterRule"));
      const patterns = [...draftPatterns];
      const editing = editingAlias
        ? rules.find((group) => group.alias.toLocaleLowerCase() === editingAlias.toLocaleLowerCase())
        : null;
      if (editingAlias && !editing) throw new Error(_("groups.missingGroup", { group: editingAlias }));
      const duplicateAlias = rules.find((group) =>
        group !== editing && group.alias.toLocaleLowerCase() === alias.toLocaleLowerCase()
      );
      if (editing && duplicateAlias) throw new Error(_("groups.duplicateAlias", { group: alias }));
      const existing = editing || rules.find((group) =>
        group.alias.toLocaleLowerCase() === alias.toLocaleLowerCase()
      );
      const otherGroup = rules.find((group) =>
        group !== existing && group.patterns.some((pattern) => patterns.includes(pattern))
      );
      // 快速分组允许覆盖：冲突主机统一并入目标分组，其余分组移除对应规则并清理空分组
      if (otherGroup && !quickCreateMode) throw new Error(_("groups.ruleInOtherGroup", { group: otherGroup.alias }));
      const stripConflicts = (group) => quickCreateMode && group !== existing
        ? { ...group, patterns: group.patterns.filter((rule) => !patterns.includes(rule)) }
        : group;
      const keepNonEmpty = (group) => !quickCreateMode || group.patterns.length;
      const nextRules = editing
        ? rules.map((group) => group === editing
          ? { ...group, alias, patterns, color: draftColor }
          : group)
        : existing
          ? rules.map((group) => group === existing
            ? { ...group, patterns: [...new Set([...group.patterns, ...patterns])] }
            : stripConflicts(group))
            .filter(keepNonEmpty)
          : [...rules.map(stripConflicts).filter(keepNonEmpty), { alias, patterns, color: draftColor }];
      const created = !editing && !existing;
      if (await saveRules(nextRules, _("groups.savedRules", { group: alias }))) {
        // 新建分组追加到列表尾部，通知视图跳转展示
        if (created) onGroupCreated?.(alias);
        onSaved?.(alias, created);
        cancelEdit();
      }
    } catch (error) {
      showStatus(error.message, true);
    }
  });

  return {
    addWebsiteToGroup,
    addWebsitesToGroup,
    beginCreate,
    beginEdit,
    beginQuickCreate,
    cancelEdit,
    createQuickSiteGroup,
    deleteGroups,
    load,
    mergeGroups,
    removeGroup,
    renderColorOptions,
    renderRules,
    get rules() {
      return rules;
    },
  };
}

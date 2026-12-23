import { readLocalValue, writeLocalValues } from "../core/chrome-api.js";
import enTree from "./locales/en.js";
import zhCnTree from "./locales/zh-CN.js";

const LANGUAGE_STORAGE_KEY = "historyManagerLanguage";
const FALLBACK_LOCALE = "en";

// 将嵌套目录展平为 "a.b.c" 形式的 Key，供 _() 与 data-i18n 查找。
function flattenMessages(tree, prefix = "", result = {}) {
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object") flattenMessages(value, path, result);
    else result[path] = value;
  }
  return result;
}

const catalogs = {
  en: flattenMessages(enTree),
  "zh-CN": flattenMessages(zhCnTree),
};
let activeLocale = FALLBACK_LOCALE;

// data-i18n-* 到目标属性的映射：data-i18n-placeholder → placeholder。
const I18N_ATTRIBUTE_TARGETS = ["placeholder", "title", "aria-label", "aria-description", "alt"];
const I18N_SELECTOR = [
  "[data-i18n]",
  ...I18N_ATTRIBUTE_TARGETS.map((attribute) => `[data-i18n-${attribute}]`),
].join(",");

function normalizeLocale(value) {
  return String(value || "").toLowerCase().startsWith("zh") ? "zh-CN" : FALLBACK_LOCALE;
}

export function getLocale() {
  return activeLocale;
}

export function _(key, params = {}) {
  const template = catalogs[activeLocale]?.[key] ?? catalogs[FALLBACK_LOCALE][key] ?? key;
  return template.replace(/\{\{(\w+)\}\}/g, (_placeholder, name) => String(params[name] ?? ""));
}

function translateElement(element) {
  const key = element.dataset.i18n;
  if (key) element.textContent = _(key);
  for (const attribute of I18N_ATTRIBUTE_TARGETS) {
    const attributeKey = element.dataset[`i18n${attribute.replace(/(^|-)([a-z])/g, (_m, _s, c) => c.toUpperCase())}`];
    if (attributeKey) element.setAttribute(attribute, _(attributeKey));
  }
}

// 将容器内所有标注 data-i18n 的元素按当前语言重译；动态 DOM 插入页面后也应调用。
export function translatePage(root = document) {
  const elements = root.matches?.(I18N_SELECTOR)
    ? [root, ...root.querySelectorAll(I18N_SELECTOR)]
    : [...root.querySelectorAll(I18N_SELECTOR)];
  for (const element of elements) translateElement(element);
  if (root === document) document.documentElement.lang = activeLocale;
}

export function applyLocale(locale) {
  activeLocale = normalizeLocale(locale);
  translatePage(document);
}

export async function initializeLanguage(select, onChange, onError) {
  let saved;
  try {
    saved = await readLocalValue(LANGUAGE_STORAGE_KEY);
  } catch (error) {
    onError?.(error, "load");
  }
  const detected = chrome.i18n?.getUILanguage?.() || navigator.language;
  activeLocale = ["zh-CN", "en"].includes(saved) ? saved : normalizeLocale(detected);
  if (select) select.value = activeLocale;
  translatePage(document);
  select?.addEventListener("change", async () => {
    const nextLocale = normalizeLocale(select.value);
    const previousLocale = activeLocale;
    activeLocale = nextLocale;
    try {
      await writeLocalValues({ [LANGUAGE_STORAGE_KEY]: nextLocale });
      translatePage(document);
      onChange?.();
    } catch (error) {
      activeLocale = previousLocale;
      select.value = previousLocale;
      translatePage(document);
      onError?.(error, "save");
    }
  });
}

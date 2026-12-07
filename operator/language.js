(function () {
  "use strict";

  const languages = ["en", "pt-BR", "es", "zh-Hans"];
  const storageKey = "holiday-rush-language";
  const attributes = ["aria-label", "title", "placeholder"];
  const messageMarker = "data-i18n-message";
  const marked = [
    "[data-i18n]", `[${messageMarker}]`, ...attributes.map((name) => `[data-i18n-${name}]`),
  ].join(",");
  const originals = new WeakMap();
  const liveMessages = new WeakMap();
  const page = globalThis.document;
  let language = readLanguage();

  function readLanguage() {
    try {
      const saved = globalThis.localStorage?.getItem(storageKey);
      if (languages.includes(saved)) return saved;
    } catch {
      // Browser settings can block storage. English is always available.
    }
    return "en";
  }

  function text(source, values) {
    const key = source.trim().replace(/\s+/g, " ");
    const messages = globalThis.HolidayRushMessages;
    const entry = messages && Object.hasOwn(messages, key) ? messages[key] : undefined;
    const translation = Array.isArray(entry) ? entry[languages.indexOf(language) - 1] : undefined;
    const sentence = typeof translation === "string" && translation ? translation : source;
    return values
      ? sentence.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (token, name) =>
        Object.hasOwn(values, name) ? String(values[name]) : token)
      : sentence;
  }

  function remember(element, name, value) {
    let saved = originals.get(element);
    if (!saved) {
      saved = new Map();
      originals.set(element, saved);
    }
    if (!saved.has(name)) saved.set(name, value);
    return saved.get(name);
  }

  function renderMessage(element, { source, values }) {
    const value = text(source, values);
    if (element.textContent !== value) element.textContent = value;
  }

  function message(element, source, values) {
    if (!element) return;
    const current = { source, values: values && { ...values } };
    liveMessages.set(element, current);
    if (!element.hasAttribute(messageMarker)) element.setAttribute(messageMarker, "");
    renderMessage(element, current);
  }

  function applyNode(element) {
    const live = liveMessages.get(element);
    if (live) {
      renderMessage(element, live);
    } else if (element.hasAttribute("data-i18n") && !element.childElementCount) {
      const original = remember(element, "text", element.textContent);
      const explicit = element.getAttribute("data-i18n");
      const translated = text(explicit || original);
      const value = explicit || translated === original
        ? translated
        : original.replace(/^(\s*)[\s\S]*?(\s*)$/, (_whole, start, end) => start + translated + end);
      if (element.textContent !== value) element.textContent = value;
    }

    for (const name of attributes) {
      const tag = `data-i18n-${name}`;
      if (!element.hasAttribute(tag)) continue;
      const original = remember(element, name, element.getAttribute(name));
      const source = element.getAttribute(tag) || original;
      if (source === null) continue;
      const value = text(source);
      if (element.getAttribute(name) !== value) element.setAttribute(name, value);
    }
  }

  function apply(root = page) {
    if (!root) return;
    if (root.matches?.(marked)) applyNode(root);
    for (const element of root.querySelectorAll(marked)) applyNode(element);
  }

  function updatePage() {
    if (!page) return;
    page.documentElement.lang = language;
    const select = page.getElementById("operator-language");
    if (select) select.value = language;
    apply();
  }

  function setLanguage(next) {
    if (!languages.includes(next)) return false;
    const previousLanguage = language;
    language = next;
    try {
      globalThis.localStorage?.setItem(storageKey, language);
    } catch {
      // The operator can still change the language for this page.
    }
    updatePage();
    if (page && previousLanguage !== language) {
      page.dispatchEvent(new CustomEvent("holidayrush:languagechange", {
        detail: { language, previousLanguage },
      }));
    }
    return true;
  }

  globalThis.HolidayRushLanguage = {
    text,
    message,
    apply,
    setLanguage,
    getLanguage: () => language,
  };

  if (!page) return;
  page.documentElement.lang = language;
  page.addEventListener("change", (event) => {
    if (event.target.id === "operator-language") setLanguage(event.target.value);
  });
  page.addEventListener("click", (event) => {
    const target = event.target?.closest?.("#recovery-page-reload, #triage-page-reload");
    if (!target || event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    globalThis.location?.reload?.();
  });
  if (page.readyState === "loading") {
    page.addEventListener("DOMContentLoaded", updatePage, { once: true });
  } else {
    updatePage();
  }
})();

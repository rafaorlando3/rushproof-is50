(() => {
  "use strict";

  const details = document.querySelector("details.triage-quick-tools");
  const summary = details?.querySelector("summary");
  const menu = details?.querySelector(".triage-quick-menu");
  if (!details || !summary || !menu) return;

  function reservedKey(event) {
    return (
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    );
  }

  function hasOpenModal(target) {
    if (target?.closest?.("dialog[open]")) return true;
    if (document.getElementById("order-lookup")?.open) return true;
    return Boolean(document.querySelector("dialog[open]"));
  }

  function closeMenu({ restoreFocus = false } = {}) {
    if (!details.open) return;
    const active = document.activeElement;
    const activeWillHide = Boolean(active && menu.contains(active));
    details.open = false;
    if (restoreFocus || activeWillHide) {
      summary.focus();
    }
  }

  document.addEventListener("keydown", (event) => {
    if (!details.open || event.key !== "Escape" || reservedKey(event)) return;
    if (hasOpenModal(event.target)) return;
    const fromInside = Boolean(
      details.contains(event.target) || details.contains(document.activeElement)
    );
    if (fromInside) {
      event.preventDefault();
      closeMenu({ restoreFocus: true });
      return;
    }
    closeMenu({ restoreFocus: false });
  });

  document.addEventListener("click", (event) => {
    if (!details.open) return;
    if (details.contains(event.target)) return;
    closeMenu({ restoreFocus: false });
  });

  document.addEventListener("focusin", (event) => {
    if (!details.open) return;
    if (details.contains(event.target)) return;
    closeMenu({ restoreFocus: false });
  });

  menu.addEventListener("click", (event) => {
    if (
      !details.open ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    if (event.target?.closest?.("button, a[href]")) {
      closeMenu({ restoreFocus: false });
    }
  });

  window.addEventListener("popstate", () => closeMenu({ restoreFocus: false }));
  window.addEventListener("hashchange", () => closeMenu({ restoreFocus: false }));
})();

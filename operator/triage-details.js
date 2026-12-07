(() => {
  const detailsPanel = document.getElementById("details-panel");
  const tablist = detailsPanel?.querySelector(".evidence-tabs");
  if (!tablist) return;

  const tabs = Array.from(tablist.querySelectorAll("[data-evidence-tab]"), (tab) => ({
    tab,
    name: tab.dataset.evidenceTab,
    panel: document.getElementById(tab.getAttribute("aria-controls")),
  }));
  if (!tabs.length || tabs.some(({panel}) => !panel)) return;

  function reservedKey(event) {
    return event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
  }

  function open(name, {focus = false} = {}) {
    const selected = tabs.find((entry) => entry.name === name);
    if (!selected) return false;

    const movingFromPanel = tabs.some((entry) =>
      entry !== selected && entry.panel.contains(document.activeElement)
    );
    for (const entry of tabs) {
      const active = entry === selected;
      entry.tab.setAttribute("aria-selected", String(active));
      entry.tab.tabIndex = active ? 0 : -1;
      entry.panel.hidden = !active;
    }
    if (focus || movingFromPanel) selected.tab.focus();
    return true;
  }

  tabs.forEach(({tab, name}, index) => {
    tab.addEventListener("click", () => open(name, {focus: true}));
    tab.addEventListener("keydown", (event) => {
      if (reservedKey(event)) return;
      let target;

      switch (event.key) {
        case "ArrowLeft":
          target = (index - 1 + tabs.length) % tabs.length;
          break;
        case "ArrowRight":
          target = (index + 1) % tabs.length;
          break;
        case "Home":
          target = 0;
          break;
        case "End":
          target = tabs.length - 1;
          break;
        default:
          return;
      }

      event.preventDefault();
      open(tabs[target].name, {focus: true});
    });
  });

  const toggleButton = document.getElementById("btn-show-why");
  if (toggleButton) {
    detailsPanel.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || reservedKey(event)) return;
      if (detailsPanel.classList.contains("hidden")) return;
      if (toggleButton.getAttribute("aria-expanded") !== "true") return;
      event.preventDefault();
      toggleButton.click();
    });
  }

  globalThis.RushProofEvidenceTabs = {open};
})();

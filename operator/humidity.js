(function () {
  "use strict";

  const REQUEST_TIMEOUT_MS = 5000;
  const slot = document.getElementById("humidity-advisory-slot");
  const loading = document.getElementById("humidity-loading");
  if (!slot) return;

  let payload;
  let rendered = null;
  let settled = false;

  function render() {
    if (payload === undefined) return;
    if (loading) loading.hidden = true;

    const previousToggle = rendered?.toggleButton || slot.querySelector?.(".wa-toggle") || null;
    const wasExpanded = Boolean(previousToggle && previousToggle.getAttribute("aria-expanded") === "true");
    const hadToggleFocus = Boolean(previousToggle && document.activeElement === previousToggle);

    rendered = globalThis.WeatherAdvisory.renderWeatherAdvisory(slot, payload, {
      locale: globalThis.HolidayRushLanguage.getLanguage(),
    });

    if (wasExpanded && rendered && typeof rendered.setExpanded === "function") {
      rendered.setExpanded(true);
    }
    if (hadToggleFocus && rendered?.toggleButton && typeof rendered.toggleButton.focus === "function") {
      rendered.toggleButton.focus();
    }
  }

  document.addEventListener("holidayrush:languagechange", render);

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timer = null;

  function clearRequestTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function settle(evidence) {
    if (settled) return;
    settled = true;
    clearRequestTimer();
    payload = evidence;
    render();
  }

  timer = setTimeout(() => {
    if (settled) return;
    controller?.abort();
    settle(null);
  }, REQUEST_TIMEOUT_MS);

  const fetchOptions = controller
    ? { cache: "no-store", signal: controller.signal }
    : { cache: "no-store" };

  Promise.resolve()
    .then(() => fetch("/api/humidity-advisory", fetchOptions))
    .then((response) => {
      if (settled) return undefined;
      if (!response || !response.ok) return null;
      return response.json();
    })
    .catch(() => null)
    .then((evidence) => {
      if (settled) return;
      settle(evidence ?? null);
    });
})();

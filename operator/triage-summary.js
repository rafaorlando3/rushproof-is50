(function () {
  "use strict";

  const page = document;
  const translator = () => globalThis.HolidayRushLanguage;
  const synth = globalThis.speechSynthesis;
  const hostedVoiceNames = Object.freeze({ cedar: "Cedar", marin: "Marin", coral: "Coral" });
  const audioReuseMs = 2 * 60 * 1000;

  function say(element, source, values) {
    if (translator()) translator().message(element, source, values);
    else element.textContent = values ? source.replace("{name}", values.name) : source;
  }

  // Step 1 lot check. The page sets decision-section data-lot-check-failed="true" only when the case lot
  // lookup failed, and removes it when a lookup starts, changes or succeeds. Only that flag is read here,
  // never classes or translated text. A failure does not cancel the allocation diagnosis or confirm a lot:
  // hold, cause and next step stay, and the existing catalog sentences say what could not be checked.
  const lotFailedNote = "SCO lot could not be verified.";
  const lotCheckFailed = (decision) => decision?.dataset?.lotCheckFailed === "true";
  const lotFailedText = () => translator()?.text(lotFailedNote) || lotFailedNote;

  function element(tag, className, label) {
    const node = page.createElement(tag);
    if (className) node.className = className;
    if (label) say(node, label);
    return node;
  }

  function button(label, className = "btn btn-secondary") {
    const control = element("button", className, label);
    control.type = "button";
    return control;
  }

  // Three dots that move between a line and a triangle while AI work is in progress (see .rp-ai-dots).
  function aiDots(className = "") {
    const dots = element("span", ["rp-ai-dots", className].filter(Boolean).join(" "));
    dots.setAttribute("aria-hidden", "true");
    dots.append(element("span"), element("span"), element("span"));
    return dots;
  }

  function summaryTrigger() {
    const control = button("", "btn btn-secondary triage-summary-trigger");
    const namespace = "http://www.w3.org/2000/svg";
    const icon = page.createElementNS(namespace, "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    icon.setAttribute("focusable", "false");
    const outline = page.createElementNS(namespace, "path");
    outline.setAttribute("d", "M12 3l1.9 6.1L20 11l-6.1 1.9L12 19l-1.9-6.1L4 11l6.1-1.9L12 3Z M19 15v6 M16 18h6");
    outline.setAttribute("fill", "none");
    outline.setAttribute("stroke", "currentColor");
    outline.setAttribute("stroke-width", "1.7");
    outline.setAttribute("stroke-linejoin", "round");
    outline.setAttribute("stroke-linecap", "round");
    icon.append(outline);
    const copy = element("span", "triage-summary-trigger-copy");
    copy.append(element("span", "triage-summary-trigger-title", "AI help"),
      element("span", "triage-summary-trigger-cta", "Get help with this case"));
    control.append(icon, copy);
    return control;
  }

  function visible(node) {
    return Boolean(node && !node.closest("[hidden], .hidden"));
  }

  function usable(node) {
    if (!visible(node) || node.disabled || node.getAttribute("aria-disabled") === "true") return false;
    const href = node.getAttribute("href");
    return node.tagName !== "A" || Boolean(href && href !== "#");
  }

  function read(id) {
    const node = page.getElementById(id);
    return visible(node) ? node.textContent.trim().replace(/\s+/g, " ") : "";
  }

  function selectLocalVoice(voices, language) {
    const desired = language.toLowerCase().replaceAll("_", "-");
    const local = voices.filter((voice) => voice.localService && typeof voice.lang === "string");
    const tag = (voice) => voice.lang.toLowerCase().replaceAll("_", "-");
    const base = desired.split("-")[0];
    const exact = local.find((voice) => tag(voice) === desired);
    if (exact) return exact;
    if (desired === "zh-hans") {
      return local.find((voice) => ["zh-cn", "zh-sg", "zh"].includes(tag(voice)));
    }
    return local.find((voice) => tag(voice).split("-")[0] === base);
  }

  // Keep the receiving card and its full analysis on the same evidence.
  // A forecast cannot confirm the physical lot or its expiry.
  const receivingLabels = Object.freeze({
    ready: "Rule · lot unconfirmed",
    "no-lead": "Rule · no eligible shipment",
    failed: "Check failed",
  });

  function receivingLabel(panel) {
    const state = panel?.getAttribute("data-coverage");
    return Object.hasOwn(receivingLabels, state) ? receivingLabels[state] : "";
  }

  function mount() {
    const decision = page.getElementById("decision-section");
    if (!decision) return;
    const receiving = page.getElementById("guided-receiving");

    const panel = element("dialog", "triage-summary");
    panel.id = "triage-summary-panel";
    panel.setAttribute("aria-labelledby", "triage-summary-title");

    const header = element("div", "triage-summary-header");
    const heading = element("h2", "triage-summary-title", "Full analysis");
    heading.id = "triage-summary-title";
    heading.tabIndex = -1;
    // Which step this analysis belongs to, so the dialog reads as part of the guided flow.
    const stepChip = element("span", "triage-summary-step");
    const titleGroup = element("div", "triage-summary-title-group");
    titleGroup.append(stepChip, heading);
    // A compact close control; its accessible name stays "Close help" in every language.
    const closeButton = element("button", "triage-summary-close");
    closeButton.type = "button";
    const closeIcon = page.createElementNS("http://www.w3.org/2000/svg", "svg");
    closeIcon.setAttribute("viewBox", "0 0 24 24");
    closeIcon.setAttribute("aria-hidden", "true");
    closeIcon.setAttribute("focusable", "false");
    const closePath = page.createElementNS("http://www.w3.org/2000/svg", "path");
    closePath.setAttribute("d", "M6 6l12 12M18 6L6 18");
    closeIcon.append(closePath);
    const closeLabel = element("span", "triage-summary-close-label", "Close help");
    closeButton.append(closeIcon, closeLabel);
    header.append(titleGroup, closeButton);
    const loading = element("div", "triage-summary-loading");
    loading.setAttribute("role", "status");
    const dots = aiDots("triage-summary-loading-dots");
    const loadingLabel = element("span", "triage-summary-loading-label", "Preparing case guidance…");
    loading.append(dots, loadingLabel);
    const content = element("div", "triage-summary-content");
    const hold = element("p", "triage-summary-hold");
    const facts = element("dl", "triage-summary-facts");

    function fact(label) {
      const group = element("div", "triage-summary-fact");
      const caption = element("dt", null, label);
      const value = element("dd");
      group.append(caption, value);
      facts.append(group);
      return {group, caption, value};
    }

    const reason = fact("Cause");
    const recommendation = fact("Suggested next step");
    recommendation.group.classList.add("triage-summary-fact-next");
    // When the checked AI answer matches the fixed next step, say so on the step itself.
    const agreement = element("dd", "triage-summary-agree", "The AI suggestion agrees with this step.");
    agreement.hidden = true;
    recommendation.group.append(agreement);
    const assistant = fact("AI suggestion");
    assistant.group.classList.add("triage-summary-fact-ai");
    const sourceStatus = element("p", "triage-summary-voice-hint");
    sourceStatus.setAttribute("role", "status");
    // Step 2 asks the AI only on this explicit request; the checked facts never wait for it.
    const ask = element("div", "triage-summary-ask");
    const askButton = button("Ask AI for a suggestion");
    const askWait = element("span", "triage-summary-ask-wait");
    askWait.append(aiDots(), element("span", "", "AI is checking the shipments…"));
    askWait.hidden = true;
    const askNote = element("p", "triage-summary-ask-note");
    askNote.setAttribute("role", "status");
    ask.append(askButton, askWait, askNote);
    ask.hidden = true;
    assistant.value.tabIndex = -1;
    content.append(hold, facts, ask, sourceStatus);

    const actions = element("div", "triage-summary-actions");
    const speechStatus = element("p", "triage-summary-speech-status");
    speechStatus.setAttribute("role", "status");
    const playbackControls = element("div", "triage-summary-playback");
    const voiceField = element("label", "triage-summary-voice");
    voiceField.hidden = true;
    const voiceSelect = element("select");
    const localVoice = element("option", "", "Local voice");
    localVoice.value = "device";
    voiceSelect.append(localVoice);
    voiceSelect.value = "device";
    voiceField.append(element("span", "", "Voice"), voiceSelect);
    const listen = button("Listen to summary");
    listen.hidden = true;
    const canSpeak = Boolean(synth?.getVoices && typeof globalThis.SpeechSynthesisUtterance === "function");
    playbackControls.append(voiceField, listen);
    const hostedVoiceHint = element("p", "triage-summary-voice-hint",
      "OpenAI prepares the selected voice. Playback starts when you press Play.");
    hostedVoiceHint.id = "triage-summary-voice-hint";
    hostedVoiceHint.hidden = true;
    const forward = button("Check incoming stock");
    const alternate = button("Review evidence");
    const returnAction = button("Back to the basket");
    actions.append(forward, alternate, returnAction);
    const audio = element("audio", "triage-summary-audio");
    const audioWrap = element("div", "triage-summary-audio-wrap");
    audio.controls = true;
    audioWrap.hidden = true;
    audio.preload = "metadata";
    audio.setAttribute("aria-labelledby", heading.id);
    audio.style.maxWidth = "100%";
    audioWrap.append(audio);
    panel.append(header, loading, content, actions, playbackControls, hostedVoiceHint, audioWrap, speechStatus);

    let activeTrigger;
    let openedCaseKey;
    let session;
    let audioJob;
    let clipUrl;
    let clipText;
    let clipKey;
    let lastHostedClip;
    let systemUtterance;
    let aiSuggestion;
    let askJob = null;
    let askStage = "";
    let spoken = "";
    let preferredVoice = "cedar";
    let receivingWasOpen = visible(receiving);
    const triggers = new Map();
    const sources = new Map();
    const allowedVoices = new Set();

    function locale() {
      return translator()?.getLanguage() || page.documentElement.lang || "en";
    }

    async function withDeadline(operation, signal, milliseconds) {
      const controller = new AbortController();
      const abort = () => controller.abort();
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(abort, milliseconds);
      try {
        const result = await operation(controller.signal);
        controller.signal.throwIfAborted();
        return result;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
      }
    }

    function syncVoiceControls() {
      voiceField.hidden = allowedVoices.size === 0;
      playbackControls.hidden = !loading.hidden || (voiceField.hidden && listen.hidden);
      hostedVoiceHint.hidden = !loading.hidden || !allowedVoices.has(voiceSelect.value);
      if (hostedVoiceHint.hidden) voiceSelect.removeAttribute("aria-describedby");
      else voiceSelect.setAttribute("aria-describedby", hostedVoiceHint.id);
    }

    async function discoverVoices(signal) {
      try {
        return await withDeadline(async (requestSignal) => {
          const response = await fetch("/api/summary-voices", { cache: "no-store", signal: requestSignal });
          if (!response.ok) return [];
          const data = await response.json();
          return data?.available === true && Array.isArray(data.voices) ? data.voices : [];
        }, signal, 3000);
      } catch {
        return [];
      }
    }

    function configureVoices(available) {
      voiceSelect.replaceChildren(localVoice);
      allowedVoices.clear();
      for (const voice of Object.keys(hostedVoiceNames)) {
        if (!available.includes(voice)) continue;
        allowedVoices.add(voice);
        const option = element("option");
        option.value = voice;
        say(option, voice === "cedar" ? "GPT online · {name} (suggested)" : "GPT online · {name}",
          { name: hostedVoiceNames[voice] });
        voiceSelect.append(option);
      }
      voiceSelect.value = preferredVoice === "device" || allowedVoices.has(preferredVoice)
        ? preferredVoice : allowedVoices.values().next().value || "device";
      syncVoiceControls();
    }

    async function fetchClip(text, language, voice, signal) {
      return withDeadline(async (requestSignal) => {
        const response = await fetch("/api/read-summary", {
          method: "POST",
          mode: "same-origin",
          credentials: "omit",
          cache: "no-store",
          headers: { "Content-Type": "application/json", Accept: "audio/wav" },
          body: JSON.stringify(voice ? { language, text, voice } : { language, text }),
          signal: requestSignal,
        });
        const type = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
        if (voice && response.status === 429 && type === "application/json") {
          const failure = await response.json().catch(() => null);
          if (failure?.status === "summary_voice_budget") throw new Error("Voice budget reached");
        }
        if (!response.ok || type !== "audio/wav") throw new Error("Audio unavailable");
        const clip = await response.blob();
        if (clip.size < 44) throw new Error("Invalid audio");
        const header = new Uint8Array(await clip.slice(0, 12).arrayBuffer());
        if (String.fromCharCode(...header.slice(0, 4), ...header.slice(8)) !== "RIFFWAVE") {
          throw new Error("Invalid audio");
        }
        return clip;
      }, signal, voice ? 27000 : 5500);
    }

    function clearAudio() {
      audioJob?.abort();
      audioJob = null;
      if (systemUtterance) {
        systemUtterance = null;
        synth.cancel();
      }
      say(listen, "Listen to summary");
      if (!clipUrl) return;
      audio.pause();
      audioWrap.hidden = true;
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(clipUrl);
      clipUrl = null;
      clipText = null;
      clipKey = null;
    }

    function attachClip(clip, context, key) {
      clipText = context;
      clipKey = key;
      clipUrl = URL.createObjectURL(clip);
      audio.src = clipUrl;
      audioWrap.hidden = false;
      say(speechStatus, "Press play to hear this summary.");
    }

    function localBrowserVoice() {
      try {
        return canSpeak ? selectLocalVoice(synth.getVoices(), locale()) : undefined;
      } catch {
        return undefined;
      }
    }

    function showSystemFallback(message) {
      listen.hidden = !spoken || !localBrowserVoice();
      syncVoiceControls();
      say(speechStatus, listen.hidden ? "Audio is unavailable. You can read the summary above." : message);
    }

    function offerAudio(request, voice) {
      if (!allowedVoices.has(voice)) return prepareAudio(request, voice);
      clearAudio();
      listen.hidden = !spoken || session !== request;
      syncVoiceControls();
      say(speechStatus, "");
    }

    async function prepareAudio(request, voice) {
      clearAudio();
      listen.hidden = true;
      syncVoiceControls();
      if (!spoken || session !== request) return;
      const context = spoken;
      const text = Array.from(context).slice(0, 900).join("");
      const language = locale();
      const hosted = allowedVoices.has(voice);
      const caseKey = decision.dataset.summaryCaseKey;
      let key = hosted && caseKey
        ? JSON.stringify([caseKey, triggers.get(activeTrigger), language, voice, context]) : null;
      if (lastHostedClip && Date.now() >= lastHostedClip.expires) lastHostedClip = null;
      if (key && lastHostedClip?.key === key) {
        attachClip(lastHostedClip.clip, context, key);
        return;
      }
      const job = new AbortController();
      audioJob = job;
      if (loading.hidden) say(speechStatus, "Preparing audio…");
      let clip;
      try {
        clip = await fetchClip(text, language, hosted ? voice : null, job.signal);
      } catch (error) {
        if (session !== request || audioJob !== job) return;
        key = null;
        if (hosted) {
          if (error.message === "Voice budget reached") {
            if (page.activeElement === voiceSelect) heading.focus();
            configureVoices([]);
          } else {
            voiceSelect.value = "device";
            syncVoiceControls();
          }
          try {
            clip = await fetchClip(text, language, null, job.signal);
          } catch {
            // Keep the case guidance and offer a browser voice when available.
          }
        }
      }
      if (session !== request || audioJob !== job) return;
      audioJob = null;
      if (!clip || context !== spoken || language !== locale() || caseKey !== decision.dataset.summaryCaseKey) {
        showSystemFallback("Use your device voice to hear these steps.");
        return;
      }
      attachClip(clip, context, key);
      if (key) lastHostedClip = { key, clip, expires: Date.now() + audioReuseMs };
    }

    audio.addEventListener("play", () => {
      if (clipUrl) say(speechStatus, "");
    });
    audio.addEventListener("error", () => {
      if (!clipUrl || !audio.error) return;
      const moveFocus = page.activeElement === audio;
      if (lastHostedClip?.key === clipKey) lastHostedClip = null;
      clearAudio();
      showSystemFallback("Use your device voice to hear these steps.");
      if (moveFocus) (listen.hidden ? heading : listen).focus();
    });

    function setLoading(busy) {
      loading.hidden = !busy;
      content.hidden = busy;
      actions.hidden = busy;
      playbackControls.setAttribute("aria-busy", String(busy));
      if (busy) {
        playbackControls.hidden = true;
        hostedVoiceHint.hidden = true;
      } else {
        syncVoiceControls();
      }
    }

    async function prepareHelp(request, stage) {
      const requestSuggestion = stage === "basket" ? globalThis.RushProofTriageSuggestion : null;
      const suggestion = typeof requestSuggestion === "function"
        ? withDeadline(requestSuggestion, request.signal, 6500).catch(() => null)
        : null;
      const [label, available] = await Promise.all([suggestion, discoverVoices(request.signal)]);
      if (session !== request) return;
      if (stage === "basket") aiSuggestion = label;
      sourceStatus.dataset.helpSource = aiSuggestion ? "online" : "local";
      if (stage === "receiving") say(sourceStatus, aiSuggestion ? "AI suggestion checked against case evidence." : receivingLabel(receiving));
      else sayBasketSource();
      configureVoices(available);
      refresh();
      say(loadingLabel, "Preparing audio…");
      await offerAudio(request, voiceSelect.value);
      if (session !== request) return;
      setLoading(false);
    }

    function setText(node, value) {
      if (node.textContent !== value) node.textContent = value;
    }

    function setFact(item, label, value, asList = false) {
      say(item.caption, label);
      // Long verified text reads better one sentence per line; the spoken text stays the same string.
      const parts = asList ? sentences(value) : [];
      if (parts.length > 1) {
        const signature = parts.join("\n");
        if (item.value.dataset.list !== signature) {
          const list = element("ul", "triage-summary-list");
          for (const part of parts) {
            const line = element("li");
            line.textContent = part;
            list.append(line);
          }
          item.value.replaceChildren(list);
          item.value.dataset.list = signature;
        }
      } else {
        delete item.value.dataset.list;
        setText(item.value, value);
      }
      item.text = value;
      item.group.hidden = !value;
    }

    function action(control, node, label) {
      sources.set(control, node);
      control.hidden = !usable(node);
      say(control, label);
    }

    function setPrimaryAction(isReceiving) {
      const controls = [forward, alternate, returnAction];
      const available = controls.filter((control) => !control.hidden);
      const primary = isReceiving
        ? (forward.hidden ? available.at(-1) : forward)
        : (available.find((control) => sources.get(control).classList.contains("btn-primary")) || available[0]);
      for (const control of controls) {
        control.classList.toggle("btn-primary", control === primary);
        control.classList.toggle("btn-secondary", control !== primary);
      }
      if (primary && actions.firstElementChild !== primary) {
        const restoreFocus = page.activeElement === primary;
        actions.prepend(primary);
        if (restoreFocus) primary.focus({ preventScroll: true });
      }
    }

    // Basket source line: on a failed lot lookup it names the failure, never the generic checked guidance.
    function sayBasketSource() {
      if (lotCheckFailed(decision)) say(sourceStatus, lotFailedNote);
      else say(sourceStatus, aiSuggestion ? "AI suggestion checked against case evidence." : "Showing guidance from the checked case.");
    }

    function refresh() {
      if (!panel.open) return;
      if (!visible(activeTrigger) || openedCaseKey !== decision.dataset.summaryCaseKey) {
        close(false);
        return;
      }
      const isReceiving = triggers.get(activeTrigger) === "receiving";
      const miniHold = isReceiving
        ? read("guided-receiving-hold")
          || translator()?.text("Keep this basket on hold.")
          || "Keep this basket on hold."
        : read("ship-answer");
      const cause = read(isReceiving ? "guided-receiving-status" : "plain-cause");
      const dates = isReceiving ? read("guided-receiving-dates") : "";
      const next = isReceiving ? page.getElementById("guided-to-simulation") : null;
      const receivingAdvice = usable(next)
        ? "Test the receipt before making a dispatch decision."
        : "Return to the basket to review what is holding it.";
      const advice = isReceiving
        ? translator()?.text(receivingAdvice) || receivingAdvice
        : read("plain-next-action");

      setText(hold, miniHold);
      say(stepChip, isReceiving ? "Step 2 · Incoming" : "Step 1 · Basket");
      setFact(reason, isReceiving ? "Incoming stock" : "Cause", [cause, dates].filter(Boolean).join(" "), true);
      setFact(recommendation, "Suggested next step", advice);
      // Step 2 answers with a localized text() so dates follow a language change.
      const onlineAdvice = typeof aiSuggestion?.text === "function" ? aiSuggestion.text()
        : aiSuggestion ? translator()?.text(aiSuggestion) || aiSuggestion : "";
      setFact(assistant, "AI suggestion", onlineAdvice === advice ? "" : onlineAdvice);
      agreement.hidden = !onlineAdvice || onlineAdvice !== advice;
      action(forward, isReceiving ? next : page.getElementById("supplier-case-link"),
        isReceiving ? "Continue to simulation" : "Check incoming stock");
      action(alternate, page.getElementById(isReceiving ? "guided-supplier-details" : "btn-show-why"),
        isReceiving ? "See supplier details" : "Review evidence");
      // Follow the same primary action as the basket. Keep incoming stock and evidence available.
      const retryLot = lotCheckFailed(decision) ? page.getElementById("btn-open-lot-check") : null;
      action(returnAction, isReceiving ? page.getElementById("guided-back-to-basket") : retryLot,
        isReceiving ? "Back to the basket" : "Open lot check");
      setPrimaryAction(isReceiving);
      const lotFailed = !isReceiving && lotCheckFailed(decision);
      // An open dialog follows the flag once its sources are known (not while it is still preparing).
      if (!isReceiving && sourceStatus.dataset.helpSource) sayBasketSource();
      const updatedSpeech = [miniHold,
        lotFailed && lotFailedText(),
        reason.text && reason.caption.textContent + ": " + reason.text,
        advice && recommendation.caption.textContent + ": " + advice,
        !agreement.hidden && agreement.textContent,
        !assistant.group.hidden && assistant.caption.textContent + ": " + assistant.value.textContent,
      ].filter(Boolean).join(" ");
      if (updatedSpeech !== spoken) {
        spoken = updatedSpeech;
        if (clipText && clipText !== spoken && loading.hidden) {
          const moveFocus = page.activeElement === audio;
          clearAudio();
          showSystemFallback("Use your device voice to hear these steps.");
          if (moveFocus) (listen.hidden ? heading : listen).focus();
        }
      }
      listen.disabled = !spoken;
    }

    function resetAsk() {
      ask.hidden = askStage !== "receiving" || receiving?.getAttribute("data-coverage") !== "ready"
        || typeof globalThis.RushProofReceivingSuggestion !== "function";
      askButton.hidden = false;
      askButton.removeAttribute("aria-disabled");
      askWait.hidden = true;
      say(askNote, "");
    }

    askButton.addEventListener("click", async () => {
      const request = session;
      const requestSuggestion = globalThis.RushProofReceivingSuggestion;
      // At most one request in flight for this opening; the facts stay readable meanwhile.
      if (!request || ask.hidden || askJob || aiSuggestion || typeof requestSuggestion !== "function") return;
      const job = {};
      askJob = job;
      askButton.setAttribute("aria-disabled", "true");
      askWait.hidden = false;
      say(askNote, "");
      let label = null;
      try {
        label = await withDeadline(requestSuggestion, request.signal, 6500);
      } catch {
        label = null;
      }
      if (session !== request || askJob !== job) return;
      askJob = null;
      askWait.hidden = true;
      askButton.removeAttribute("aria-disabled");
      if (!label) {
        say(askNote, "No AI suggestion right now. The checked facts above still apply.");
        return;
      }
      const hadFocus = page.activeElement === askButton;
      aiSuggestion = label;
      sourceStatus.dataset.helpSource = "online";
      say(sourceStatus, "AI suggestion checked against case evidence.");
      askButton.hidden = true;
      refresh();
      if (hadFocus) (assistant.group.hidden ? heading : assistant.value).focus();
    });

    function close(restoreFocus = true) {
      const origin = activeTrigger;
      activeTrigger = null;
      session?.abort();
      session = null;
      clearAudio();
      say(speechStatus, "");
      if (panel.open) panel.close();
      origin?.setAttribute("aria-expanded", "false");
      if (restoreFocus && visible(origin)) origin.focus();
    }

    closeButton.addEventListener("click", () => close());
    panel.addEventListener("cancel", (event) => {
      event.preventDefault();
      close();
    });
    panel.addEventListener("close", () => {
      if (!panel.open && activeTrigger) close();
    });

    for (const control of [forward, alternate, returnAction]) {
      control.addEventListener("click", () => {
        const controlSource = sources.get(control);
        if (!usable(controlSource)) return;
        close(false);
        // Keep the original workflow control's validation and navigation behavior.
        controlSource.focus();
        if (controlSource.id !== "btn-show-why" || controlSource.getAttribute("aria-expanded") !== "true") {
          controlSource.click();
        }
        if (controlSource.id === "btn-show-why") {
          globalThis.RushProofEvidenceTabs?.open?.("evidence", { focus: true });
        }
      });
    }

    function register(control, stage) {
      if (!control || triggers.has(control)) return;
      triggers.set(control, stage);
      control.setAttribute("aria-expanded", "false");
      control.setAttribute("aria-controls", panel.id);
      control.setAttribute("aria-haspopup", "dialog");
      control.addEventListener("click", () => {
        if (panel.open || (stage === "receiving" && !receivingLabel(receiving))) return;
        activeTrigger = control;
        openedCaseKey = decision.dataset.summaryCaseKey;
        receivingWasOpen = visible(receiving);
        aiSuggestion = null;
        askJob = null;
        askStage = stage;
        resetAsk();
        spoken = "";
        listen.hidden = true;
        if (stage === "receiving") {
          sourceStatus.dataset.helpSource = "local";
          say(sourceStatus, receivingLabel(receiving));
        } else {
          delete sourceStatus.dataset.helpSource;
          say(sourceStatus, "");
        }
        say(loadingLabel, "Preparing case guidance…");
        setLoading(stage !== "receiving");
        const request = new AbortController();
        session = request;
        panel.showModal();
        control.setAttribute("aria-expanded", "true");
        refresh();
        heading.focus();
        prepareHelp(request, stage);
      });
    }

    const row = decision.querySelector(".decision-top-row");
    if (!row) return;
    let basketTrigger = decision.querySelector('[data-triage-summary="basket"]');
    if (!basketTrigger) {
      basketTrigger = summaryTrigger();
      basketTrigger.dataset.triageSummary = "basket";
      const decisionHeading = page.getElementById("decision-heading");
      if (decisionHeading) decisionHeading.after(basketTrigger);
      else row.append(basketTrigger);
    }
    register(basketTrigger, "basket");

    const receivingHeading = page.getElementById("guided-receiving-heading");
    if (receiving && receivingHeading) {
      let receivingTrigger = receiving.querySelector('[data-triage-summary="receiving"]');
      if (!receivingTrigger) {
        receivingTrigger = summaryTrigger();
        receivingTrigger.dataset.triageSummary = "receiving";
        const receivingRow = element("div", "triage-summary-heading-row");
        receivingHeading.before(receivingRow);
        receivingRow.append(receivingHeading, receivingTrigger);
      }
      register(receivingTrigger, "receiving");
    }
    page.body.append(panel);

    voiceSelect.addEventListener("change", () => {
      if (!session) return;
      preferredVoice = voiceSelect.value;
      offerAudio(session, preferredVoice);
    });

    listen.addEventListener("keydown", (event) => {
      if (event.repeat && event.key === "Enter") event.preventDefault();
    });

    listen.addEventListener("click", async () => {
      const voiceChoice = voiceSelect.value;
      if (allowedVoices.has(voiceChoice)) {
        const request = session;
        if (!request || audioJob) return;
        const hadFocus = page.activeElement === listen;
        await prepareAudio(request, voiceChoice);
        if (session !== request) return;
        if (hadFocus && (page.activeElement === listen || page.activeElement === page.body)) {
          (audioWrap.hidden ? (listen.hidden ? heading : listen) : audio).focus();
        }
        if (clipKey) audio.play().catch(() => {});
        return;
      }
      if (systemUtterance) {
        clearAudio();
        return;
      }
      const voice = localBrowserVoice();
      if (!spoken || !voice) return;
      try {
        const utterance = new globalThis.SpeechSynthesisUtterance(Array.from(spoken).slice(0, 900).join(""));
        systemUtterance = utterance;
        utterance.voice = voice;
        utterance.lang = voice.lang;
        utterance.rate = 0.92;
        utterance.onend = () => {
          if (systemUtterance !== utterance) return;
          systemUtterance = null;
          say(listen, "Listen to summary");
        };
        utterance.onerror = () => {
          if (systemUtterance !== utterance) return;
          systemUtterance = null;
          say(listen, "Listen to summary");
          say(speechStatus, "Audio is unavailable. You can read the summary above.");
        };
        say(listen, "Stop reading");
        synth.speak(utterance);
      } catch {
        systemUtterance = null;
        say(listen, "Listen to summary");
        say(speechStatus, "Audio is unavailable. You can read the summary above.");
      }
    });

    const watcher = new MutationObserver(() => {
      const receivingIsOpen = visible(receiving);
      if (receivingIsOpen !== receivingWasOpen) {
        receivingWasOpen = receivingIsOpen;
        close(false);
      } else {
        refresh();
      }
    });
    for (const id of ["decision-section", "ship-answer", "plain-cause", "plain-next-action", "supplier-case-link", "btn-show-why", "btn-open-lot-check",
      "guided-receiving", "guided-receiving-status", "guided-receiving-dates", "guided-receiving-hold", "guided-to-simulation",
      "guided-supplier-details", "guided-back-to-basket"]) {
      const node = page.getElementById(id);
      if (node) watcher.observe(node, {
        attributes: true,
        attributeFilter: ["hidden", "class", "href", "disabled", "aria-disabled", "data-summary-case-key", "data-lot-check-failed"],
        childList: id !== "decision-section" && id !== "guided-receiving",
        subtree: id !== "decision-section" && id !== "guided-receiving",
        characterData: id !== "decision-section" && id !== "guided-receiving",
      });
    }

    page.addEventListener("holidayrush:languagechange", () => {
      if (!session) return;
      refresh();
      if (loading.hidden) offerAudio(session, voiceSelect.value);
    });
    globalThis.addEventListener("pagehide", () => {
      close(false);
      lastHostedClip = null;
    });
  }

  if (page.readyState === "loading") page.addEventListener("DOMContentLoaded", mount, { once: true });
  else mount();
  /* Automatic short summary on the decision card.
   * Shows the verified rule text after a short reveal and keeps "Full analysis" as the entry to the
   * existing dialog. When the server offers Cedar, "Listen" requests that clip only on click;
   * otherwise free local audio is prepared without autoplay and labelled as the local voice. */
  // One short-summary card: a verified sentence, "Listen" (Cedar on click, or the local voice) and the
  // full analysis. Each guided step passes its own verified sources; the audio rules are shared.
  // Shared by every summary card on the page: one free voice discovery, and one "Cedar failed" window.
  const cedarShared = { discovery: null, downUntil: 0 };

  // A card that leaves the screen (another step opens, or its panel closes) stops talking at once.
  const briefCards = [];
  let leaveWatcher = null;

  function onScreen(node) {
    if (!visible(node)) return false;
    return typeof node.getClientRects === "function" ? node.getClientRects().length > 0 : true;
  }

  function watchLeaving() {
    if (leaveWatcher || typeof MutationObserver !== "function") return;
    leaveWatcher = new MutationObserver(() => {
      for (const card of briefCards) if (!onScreen(card.brief)) card.leave();
    });
    leaveWatcher.observe(page.body || page.documentElement || page, { attributes: true, subtree: true, attributeFilter: ["hidden"] });
    globalThis.addEventListener?.("hashchange", () => {
      for (const card of briefCards) if (!onScreen(card.brief)) card.leave();
    });
  }

  function mountBriefCard(cfg) {
    const {brief, text, source, play, playLabel, note, audio} = cfg;
    if (!brief || !text || !play || !playLabel || !note || !audio) return;
    const reduceMotion = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const revealAfter = Date.now() + (reduceMotion ? 0 : (cfg.revealDelay ?? 1200));
    let shown = "";
    let clipUrl = null;
    let job = null;
    let utterance = null;
    let revealTimer = 0;

    cfg.onMount?.();
    brief.hidden = false;
    brief.querySelector(".rp-brief-icon")?.append(aiDots());
    // Same slot as the play icon, so the button keeps its width while the voice is prepared.
    const playDots = aiDots();
    const playIcon = play.querySelector("svg");
    if (playIcon) playIcon.after(playDots);
    else play.prepend(playDots);

    const settled = () => Boolean(cfg.settled());
    const summaryText = () => cfg.cardText() || "";

    // Narration for "Listen": the decision, the full verified cause and the rule's next step, read from the
    // same card fields the full analysis uses. The card itself keeps only the short sentence.
    const narrationLimit = 900;
    const nextPlaceholders = ["Loading recommended step...", "Waiting for verified next step..."];

    function clean(node) {
      return (node?.textContent || "").trim().replace(/\s+/g, " ");
    }

    function sentencesOf(value) {
      return sentences(value);
    }

    function captioned(caption, value) {
      const label = translator()?.text(caption) || caption;
      return label + (/^zh/i.test(language()) ? "：" : ": ") + value;
    }

    function spokenText(reserve = 0) {
      const limit = narrationLimit - reserve;
      const seen = new Set();
      const fresh = (value) => sentencesOf(value).filter((sentence) => {
        const key = sentence.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      const parts = cfg.parts();
      const decided = fresh(parts.decision || "");
      let reasons = fresh(parts.reason || "");
      const stepText = parts.step || "";
      const placeholder = nextPlaceholders.some((value) => stepText === value || stepText === translator()?.text(value));
      const steps = placeholder ? [] : fresh(stepText);
      // Chinese sentences are joined without spaces.
      const gap = /^zh/i.test(language()) ? "" : " ";
      const compose = () => [
        decided.join(gap),
        reasons.length && captioned(parts.reasonCaption || "Cause", reasons.join(gap)),
        steps.length && captioned(parts.stepCaption || "Suggested next step", steps.join(gap)),
      ].filter(Boolean).join(gap);
      let spoken = compose();
      // Stay within the read-summary limit by dropping the oldest cause sentences; keep the card sentence and the step.
      while (Array.from(spoken).length > limit && reasons.length > 1) {
        reasons = reasons.slice(1);
        spoken = compose();
      }
      return Array.from(spoken).slice(0, limit).join("");
    }

    // The hosted voice says first that it is AI-generated (OpenAI requires a clear disclosure to listeners).
    function hostedText() {
      const disclosure = translator()?.text("AI-generated voice.") || "AI-generated voice.";
      const lead = disclosure + (/^zh/i.test(language()) ? "" : " ");
      return lead + spokenText(Array.from(lead).length);
    }

    // Short visible note; the full sentence is the tooltip and the reason stays in data-audio-reason.
    function setNote(label, detail) {
      say(note, label);
      if (detail) note.title = translator()?.text(detail) || detail;
      else note.removeAttribute("title");
    }

    function noAudio() {
      setNote("No audio", "Audio is unavailable. You can read the summary above.");
    }

    // Cedar is offered only when the server lists it. Discovery is free and runs once per page;
    // the paid clip is requested only after the person presses "Listen".
    const cedarClips = new Map();
    let generation = 0;

    function cedarOffered() {
      if (!cedarShared.discovery) {
        cedarShared.discovery = (async () => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 3000);
          try {
            const response = await fetch("/api/summary-voices", { cache: "no-store", signal: controller.signal });
            if (!response.ok) return false;
            const data = await response.json();
            return data?.available === true && Array.isArray(data.voices) && data.voices.includes("cedar");
          } catch {
            return false;
          } finally {
            clearTimeout(timer);
          }
        })();
      }
      return cedarShared.discovery;
    }

    function language() {
      return translator()?.getLanguage() || "en";
    }

    function audioKey() {
      return JSON.stringify([cfg.caseKey() || "", language(), spokenText()]);
    }

    function idleLabel() {
      return play.dataset.mode === "cedar" ? "Listen" : "Local voice";
    }

    function showIdle() {
      play.setAttribute("aria-pressed", "false");
      play.removeAttribute("aria-busy");
      play.removeAttribute("aria-label");
      say(playLabel, idleLabel());
      if (play.dataset.mode === "cedar") {
        const hint = "AI-generated voice. Listen sends only the case summary text to OpenAI.";
        const description = translator()?.text(hint) || hint;
        play.title = description;
        play.setAttribute("aria-description", description);
      } else {
        play.removeAttribute("title");
        play.removeAttribute("aria-description");
      }
    }

    function resetAudio() {
      generation += 1;
      job?.abort();
      job = null;
      if (utterance) {
        utterance = null;
        synth?.cancel();
      }
      audio.pause();
      if (clipUrl) {
        audio.removeAttribute("src");
        audio.load();
        URL.revokeObjectURL(clipUrl);
        clipUrl = null;
      }
      play.hidden = true;
      play.dataset.mode = "";
      play.dataset.clip = "";
      play.removeAttribute("title");
      play.removeAttribute("aria-description");
      play.removeAttribute("aria-busy");
      play.removeAttribute("aria-label");
      play.setAttribute("aria-pressed", "false");
      say(playLabel, "Listen");
      setNote("");
      delete brief.dataset.audio;
      delete brief.dataset.audioReason;
    }

    function localVoice() {
      try {
        const voices = synth?.getVoices?.() || [];
        const desired = language().toLowerCase();
        const base = desired.split("-")[0];
        const local = voices.filter((voice) => typeof voice.lang === "string");
        const tag = (voice) => voice.lang.toLowerCase().replaceAll("_", "-");
        return local.find((voice) => tag(voice) === desired)
          || (desired === "zh-hans" ? local.find((voice) => ["zh-cn", "zh-sg", "zh"].includes(tag(voice))) : undefined)
          || local.find((voice) => tag(voice).split("-")[0] === base);
      } catch {
        return undefined;
      }
    }

    function content() {
      return spokenText();
    }

    // Same route and WAV check as the dialog; a voice name is sent only for the hosted Cedar clip.
    async function requestWave(text, voice, signal) {
      const response = await fetch("/api/read-summary", {
        method: "POST",
        mode: "same-origin",
        credentials: "omit",
        cache: "no-store",
        headers: { "Content-Type": "application/json", Accept: "audio/wav" },
        body: JSON.stringify(voice ? { language: language(), text, voice } : { language: language(), text }),
        signal,
      });
      const type = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
      if (!response.ok || type !== "audio/wav") {
        const failure = type === "application/json" ? await response.json().catch(() => null) : null;
        throw new Error(failure?.status || `HTTP ${response.status}`);
      }
      const clip = await response.blob();
      const header = new Uint8Array(await clip.slice(0, 12).arrayBuffer());
      if (clip.size < 44 || String.fromCharCode(...header.slice(0, 4), ...header.slice(8)) !== "RIFFWAVE") {
        throw new Error("invalid_wave");
      }
      return clip;
    }

    function attachClip(clip, origin) {
      clipUrl = URL.createObjectURL(clip);
      audio.src = clipUrl;
      play.dataset.mode = origin;
      play.dataset.clip = "ready";
      play.hidden = false;
      brief.dataset.audio = origin === "cedar" ? "cedar" : "clip";
      showIdle();
    }

    function cachedCedar(key) {
      const entry = cedarClips.get(key);
      if (entry && entry.expires > Date.now()) return entry.clip;
      cedarClips.delete(key);
      return null;
    }

    // Free local path: the server's local WAV, else the browser voice, else text only.
    async function prepareLocal(note) {
      const text = content();
      if (!text) return;
      const ticket = generation;
      const controller = new AbortController();
      job = controller;
      const timer = setTimeout(() => controller.abort(), 6000);
      let reason = "";
      try {
        const clip = await requestWave(text, null, controller.signal);
        if (ticket !== generation) return;
        job = null;
        attachClip(clip, "clip");
        if (note) setNote(...note);
        return;
      } catch (error) {
        reason = error?.name === "AbortError" ? "timeout" : String(error?.message || error);
      } finally {
        clearTimeout(timer);
      }
      if (ticket !== generation) return;
      job = null;
      brief.dataset.audioReason = [brief.dataset.audioReason, reason].filter(Boolean).join(" | ");
      if (localVoice()) {
        brief.dataset.audio = note ? "cedar-unavailable" : "device";
        play.dataset.mode = "device";
        play.hidden = false;
        showIdle();
        if (note) setNote(...note);
      } else {
        brief.dataset.audio = note ? "cedar-unavailable" : "unavailable";
        if (note) setNote(note[0], "Audio is unavailable. You can read the summary above.");
        else noAudio();
      }
    }

    const cedarDownNote = ["Cedar unavailable", "Cedar is unavailable right now. Use the local voice or read the summary."];

    async function prepareAudio() {
      resetAudio();
      if (!content()) return;
      const ticket = generation;
      const offered = await cedarOffered();
      if (ticket !== generation) return;
      if (offered && Date.now() >= cedarShared.downUntil) {
        const clip = cachedCedar(audioKey());
        if (clip) {
          attachClip(clip, "cedar");
          return;
        }
        play.dataset.mode = "cedar";
        play.dataset.clip = "";
        play.hidden = false;
        brief.dataset.audio = "cedar";
        showIdle();
        return;
      }
      if (offered) brief.dataset.audioReason = "cedar_recently_failed";
      await prepareLocal(offered ? cedarDownNote : null);
    }

    async function requestCedar() {
      const key = audioKey();
      const text = hostedText();
      const ticket = generation;
      const controller = new AbortController();
      job = controller;
      job.kind = "cedar";
      const timer = setTimeout(() => controller.abort(), 27000);
      play.setAttribute("aria-busy", "true");
      // The dots show the wait; the visible label keeps its width and screen readers hear "Preparing…".
      play.setAttribute("aria-label", translator()?.text("Preparing…") || "Preparing…");
      setNote("");
      let clip = null;
      let reason = "";
      try {
        clip = await requestWave(text, "cedar", controller.signal);
      } catch (error) {
        reason = error?.name === "AbortError" ? "timeout" : String(error?.message || error);
      } finally {
        clearTimeout(timer);
      }
      if (ticket !== generation || key !== audioKey()) return;
      job = null;
      if (!clip) {
        // Never switch voices on the person's behalf: say Cedar failed and offer the local voice as a separate choice.
        cedarShared.downUntil = Date.now() + audioReuseMs;
        const hadFocus = page.activeElement === play;
        resetAudio();
        brief.dataset.audioReason = reason;
        await prepareLocal(cedarDownNote);
        // Keep keyboard users on the same spot: the local voice button, or the full analysis link if no audio is left.
        if (hadFocus) (play.hidden ? brief.querySelector(".rp-brief-more") : play)?.focus();
        return;
      }
      cedarClips.set(key, { clip, expires: Date.now() + audioReuseMs });
      while (cedarClips.size > 4) cedarClips.delete(cedarClips.keys().next().value);
      attachClip(clip, "cedar");
      // A clip that arrives after the person left this step is kept for later but not played.
      if (onScreen(brief)) audio.play().catch(() => showIdle());
    }

    // Leaving the step: pause any playback, cancel a pending Cedar request, keep a ready clip.
    function leave() {
      if (job?.kind === "cedar") {
        job.abort();
        job = null;
        generation += 1;
        showIdle();
      }
      if (utterance) {
        utterance = null;
        synth?.cancel();
        showIdle();
      }
      if (!audio.paused) audio.pause();
    }

    briefCards.push({ brief, leave });
    watchLeaving();

    let shownKey = "";

    function render() {
      if (!settled()) {
        brief.dataset.state = "loading";
        cfg.onWait?.();
        if (shownKey) {
          shownKey = "";
          resetAudio();
        }
        return;
      }
      const wait = revealAfter - Date.now();
      if (wait > 0) {
        clearTimeout(revealTimer);
        revealTimer = setTimeout(render, wait);
        return;
      }
      const value = summaryText();
      brief.dataset.state = "ready";
      cfg.onReady?.();
      say(source, cfg.sourceLabel?.() || "Verified rule");
      if (text.textContent !== value) text.textContent = value;
      const key = audioKey();
      if (key !== shownKey) {
        shownKey = key;
        shown = spokenText();
        prepareAudio();
      }
    }

    play.addEventListener("click", () => {
      if (play.getAttribute("aria-busy") === "true") return;
      if (play.dataset.clip === "ready") {
        if (audio.paused) audio.play().catch(() => noAudio());
        else audio.pause();
        return;
      }
      if (play.dataset.mode === "cedar") {
        requestCedar();
        return;
      }
      if (play.dataset.mode !== "device") return;
      if (utterance) {
        utterance = null;
        synth.cancel();
        showIdle();
        return;
      }
      const voice = localVoice();
      if (!voice) return;
      const next = new globalThis.SpeechSynthesisUtterance(shown);
      next.voice = voice;
      next.lang = voice.lang;
      next.rate = 0.95;
      next.onend = next.onerror = () => {
        if (utterance !== next) return;
        utterance = null;
        showIdle();
      };
      utterance = next;
      play.setAttribute("aria-pressed", "true");
      say(playLabel, "Pause");
      synth.speak(next);
    });
    audio.addEventListener("play", () => {
      play.setAttribute("aria-pressed", "true");
      say(playLabel, "Pause");
    });
    for (const name of ["pause", "ended"]) {
      audio.addEventListener(name, () => {
        if (play.dataset.clip === "ready") showIdle();
      });
    }
    audio.addEventListener("error", () => {
      if (!clipUrl) return;
      resetAudio();
      noAudio();
    });

    const watcher = new MutationObserver(render);
    for (const node of cfg.watch || []) {
      if (node) watcher.observe(node, { attributes: true, childList: true, subtree: true, characterData: true });
    }
    for (const [node, attributeFilter] of cfg.watchAttributes || []) {
      if (node) watcher.observe(node, { attributes: true, attributeFilter });
    }
    page.addEventListener("holidayrush:languagechange", () => {
      shownKey = "";
      render();
    });
    globalThis.addEventListener("pagehide", () => {
      shownKey = "";
      resetAudio();
    });
    render();
  }

  // Sentence boundaries: CJK end marks, or . ! ? followed by an uppercase letter or the end of the text.
  // Month abbreviations such as "dez. de 2026" stay inside their sentence.
  function sentences(value) {
    return String(value || "").split(/(?<=[。！？])|(?<=[.!?])\s+(?=[\p{Lu}\d"«“(])/u)
      .map((part) => part.trim()).filter(Boolean);
  }

  function textOf(node) {
    return (node?.textContent || "").trim().replace(/\s+/g, " ");
  }

  // Step 1: the basket decision card.
  function mountBrief() {
    const decision = page.getElementById("decision-section");
    if (!decision) return;
    const badge = page.getElementById("ship-status-badge");
    const answer = page.getElementById("ship-answer");
    const cause = page.getElementById("plain-cause");
    const nextAction = page.getElementById("plain-next-action");
    mountBriefCard({
      brief: page.getElementById("rp-brief"),
      text: page.getElementById("rp-brief-text"),
      source: page.getElementById("rp-brief-source"),
      play: page.getElementById("rp-brief-play"),
      playLabel: page.getElementById("rp-brief-play-label"),
      note: page.getElementById("rp-brief-audio-note"),
      audio: page.getElementById("rp-brief-audio"),
      onMount: () => decision.classList.add("rp-briefed"),
      // The badge already says "Do not ship"; the long answer stays for screen readers.
      onReady: () => decision.classList.toggle("rp-answer-in-badge", /badge-warn/.test(badge?.className || "")),
      settled() {
        const state = badge?.className || "";
        const value = cause?.textContent.trim() || "";
        return value && !/badge-neutral/.test(state) && !/^Loading/.test(value) && !/^Carregando|^Cargando|^正在/.test(value);
      },
      cardText() {
        // Short form: the last sentence of the verified cause. The full text stays in the dialog.
        const full = textOf(cause);
        const parts = sentences(full);
        if (parts.length > 1) return parts.at(-1);
        // Chinese joins both clauses with a full-width comma; keep the clause that names the cause.
        const clauses = full.split("，");
        return clauses.length > 1 ? clauses.at(-1) : full;
      },
      // The lot note joins the decision, which the narration never trims, so it is said once with the hold.
      // A late failure changes the narration, so a clip or a pending Cedar answer for the old text is dropped.
      parts: () => ({
        decision: [textOf(answer), lotCheckFailed(decision) ? lotFailedText() : ""].filter(Boolean).join(" "),
        reason: textOf(cause),
        step: textOf(nextAction),
      }),
      sourceLabel: () => (lotCheckFailed(decision) ? "Lot check failed." : "Verified rule"),
      caseKey: () => decision.dataset.summaryCaseKey || "",
      watch: [badge, cause, answer, nextAction],
      watchAttributes: [[decision, ["data-summary-case-key", "data-lot-check-failed"]]],
    });
  }

  // Step 2: incoming stock. Same card; the facts come from the verified shipment check on this page.
  // The guide marks the check as ready, no-lead (nothing can be simulated) or failed; each closes the card.
  function mountReceivingBrief() {
    const panel = page.getElementById("guided-receiving");
    const decision = page.getElementById("decision-section");
    if (!panel) return;
    const hold = page.getElementById("guided-receiving-hold");
    const status = page.getElementById("guided-receiving-status");
    const dates = page.getElementById("guided-receiving-dates");
    const next = page.getElementById("guided-to-simulation");
    const caption = () => page.querySelector("#guided-timeline figcaption");
    const state = () => panel.getAttribute("data-coverage") || "";
    const source = page.getElementById("rp-brief-receiving-source");
    const statusParts = () => sentences(textOf(status));
    const ready = () => !panel.hidden && Boolean(receivingLabel(panel)) && Boolean(textOf(status));
    mountBriefCard({
      brief: page.getElementById("rp-brief-receiving"),
      text: page.getElementById("rp-brief-receiving-text"),
      source,
      play: page.getElementById("rp-brief-receiving-play"),
      playLabel: page.getElementById("rp-brief-receiving-play-label"),
      note: page.getElementById("rp-brief-receiving-audio-note"),
      audio: page.getElementById("rp-brief-receiving-audio"),
      revealDelay: 700,
      onReady: () => panel.classList.add("rp-briefed"),
      // While a check runs (first entry, retry after a failure, re-entry), no badge from an earlier answer stays.
      onWait: () => {
        panel.classList.remove("rp-briefed");
        if (source) say(source, "");
      },
      settled: ready,
      sourceLabel: () => receivingLabel(panel),
      // The card keeps the first sentence of the verified status: who is expected with what, when, or why not.
      cardText: () => statusParts()[0] || "",
      // The status line already ends with its own verified guidance (test the receipt, confirm with the
      // supplier, or retry); that becomes the next step. The first sentence and the dates are the reason.
      parts: () => {
        const [fact, ...rest] = statusParts();
        const visibleCaption = caption() && !caption().hidden ? textOf(caption()) : "";
        return {
          decision: textOf(hold),
          reasonCaption: "Incoming stock",
          reason: [fact, visible(dates) ? textOf(dates) : "", visibleCaption].filter(Boolean).join(" "),
          step: rest.join(" "),
        };
      },
      caseKey: () => ["receiving", state(), decision?.dataset.summaryCaseKey || "", next?.getAttribute("href") || ""].join(":"),
      watch: [status, dates, next],
      watchAttributes: [[panel, ["hidden", "data-coverage"]], [decision, ["data-summary-case-key"]]],
    });
  }

  // Step 3 comparison (design explored in v0): completed orders for FEFO and the RushProof plan on one
  // scale. The axis starts near the values so the difference is visible, and says so in words.
  function renderCompare(figure, totals, riskDelta) {
    if (!figure) return;
    figure.replaceChildren();
    if (!totals) {
      figure.hidden = true;
      return;
    }
    const fill = (source, values) => (translator()?.text(source) || source)
      .replace(/\{(\w+)\}/g, (_, name) => (values && name in values ? values[name] : "{" + name + "}"));
    const low = Math.max(0, Math.floor((Math.min(totals.plan, totals.fefo) - Math.max(4, Math.abs(totals.gain))) / 5) * 5);
    const high = Math.ceil((Math.max(totals.plan, totals.fefo) + 3) / 5) * 5;
    const pct = (value) => ((value - low) / Math.max(high - low, 1)) * 100;
    const grid = element("div", "rp-cmp");
    grid.dataset.scaleOrigin = low > 0 ? "offset" : "zero";
    grid.setAttribute("aria-hidden", "true");
    // A soft break keeps the brand readable when large text no longer fits in one line.
    for (const [nameParts, sub, value, kind] of [
      [["FEFO"], "Earliest expiry first", totals.fefo, "fefo"],
      [["Rush", element("wbr"), "Proof"], "Includes this basket", totals.plan, "plan"],
    ]) {
      const label = element("div", "rp-cmp-label");
      const title = element("span", "rp-cmp-name");
      title.append(...nameParts);
      label.append(title, element("span", "rp-cmp-sub", sub));
      const track = element("div", "rp-cmp-track");
      const bar = element("div", "rp-cmp-bar rp-cmp-bar-" + kind);
      bar.style.width = pct(value).toFixed(2) + "%";
      track.append(bar);
      if (low > 0) track.append(element("span", "rp-cmp-break"));
      const amount = element("div", "rp-cmp-value");
      const longValue = element("span", "rp-cmp-long");
      longValue.textContent = fill("{count} orders", { count: value });
      const shortValue = element("span", "rp-cmp-short");
      shortValue.textContent = String(value);
      shortValue.setAttribute("aria-hidden", "true");
      amount.append(longValue, shortValue);
      grid.append(label, amount, track);
    }
    if (totals.gain !== 0) {
      const delta = element("div", "rp-cmp-delta");
      const span = element("span", "rp-cmp-delta-span");
      const from = Math.min(pct(totals.fefo), pct(totals.plan));
      const to = Math.max(pct(totals.fefo), pct(totals.plan));
      span.style.left = from.toFixed(2) + "%";
      span.style.width = (to - from).toFixed(2) + "%";
      const tag = element("span", "rp-cmp-delta-label");
      tag.textContent = fill(totals.gain > 0 ? "+{gain} orders" : "{gain} orders", { gain: totals.gain });
      tag.style.left = ((from + to) / 2).toFixed(2) + "%";
      delta.append(span, tag);
      grid.append(delta);
    }
    const axis = element("div", "rp-cmp-axis");
    for (let tick = low; tick <= high; tick += 5) {
      const mark = element("span");
      mark.textContent = String(tick);
      mark.style.left = pct(tick).toFixed(2) + "%";
      if (tick === low) mark.className = "first";
      if (tick === high) mark.className = "last";
      axis.append(mark);
    }
    grid.append(axis);
    figure.append(grid);
    const caption = element("figcaption", "rp-cmp-note");
    if (low > 0) caption.className += " rp-scale-offset";
    caption.textContent = low > 0
      ? fill("Scale starts at {start} orders.", { start: low })
      : fill("Completed orders.");
    figure.append(caption);
    const delta = Number.parseInt(riskDelta || "", 10);
    if (Number.isInteger(delta)) {
      const count = Math.abs(delta);
      const source = delta === 0 ? "Same number of remaining units at risk as FEFO."
        : delta < 0 ? (count === 1 ? "{count} fewer remaining unit at risk than FEFO." : "{count} fewer remaining units at risk than FEFO.")
          : (count === 1 ? "{count} more remaining unit at risk than FEFO." : "{count} more remaining units at risk than FEFO.");
      const risk = element("p", "rp-chip " + (delta <= 0 ? "rp-chip-accent" : "rp-chip-warn"));
      risk.textContent = fill(source, { count });
      figure.append(risk);
    }
    figure.hidden = false;
  }

  // Step 3: the receipt simulation. The card reads the verified totals the simulation page exposes on
  // #quantity-alternative; "Full analysis" opens the detailed comparison already on the page.
  function mountRecoveryBrief() {
    const result = page.getElementById("quantity-alternative");
    const brief = page.getElementById("rp-brief-recovery");
    if (!result || !brief) return;
    const action = page.getElementById("quantity-alternative-action");
    const summary = page.getElementById("quantity-alternative-summary");
    const more = page.getElementById("rp-brief-recovery-more");
    const numbers = () => {
      const plan = Number.parseInt(result.getAttribute("data-plan-orders") || "", 10);
      const fefo = Number.parseInt(result.getAttribute("data-fefo-orders") || "", 10);
      // Present only for the verified original simulation (see recovery.js originalKept).
      const rawKept = result.getAttribute("data-original-kept") || "";
      const kept = /^(0|[1-9][0-9]*)$/.test(rawKept) ? Number(rawKept) : NaN;
      return Number.isInteger(plan) && Number.isInteger(fefo)
        ? { plan, fefo, gain: plan - fefo, kept: Number.isSafeInteger(kept) && kept <= Math.min(plan, fefo) ? kept : null } : null;
    };
    const description = page.getElementById("quantity-description");
    const state = () => result.getAttribute("data-summary-state") || "";
    const descriptionParts = () => sentences(textOf(description));
    // Terminal states close the card: the verified alternative, or the simulation result without one.
    // With no inbound context, or when the simulation did not load, the card folds away; the page explains why.
    const ready = () => (state() === "ready"
      ? !result.hidden && Boolean(numbers()) && Boolean(textOf(summary)) && Boolean(textOf(action))
      : state() === "no-alternative" && descriptionParts().length > 0);
    const folded = () => state() === "none" || state() === "failed";
    const fill = (source, values) => (translator()?.text(source) || source).replace(/\{(\w+)\}/g, (_, name) => values[name]);
    // The current hold comes first, then the result, then one existing verification action, before any detail.
    const holdLine = page.getElementById("rp-brief-recovery-hold");
    const verify = page.getElementById("rp-brief-recovery-verify");
    let verifySource = null;
    const holdText = () => (state() === "no-alternative" ? descriptionParts()[0] || "" : textOf(action));
    const verifyTarget = () => {
      // Reuse an action the page already offers: test the confirmed receipt, else inspect the verified alternative.
      const receipt = page.getElementById("editable-receipt-shortcut");
      if (receipt && !receipt.hidden && !receipt.closest?.("[hidden], .hidden")) return receipt;
      const inspect = page.getElementById("inspect-coverage-repair");
      if (state() === "ready" && inspect && !inspect.disabled && !result.hidden) return inspect;
      return null;
    };
    const syncVerify = () => {
      if (!verify) return;
      verifySource = verifyTarget();
      verify.hidden = !verifySource;
      const label = verifySource ? textOf(verifySource) : "";
      if (verify.textContent !== label) verify.textContent = label;
    };
    verify?.addEventListener("click", () => {
      if (!verifySource) return;
      verifySource.click();
    });
    // AI suggestion only on the visible "Ask AI" action: at most one request in flight per verified case.
    // Full analysis never asks the AI; the checked facts never wait for it.
    const aiBox = page.getElementById("rp-brief-recovery-ai");
    const aiAsk = page.getElementById("rp-brief-recovery-ask");
    const aiLabel = page.getElementById("rp-brief-recovery-ai-label");
    const aiWait = page.getElementById("rp-brief-recovery-ai-wait");
    const aiNote = page.getElementById("rp-brief-recovery-ai-note");
    page.getElementById("rp-brief-recovery-ai-dots")?.replaceWith(aiDots());
    const aiText = page.getElementById("rp-brief-recovery-ai-text");
    const aiOpen = page.getElementById("rp-brief-recovery-ai-open");
    let aiKey = "";
    let aiJob = null;
    let aiResult = null;
    const caseKey = () => ["recovery", state(), result.getAttribute("data-plan-orders") || "", result.getAttribute("data-fefo-orders") || "",
      result.getAttribute("data-original-kept") || "",
      new URLSearchParams(globalThis.location?.search || "").get("order_id") || ""].join(":");
    const resetSuggestion = () => {
      aiJob?.abort();
      aiJob = null;
      aiResult = null;
      aiKey = "";
      if (!aiBox) return;
      aiBox.hidden = typeof globalThis.RushProofRecoverySuggestion !== "function" || !ready();
      aiBox.dataset.state = "idle";
      aiAsk.hidden = false;
      aiAsk.removeAttribute("aria-disabled");
      aiWait.hidden = true;
      aiNote.hidden = true;
      aiLabel.hidden = true;
      aiText.textContent = "";
      aiOpen.hidden = true;
    };
    const showSuggestion = () => {
      if (!aiBox || !aiResult) return;
      aiAsk.hidden = true;
      aiWait.hidden = true;
      aiNote.hidden = true;
      aiLabel.hidden = false;
      aiText.textContent = aiResult.text();
      aiOpen.hidden = false;
      aiBox.dataset.state = "ready";
      aiBox.hidden = false;
    };
    const requestSuggestion = async () => {
      const ask = globalThis.RushProofRecoverySuggestion;
      if (!aiBox || typeof ask !== "function" || !ready() || aiJob || aiResult) return;
      const key = caseKey();
      aiKey = key;
      const job = new AbortController();
      aiJob = job;
      const timer = setTimeout(() => job.abort(), 6500);
      aiAsk.setAttribute("aria-disabled", "true");
      aiWait.hidden = false;
      aiNote.hidden = true;
      aiBox.dataset.state = "loading";
      let answer = null;
      try {
        answer = await ask(job.signal);
      } catch {
        answer = null;
      } finally {
        clearTimeout(timer);
      }
      if (aiJob !== job) return;
      aiJob = null;
      aiWait.hidden = true;
      aiAsk.removeAttribute("aria-disabled");
      if (!answer || typeof answer.text !== "function" || key !== caseKey()) {
        // No checked AI answer: say so next to the action; the verified summary stands on its own.
        aiNote.hidden = false;
        aiBox.dataset.state = "idle";
        return;
      }
      const hadFocus = page.activeElement === aiAsk;
      aiResult = answer;
      showSuggestion();
      if (hadFocus) aiOpen.focus();
    };
    aiAsk?.addEventListener("click", requestSuggestion);
    aiOpen?.addEventListener("click", () => aiResult?.select?.());
    page.addEventListener?.("holidayrush:languagechange", () => {
      if (aiResult) showSuggestion();
    });
    // "Full analysis" leads to the current verified action: the alternative region, whose next two Tab stops are
    // Inspect and the downloadable proof (DOM order, no positive tabindex). Without that verified action it goes to
    // the comparison heading, but only when that section is already shown: a hidden or stale area is never revealed.
    const download = page.getElementById("download-coverage-repair");
    const visible = (node) => Boolean(node) && !node.hidden && !node.classList?.contains?.("hidden")
      && !node.closest?.("[hidden], .hidden");
    const actionReady = () => state() === "ready" && ready() && visible(result)
      && Boolean(download) && download.disabled === false && visible(download);
    const moreTarget = () => {
      if (actionReady()) return { region: result, focus: result };
      for (const id of ["quantity-comparison", "inbound-context-panel"]) {
        const section = page.getElementById(id);
        const heading = visible(section) ? section.querySelector("h2") : null;
        if (heading && visible(heading)) return { region: section, focus: heading };
      }
      return null;
    };
    const syncMore = () => {
      const id = moreTarget()?.region.id;
      if (more && id && more.getAttribute("aria-controls") !== id) more.setAttribute("aria-controls", id);
    };
    more?.addEventListener("click", () => {
      const target = moreTarget();
      syncMore();
      if (!target) return;
      // The sticky top bar can grow with enlarged text, so its real height decides where the region stops.
      const bar = page.querySelector?.(".topbar")?.getBoundingClientRect?.();
      if (Number.isFinite(bar?.bottom) && bar.bottom > 0) {
        target.region.style?.setProperty?.("--rp-sticky-offset", `${Math.ceil(bar.bottom)}px`);
      }
      target.region.scrollIntoView?.({ block: "start", behavior: globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      if (!target.focus.hasAttribute("tabindex")) target.focus.setAttribute("tabindex", "-1");
      target.focus.focus({ preventScroll: true });
    });
    mountBriefCard({
      brief,
      text: page.getElementById("rp-brief-recovery-text"),
      source: page.getElementById("rp-brief-recovery-source"),
      play: page.getElementById("rp-brief-recovery-play"),
      playLabel: page.getElementById("rp-brief-recovery-play-label"),
      note: page.getElementById("rp-brief-recovery-audio-note"),
      audio: page.getElementById("rp-brief-recovery-audio"),
      revealDelay: 700,
      settled: ready,
      onWait: () => {
        brief.hidden = folded();
        resetSuggestion();
        syncMore();
      },
      sourceLabel: () => "Simulation",
      cardText: () => {
        if (state() === "no-alternative") {
          // The verified description after its hold sentence, which leads the card, so a simulated fit never reads as a release.
          return descriptionParts().slice(1).join(" ");
        }
        const totals = numbers();
        if (!totals) return "";
        if (totals.gain > 0 && totals.kept !== null) {
          return fill("Original simulation: {count} orders, {gain} more than FEFO. Keeps {kept} of {fefo} FEFO orders.",
            { count: totals.plan, gain: totals.gain, kept: totals.kept, fefo: totals.fefo });
        }
        return totals.gain > 0
          ? fill("In the simulation, the RushProof plan completes {count} orders, {gain} more than FEFO.", { count: totals.plan, gain: totals.gain })
          : fill("In the simulation, both plans complete {count} orders.", { count: totals.plan });
      },
      onReady: () => {
        brief.hidden = false;
        if (holdLine) {
          const hold = holdText();
          if (holdLine.textContent !== hold) holdLine.textContent = hold;
          holdLine.hidden = !hold;
        }
        syncVerify();
        syncMore();
        // A new verified case starts with the Ask AI action again; the same case keeps its answer.
        if (!aiResult && !aiJob) resetSuggestion();
        else if (aiKey !== caseKey()) resetSuggestion();
        // No comparable plan: no gain chart, only the verified result.
        renderCompare(page.getElementById("recovery-compare"), state() === "ready" ? numbers() : null,
          result.getAttribute("data-risk-delta"));
      },
      parts: () => {
        if (state() === "no-alternative") {
          const [hold, ...rest] = descriptionParts();
          return { decision: hold || "", reasonCaption: "Simulation result", reason: rest.join(" "), step: "" };
        }
        return { decision: "", reasonCaption: "Simulation result", reason: textOf(summary), step: textOf(action) };
      },
      caseKey,
      watch: [summary, action, description],
      watchAttributes: [[result, ["hidden", "data-plan-orders", "data-fefo-orders", "data-risk-delta", "data-original-kept",
        "data-summary-state"]], [download, ["disabled", "hidden"]],
        [page.getElementById("quantity-comparison"), ["hidden"]]],
    });
  }

  function mountBriefs() {
    mountBrief();
    mountReceivingBrief();
    mountRecoveryBrief();
  }

  if (page.readyState === "loading") page.addEventListener("DOMContentLoaded", mountBriefs, { once: true });
  else mountBriefs();
})();

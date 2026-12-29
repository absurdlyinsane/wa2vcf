(() => {
  if (window.__waContactExporterInstalled) return;
  window.__waContactExporterInstalled = true;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const normalizeSpace = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const isVisible = (el) => {
    if (!(el instanceof Element)) return false;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" &&
      style.visibility !== "hidden" && Number(style.opacity || 1) > 0.01;
  };
  const rectCentre = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };

  let running = false;
  let stopRequested = false;

  async function progress(text, extra = {}) {
    await chrome.storage.local.set({
      waExportProgress: {
        text,
        running,
        updatedAt: Date.now(),
        ...extra
      }
    });
  }

  async function cdp(action, payload = {}) {
    const response = await chrome.runtime.sendMessage({
      type: "WA_CDP",
      action,
      ...payload
    });
    if (!response?.ok) {
      throw new Error(response?.error || `Browser interaction failed (${action}).`);
    }
    return response.result;
  }

  function checkStopped() {
    if (stopRequested) throw new Error("Export stopped by user.");
  }

  function selectorFirst(selectors, root = document) {
    for (const selector of selectors) {
      const el = root.querySelector(selector);
      if (el && isVisible(el)) return el;
    }
    return null;
  }

  function findNewChatButton() {
    const direct = selectorFirst([
      '[data-testid="chat-list-new-chat-btn"]',
      'button[aria-label="New chat"]',
      '[role="button"][aria-label="New chat"]',
      'button[title="New chat"]',
      '[role="button"][title="New chat"]',
      '[data-icon="new-chat-outline"]',
      '[data-icon="new-chat"]'
    ]);
    if (direct) return direct.closest('button,[role="button"]') || direct;

    const clickable = Array.from(document.querySelectorAll('button,[role="button"]'));
    return clickable.find((el) => {
      if (!isVisible(el)) return false;
      const label = normalizeSpace([
        el.getAttribute("aria-label"),
        el.getAttribute("title"),
        el.innerText
      ].filter(Boolean).join(" ")).toLowerCase();
      return label === "new chat" || label.startsWith("new chat ");
    }) || null;
  }

  function exactTextElements(text) {
    const target = normalizeSpace(text).toLowerCase();
    return Array.from(document.querySelectorAll('h1,h2,h3,[role="heading"],span,div,button'))
      .filter((el) => isVisible(el) && normalizeSpace(el.innerText || el.textContent).toLowerCase() === target);
  }

  function findPickerHeading() {
    const exact = exactTextElements("New chat");
    if (exact.length) {
      exact.sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return (ra.width * ra.height) - (rb.width * rb.height);
      });
      return exact[0];
    }
    return null;
  }

  function isPickerOpen() {
    return Boolean(findPickerHeading());
  }

  function getPickerRoot() {
    const heading = findPickerHeading();
    if (!heading) return null;

    let current = heading;
    let best = heading.parentElement || heading;
    for (let depth = 0; current && depth < 10; depth++, current = current.parentElement) {
      const r = current.getBoundingClientRect();
      if (r.width >= 220 && r.height >= 220 && r.left < window.innerWidth * 0.9) {
        best = current;
        if (current.matches('[role="dialog"],aside,section,[data-testid*="drawer"],[data-testid*="new-chat"]')) {
          return current;
        }
      }
    }
    return best;
  }

  const ignoredContactLabels = new Set([
    "new chat", "contacts on whatsapp", "frequently contacted", "recent chats",
    "new group", "new community", "new contact", "add contact", "contacts",
    "all contacts", "search", "search name or number", "cancel", "done"
  ]);

  function isPhoneLike(value) {
    const digits = String(value || "").replace(/\D/g, "");
    return digits.length >= 7 && digits.length <= 15 && /^[+\d\s().-]+$/.test(String(value || "").trim());
  }

  function findRowForLabel(labelEl, container) {
    const explicit = labelEl.closest(
      '[role="listitem"],[role="row"],[data-testid*="cell-frame"],[data-testid*="contact-row"],[data-testid*="contact-cell"]'
    );
    if (explicit && container.contains(explicit)) return explicit;

    const containerRect = container.getBoundingClientRect();
    let node = labelEl;
    for (let depth = 0; node && node !== container && depth < 10; depth++, node = node.parentElement) {
      const r = node.getBoundingClientRect();
      const titleCount = node.querySelectorAll('span[title]').length;
      const wideEnough = r.width >= Math.min(170, Math.max(100, containerRect.width * 0.45));
      if (r.height >= 34 && r.height <= 125 && wideEnough && titleCount <= 3) return node;
    }
    return labelEl.parentElement || labelEl;
  }

  function rowEntries(container) {
    if (!container) return [];
    const containerRect = container.getBoundingClientRect();
    const result = [];
    const seenNodes = new Set();

    const explicitRows = Array.from(container.querySelectorAll(
      '[role="listitem"],[role="row"],[data-testid*="cell-frame"]'
    )).filter(isVisible);

    const addRow = (row, labelEl = null) => {
      if (!row || seenNodes.has(row) || !isVisible(row)) return;
      seenNodes.add(row);
      const r = row.getBoundingClientRect();
      if (r.width < 140 || r.height < 28 || r.height > 150) return;
      if (r.bottom < containerRect.top - 5 || r.top > containerRect.bottom + 5) return;

      const titleSpan = row.querySelector('span[title]');
      const ariaLabel = row.getAttribute("aria-label") || labelEl?.getAttribute("aria-label") || "";
      const firstLine = normalizeSpace(String(row.innerText || "").split(/\r?\n/)[0]);
      const name = normalizeSpace(titleSpan?.getAttribute("title") ||
        labelEl?.getAttribute("title") || firstLine || ariaLabel || labelEl?.innerText);
      if (!name || name.length > 100 || ignoredContactLabels.has(name.toLowerCase()) ||
          name.toLowerCase().startsWith("search ")) return;

      const top = r.top - containerRect.top + container.scrollTop;
      const preview = normalizeSpace(row.innerText).slice(0, 240);
      const idNode = row.matches("[data-id],[data-jid]") ? row : row.querySelector("[data-id],[data-jid]");
      const stableId = idNode?.getAttribute("data-id") || idNode?.getAttribute("data-jid") || "";
      result.push({
        name,
        row,
        top,
        preview,
        stableId,
        x: r.left + r.width / 2,
        y: r.top + r.height / 2
      });
    };

    for (const row of explicitRows) addRow(row);

    // Fallback for WhatsApp builds that render contact rows without listitem/row roles.
    const labels = Array.from(container.querySelectorAll('span[title],[aria-label]')).filter(isVisible);
    for (const labelEl of labels) {
      const name = normalizeSpace(labelEl.getAttribute("title") || labelEl.getAttribute("aria-label") || labelEl.innerText);
      if (!name || ignoredContactLabels.has(name.toLowerCase()) || name.length > 100) continue;
      const row = findRowForLabel(labelEl, container);
      addRow(row, labelEl);
    }

    return result.sort((a, b) => a.top - b.top);
  }

  function scrollableElements(root) {
    const elements = [root, ...Array.from(root.querySelectorAll("*")).slice(0, 12000)];
    return elements.filter((el) => {
      if (!isVisible(el)) return false;
      const style = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return ["auto", "scroll"].includes(style.overflowY) &&
        el.scrollHeight > el.clientHeight + 35 && r.width > 150 && r.height > 120;
    });
  }

  function findContactScroller() {
    const root = getPickerRoot();
    const searchRoots = root ? [root] : [document];
    let candidates = [];
    for (const searchRoot of searchRoots) {
      candidates = scrollableElements(searchRoot).map((el) => {
        const r = el.getBoundingClientRect();
        const entries = rowEntries(el);
        const headingContext = normalizeSpace(searchRoot.innerText).toLowerCase().includes("new chat");
        const score = entries.length * 100 + Math.min(500, el.clientHeight) / 5 +
          Math.min(3000, el.scrollHeight - el.clientHeight) / 30 +
          (headingContext ? 800 : 0) + (r.left < 650 ? 80 : 0) +
          (el.matches('[role="list"],[role="grid"]') ? 250 : 0);
        return { el, entries, score };
      }).filter((candidate) => candidate.entries.length > 0);
      if (candidates.length) break;
    }

    if (!candidates.length && root) {
      // Some WhatsApp builds put the contact list in a virtualised element without overflow styles.
      const descendants = [root, ...Array.from(root.querySelectorAll('[role="list"],[role="grid"],[data-testid*="list"]'))];
      candidates = descendants.map((el) => {
        const entries = rowEntries(el);
        return { el, entries, score: entries.length * 100 + el.clientHeight / 5 };
      }).filter((candidate) => candidate.entries.length > 0);
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates[0]?.el || null;
  }

  function findPickerSearchInput() {
    const root = getPickerRoot() || document;
    const inputs = Array.from(root.querySelectorAll('input,textarea,[contenteditable="true"],[role="textbox"]'))
      .filter(isVisible);
    const scored = inputs.map((el) => {
      const text = [el.getAttribute("placeholder"), el.getAttribute("aria-label"), el.getAttribute("title")]
        .filter(Boolean).join(" ").toLowerCase();
      const rect = el.getBoundingClientRect();
      let score = 0;
      if (/name or number|search contacts|search people/.test(text)) score += 180;
      else if (/search/.test(text)) score += 65;
      if (/start new chat|messages|chats/.test(text)) score -= 70;
      if (el.matches('input[type="text"],input:not([type])')) score += 20;
      if (rect.width > 150) score += 10;
      if (rect.top < window.innerHeight * 0.4) score += 10;
      return { el, score };
    }).sort((a, b) => b.score - a.score);
    return scored[0]?.el || null;
  }

  async function clickElement(el) {
    if (!el || !isVisible(el)) return false;
    el.scrollIntoView({ block: "center", inline: "nearest" });
    await sleep(80);
    await cdp("click", rectCentre(el));
    return true;
  }

  async function openNewChat() {
    checkStopped();
    if (isPickerOpen()) return;
    const button = findNewChatButton();
    if (!button) {
      throw new Error("Couldn't locate WhatsApp's New chat button. Reload WhatsApp Web and try again.");
    }
    await clickElement(button);
    for (let i = 0; i < 32; i++) {
      checkStopped();
      if (isPickerOpen()) return;
      await sleep(200);
    }
    throw new Error("The New chat contact picker did not open. WhatsApp's interface may have changed.");
  }

  async function scanAllContacts() {
    await openNewChat();
    await progress("Scanning the New chat contact list…");

    let container = null;
    for (let i = 0; i < 20; i++) {
      container = findContactScroller();
      if (container) break;
      await sleep(250);
    }
    if (!container) {
      throw new Error("Couldn't identify the New chat contact list or its scroll area.");
    }

    const found = new Map();
    let lastScroll = -1;
    let stableAtBottom = 0;
    let lastHeight = container.scrollHeight;

    container.scrollTop = 0;
    container.dispatchEvent(new Event("scroll", { bubbles: true }));
    await sleep(350);

    for (let step = 0; step < 1000; step++) {
      checkStopped();
      if (!container.isConnected) {
        container = findContactScroller();
        if (!container) throw new Error("The contact list changed while scanning.");
      }

      for (const entry of rowEntries(container)) {
        const position = Math.round(entry.top / 8) * 8;
        const key = entry.stableId ? `id\u0000${entry.stableId}` : `${entry.name}\u0000${position}`;
        if (!found.has(key)) found.set(key, {
          name: entry.name,
          position,
          preview: entry.preview,
          stableId: entry.stableId
        });
      }

      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      if (container.scrollTop >= maxScroll - 4) {
        if (container.scrollHeight === lastHeight) stableAtBottom++;
        else stableAtBottom = 0;
        lastHeight = container.scrollHeight;
        if (stableAtBottom >= 3) break;
        await sleep(450);
        container.scrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
      } else {
        stableAtBottom = 0;
        lastScroll = container.scrollTop;
        container.scrollTop = Math.min(maxScroll, container.scrollTop + Math.max(220, container.clientHeight * 0.72));
        container.dispatchEvent(new Event("scroll", { bubbles: true }));
        await sleep(300);
        if (container.scrollTop === lastScroll) {
          await sleep(500);
          if (container.scrollTop === lastScroll) break;
        }
      }
    }

    const contacts = Array.from(found.values()).sort((a, b) => a.position - b.position);
    if (!contacts.length) {
      throw new Error("The New chat list opened, but no contact names were detected.");
    }

    const occurrenceMap = new Map();
    for (const contact of contacts) {
      const occurrence = occurrenceMap.get(contact.name) || 0;
      contact.occurrence = occurrence;
      occurrenceMap.set(contact.name, occurrence + 1);
    }
    return contacts;
  }

  async function setSearchText(input, text) {
    if (!input) throw new Error("Couldn't find the contact search field in New chat.");
    await clickElement(input);
    await cdp("type", { text });
    await sleep(650);
  }

  function exactMatchingRows(container, name) {
    return rowEntries(container).filter((entry) => entry.name === name);
  }

  async function chooseContact(contact) {
    await openNewChat();
    const input = findPickerSearchInput();
    if (!input) throw new Error("Couldn't find the search field in the New chat picker.");
    await setSearchText(input, contact.name);

    let container = findContactScroller();
    if (!container) {
      const root = getPickerRoot();
      if (root) container = root;
    }
    if (!container) throw new Error("The filtered contact results were not found.");

    // Search results may be virtualised; return to their first item before matching duplicates.
    if (container.scrollTop !== 0) {
      container.scrollTop = 0;
      container.dispatchEvent(new Event("scroll", { bubbles: true }));
      await sleep(250);
    }

    let matches = exactMatchingRows(container, contact.name);
    for (let retry = 0; retry < 5; retry++) {
      if (matches.length > contact.occurrence ||
          (contact.stableId && matches.some((entry) => entry.stableId === contact.stableId))) break;
      await sleep(250);
      container = findContactScroller() || container;
      matches = exactMatchingRows(container, contact.name);
    }

    let chosenIndex = contact.stableId
      ? matches.findIndex((entry) => entry.stableId === contact.stableId)
      : -1;
    if (chosenIndex < 0) chosenIndex = contact.occurrence;
    if (!matches.length || chosenIndex < 0 || chosenIndex >= matches.length) {
      return { selected: false, reason: "No exact matching result (or duplicate result index) appeared." };
    }

    const chosen = matches[chosenIndex];
    await clickElement(chosen.row);
    for (let i = 0; i < 30; i++) {
      checkStopped();
      if (!isPickerOpen()) return { selected: true };
      await sleep(200);
    }
    return { selected: false, reason: "The contact result did not open." };
  }

  function findConversationHeader(name) {
    const headers = Array.from(document.querySelectorAll('#main header,[data-testid="conversation-header"],header'))
      .filter(isVisible);
    const mainHeader = headers.find((header) => header.closest("#main")) || headers[0];
    if (!mainHeader) return null;
    const named = Array.from(mainHeader.querySelectorAll('span[title],[title]'))
      .find((el) => normalizeSpace(el.getAttribute("title")) === name && isVisible(el));
    if (named) return named.closest('button,[role="button"]') || named;
    return mainHeader;
  }

  function contactInfoPane() {
    const knownDrawer = document.querySelector('div[data-testid="drawer-right"]');
    if (knownDrawer && isVisible(knownDrawer)) return knownDrawer;

    const headings = exactTextElements("Contact info");
    const candidates = [];
    for (const heading of headings) {
      let current = heading;
      for (let depth = 0; current && depth < 9; depth++, current = current.parentElement) {
        const r = current.getBoundingClientRect();
        if (r.width > 220 && r.height > 220 && r.left > window.innerWidth * 0.2) {
          candidates.push(current);
        }
      }
    }
    candidates.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return (ra.width * ra.height) - (rb.width * rb.height);
    });
    return candidates[0] || null;
  }

  async function openContactInfo(name) {
    const headerTarget = findConversationHeader(name);
    if (!headerTarget) return false;
    await clickElement(headerTarget);
    for (let i = 0; i < 30; i++) {
      checkStopped();
      const pane = contactInfoPane();
      if (pane) return pane;
      await sleep(200);
    }
    return null;
  }

  function normalizePhone(raw) {
    let value = String(raw || "").trim();
    value = value.replace(/[\u200e\u200f\u202a-\u202e]/g, "");
    const digits = value.replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15) return null;
    if (/^00/.test(value.replace(/[\s().-]/g, ""))) return `+${digits.slice(2)}`;
    if (value.trim().startsWith("+")) return `+${digits}`;
    return digits;
  }

  function extractPhones(pane, name) {
    const numbers = new Set();
    const add = (candidate) => {
      const normalized = normalizePhone(candidate);
      if (normalized) numbers.add(normalized);
    };

    for (const anchor of pane.querySelectorAll('a[href^="tel:"]')) {
      try { add(decodeURIComponent(anchor.getAttribute("href").slice(4))); }
      catch (_) { add(anchor.getAttribute("href").slice(4)); }
    }

    // Current WhatsApp Web builds expose the phone/username line under this test ID.
    for (const element of pane.querySelectorAll('[data-testid="contact-info-secondary-title"]')) {
      const text = normalizeSpace(element.innerText || element.textContent);
      const candidates = text.match(/(?:\+|00)?\d[\d\s().-]{5,}\d/g) || [];
      for (const candidate of candidates) add(candidate);
    }

    for (const element of pane.querySelectorAll('[title],[aria-label]')) {
      if (!isVisible(element)) continue;
      for (const attr of ["title", "aria-label"]) {
        const value = String(element.getAttribute(attr) || "").trim();
        // Avoid turning dates, timestamps, and unrelated UI labels into phone numbers.
        if (isPhoneLike(value) || /(?:tel:|\+\s*\d)/i.test(value)) add(value.replace(/^tel:/i, ""));
      }
    }

    const lines = String(pane.innerText || "").split(/\r?\n/).map(normalizeSpace).filter(Boolean);
    for (const line of lines) {
      if (line === name || /^(contact info|about|media|links|docs|starred messages|groups in common)$/i.test(line)) continue;
      const candidates = line.match(/(?:\+|00)?\d[\d\s().-]{5,}\d/g) || [];
      for (const candidate of candidates) {
        const digits = candidate.replace(/\D/g, "");
        const onlyNumberText = /^[+\d\s().-]+$/.test(line);
        if (digits.length >= 7 && digits.length <= 15 && (onlyNumberText || candidate.startsWith("+") || candidate.startsWith("00"))) {
          add(candidate);
        }
      }
    }

    // WhatsApp sometimes exposes the account's phone-based JID in rendered DOM attributes.
    for (const element of [pane, ...Array.from(pane.querySelectorAll("[data-id],[data-jid]"))]) {
      for (const attr of ["data-id", "data-jid"]) {
        const value = element.getAttribute?.(attr) || "";
        const match = value.match(/^(\d{7,15})@c\.us$/);
        if (match) add(match[1]);
      }
    }

    return Array.from(numbers);
  }

  async function closeContactInfo() {
    if (!contactInfoPane()) return;
    await cdp("pressEscape");
    for (let i = 0; i < 10; i++) {
      if (!contactInfoPane()) return;
      await sleep(150);
    }

    const pane = contactInfoPane();
    if (pane) {
      const close = Array.from(pane.querySelectorAll('button,[role="button"]')).find((el) => {
        if (!isVisible(el)) return false;
        const label = `${el.getAttribute("aria-label") || ""} ${el.getAttribute("title") || ""}`.toLowerCase();
        return /close|back/.test(label);
      });
      if (close) await clickElement(close);
    }
    await sleep(250);
  }

  function escapeVCard(value) {
    return String(value || "")
      .replace(/\\/g, "\\\\")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,")
      .replace(/\r?\n/g, " ");
  }

  function foldVCardLine(line, maxBytes = 75) {
    const parts = [];
    let current = "";
    let bytes = 0;
    for (const character of line) {
      const size = new TextEncoder().encode(character).length;
      if (bytes + size > maxBytes && current) {
        parts.push(current);
        current = " " + character;
        bytes = 1 + size;
      } else {
        current += character;
        bytes += size;
      }
    }
    parts.push(current);
    return parts.join("\r\n");
  }

  function makeVCard(contacts) {
    const lines = [];
    let totalPhones = 0;
    for (const [name, phoneSet] of contacts) {
      const escapedName = escapeVCard(name);
      lines.push("BEGIN:VCARD", "VERSION:3.0");
      lines.push(`FN:${escapedName}`);
      lines.push(`N:;${escapedName};;;`);
      for (const phone of phoneSet) {
        lines.push(`TEL;TYPE=CELL:${phone}`);
        totalPhones++;
      }
      lines.push("END:VCARD");
    }
    return {
      text: lines.map((line) => foldVCardLine(line)).join("\r\n") + "\r\n",
      totalPhones
    };
  }

  async function downloadVCard(text) {
    const blob = new Blob([text], { type: "text/vcard;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `whatsapp_contacts_${new Date().toISOString().slice(0, 10)}.vcf`;
    anchor.style.display = "none";
    document.documentElement.appendChild(anchor);
    anchor.click();
    anchor.remove();
    await sleep(1200);
    URL.revokeObjectURL(url);
  }

  async function runExport() {
    if (running) return;
    running = true;
    stopRequested = false;
    let debuggerAttached = false;
    let keepAliveTimer = null;

    try {
      await progress("Connecting to WhatsApp Web…");
      await cdp("attach");
      debuggerAttached = true;
      keepAliveTimer = setInterval(() => {
        chrome.runtime.sendMessage({ type: "WA_CDP", action: "ping" }).catch(() => {});
      }, 15000);

      const contactEntries = await scanAllContacts();
      await progress(`Found ${contactEntries.length} contact entries. Starting automatic number collection…`, {
        total: contactEntries.length,
        processed: 0,
        exported: 0,
        phones: 0
      });

      const byName = new Map();
      let processed = 0;
      let phonesFound = 0;
      let skipped = 0;
      const failures = [];

      for (let index = 0; index < contactEntries.length; index++) {
        checkStopped();
        const contact = contactEntries[index];
        await progress(`Contact ${index + 1}/${contactEntries.length}: ${contact.name}`, {
          total: contactEntries.length,
          processed,
          exported: byName.size,
          phones: phonesFound
        });

        try {
          const selected = await chooseContact(contact);
          if (!selected.selected) {
            skipped++;
            failures.push(`${contact.name}: ${selected.reason}`);
          } else {
            await sleep(350);
            const pane = await openContactInfo(contact.name);
            if (!pane) {
              skipped++;
              failures.push(`${contact.name}: Contact info pane did not open.`);
            } else {
              const phones = extractPhones(pane, contact.name);
              if (phones.length) {
                if (!byName.has(contact.name)) byName.set(contact.name, new Set());
                const set = byName.get(contact.name);
                for (const phone of phones) {
                  if (!set.has(phone)) {
                    set.add(phone);
                    phonesFound++;
                  }
                }
              } else {
                skipped++;
              }
              await closeContactInfo();
            }
          }
        } catch (contactError) {
          skipped++;
          failures.push(`${contact.name}: ${contactError.message}`);
          try { await closeContactInfo(); } catch (_) {}
        }

        processed++;
        await progress(`Processed ${processed}/${contactEntries.length} · ${byName.size} names · ${phonesFound} numbers`, {
          total: contactEntries.length,
          processed,
          exported: byName.size,
          phones: phonesFound,
          skipped
        });
      }

      if (!byName.size) {
        const details = failures.slice(0, 3).join(" | ");
        throw new Error(`No phone numbers were extracted from ${contactEntries.length} contact entries.${details ? ` ${details}` : ""}`);
      }

      const vcard = makeVCard(byName);
      await downloadVCard(vcard.text);
      const message = `Finished: ${byName.size} vCards, ${vcard.totalPhones} phone numbers. ${skipped} entries skipped.`;
      await progress(message, {
        done: true,
        running: false,
        total: contactEntries.length,
        processed,
        exported: byName.size,
        phones: vcard.totalPhones,
        skipped,
        failures: failures.slice(0, 20)
      });
    } catch (error) {
      const message = error?.message || String(error);
      await progress(message, { done: true, running: false, error: true });
    } finally {
      running = false;
      if (keepAliveTimer) clearInterval(keepAliveTimer);
      if (debuggerAttached) {
        try { await cdp("detach"); } catch (_) {}
      }
      const current = await chrome.storage.local.get("waExportProgress").catch(() => ({}));
      if (current.waExportProgress) {
        await chrome.storage.local.set({
          waExportProgress: { ...current.waExportProgress, running: false }
        }).catch(() => {});
      }
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "WA_EXPORT_START") {
      if (running) {
        sendResponse({ ok: true, alreadyRunning: true });
        return false;
      }
      runExport();
      sendResponse({ ok: true, started: true });
      return false;
    }

    if (message?.type === "WA_EXPORT_STOP") {
      stopRequested = true;
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });
})();

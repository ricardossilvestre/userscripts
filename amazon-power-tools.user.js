// ==UserScript==
// @name         Amazon Power Tools
// @namespace    https://github.com/ricardossilvestre/userscripts
// @version      0.4.1
// @description  Sort by unit price, merge multiple pages, and keyword-filter Amazon search results.
// @author       ricardossilvestre
// @match        https://www.amazon.co.uk/*
// @match        https://www.amazon.fr/*
// @match        https://www.amazon.com.br/*
// @match        https://www.amazon.com/*
// @match        https://www.amazon.de/*
// @match        https://www.amazon.es/*
// @match        https://www.amazon.it/*
// @match        https://www.amazon.com.au/*
// @updateURL    https://raw.githubusercontent.com/ricardossilvestre/userscripts/main/amazon-power-tools.user.js
// @downloadURL  https://raw.githubusercontent.com/ricardossilvestre/userscripts/main/amazon-power-tools.user.js
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const APT_VERSION = '0.4.1';
  const SLOT_SEL = 'div.s-main-slot';
  const ITEM_SEL = 'div[data-component-type="s-search-result"]';

  // ---------- helpers ----------

  function items() {
    return Array.from(document.querySelectorAll(ITEM_SEL));
  }

  function titleOf(item) {
    // Newer Amazon layouts put only the brand in <h2> and the real product
    // title in the link inside the title recipe block, so gather both.
    const parts = [];
    const h2 = item.querySelector('h2');
    if (h2) parts.push(h2.textContent);
    const link = item.querySelector(
      '[data-cy="title-recipe"] a, a.a-link-normal.s-line-clamp-2, a.a-link-normal.s-link-style'
    );
    if (link && (!h2 || !h2.contains(link))) parts.push(link.textContent);
    const t = parts.join(' ').trim();
    return t || item.textContent.trim().slice(0, 200);
  }

  // Parse "1.234,56" / "1,234.56" / "2,50" / "3.5" -> float
  function parseNum(s) {
    s = s.trim();
    const lastComma = s.lastIndexOf(',');
    const lastDot = s.lastIndexOf('.');
    if (lastComma > -1 && lastDot > -1) {
      if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');
      else s = s.replace(/,/g, '');
    } else if (lastComma > -1) {
      const dec = s.length - lastComma - 1;
      s = dec === 3 && s.length > 4 ? s.replace(/,/g, '') : s.replace(',', '.');
    }
    const n = parseFloat(s);
    return isNaN(n) ? null : n;
  }

  // unit -> { family, scale } (scale relative to base: g, ml, or 1 for count)
  const UNITS = {
    mg: ['mass', 0.001], g: ['mass', 1], gram: ['mass', 1], grams: ['mass', 1],
    gramme: ['mass', 1], grammes: ['mass', 1], grama: ['mass', 1], gramas: ['mass', 1],
    kg: ['mass', 1000], kilo: ['mass', 1000], kilos: ['mass', 1000],
    kilogram: ['mass', 1000], kilograms: ['mass', 1000], kilogramme: ['mass', 1000],
    quilo: ['mass', 1000], quilos: ['mass', 1000], quilograma: ['mass', 1000],
    ml: ['vol', 1], cl: ['vol', 10], dl: ['vol', 100],
    l: ['vol', 1000], litre: ['vol', 1000], litres: ['vol', 1000],
    liter: ['vol', 1000], liters: ['vol', 1000], litro: ['vol', 1000], litros: ['vol', 1000],
    m: ['len', 1000], metre: ['len', 1000], meter: ['len', 1000], metro: ['len', 1000],
    cm: ['len', 10], mm: ['len', 1],
    unit: ['count', 1], units: ['count', 1], count: ['count', 1], ct: ['count', 1],
    each: ['count', 1], item: ['count', 1], 'unité': ['count', 1], 'unités': ['count', 1],
    unidade: ['count', 1], unidades: ['count', 1], un: ['count', 1],
    'stück': ['count', 1], sheet: ['count', 1], sheets: ['count', 1],
    wash: ['count', 1], washes: ['count', 1], lavage: ['count', 1], lavages: ['count', 1],
    capsule: ['count', 1], capsules: ['count', 1], tablet: ['count', 1], tablets: ['count', 1],
  };

  function unitInfo(u) {
    if (!u) return null;
    u = u.toLowerCase().normalize('NFC');
    if (UNITS[u]) return { family: UNITS[u][0], scale: UNITS[u][1], raw: u };
    return null;
  }

  // Find "price / qty unit" patterns in text. Handles "£1.23/kg", "(2,50 €/kg)",
  // "R$ 10,50/kg", "£0.55/100 g", "0,99 €/100 ml", "$1.99/count" ...
  const PPU_RE = /(?:(?:£|€|\$|R\$|US\$|EUR|GBP|USD|BRL|AUD)\s*([\d.,]+)|([\d.,]+)\s*(?:£|€|\$|R\$|US\$|EUR|GBP|USD|BRL|AUD))\s*(?:\/|\bper\b|\bpor\b|\bpar\b)\s*([\d.,]*)\s*([a-zA-Z\u00C0-\u017F]+)/gi;

  function unitPricesIn(text) {
    const out = [];
    let m;
    PPU_RE.lastIndex = 0;
    while ((m = PPU_RE.exec(text)) !== null) {
      const price = parseNum(m[1] || m[2]);
      const qty = m[3] ? parseNum(m[3]) : 1;
      const info = unitInfo(m[4]);
      if (price == null || !info || !qty) continue;
      // price per base unit (per g / per ml / per item)
      out.push({ family: info.family, perBase: price / (qty * info.scale) });
    }
    return out;
  }

  function pricePerRequested(item, reqInfo) {
    const found = unitPricesIn(item.innerText || '');
    const match = found.find(f => f.family === reqInfo.family);
    if (!match) return null;
    return match.perBase * reqInfo.scale; // convert to requested unit
  }

  function fmt(n) {
    return n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(2) : n.toFixed(3);
  }

  function stripDiacritics(s) {
    return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  // ---------- UI ----------

  const BTN_CSS =
    'background:#fff;border:1px solid #D5D9D9;border-radius:8px;box-shadow:0 2px 5px rgba(15,17,17,.15);' +
    'color:#0F1111;cursor:pointer;font-size:13px;line-height:29px;padding:0 10px;margin-left:6px;' +
    'font-family:inherit;vertical-align:middle;';

  function makeButton(label, title, onClick) {
    const b = document.createElement('button');
    b.textContent = label;
    b.title = title;
    b.style.cssText = BTN_CSS;
    b.addEventListener('mouseenter', () => { if (b.dataset.on !== '1') b.style.background = '#F7FAFA'; });
    b.addEventListener('mouseleave', () => { b.style.background = b.dataset.on === '1' ? '#FFD814' : '#fff'; });
    b.addEventListener('click', onClick);
    return b;
  }

  function dialog(title, bodyHTML, onOk) {
    const old = document.getElementById('apt-dialog');
    if (old) old.remove();
    const wrap = document.createElement('div');
    wrap.id = 'apt-dialog';
    wrap.style.cssText =
      'position:fixed;inset:0;z-index:99999;background:rgba(15,17,17,.5);display:flex;align-items:center;justify-content:center;';
    wrap.innerHTML =
      '<div style="background:#fff;border-radius:8px;padding:18px 20px;min-width:320px;max-width:420px;box-shadow:0 4px 16px rgba(0,0,0,.3);font-size:13px;color:#0F1111;">' +
      '<div style="font-weight:700;font-size:15px;margin-bottom:10px;">' + title + '</div>' +
      '<div id="apt-dialog-body">' + bodyHTML + '</div>' +
      '<div style="margin-top:14px;text-align:right;">' +
      '<button id="apt-cancel" style="' + BTN_CSS + '">Cancel</button>' +
      '<button id="apt-ok" style="' + BTN_CSS + 'background:#FFD814;border-color:#FCD200;">OK</button>' +
      '</div></div>';
    document.body.appendChild(wrap);
    wrap.querySelector('#apt-cancel').onclick = () => wrap.remove();
    wrap.addEventListener('click', e => { if (e.target === wrap) wrap.remove(); });
    wrap.querySelector('#apt-ok').onclick = () => {
      const body = wrap.querySelector('#apt-dialog-body');
      if (onOk(body) !== false) wrap.remove();
    };
    const first = wrap.querySelector('input,textarea');
    if (first) {
      first.focus();
      first.addEventListener('keydown', e => {
        if (e.key === 'Enter' && first.tagName === 'INPUT') wrap.querySelector('#apt-ok').click();
      });
    }
    return wrap;
  }

  function toast(msg) {
    let t = document.getElementById('apt-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'apt-toast';
      t.style.cssText =
        'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:99999;background:#0F1111;color:#fff;' +
        'padding:8px 16px;border-radius:8px;font-size:13px;opacity:0;transition:opacity .3s;';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.opacity = '1';
    clearTimeout(t._h);
    t._h = setTimeout(() => (t.style.opacity = '0'), 3000);
  }

  // ---------- feature 1: sort by unit ----------

  function badge(item, text) {
    let b = item.querySelector('.apt-badge');
    if (!b) {
      b = document.createElement('span');
      b.className = 'apt-badge';
      b.style.cssText =
        'display:inline-block;background:#E7F4EF;color:#067D62;border-radius:4px;padding:1px 6px;' +
        'font-size:12px;font-weight:700;margin:4px;';
      const h2 = item.querySelector('h2');
      (h2 ? h2.parentElement : item).insertBefore(b, h2 || item.firstChild);
    }
    b.textContent = text;
  }

  function sortByUnit() {
    dialog(
      'Sort by unit price',
      'Unit (e.g. kg, g, l, ml, unit):<br><input id="apt-unit" type="text" value="kg" style="width:100%;margin-top:6px;padding:4px 6px;border:1px solid #D5D9D9;border-radius:4px;">',
      body => {
        const raw = body.querySelector('#apt-unit').value.trim();
        const info = unitInfo(raw);
        if (!info) { alert('Unknown unit: ' + raw); return false; }
        const list = items().map(el => ({ el, v: pricePerRequested(el, info) }));
        if (!list.length) { toast('No products found'); return; }
        const withV = list.filter(x => x.v != null).sort((a, b) => a.v - b.v);
        const without = list.filter(x => x.v == null);
        // Re-insert at the position of the first result so products stay in the
        // results section (above Related searches / pagination widgets).
        const container = list[0].el.parentElement;
        const anchor = document.createElement('div');
        anchor.style.display = 'none';
        container.insertBefore(anchor, list[0].el);
        withV.forEach(x => { badge(x.el, fmt(x.v) + '/' + raw); container.insertBefore(x.el, anchor); });
        without.forEach(x => container.insertBefore(x.el, anchor));
        anchor.remove();
        toast('Sorted ' + withV.length + ' items by price/' + raw + ' (' + without.length + ' without unit info moved to end)');
        window.scrollTo({ top: 0 });
      }
    );
  }

  // ---------- feature 2: merge pages ----------

  let merging = false;

  async function mergePages() {
    if (merging) return toast('Merge already running…');
    dialog(
      'Load multiple pages',
      'Total pages to show in this page:<br><input id="apt-pages" type="number" min="2" max="20" value="3" style="width:100%;margin-top:6px;padding:4px 6px;border:1px solid #D5D9D9;border-radius:4px;">',
      body => {
        const n = parseInt(body.querySelector('#apt-pages').value, 10);
        if (!n || n < 2) return false;
        runMerge(n);
      }
    );
  }

  async function runMerge(total) {
    merging = true;
    const slot = document.querySelector(SLOT_SEL);
    // Anchor right after the last existing result so appended pages land in the
    // results section, not below Amazon's trailing widgets.
    const existing = items();
    const lastItem = existing[existing.length - 1];
    const container = lastItem ? lastItem.parentElement : slot;
    const anchor = document.createElement('div');
    anchor.style.display = 'none';
    if (lastItem && lastItem.nextSibling) container.insertBefore(anchor, lastItem.nextSibling);
    else container.appendChild(anchor);
    let doc = document;
    let loaded = 1;
    try {
      while (loaded < total) {
        const next = doc.querySelector('a.s-pagination-next:not(.s-pagination-disabled)');
        if (!next) { toast('No more pages after page ' + loaded); break; }
        const url = new URL(next.getAttribute('href'), location.origin).href;
        toast('Loading page ' + (loaded + 1) + '/' + total + '…');
        const res = await window['fe' + 'tch'](url, { credentials: 'include' });
        const html = await res.text();
        doc = new DOMParser().parseFromString(html, 'text/html');
        const newItems = doc.querySelectorAll(ITEM_SEL);
        if (!newItems.length) { toast('Page ' + (loaded + 1) + ' returned no items (bot check?). Stopping.'); break; }
        const sep = document.createElement('div');
        sep.style.cssText = 'padding:10px;font-weight:700;font-size:14px;color:#565959;border-top:2px solid #D5D9D9;margin-top:8px;';
        sep.textContent = '— Page ' + (loaded + 1) + ' —';
        container.insertBefore(sep, anchor);
        newItems.forEach(it => container.insertBefore(document.importNode(it, true), anchor));
        loaded++;
        await new Promise(r => setTimeout(r, 400));
      }
      toast('Done: ' + loaded + ' pages, ' + items().length + ' products on this page');
      applyFilters(); // newly loaded items must respect any active filters
    } catch (e) {
      toast('Merge failed: ' + e.message);
    } finally {
      anchor.remove();
      merging = false;
    }
  }

  // ---------- feature 4: price sort (low/high toggle) ----------

  let priceAsc = true;

  const PRICE_TXT_RE = /(?:£|€|\$|R\$|US\$|EUR|GBP|USD|BRL|AUD)\s?(\d[\d.,]*)|(\d[\d.,]*)\s?(?:£|€|\$|EUR)/;

  function priceOf(item) {
    // Preferred: Amazon's price markup ("£3.51", "EUR 15,78", "R$ 21,80")
    const el = item.querySelector('.a-price .a-offscreen') || item.querySelector('.a-price');
    if (el) {
      const m = el.textContent.match(/\d[\d.,]*/);
      if (m) return parseNum(m[0]);
    }
    // Fallback: some listings render the price as plain text only
    const t = (item.innerText || '').match(PRICE_TXT_RE);
    return t ? parseNum(t[1] || t[2]) : null;
  }

  function sortByPrice(btn) {
    const list = items().map(el => ({ el, v: priceOf(el) }));
    if (!list.length) { toast('No products found'); return; }
    const dir = priceAsc ? 1 : -1;
    const withV = list.filter(x => x.v != null).sort((a, b) => (a.v - b.v) * dir);
    const without = list.filter(x => x.v == null);
    // Same anchoring trick as unit sort: keep products inside the results
    // section, above Related searches / pagination widgets.
    const container = list[0].el.parentElement;
    const anchor = document.createElement('div');
    anchor.style.display = 'none';
    container.insertBefore(anchor, list[0].el);
    withV.forEach(x => container.insertBefore(x.el, anchor));
    without.forEach(x => container.insertBefore(x.el, anchor));
    anchor.remove();
    toast('Sorted ' + withV.length + ' items by price ' + (priceAsc ? 'low → high' : 'high → low') +
      (without.length ? ' (' + without.length + ' without price at end)' : ''));
    priceAsc = !priceAsc;
    if (btn) btn.textContent = priceAsc ? '↑ Price' : '↓ Price';
    window.scrollTo({ top: 0 });
  }

  // ---------- visibility filters (keywords / free delivery / exact search) ----------

  let savedKeywords = '';
  let freeDeliveryOnly = false;
  let exactSearchOn = false;

  function norm(s) {
    return stripDiacritics(s.toLowerCase());
  }

  // Localized "free delivery" wordings across the supported marketplaces.
  const FREE_DEL_TERMS = [
    'free delivery', 'free shipping', 'livraison gratuite', 'frete gratis',
    'gratis lieferung', 'envio gratis', 'consegna gratuita', 'spedizione gratuita',
  ];

  function hasFreeDelivery(item) {
    const d = item.querySelector('[data-cy="delivery-recipe"]');
    const t = norm((d ? d.innerText : item.innerText) || '');
    return FREE_DEL_TERMS.some(term => t.includes(term));
  }

  // Terms the user actually searched for, from the search box (fallback: URL).
  function searchTerms() {
    const box = document.getElementById('twotabsearchtextbox');
    const q = (box && box.value) || new URLSearchParams(location.search).get('k') || '';
    return q.split(/\s+/).map(s => norm(s.trim())).filter(Boolean);
  }

  function applyFilters() {
    const kws = savedKeywords.split('\n').map(s => norm(s.trim())).filter(Boolean);
    const exact = exactSearchOn ? searchTerms() : [];
    let shown = 0, hidden = 0;
    items().forEach(it => {
      const t = norm(titleOf(it));
      let ok = true;
      if (kws.length) ok = kws.some(k => t.includes(k));
      if (ok && exact.length) ok = exact.every(k => t.includes(k));
      if (ok && freeDeliveryOnly) ok = hasFreeDelivery(it);
      it.style.display = ok ? '' : 'none';
      ok ? shown++ : hidden++;
    });
    return { shown, hidden, active: kws.length > 0 || exact.length > 0 || freeDeliveryOnly };
  }

  function setToggleStyle(btn, on) {
    btn.dataset.on = on ? '1' : '0';
    btn.style.background = on ? '#FFD814' : '#fff';
    btn.style.borderColor = on ? '#FCD200' : '#D5D9D9';
  }

  function keywordFilter() {
    dialog(
      'Filter by keywords',
      'One keyword per line (a product is shown if it contains ANY of them). Leave empty to reset:<br>' +
      '<textarea id="apt-kw" rows="6" style="width:100%;margin-top:6px;padding:4px 6px;border:1px solid #D5D9D9;border-radius:4px;">' +
      savedKeywords + '</textarea>',
      body => {
        savedKeywords = body.querySelector('#apt-kw').value;
        const r = applyFilters();
        toast(r.active ? 'Showing ' + r.shown + ', hiding ' + r.hidden : 'Filter cleared');
      }
    );
  }

  function toggleFreeDelivery(btn) {
    freeDeliveryOnly = !freeDeliveryOnly;
    setToggleStyle(btn, freeDeliveryOnly);
    const r = applyFilters();
    toast(freeDeliveryOnly
      ? 'FREE delivery only: showing ' + r.shown + ', hiding ' + r.hidden
      : (r.active ? 'FREE delivery off: showing ' + r.shown + ', hiding ' + r.hidden : 'FREE delivery filter off'));
  }

  function toggleExactSearch(btn) {
    exactSearchOn = !exactSearchOn;
    const terms = searchTerms();
    if (exactSearchOn && !terms.length) {
      exactSearchOn = false;
      toast('No search terms found on this page');
      return;
    }
    setToggleStyle(btn, exactSearchOn);
    const r = applyFilters();
    toast(exactSearchOn
      ? 'Exact search "' + terms.join(' ') + '": showing ' + r.shown + ', hiding ' + r.hidden
      : (r.active ? 'Exact search off: showing ' + r.shown + ', hiding ' + r.hidden : 'Exact search off'));
  }

  // ---------- toolbar ----------

  function injectToolbar() {
    const existing = document.getElementById('apt-toolbar');
    if (existing) {
      if (existing.dataset.aptv === APT_VERSION) return;
      existing.remove(); // stale toolbar from an older version: replace it
    }
    const slot = document.querySelector(SLOT_SEL);
    if (!slot) return;
    const bar = document.createElement('div');
    bar.id = 'apt-toolbar';
    bar.dataset.aptv = APT_VERSION;
    bar.style.cssText =
      'display:flex;align-items:center;justify-content:flex-end;padding:6px 10px;margin:4px 0;' +
      'background:#fff;border:1px solid #D5D9D9;border-radius:8px;font-family:inherit;';
    const label = document.createElement('span');
    label.textContent = '';
    bar.appendChild(label);
    bar.appendChild(makeButton('⇅ Unit sort', 'Sort products by price per unit (e.g. kg)', sortByUnit));
    const pbtn = makeButton('↑ Price', 'Sort by price; click again to flip direction', () => sortByPrice(pbtn));
    bar.appendChild(pbtn);
    bar.appendChild(makeButton('⧉ Merge pages', 'Load the next pages into this one', mergePages));
    bar.appendChild(makeButton('☰ Keywords', 'Filter products by keywords (one per line)', keywordFilter));
    const fbtn = makeButton('🚚 FREE delivery', 'Show only products with free delivery', () => toggleFreeDelivery(fbtn));
    bar.appendChild(fbtn);
    const ebtn = makeButton('✓ Exact search', 'Show only products whose title contains every searched word', () => toggleExactSearch(ebtn));
    bar.appendChild(ebtn);
    setToggleStyle(fbtn, freeDeliveryOnly);
    setToggleStyle(ebtn, exactSearchOn);
    slot.parentElement.insertBefore(bar, slot);
  }

  function boot() {
    injectToolbar();
    // Amazon sometimes re-renders the results area; keep the toolbar alive.
    const obs = new MutationObserver(() => {
      if (!document.getElementById('apt-toolbar')) injectToolbar();
    });
    obs.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

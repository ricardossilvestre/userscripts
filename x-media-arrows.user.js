// ==UserScript==
// @name         X Media Arrow Keys
// @namespace    https://github.com/ricardossilvestre/userscripts
// @version      0.3.0
// @description  Navigate to the next/previous media item on X (Twitter) with the arrow keys, across tweets.
// @author       ricardossilvestre
// @match        https://x.com/*
// @match        https://twitter.com/*
// @updateURL    https://raw.githubusercontent.com/ricardossilvestre/userscripts/main/x-media-arrows.user.js
// @downloadURL  https://raw.githubusercontent.com/ricardossilvestre/userscripts/main/x-media-arrows.user.js
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const PHOTO_RE = /^\/([^/]+)\/status\/(\d+)\/(photo|video)\/(\d+)$/;

  function isTyping(el) {
    return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
  }

  // Ordered list of media links in the page behind the lightbox (media grid or
  // timeline). Excludes links inside the lightbox dialog itself.
  function mediaLinks() {
    const anchors = Array.from(document.querySelectorAll('a[href*="/status/"]'));
    const out = [];
    const seen = new Set();
    for (const a of anchors) {
      let path;
      try { path = new URL(a.href).pathname; } catch (e) { continue; }
      if (!PHOTO_RE.test(path)) continue;
      if (a.closest('[role="dialog"]')) continue; // inside the lightbox
      if (seen.has(path)) continue;
      seen.add(path);
      out.push({ path, el: a });
    }
    return out;
  }

  function nativeNav(dir) {
    // X's own in-tweet carousel buttons, if present.
    const sel = dir > 0
      ? '[data-testid="Carousel-NavRight"], [aria-label="Next slide"]'
      : '[data-testid="Carousel-NavLeft"], [aria-label="Previous slide"]';
    const btn = document.querySelector(sel);
    if (btn) { btn.click(); return true; }
    return false;
  }

  function toast(msg) {
    let t = document.getElementById('xma-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'xma-toast';
      t.style.cssText =
        'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
        'background:#000;color:#fff;border:1px solid #333;padding:6px 14px;border-radius:9999px;' +
        'font:13px -apple-system,system-ui,sans-serif;opacity:0;transition:opacity .3s;pointer-events:none;';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.opacity = '1';
    clearTimeout(t._h);
    t._h = setTimeout(() => (t.style.opacity = '0'), 1500);
  }

  // After jumping to a media item, make sure a video (if any) plays with sound.
  function autoplay(tries) {
    if (tries <= 0) return;
    const scope = document.querySelector('[role="dialog"]') || document;
    const video = scope.querySelector('video');
    const playBtn = scope.querySelector('[data-testid="playButton"], [aria-label="Play"]');

    if (!video) {
      // Some videos mount only a preview with a play button: click it, then
      // keep polling so we can unmute once the <video> appears.
      if (playBtn) playBtn.click();
      setTimeout(() => autoplay(tries - 1), 250);
      return;
    }

    // Always with sound.
    video.muted = false;
    video.volume = 1;

    if (video.paused) {
      const p = video.play();
      if (p && p.catch) {
        p.catch(() => {
          // Unmuted play refused (no user activation): use X's own button,
          // else play muted rather than not at all, and keep trying to unmute.
          if (playBtn) playBtn.click();
          else { video.muted = true; video.play().catch(() => {}); }
        });
      }
    }

    // X's player sometimes re-applies its saved mute state a moment later.
    setTimeout(() => {
      const v = (document.querySelector('[role="dialog"]') || document).querySelector('video');
      if (v && !v.paused && v.muted) { v.muted = false; v.volume = 1; }
    }, 600);
  }

  function go(dir) {
    const cur = location.pathname;
    if (!PHOTO_RE.test(cur)) return false;
    const list = mediaLinks();
    const idx = list.findIndex(x => x.path === cur);
    if (idx === -1) {
      // Opened outside a media grid: let X's own carousel handle it if it can.
      return nativeNav(dir);
    }
    const target = list[idx + dir];
    if (!target) {
      // Try to trigger lazy-loading of more grid items, then give feedback.
      window.scrollBy(0, dir > 0 ? 800 : -800);
      toast(dir > 0 ? 'End of loaded media (scrolling to load more…)' : 'Start of media');
      return true;
    }
    target.el.click();
    toast((idx + dir + 1) + ' / ' + list.length);
    setTimeout(() => autoplay(8), 300); // retry up to ~2s while the player mounts
    return true;
  }

  // If an older version of this script already bound a listener (SPA page that
  // outlived an update, or live re-injection), detach it before adding ours.
  if (window.__xmaOff) { try { window.__xmaOff(); } catch (e) {} }
  const onKeydown = e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (isTyping(e.target)) return;
      if (!PHOTO_RE.test(location.pathname)) return;
      const handled = go(e.key === 'ArrowRight' ? 1 : -1);
      if (handled) {
        e.preventDefault();
        e.stopImmediatePropagation(); // preempt X's own within-tweet handler
      }
  };
  document.addEventListener('keydown', onKeydown, true);
  window.__xmaOff = () => document.removeEventListener('keydown', onKeydown, true);
})();

"use strict";
/*
 * Curated cookie-consent banner selectors (major CMPs + common libraries).
 * Injected as `<selectors>{display:none!important}` to hide banners before capture.
 * Only library-specific selectors are included — generic ones (e.g. [id*="cookie"])
 * are deliberately excluded to avoid hiding real page content. Home-made banners are
 * handled by tabbyshotClearBanners() below, which also checks what the element says.
 * Shared by background.js (importScripts) and results.html (<script>).
 */
self.TABBYSHOT_COOKIE_HIDE = [
  // OneTrust
  "#onetrust-banner-sdk", "#onetrust-consent-sdk", "#onetrust-pc-sdk", ".onetrust-pc-dark-filter", "#ot-sdk-cookie-policy",
  // Cookiebot
  "#CybotCookiebotDialog", "#CybotCookiebotDialogBodyUnderlay", "#CookiebotWidget",
  // Quantcast Choice
  ".qc-cmp2-container", "#qc-cmp2-container", ".qc-cmp2-ui", ".qc-cmp-cleanslate", ".qc-cmp-ui-container",
  // Didomi
  "#didomi-host", "#didomi-notice", ".didomi-popup-backdrop", ".didomi-consent-popup", ".didomi-notice-banner",
  // Usercentrics
  "#usercentrics-root", "#usercentrics-cmp-ui", "#uc-banner-modal", "#uc-central-banner-modal",
  // TrustArc / TRUSTe
  "#truste-consent-track", "#consent_blackbar", ".truste_overlay", ".truste_box_overlay", "#truste-consent-content", ".trustarc-banner-container",
  // Osano
  ".osano-cm-window", ".osano-cm-dialog", ".osano-cm-dialog--type_bar",
  // Sourcepoint (the message id is part of the element id)
  ".sp_veil", "div[id^='sp_message_container_']",
  // Complianz
  ".cmplz-cookiebanner", "div[id^='cmplz-cookiebanner-']", ".cmplz-cookiebanner-container", "#cmplz-cookiebanner-container", ".cmplz-blocker-container",
  // CookieYes
  ".cky-consent-container", ".cky-consent-bar", ".cky-overlay", "#cky-modal", ".cky-modal",
  // GDPR Cookie Consent (cookie-law-info)
  "#cookie-law-info-bar", ".cli-bar-container", "#cliSettingsPopup", ".cli-modal", ".cli-modal-backdrop",
  // Borlabs Cookie
  "#BorlabsCookieBox", "#BorlabsCookieWidget", ".BorlabsCookie", "#CookieBoxBackgroundOverlay",
  // Iubenda
  "#iubenda-cs-banner", ".iubenda-cs-container", ".iubenda-cs-overlay", "#iub-cs-overlay", ".iub-cmp-wrapper", "#iubenda-cs-paragraph",
  // Real Cookie Banner
  ".rcb-content-blocker", "div[class*='rcb-banner']", "[id^='real-cookie-banner']",
  // Moove GDPR
  "#moove_gdpr_cookie_info_bar", "#moove_gdpr_cookie_modal", ".moove-gdpr-modal-overlay", ".moove-gdpr-cookie-notice",
  // orestbida cookieconsent (v2/v3) + Insites cc-window
  "#cc-main", "#cc_div", ".cc-window", ".cc-revoke", ".cc_banner-wrapper",
  // Klaro (library-scoped)
  ".klaro .cookie-notice", ".klaro .cookie-modal", ".klaro .cm-bg",
  // tarteaucitron
  "#tarteaucitronRoot #tarteaucitronAlertBig", "#tarteaucitronRoot #tarteaucitronBack", "#tarteaucitronRoot #tarteaucitronAlertSmall",
  // Termly / Silktide
  "#termly-code-snippet-support", "#stcm-wrapper", "#stcm-backdrop", ".stcm-banner", ".stcm-modal",
  // Google Funding Choices / IAB
  ".fc-consent-root", ".fc-dialog-container", ".fc-ab-root",
  // Axeptio
  "#axeptio_overlay", ".axeptio_mount", ".ax-widget-container",
  // Cookie Information
  "#coiOverlay", "#coiConsentBanner", ".coi-banner__wrapper",
  // AppConsent (SFBX)
  "#appconsent",
  // Europa Web Toolkit (EU sites), GOV.UK and NHS design systems
  "#cck_here", ".govuk-cookie-banner", ".nhsuk-cookie-banner",
].join(", ");

// Stylesheet text that hides cookie banners and the user's own "also hide" selectors.
// Each list is its OWN rule: one invalid selector voids a whole selector list, so a
// typo in the user's selectors must not silently switch off cookie-banner hiding.
self.tabbyshotHideCss = function (hideCookies, userSelectors) {
  const rules = [];
  if (hideCookies && self.TABBYSHOT_COOKIE_HIDE) rules.push(`${self.TABBYSHOT_COOKIE_HIDE}{display:none!important}`);
  const user = String(userSelectors || "").trim();
  if (user) rules.push(`${user}{display:none!important}`);
  return rules.join("\n");
};

// A work or school policy that forbids screenshots stops both engines, so there is nothing to
// fall back to. Loose on purpose, as the wording differs per API and Chrome version:
// "Screenshot capture is restricted by policy." / "… on this target." (debugger.attach),
// "Taking screenshots has been disabled" and "Administrator policy disables screen capture
// when confidential content is visible" (captureVisibleTab).
self.TABBYSHOT_POLICY_ERROR = "Your browser is managed by your work or school, and its policy blocks screenshots here. Tabbyshot can't capture this page. Ask your administrator if you need it.";
self.tabbyshotPolicyBlocked = function (message) {
  const m = String(message || "");
  return /screen ?shots?\b|screen capture/i.test(m) && /restrict|disable|block|not allowed|policy/i.test(m);
};

// The next two run INSIDE the captured page (serialized by both engines), so each must
// stay self-contained.

// Add the stylesheet from tabbyshotHideCss. A constructed sheet, because a <style> element
// is ignored on sites whose Content-Security-Policy forbids inline styles.
self.tabbyshotAddCss = function (css) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  window.__tabbyshotHide = sheet; // tabbyshotClearBanners looks underneath it
};

// Does what the selector list can't:
//  1. hides home-made banners: something named after cookies/consent that also talks about
//     consent (or is an empty backdrop) and floats over the page;
//  2. undoes the scroll lock a banner leaves on <html>/<body>. A fixed or clipped body
//     makes the "full page" one screen tall. Only done when a banner was really showing,
//     so pages that are locked by design keep their layout.
self.tabbyshotClearBanners = function (listed) {
  const NAME = /cookie|consent|gdpr|privacy/i;
  // "consent / privacy / policy / accept" and their relatives in the larger EU languages.
  const SAYS = /consen|privac|polic[iy]|accept|akzept|accett|aceit|aceptar|zustimm|einwillig|datenschutz|toestemm|samtyk|godk/i;
  const body = document.body;
  if (!body) return false;
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };

  // Our own stylesheet already hides the listed banners; lift it to see if one was up.
  const sheet = window.__tabbyshotHide;
  if (sheet) sheet.disabled = true;
  let found = !!listed && [...document.querySelectorAll(listed)].some(shown);
  if (sheet) sheet.disabled = false;

  for (const el of body.getElementsByTagName("*")) {
    if (!NAME.test(`${el.localName} ${el.id} ${el.getAttribute("class") || ""}`)) continue;
    const inner = el.shadowRoot || el;
    const text = inner.textContent || "";
    const fixed = getComputedStyle(el).position === "fixed";
    const backdrop = fixed && !el.shadowRoot && !el.childElementCount && !text.trim();
    if (!backdrop && !(/cookie|consent/i.test(text) && SAYS.test(text))) continue;
    // Page chrome, or a whole page that merely has "privacy" in its name.
    if (/^(header|nav|main|footer)$/.test(el.localName) || el.querySelector("main,nav,article")) continue;
    // On screen now and floating: fixed itself, or a wrapper that takes no room in the page
    // because what it holds is fixed. Anything else may be content (or content for another
    // viewport), so it stays.
    const parts = [...inner.querySelectorAll("*")];
    const floating = fixed ? shown(el) || parts.some(shown)
      : !el.offsetHeight && parts.some((e) => getComputedStyle(e).position === "fixed" && shown(e));
    if (!floating) continue;
    if (!backdrop) found = true;
    el.style.setProperty("display", "none", "important");
  }

  if (found) {
    for (const el of [document.documentElement, body]) {
      if (getComputedStyle(el).position !== "fixed") continue;
      el.style.setProperty("position", "relative", "important");
      el.style.setProperty("inset", "auto", "important"); // lock scripts park the old scroll offset in `top`
    }
    if (getComputedStyle(body).overflowY === "hidden" && body.scrollHeight > body.clientHeight + 1) {
      // `clip` keeps sideways overflow cut off without making <body> a scroller.
      body.style.setProperty("overflow", "clip visible", "important");
    }
  }
  return found;
};

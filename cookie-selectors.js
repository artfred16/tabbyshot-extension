"use strict";
/*
 * Curated cookie-consent banner selectors (major CMPs + common libraries).
 * Injected as `<selectors>{display:none!important}` to hide banners before capture.
 * Only library-specific selectors are included — generic ones (e.g. [id*="cookie"])
 * are deliberately excluded to avoid hiding real page content.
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
  // Sourcepoint (overlay only)
  ".sp_veil",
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

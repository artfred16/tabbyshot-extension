"use strict";
// Runs the page side of the hiding the way both engines do, then reports in <title>:
// data-gone must be invisible, data-kept visible, data-later visible once its parent is
// unhidden, data-tall / data-locked describe the page height.
addEventListener("load", () => {
  const visible = (el) => [el, ...(el.shadowRoot || el).querySelectorAll("*")].some((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
  const all = [...document.querySelectorAll("[data-gone],[data-kept]")];
  const name = (el) => el.id || el.className || el.localName;
  const problems = all.filter((el) => !visible(el)).map((el) => `not visible to begin with: ${name(el)}`);
  try {
    self.tabbyshotClearBanners(self.TABBYSHOT_COOKIE_HIDE);
    self.tabbyshotAddCss(self.tabbyshotHideCss(true, ""));
    self.tabbyshotClearBanners(self.TABBYSHOT_COOKIE_HIDE);
  } catch (e) { problems.push(String(e)); }
  for (const el of all) if (visible(el) === el.hasAttribute("data-gone")) problems.push(`${el.hasAttribute("data-gone") ? "still showing" : "hidden by mistake"}: ${name(el)}`);
  for (const el of document.querySelectorAll("[hidden]")) el.hidden = false;
  for (const el of document.querySelectorAll("[data-later]")) if (!visible(el)) problems.push(`hidden while off screen: ${name(el)}`);
  const tall = document.documentElement.scrollHeight >= 3000;
  if (document.body.hasAttribute("data-tall") && !tall) problems.push("still cut to one screen");
  if (document.body.hasAttribute("data-locked") && getComputedStyle(document.body).overflowY !== "hidden") problems.push("scroll lock removed without a banner");
  document.title = `RESULT ${JSON.stringify(problems)}`;
});

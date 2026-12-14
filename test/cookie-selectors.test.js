"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./harness");

test("tabbyshotHideCss keeps cookie and user selectors in separate rules (regression)", () => {
  const ctx = load("cookie-selectors.js");
  const css = ctx.tabbyshotHideCss(true, "  #bad[  ");
  const rules = css.split("\n");
  assert.equal(rules.length, 2);
  // An invalid user selector must not share a selector list with the cookie selectors.
  assert.ok(rules[0].startsWith("#onetrust-banner-sdk"));
  assert.ok(!rules[0].includes("#bad["));
  assert.equal(rules[1], "#bad[{display:none!important}");
});

test("tabbyshotHideCss honours the toggles", () => {
  const ctx = load("cookie-selectors.js");
  assert.equal(ctx.tabbyshotHideCss(false, ""), "");
  assert.equal(ctx.tabbyshotHideCss(false, ".chat"), ".chat{display:none!important}");
  assert.equal(ctx.tabbyshotHideCss(true, "").split("\n").length, 1);
  assert.equal(ctx.tabbyshotHideCss(false, undefined), "");
});

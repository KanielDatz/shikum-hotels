const test = require("node:test");
const assert = require("node:assert/strict");
const HOTELS = require("../data/hotels.json");

test("every hotel gets a Google Maps, Booking.com and Tripadvisor link with its own name", async () => {
  const { viewUrls } = await import("../assets/view-links.mjs");
  for (const h of HOTELS) {
    const urls = viewUrls(h);
    assert.deepEqual(Object.keys(urls), ["google", "booking", "tripadvisor"]);
    const ss = new URL(urls.booking).searchParams.get("ss");
    assert.equal(new URL(urls.tripadvisor).searchParams.get("q"), ss);
    assert.equal(new URL(urls.google).searchParams.get("query"), h.name);
    assert.ok(ss.length > 3 && !/[()–]|\s-\s|\s{2}/.test(ss), ss);
  }
  assert.equal(new URL(viewUrls({ name: "אגמים (ישרוטל) – אילת" }).booking).searchParams.get("ss"), "אגמים ישרוטל אילת");
});

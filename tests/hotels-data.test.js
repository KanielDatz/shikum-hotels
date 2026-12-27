const test = require("node:test");
const assert = require("node:assert/strict");

const HOTELS = require("../data/hotels.json");

test("every hotel links to its own page in the official catalog", () => {
  for (const h of HOTELS) assert.match(h.infoUrl, /^https:\/\/shikum\.mod\.gov\.il\/hotels\/\d+$/, h.name);
  assert.equal(new Set(HOTELS.map((h) => h.infoUrl)).size, HOTELS.length);
});

test("every hotel's agency has booking contacts", async () => {
  const { AGENCIES } = await import("../assets/agencies.mjs");
  for (const h of HOTELS) {
    const a = AGENCIES[h.agency];
    assert.ok(a, h.agency);
    assert.match(a.phone, /^0\d-\d{7}$/);
    assert.match(a.email, /^[^@\s]+@[^@\s]+\.co\.il$/);
  }
});

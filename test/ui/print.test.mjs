import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launch } from "./harness.mjs";
import { buildFiles } from "../../src/kit.mjs";
import { toMermaid, toMarkdown, toPolicyYaml } from "../../src/botaid.mjs";

let browser;
before(async () => { browser = await launch(); });
after(async () => { await browser.close(); });

const MM = 96 / 25.4; // CSS pixels per millimeter
const kits = ["tan-war", "harbor-strike", "four-valleys"].map((id) => {
  const g = JSON.parse(readFileSync(`examples/${id}.game.json`, "utf8"));
  return [g, Object.fromEntries(buildFiles(g, { toMermaid, toMarkdown, toPolicyYaml }))];
});
const pdfPages = (buf) => (buf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;

async function check(html) {
  const page = await browser.newPage();
  try {
    await page.setContent(html); await page.emulateMedia({ media: "print" });
    const boxes = await page.$$eval(".page", (els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ w: r.width, h: r.height })));
    const counts = {};
    for (const format of ["Letter", "A4"]) counts[format] = pdfPages(await page.pdf({ format, preferCSSPageSize: false }));
    const units = await page.$$eval(".card, .aidsec, .box", (els) => els.map((e) => getComputedStyle(e).breakInside));
    return { boxes, counts, units };
  } finally { await page.close(); }
}

for (const [g, out] of kits) {
  test(`${g.meta.gameId}: card sheets print 6 cards a page at Letter and A4`, async () => {
    const r = await check(out[`kit/${g.meta.gameId}.cards.html`]);
    assert.equal(r.boxes.length, Math.ceil(g.deck.cards.length / 6));
    for (const b of r.boxes) { assert.ok(b.w <= 190 * MM + 1, `width ${b.w / MM} mm`); assert.ok(b.h <= 259 * MM + 1, `height ${b.h / MM} mm`); }
    assert.deepEqual(r.counts, { Letter: r.boxes.length, A4: r.boxes.length });
    assert.ok(r.units.every((x) => x === "avoid"));
  });
  // The faction sheet is two pages: the GMT-style front and a reference back.
  test(`${g.meta.gameId}: every faction sheet prints front and back at Letter and A4 and never splits a section`, async () => {
    for (const f of g.factions) {
      const r = await check(out[`kit/${g.meta.gameId}.${f.id}.aid.html`]);
      assert.equal(r.boxes.length, 2);
      for (const b of r.boxes) { assert.ok(b.w <= 190 * MM + 1); assert.ok(b.h <= 259 * MM + 1, `${f.id} page height ${b.h / MM} mm`); }
      assert.deepEqual(r.counts, { Letter: 2, A4: 2 }, f.id);
      assert.ok(r.units.every((x) => x === "avoid"));
    }
  });
  // The Non-Player sheet is one page, as the GMT Non-Player sheets are.
  test(`${g.meta.gameId}: every Non-Player sheet prints on one page at Letter and A4`, async () => {
    for (const b of g.bots) {
      const html = out[`kit/${g.meta.gameId}.${b.factionId}.nonplayer.html`] ?? "";
      const r = await check(html);
      assert.equal(r.boxes.length, 1, b.factionId);
      assert.ok(r.boxes[0].w <= 190 * MM + 1, `${b.factionId} width ${r.boxes[0].w / MM} mm`);
      assert.ok(r.boxes[0].h <= 259 * MM + 1, `${b.factionId} height ${r.boxes[0].h / MM} mm`);
      assert.deepEqual(r.counts, { Letter: 1, A4: 1 }, b.factionId);
    }
  });
  // The Sequence of Play sheet and the Card and Spaces list are one page each, as the GMT sheets are.
  test(`${g.meta.gameId}: the Sequence of Play sheet and the Card and Spaces list print on one page each at Letter and A4`, async () => {
    for (const name of ["sequence", "lists"]) {
      const r = await check(out[`kit/${g.meta.gameId}.${name}.html`] ?? "");
      assert.equal(r.boxes.length, 1, name);
      assert.ok(r.boxes[0].w <= 190 * MM + 1, `${name} width ${r.boxes[0].w / MM} mm`);
      assert.ok(r.boxes[0].h <= 259 * MM + 1, `${name} height ${r.boxes[0].h / MM} mm`);
      assert.deepEqual(r.counts, { Letter: 1, A4: 1 }, name);
    }
  });
}

// The Event card flow reads left to right in rows: 1st Eligible box, arrow, 2nd Eligible box, then Adjust Eligibility.
// Schema 1.12.0 part F: a card bot prints a reference page, then its bot cards (6 a page, fronts and backs
// on alternating pages), and the shared tables print once. Seven cards fill two pages of fronts.
test("a card bot's bot card sheet and the shared tables print at Letter and A4", async () => {
  const g = JSON.parse(readFileSync("examples/tan-war.game.json", "utf8")), b = g.bots[0];
  const garrison = b.nodes.find((n) => n.id === "cw.garrison");
  b.mode = "cards"; b.nodes = []; b.start = "$draw"; b.maxSteps = 40;
  b.eligibility = [{ text: "Play the Event if Critical and Effective.", when: true, do: "event" }, { text: "If 2nd Eligible.", when: { op: "eq", args: [{ var: "turn.position" }, 2] }, do: "limitedOperation" }, { text: "Otherwise.", when: true, do: "operationSpecial" }];
  b.deck = { order: "cycle", cards: Array.from({ length: 7 }, (_, i) => ({ id: `k${i}`, title: `Card ${i + 1}`, sides: [
    { id: "front", label: "ABCDEFG"[i], start: `k${i}.low`, activation: 2, nodes: [
      { id: `k${i}.low`, kind: "condition", text: "Crown Resources below 1?", test: { op: "lt", args: [{ var: "self.resources" }, 1] }, yes: "$flip", no: `k${i}.op` },
      { id: `k${i}.op`, kind: "action", text: "Garrison.", action: "crown.garrison", table: "cw.t.garrison", linked: garrison.linked, then: `k${i}.done`, onEmpty: "$draw" },
      { id: `k${i}.done`, kind: "end", text: "Operation done.", outcome: "operation" }] },
    ...(i % 2 ? [] : [{ id: "back", label: "ABCDEFG"[i].repeat(2), start: `k${i}.pass`, nodes: [{ id: `k${i}.pass`, kind: "end", text: "Pass.", outcome: "pass" }] }])] })) };
  g.sharedTables = b.priorityTables.splice(b.priorityTables.findIndex((t) => t.id === "cw.t.garrison"), 1);
  const out = Object.fromEntries(buildFiles(g, { toMermaid, toMarkdown, toPolicyYaml }));
  for (const [file, n] of [["kit/tan-war.crown.botcards.html", 5], ["kit/tan-war.shared.html", 1]]) {
    const r = await check(out[file]);
    assert.equal(r.boxes.length, n, file);
    for (const x of r.boxes) { assert.ok(x.w <= 190 * MM + 1, `${file} width ${x.w / MM} mm`); assert.ok(x.h <= 259 * MM + 1, `${file} height ${x.h / MM} mm`); }
    assert.deepEqual(r.counts, { Letter: n, A4: n }, file);
    assert.ok(r.units.every((x) => x === "avoid"), file);
  }
});

test("the Sequence of Play flow keeps its columns: 1st choice, arrow, 2nd options, Adjust Eligibility", async () => {
  const [g, out] = kits[0];
  const page = await browser.newPage();
  try {
    await page.setContent(out[`kit/${g.meta.gameId}.sequence.html`]); await page.emulateMedia({ media: "print" });
    const xs = await page.$$eval(".sop1, .flow > .to, .sop2, .adj", (els) => els.map((e) => [e.className, Math.round(e.getBoundingClientRect().left), Math.round(e.getBoundingClientRect().right)]));
    const col = (c) => xs.filter((x) => x[0].split(" ").includes(c));
    for (const c of ["sop1", "to", "sop2"]) assert.equal(new Set(col(c).map((x) => x[1])).size, 1, `${c} boxes share one column`);
    assert.ok(col("sop1")[0][2] <= col("to")[0][1] && col("to")[0][2] <= col("sop2")[0][1] && col("sop2")[0][2] <= col("adj")[0][1], JSON.stringify(xs));
  } finally { await page.close(); }
});

// Known issue 4: the print test sheet is one page at Letter and A4, and its items print at true size.
test("the print test sheet is one page at Letter and A4 with true-size ruler, card and counter", async () => {
  const [g, out] = kits[0];
  const html = out[`kit/${g.meta.gameId}.print-test.html`];
  assert.ok(html, "print test sheet exists");
  const r = await check(html);
  assert.deepEqual(r.counts, { Letter: 1, A4: 1 });
  const page = await browser.newPage();
  try {
    await page.setContent(html); await page.emulateMedia({ media: "print" });
    const mm = (sel) => page.$eval(sel, (e) => { const b = e.getBoundingClientRect(); return [b.width, b.height]; }).then(([w, h]) => [w / MM, h / MM].map((x) => Math.round(x * 10) / 10));
    assert.equal((await mm(".ruler"))[0], 50);
    assert.deepEqual(await mm(".card-size"), [63, 88]);
    assert.deepEqual(await mm(".counter-size"), [15, 15]);
  } finally { await page.close(); }
});

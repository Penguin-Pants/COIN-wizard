import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launch, openApp, goStep, frames } from "./harness.mjs";

let browser;
before(async () => { browser = await launch(); });
after(async () => { await browser.close(); });

async function withApp(fn, opts) {
  const app = await openApp(browser, opts);
  try { await fn(app); assert.deepEqual(app.errors, []); } finally { await app.close(); }
}
const botsTab = async (page) => { await goStep(page, 3); await page.click('[data-a="tab"][data-tab="bots"]'); await frames(page); };
const settle = (page) => page.waitForTimeout(350);

test("a designer builds a bot with a flowchart, a tie-break and an Event exception, and all six dry runs pass", () => withApp(async ({ page }) => {
  await botsTab(page);
  await page.click('[data-a="bot-pick"][data-i="1"]'); await frames(page);
  await page.click('[data-a="confirm-ask"][data-key="bot-bot.ira"]'); await page.click('[data-a="bot-del"]'); await frames(page);
  await page.click('[data-a="bot-new"][data-f="ira"]'); await frames(page);
  assert.equal(await page.locator(".flow svg [data-node]").count(), 7);
  // tie-break
  await page.locator("details.act > summary", { hasText: ".t1" }).click(); await frames(page);
  await page.click('[data-a="list-add"][data-list="tbreaks"]'); await frames(page);
  assert.equal(await page.locator('[data-x$="/tiebreak/1/key"]').count() > 0, true);
  // Event exception
  await page.click('[data-a="bot-addov"]'); await frames(page);
  // six dry runs: add each case, run it, use the result
  for (let i = 0; i < 6; i++) {
    await page.locator('[data-a="dry-add"]').first().click(); await frames(page);
    const k = `1/${i}`;
    await page.click(`[data-a="dry-run"][data-dry="${k}"]`); await frames(page);
    await page.click(`[data-a="dry-use"][data-dry="${k}"]`); await frames(page);
  }
  await settle(page);
  assert.equal(await page.locator('[data-a="dry-add"]').count(), 0);
  assert.equal(await page.locator("details.act summary .chip.bad").count(), 0);
  assert.equal(await page.locator("#stepissues li.error").count(), 0);
  assert.equal(await page.locator('textarea[data-sj], .xraw, textarea[data-t="j"], textarea[id^="botjson"]').count(), 0);
}));

test("Run now highlights the dry-run path in the flowchart", () => withApp(async ({ page }) => {
  await botsTab(page);
  await page.locator("details.act > summary", { hasText: "linked-sa cw.d5" }).click(); await frames(page);
  await page.locator('details.act[open] [data-a="dry-run"]').click(); await frames(page);
  assert.match(await page.innerText("#main"), /Result: operationSpecial\. Path: cw\.start > cw\.event > cw\.low > cw\.crack > cw\.end-op\. Chosen: tipperary\./);
  assert.equal(await page.locator(".flow g.node.hl").count(), 5);
}));

test("clicking a node in the flowchart opens its form, and deleting it clears the branches", () => withApp(async ({ page }) => {
  await botsTab(page);
  await page.locator('.flow g[data-node="cw.sweep"]').click(); await frames(page);
  assert.equal(await page.inputValue('input[data-nodeid]'), "cw.sweep");
  await page.click('[data-a="confirm-ask"][data-key="node-cw.sweep"]'); await page.click('[data-a="bot-delnode"]'); await frames(page);
  await settle(page);
  assert.equal(await page.locator('.flow g[data-node="cw.sweep"]').count(), 0);
  assert.match(await page.innerText('p.note[role="status"]'), /Deleted cw\.sweep\. Cleared branches: cw\.garrison\.onEmpty/);
  assert.ok(await page.locator("#stepissues li").count() > 0);
}));

test("a dry-run board change is made with dropdowns and inputs", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  await page.locator("details.act > summary", { hasText: "no-target" }).click(); await frames(page);
  const open = page.locator("details.act[open]");
  await open.locator('select[data-dt="addspace"]').selectOption("kerry"); await frames(page);
  await page.locator('details.act[open] input[data-dk="spaces/kerry/opinion"]').fill("-1");
  await page.locator('details.act[open] input[data-dk="spaces/kerry/opinion"]').dispatchEvent("change"); await frames(page);
  await page.waitForTimeout(1800);
  const g = JSON.parse((await db())["data/users/u1/draft"].json);
  assert.equal(g.bots[0].dryRuns.find((d) => d.case === "no-target").patch.spaces.kerry.opinion, -1);
}));

// Piece ids hold dots (ira.volunteer). A piece count in a dry run keeps the whole id as one key.
test("a dry-run piece count keeps a piece id that holds a dot", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  await page.locator("details.act > summary", { hasText: "no-target" }).click(); await frames(page);
  await page.locator('details.act[open] select[data-dt="addspace"]').selectOption("kerry"); await frames(page);
  await page.locator('details.act[open] select[data-dk="spaces/kerry/pieces"]').selectOption("ira.volunteer"); await frames(page);
  const cnt = page.locator('details.act[open] input[data-dk^="spaces/kerry/pieces/ira.volunteer/"]').first();
  await cnt.fill("2"); await cnt.dispatchEvent("change"); await frames(page);
  await page.waitForTimeout(1800);
  const pieces = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].dryRuns.find((d) => d.case === "no-target").patch.spaces.kerry.pieces;
  assert.deepEqual(Object.keys(pieces), ["ira.volunteer"]);
  assert.equal(Object.values(pieces["ira.volunteer"])[0], 2);
}));

// Schema 1.5.0 part A: a node's linked Special Activity may be a list, tried in order.
test("a designer adds and removes an If none Special Activity on an Operation node", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  await page.locator('.flow g[data-node="cw.garrison"]').click(); await frames(page);
  assert.equal(await page.locator('[data-a="bot-linked-add"]').count(), 1, "the node form offers an If none entry");
  await page.click('[data-a="bot-linked-add"]'); await frames(page);
  assert.equal(await page.locator('select[data-b="bots/0/nodes/6/linked/1/action"]').count(), 1);
  assert.match(await page.innerText(".nodeform"), /If none, try next/);
  await page.waitForTimeout(1800);
  let g = JSON.parse((await db())["data/users/u1/draft"].json);
  const linked = g.bots[0].nodes[6].linked;
  assert.equal(Array.isArray(linked) && linked.length, 2);
  assert.equal(linked[1].timing, linked[0].timing, "a new entry copies the first entry's timing");
  await page.click('[data-a="bot-linked-del"][data-i="1"]'); await frames(page);
  await page.waitForTimeout(1800);
  g = JSON.parse((await db())["data/users/u1/draft"].json);
  assert.equal(Array.isArray(g.bots[0].nodes[6].linked), false, "one entry left: back to a single object");
  assert.equal(await page.locator("#stepissues li.error").count(), 0);
}));

// Schema 1.5.0 part D: a bot may choose spaces in scoring phases, with an optional "scoring" dry run.
test("a designer adds a scoring choice and a scoring dry run that passes", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  assert.equal(await page.locator('[data-a="bot-addscoring"]').count(), 1, "the bot offers a scoring choice");
  await page.click('[data-a="bot-addscoring"]'); await frames(page);
  assert.equal(await page.locator('select[data-b="bots/0/scoring/0/phaseId"]').count(), 1);
  await page.locator('select[data-b="bots/0/scoring/0/phaseId"]').selectOption("calm"); await frames(page);
  await page.click('[data-a="dry-add"][data-case="scoring"]'); await frames(page);
  const k = `0/${7}`;
  await page.click(`[data-a="dry-run"][data-dry="${k}"]`); await frames(page);
  assert.match(await page.innerText("#main"), /Result: none\. Path: calm\./);
  await page.click(`[data-a="dry-use"][data-dry="${k}"]`); await frames(page);
  await page.waitForTimeout(1800);
  const g = JSON.parse((await db())["data/users/u1/draft"].json);
  assert.deepEqual(g.bots[0].scoring.map((x) => x.phaseId), ["calm"]);
  assert.deepEqual(g.bots[0].dryRuns.at(-1).expect, { outcome: "none", path: ["calm"] });
  assert.equal(await page.locator("#stepissues li.error").count(), 0);
  await page.click('[data-a="bot-delscoring"][data-i="0"]'); await frames(page);
  await page.waitForTimeout(1800);
  assert.equal("scoring" in JSON.parse((await db())["data/users/u1/draft"].json).bots[0], false);
}));

// Schema 1.5.0 part C: an Operation node split into numbered parts, each with its table and effects.
test("a designer splits an Operation node into parts and joins it back", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  await page.locator('.flow g[data-node="cw.garrison"]').click(); await frames(page);
  assert.equal(await page.locator('[data-a="bot-parts-add"]').count(), 1, "the node form offers parts");
  await page.click('[data-a="bot-parts-add"]'); await frames(page);
  assert.equal(await page.locator('select[data-b="bots/0/nodes/6/parts/0/table"]').count(), 1);
  assert.equal(await page.locator('select[data-b="bots/0/nodes/6/table"]').count(), 0, "no node table with parts");
  await page.click('[data-a="bot-parts-add"]'); await frames(page);
  await page.locator('input[data-b="bots/0/nodes/6/parts/1/text"]').fill("Place 1 Police.");
  await page.locator('input[data-b="bots/0/nodes/6/parts/1/text"]').dispatchEvent("change"); await frames(page);
  await page.waitForTimeout(1800);
  let n = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].nodes[6];
  assert.equal(n.parts.length, 2);
  assert.equal("table" in n, false);
  assert.equal(n.parts[0].steps.length, 2, "the first part starts with the Operation's effects");
  assert.equal(n.parts[1].text, "Place 1 Police.");
  await page.click('[data-a="bot-parts-del"][data-i="1"]'); await frames(page);
  await page.click('[data-a="bot-parts-del"][data-i="0"]'); await frames(page);
  await page.waitForTimeout(1800);
  n = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].nodes[6];
  assert.equal("parts" in n, false);
  assert.equal(n.table, "cw.t.garrison", "the last part's table goes back to the node");
}));

// Codex review of PR 14: part effects of a node with a target may read the target, so their editors offer it.
test("the part effect editor offers the target when the node picks an enemy", () => withApp(async ({ page }) => {
  await botsTab(page);
  await page.click('[data-a="bot-addenemy"]'); await frames(page);
  await page.locator('.flow g[data-node="cw.garrison"]').click(); await frames(page);
  await page.locator('select[data-b="bots/0/nodes/6/target"]').selectOption({ index: 1 }); await frames(page);
  await page.click('[data-a="bot-parts-add"]'); await frames(page);
  await page.locator('select[data-sq="bots/0/nodes/6/parts/0/steps/0/count"]').selectOption("formula"); await frames(page);
  const flags = await page.locator('[data-path="/bots/0/nodes/6/parts/0/steps/0/count"][data-xt2]').evaluateAll((els) => els.map((e) => e.dataset.xt2));
  assert.ok(flags.length > 0, "the count formula has an expression editor");
  assert.ok(flags.every((x) => x === "1"), JSON.stringify(flags));
}));

// Schema 1.7.0: a table's mode, sequence (GMT) or first. New tables start in sequence mode.
test("a designer sets a table to work in sequence, and a new table starts that way", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  await page.locator("details.act > summary", { hasText: "cw.t.crack" }).click(); await frames(page);
  const mode = page.locator('select[data-b="bots/0/priorityTables/0/mode"]');
  assert.equal(await mode.count(), 1, "the table has a mode field");
  await mode.selectOption("sequence"); await frames(page);
  await page.click('[data-a="bot-addtable"]'); await frames(page);
  await page.waitForTimeout(1800);
  const t = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].priorityTables;
  assert.equal(t[0].mode, "sequence");
  assert.equal(t.at(-1).mode, "sequence", "a new table starts in sequence mode");
  assert.equal(await page.locator("#stepissues li.error").count(), 0);
}));

// Schema 1.7.0: a tie-break for one step only, as printed under one row of a GMT sheet.
test("a designer adds a tie-break to one step and removes it again", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  await page.locator("details.act > summary", { hasText: "cw.t.crack" }).click(); await frames(page);
  const add = page.locator('[data-a="bot-steptb-add"][data-p="bots/0/priorityTables/0/steps/0"]');
  assert.equal(await add.count(), 1, "each step offers its own tie-break");
  await add.click(); await frames(page);
  assert.equal(await page.locator('select[data-b="bots/0/priorityTables/0/steps/0/tiebreak/0/order"]').count(), 1);
  await page.waitForTimeout(1800);
  let s = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].priorityTables[0].steps[0];
  assert.equal(s.tiebreak.length, 1); assert.equal(s.tiebreak[0].letter, "a");
  await page.click('[data-a="list-del"][data-list="tbreaks"][data-p="bots/0/priorityTables/0/steps/0/tiebreak"]'); await frames(page);
  await page.waitForTimeout(1800);
  s = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].priorityTables[0].steps[0];
  assert.equal("tiebreak" in s, false, "removing the last one removes the field");
  assert.equal(await page.locator("#stepissues li.error").count(), 0);
}));

// Schema 1.8.0: a step may name its own target faction; conditions offer "Can place" and "Can do".
test("a designer sets a step's target and uses Can place in its filter", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  await page.locator("details.act > summary", { hasText: "cw.t.crack" }).click(); await frames(page);
  const tsel = page.locator('select[data-steptarget="bots/0/priorityTables/0/steps/0"]');
  assert.equal(await tsel.count(), 1, "each step of a space table offers a target");
  await tsel.selectOption("ira"); await frames(page);
  // The filter may now read the target's values.
  const kind = page.locator('select.xkind[data-x="bots/0/priorityTables/0/steps/0/filter"][data-xm=""]');
  await kind.selectOption("canPlace"); await frames(page);
  assert.equal(await page.locator('select[aria-label="Piece"][data-x="bots/0/priorityTables/0/steps/0/filter"]').count(), 1);
  await page.waitForTimeout(1800);
  let s = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].priorityTables[0].steps[0];
  assert.equal(s.target, "ira");
  assert.equal(s.filter.op, "canPlace");
  await page.locator('select[data-steptarget="bots/0/priorityTables/0/steps/0"]').selectOption(""); await frames(page);
  await page.waitForTimeout(1800);
  s = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].priorityTables[0].steps[0];
  assert.equal("target" in s, false, "none removes the field");
  assert.equal(await page.locator("#stepissues li.error").count(), 0);
}));

// Schemas 1.8.0 and 1.9.0: a dry run may set the turn position and whether the next scoring card is final.
test("a dry run sets 2nd Eligible and a final next scoring card", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  await page.locator("details.act > summary", { hasText: "no-target" }).click(); await frames(page);
  await page.locator('details.act[open] select[data-dk="turn/position"]').selectOption("2"); await frames(page);
  await page.locator('details.act[open] input[data-dk="scoring/nextFinal"]').check(); await frames(page);
  await page.waitForTimeout(1800);
  const pt = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].dryRuns.find((d) => d.case === "no-target").patch;
  assert.deepEqual(pt.turn, { position: 2 });
  assert.deepEqual(pt.scoring, { nextFinal: true });
}));

// Schema 1.9.0 gap 9: an opponent table step may name an enemy piece; the step's target is that piece.
test("a designer sets an opponent step to a piece target and clears it", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  await page.click('[data-a="bot-addtable"]'); await frames(page);
  // The Crown bot has an opponent table only if one is made: make the new table pick an enemy.
  const scopeSel = page.locator('select[data-b$="/scope"]').last();
  await page.locator("details.act > summary").last().click(); await frames(page);
  await scopeSel.selectOption("opponent"); await frames(page);
  const ps = page.locator("select[data-steppiece]").last();
  assert.equal(await ps.count(), 1, "an opponent step offers a piece");
  await ps.selectOption("ira.hq"); await frames(page);
  await page.waitForTimeout(1800);
  let t = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].priorityTables.at(-1);
  assert.equal(t.steps[0].piece, "ira.hq");
  await page.locator("select[data-steppiece]").last().selectOption(""); await frames(page);
  await page.waitForTimeout(1800);
  t = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].priorityTables.at(-1);
  assert.equal("piece" in t.steps[0], false);
}));

// Schema 1.10.0 gap 11: an Event exception may run the Event with a table; "no" removes the node.
test("a designer runs an Event exception with a table and clears it", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  const ts = 'select[data-b="bots/0/eventPolicy/overrides/0/node/table"]';
  await page.locator(ts).selectOption("cw.t.crack"); await frames(page);
  await page.waitForTimeout(1800);
  let ov = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].eventPolicy.overrides[0];
  assert.deepEqual(ov.node, { table: "cw.t.crack" });
  assert.equal(await page.locator("#stepissues li.error").count(), 0);
  await page.locator(ts).selectOption(""); await frames(page);
  await page.waitForTimeout(1800);
  ov = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].eventPolicy.overrides[0];
  assert.equal("node" in ov, false, "no table removes the node");
}));

// Codex review on PR 33: picking a table shows the target select at once; "Never play" drops the node.
test("an Event exception shows its target select after a table is picked, and Never play drops the node", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  await page.click('[data-a="bot-addtable"]'); await frames(page);
  await page.locator("details.act > summary").last().click(); await frames(page);
  await page.locator('select[data-b$="/scope"]').last().selectOption("opponent"); await frames(page);
  const ov = "bots/0/eventPolicy/overrides/0";
  await page.locator(`select[data-b="${ov}/node/table"]`).selectOption("cw.t.crack"); await frames(page);
  assert.equal(await page.locator(`select[data-b="${ov}/node/target"]`).count(), 1, "the target select shows without another edit");
  await page.locator(`select[data-b="${ov}/directive"]`).selectOption("ignore"); await frames(page);
  await page.waitForTimeout(1800);
  const o = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].eventPolicy.overrides[0];
  assert.equal(o.directive, "ignore");
  assert.equal("node" in o, false, "Never play keeps no node");
  assert.equal(await page.locator("#stepissues li.error").count(), 0);
}));

// Plan item C8: a card side reads $target when every Event exception node that runs it has a target table.
test("the card effect editor offers the target when the Event exception node picks an enemy", () => withApp(async ({ page }) => {
  await botsTab(page);
  await page.click('[data-a="bot-addtable"]'); await frames(page);
  await page.locator("details.act > summary").last().click(); await frames(page);
  await page.locator('select[data-b$="/scope"]').last().selectOption("opponent"); await frames(page);
  const ov = "bots/0/eventPolicy/overrides/0";
  await page.locator(`select[data-b="${ov}/node/table"]`).selectOption("cw.t.crack"); await frames(page);
  await page.locator(`select[data-b="${ov}/node/target"]`).selectOption({ index: 1 }); await frames(page);
  await page.click('[data-a="tab"][data-tab="deck"]'); await frames(page);
  await page.locator('details.card[data-k="card-e01"] > summary').click(); await frames(page);
  const flags = (j) => page.locator(`[data-path^="/deck/cards/0/sides/${j}/steps"][data-xt2]`).evaluateAll((els) => els.map((e) => e.dataset.xt2));
  const run = await flags(0), other = await flags(1);
  assert.ok(run.length > 0 && other.length > 0, "both sides have an expression editor");
  assert.ok(run.every((x) => x === "1"), `the side the exception runs reads the target: ${run}`);
  assert.ok(other.every((x) => x === "0"), `the other side does not: ${other}`);
}));

// Schema 1.11.0 part A: a dry run sets who plays a faction; conditions offer "has a human player".
test("a dry run sets a faction to a human player and clears it", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  await page.locator("details.act > summary", { hasText: "no-target" }).click(); await frames(page);
  const sel = page.locator('details.act[open] select[data-dk="players/ira"]');
  assert.match(await sel.locator("option").first().innerText(), /the bot/, "Tan War has a bot for the Republic");
  await sel.selectOption("true"); await frames(page);
  await page.waitForTimeout(1800);
  let pt = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].dryRuns.find((d) => d.case === "no-target").patch;
  assert.deepEqual(pt.players, { ira: true });
  await page.locator('details.act[open] select[data-dk="players/ira"]').selectOption(""); await frames(page);
  await page.waitForTimeout(1800);
  pt = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].dryRuns.find((d) => d.case === "no-target").patch;
  assert.equal("players" in pt, false, "as usual removes the key");
  assert.equal(await page.locator("#stepissues li.error").count(), 0);
}));

// Schema 1.11.0 part B: a dry run sets the Available count of a piece; values offer pieces Available.
test("a dry run sets a piece's Available count and clears it", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  await page.locator("details.act > summary", { hasText: "no-target" }).click(); await frames(page);
  await page.locator("details.act[open] details > summary", { hasText: "Pieces Available" }).click(); await frames(page);
  const key = 'details.act[open] input[data-dk="pools/ira.volunteer/available"]';
  assert.match(await page.locator(key).getAttribute("placeholder"), /as in setup \(5\)/);
  await page.locator(key).fill("9"); await page.locator(key).dispatchEvent("change"); await frames(page);
  await page.waitForTimeout(1800);
  let pt = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].dryRuns.find((d) => d.case === "no-target").patch;
  assert.deepEqual(pt.pools, { "ira.volunteer": { available: 9 } });
  await page.locator(key).fill(""); await page.locator(key).dispatchEvent("change"); await frames(page);
  await page.waitForTimeout(1800);
  pt = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].dryRuns.find((d) => d.case === "no-target").patch;
  assert.equal("pools" in pt, false, "an empty field removes the key");
  assert.equal(await page.locator("#stepissues li.error").count(), 0);
}));

// Schema 1.11.0 part C: an action node's spending limit (budget).
test("a designer sets a spending limit on an Operation node and clears it", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  await page.locator('.flow g[data-node="cw.crack"]').click(); await frames(page);
  await page.locator(".nodeform details > summary", { hasText: "Spending limit" }).click(); await frames(page);
  const field = (k) => page.locator(`.nodeform input[data-bk="${k}"]`);
  const nodeOf = async () => JSON.parse((await db())["data/users/u1/draft"].json).bots[0].nodes.find((n) => n.id === "cw.crack");
  await field("share").fill("2 of 3"); await field("share").dispatchEvent("change"); await frames(page);
  assert.equal(await field("share").evaluate((e) => e.classList.contains("invalid")), true, "a share must read a/b");
  await field("share").fill("2/3"); await field("share").dispatchEvent("change"); await frames(page);
  await field("allBelow").fill("9"); await field("allBelow").dispatchEvent("change"); await frames(page);
  await field("floor").fill("1"); await field("floor").dispatchEvent("change"); await frames(page);
  assert.match(await page.innerText(".nodeform details summary"), /Spend at most 2\/3 of Resources \(round down\), or all if Resources are below 9\. Keep at least 1 Resources\./);
  await page.waitForTimeout(1800);
  assert.deepEqual((await nodeOf()).budget, { share: [2, 3], allBelow: 9, floor: 1 });
  for (const k of ["share", "allBelow", "floor"]) { await field(k).fill(""); await field(k).dispatchEvent("change"); await frames(page); }
  await page.waitForTimeout(1800);
  assert.equal("budget" in (await nodeOf()), false, "empty fields remove the budget");
  assert.equal(await page.locator("#stepissues li.error").count(), 0);
}));

// Schema 1.11.0 part E: a dry run sets which lasting cards are in play (inPlay.<card>).
test("a dry run sets a lasting card in play and clears it", async () => {
  const g = JSON.parse(readFileSync("examples/tan-war.game.json", "utf8"));
  const card = g.deck.cards.find((c) => c.type === "event"); card.sides[0].lasting = "capability";
  const app = await openApp(browser, { example: false, saved: { "data/users/u1/draft": { json: JSON.stringify(g), savedAt: "2026-11-26T10:00:00Z" } } });
  try {
    const { page, db } = app;
    await page.click('[data-a="resume"]'); await frames(page);
    await botsTab(page);
    await page.locator("details.act > summary", { hasText: "no-target" }).click(); await frames(page);
    await page.locator("details.act[open] details > summary", { hasText: "Lasting cards in play" }).click(); await frames(page);
    const box = page.locator(`details.act[open] input[data-dk="inPlay"][value="${card.id}"]`);
    await box.check(); await frames(page);
    await page.waitForTimeout(1800);
    let pt = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].dryRuns.find((d) => d.case === "no-target").patch;
    assert.deepEqual(pt.inPlay, [card.id]);
    await page.locator(`details.act[open] input[data-dk="inPlay"][value="${card.id}"]`).uncheck(); await frames(page);
    await page.waitForTimeout(1800);
    pt = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].dryRuns.find((d) => d.case === "no-target").patch;
    assert.equal("inPlay" in pt, false);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

// Schema 1.11.0 part F: conditions offer "The card could"; a dry run sets the next card; cards show what bots read.
test("a designer tests what the card could do, sets the next card and sees what each side could do", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  await page.click('[data-a="bot-node"][data-id="cw.low"]'); await frames(page);
  const x = 'data-x="bots/0/nodes/4/test"';
  await page.locator(`select.xkind[${x}][data-xm=""]`).selectOption("cardCould"); await frames(page);
  await page.locator(`select[aria-label="Effect"][${x}]`).selectOption("shift"); await frames(page);
  await page.waitForTimeout(1800);
  let g = JSON.parse((await db())["data/users/u1/draft"].json);
  assert.deepEqual(g.bots[0].nodes[4].test, { op: "cardCould", args: ["either", "shift", "support"] }, "a new effect starts with a fitting what");
  await page.locator("details.act > summary", { hasText: "no-target" }).click(); await frames(page);
  await page.locator('details.act[open] select[data-dk="next/id"]').selectOption("e02"); await frames(page);
  await page.waitForTimeout(1800);
  g = JSON.parse((await db())["data/users/u1/draft"].json);
  assert.deepEqual(g.bots[0].dryRuns.find((d) => d.case === "no-target").patch.next, { id: "e02" });
  await page.click('[data-a="tab"][data-tab="deck"]'); await frames(page);
  await page.locator('details.card[data-k="card-e01"] > summary').click(); await frames(page);
  assert.match(await page.innerText('details.card[data-k="card-e01"]'), /Bots read: this side could remove/);
}));

// Schema 1.12.0 part A: a card bot. The bot flowchart draws a bot card; a card side is a small
// flowchart that can draw again, or flip when the card has a back. A dry run sets the bot deck.
test("a designer makes a card bot, edits a card side, sets the bot deck in a dry run and removes the deck", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  const draft = async () => { await page.waitForTimeout(1800); return JSON.parse((await db())["data/users/u1/draft"].json).bots[0]; };
  await page.click('[data-a="bot-cards"]'); await frames(page);
  let b = await draft();
  assert.equal(b.mode, "cards");
  assert.equal(b.deck.cards.length, 1);
  // The Event check's "no" branch draws a card.
  await page.click('[data-a="bot-node"][data-id="cw.event"]'); await frames(page);
  const no = 'select[data-b="bots/0/nodes/2/no"]';
  assert.deepEqual(await page.locator(`${no} option[value^="$"]`).evaluateAll((os) => os.map((o) => o.value)), ["$draw"], "the bot flowchart can draw, not flip");
  await page.locator(no).selectOption("$draw"); await frames(page);
  assert.match(await page.innerText(".flow"), /Draw the next bot card/);
  // A back side makes "flip" an exit on the card's front.
  await page.click('[data-a="bot-addback"][data-i="0"]'); await frames(page);
  await page.locator('select[data-botgraph]').selectOption("0/0"); await frames(page);
  await page.locator('select[data-addnode]').selectOption("condition"); await frames(page);
  const yes = 'select[data-b="bots/0/deck/cards/0/sides/0/nodes/1/yes"]';
  assert.deepEqual(await page.locator(`${yes} option[value^="$"]`).evaluateAll((os) => os.map((o) => o.value)), ["$draw", "$flip"]);
  await page.locator(yes).selectOption("$flip"); await frames(page);
  b = await draft();
  assert.equal(b.nodes[2].no, "$draw");
  assert.equal(b.deck.cards[0].sides.length, 2);
  assert.equal(b.deck.cards[0].sides[0].nodes[1].yes, "$flip");
  // The dry run sets the top card and a flipped card.
  await page.click('[data-a="bot-addcard"]'); await frames(page);
  await page.locator("details.act > summary", { hasText: "no-target" }).click(); await frames(page);
  await page.locator('details.act[open] select[data-botdeck="top"]').selectOption("k2"); await frames(page);
  await page.locator('details.act[open] input[data-botdeck="flip"][value="k1"]').check(); await frames(page);
  b = await draft();
  assert.deepEqual(b.dryRuns.find((d) => d.case === "no-target").patch.botDeck, { order: ["k2", "k1"], flipped: ["k1"] });
  // Removing the deck clears the draw branch and the bot is a flowchart bot again.
  await page.click('[data-a="confirm-ask"][data-key="nocards-bot.crown"]'); await frames(page);
  await page.click('[data-a="bot-nocards"]'); await frames(page);
  b = await draft();
  assert.equal("mode" in b, false);
  assert.equal("deck" in b, false);
  assert.equal("no" in b.nodes[2], false);
  assert.match(await page.innerText("#main"), /Cleared branches: cw\.event\.no/);
}));

// Schema 1.12.0 part B: an Activation Number per card side, a node that skips the roll and a dry-run seed.
test("a designer sets a card side's Activation Number, skips the roll on one node and sets the dry-run seed", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  const draft = async () => { await page.waitForTimeout(1800); return JSON.parse((await db())["data/users/u1/draft"].json).bots[0]; };
  await page.click('[data-a="bot-cards"]'); await frames(page);
  await page.click('[data-a="bot-addan"]'); await frames(page);
  let b = await draft();
  assert.equal(b.deck.cards[0].sides[0].activation, 3);
  await page.locator('select[data-botgraph]').selectOption("0/0"); await frames(page);
  await page.locator('select[data-addnode]').selectOption("action"); await frames(page);
  await page.locator('input[data-a="bot-noan"]').check(); await frames(page);
  await page.locator("details.act > summary", { hasText: "no-target" }).click(); await frames(page);
  await page.locator('details.act[open] input[data-dk="seed"]').fill("7"); await page.locator('details.act[open] input[data-dk="seed"]').dispatchEvent("change"); await frames(page);
  b = await draft();
  assert.equal(b.deck.cards[0].sides[0].nodes[1].noActivation, true);
  assert.equal(b.dryRuns.find((d) => d.case === "no-target").patch.seed, 7);
  // Removing the number also clears the skip flags on that side.
  await page.click('[data-a="bot-delan"]'); await frames(page);
  b = await draft();
  assert.equal("activation" in b.deck.cards[0].sides[0], false);
  assert.equal("noActivation" in b.deck.cards[0].sides[0].nodes[1], false);
}));

// Schema 1.12.0 part C: a shared table that every bot can use.
test("a designer adds a shared table, uses it on a node and deletes it", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  const draft = async () => { await page.waitForTimeout(1800); return JSON.parse((await db())["data/users/u1/draft"].json); };
  await page.click('[data-a="bot-addshared"][data-scope="space"]'); await frames(page);
  let g = await draft();
  assert.deepEqual(g.sharedTables.map((t) => t.id), ["sh.t1"]);
  assert.match(await page.innerText("#main"), /Shared tables/i);
  await page.click('[data-a="bot-node"][data-id="cw.sweep"]'); await frames(page);
  const ts = `select[data-b="bots/0/nodes/${g.bots[0].nodes.findIndex((n) => n.id === "cw.sweep")}/table"]`;
  assert.ok(await page.locator(`${ts} option[value="sh.t1"]`).count(), "the node's table select offers the shared table");
  await page.locator(ts).selectOption("sh.t1"); await frames(page);
  g = await draft();
  assert.equal(g.bots[0].nodes.find((n) => n.id === "cw.sweep").table, "sh.t1");
  await page.click('[data-a="bot-pick"][data-i="1"]'); await frames(page);
  assert.match(await page.innerText("#main"), /sh\.t1/, "the other bot sees the shared table too");
  await page.click('[data-a="confirm-ask"][data-key="tbl-sh.t1"]'); await page.click('[data-a="bot-delshared"]'); await frames(page);
  g = await draft();
  assert.equal("sharedTables" in g, false);
}));

// Codex review on PR 48: a bot whose only space tables are shared starts a scoring choice with one.
test("a new scoring choice takes a shared space table when the bot has none of its own", async () => {
  const g = JSON.parse(readFileSync("examples/tan-war.game.json", "utf8")), b = g.bots[0];
  const space = b.priorityTables.filter((t) => t.scope !== "opponent");
  b.priorityTables = b.priorityTables.filter((t) => t.scope === "opponent");
  g.sharedTables = space;
  delete b.scoring;
  for (const o of b.eventPolicy.overrides) delete o.node;
  const app = await openApp(browser, { example: false, saved: { "data/users/u1/draft": { json: JSON.stringify(g), savedAt: "2026-11-27T10:00:00Z" } } });
  try {
    const { page, db } = app;
    await page.click('[data-a="resume"]'); await frames(page);
    await botsTab(page);
    await page.click('[data-a="bot-addscoring"]'); await frames(page);
    await page.waitForTimeout(1800);
    const sc = JSON.parse((await db())["data/users/u1/draft"].json).bots[0].scoring;
    assert.equal(sc[0].table, space[0].id);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

// Codex review on PR 48, second pass: new ids and new defaults see the shared tables.
test("with shared tables, a new bot table gets a free id, a linked Special Activity gets a table and issues name the shared table", async () => {
  const g = JSON.parse(readFileSync("examples/tan-war.game.json", "utf8")), b = g.bots[0];
  b.code = "SH";
  const space = b.priorityTables.filter((t) => t.scope !== "opponent");
  b.priorityTables = b.priorityTables.filter((t) => t.scope === "opponent");
  g.sharedTables = [...space, { id: "sh.t1", scope: "space", select: "one", steps: [{ n: 1, text: "Unused.", filter: true }], tiebreak: [] }];
  const node = b.nodes.find((n) => n.id === "cw.sweep");
  const app = await openApp(browser, { example: false, saved: { "data/users/u1/draft": { json: JSON.stringify(g), savedAt: "2026-11-27T10:00:00Z" } } });
  try {
    const { page, db } = app;
    const draft = async () => { await page.waitForTimeout(1800); return JSON.parse((await db())["data/users/u1/draft"].json); };
    await page.click('[data-a="resume"]'); await frames(page);
    await botsTab(page);
    assert.match(await page.innerText("#stepissues"), /shared table sh\.t1/, "the unused shared table warning names it");
    await page.click(`[data-a="bot-node"][data-id="${node.id}"]`); await frames(page);
    await page.locator('input[data-a="bot-linked"]').check(); await frames(page);
    let d = await draft();
    assert.equal(d.bots[0].nodes.find((n) => n.id === node.id).linked.table, space[0].id, "the first space table the bot can use");
    await page.click('[data-a="bot-addtable"]'); await frames(page);
    d = await draft();
    assert.deepEqual(d.bots[0].priorityTables.filter((t) => t.scope === "space").map((t) => t.id), ["sh.t2"], "sh.t1 is a shared table, so the new one is sh.t2");
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

// Schema 1.12.0 part D: a bot that tracks no Resources ignores costs and spending limits.
test("a designer turns off Resources for a bot, sees the warning and the hidden spending limit, and turns it on", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  const box = page.locator('input[data-a="bot-res"]'), botOf = async () => JSON.parse((await db())["data/users/u1/draft"].json).bots[0];
  assert.equal(await box.isChecked(), true, "a bot tracks Resources by default");
  await box.uncheck(); await frames(page);
  await page.waitForTimeout(1800);
  assert.equal((await botOf()).tracksResources, false);
  assert.ok(await page.locator(".warning", { hasText: "tracks no Resources, but this reads them" }).count() > 0, "cw.low reads self.resources");
  await page.locator('.flow g[data-node="cw.crack"]').click(); await frames(page);
  assert.equal(await page.locator(".nodeform details > summary", { hasText: "Spending limit" }).count(), 0);
  assert.match(await page.innerText(".nodeform"), /tracks no Resources, so it has no spending limit/);
  await page.locator('input[data-a="bot-res"]').check(); await frames(page);
  await page.waitForTimeout(1800);
  assert.equal("tracksResources" in (await botOf()), false, "on is the default, so the key goes");
  assert.equal(await page.locator(".nodeform details > summary", { hasText: "Spending limit" }).count(), 1);
}));

// Schema 1.12.0 part E: the Eligibility rule list of a card bot, and "Critical for" on an Event card.
test("a designer gives a card bot an Eligibility rule list, edits its rows, marks a Critical Event and removes the list", () => withApp(async ({ page, db }) => {
  await botsTab(page);
  const game = async () => { await page.waitForTimeout(1800); return JSON.parse((await db())["data/users/u1/draft"].json); };
  await page.click('[data-a="bot-cards"]'); await frames(page);
  await page.click('[data-a="confirm-ask"][data-key="elig-bot.crown"]'); await page.click('[data-a="bot-elig"]'); await frames(page);
  let b = (await game()).bots[0];
  assert.deepEqual([b.nodes, b.start, b.eligibility.map((r) => r.do)], [[], "$draw", ["event", "operationSpecial"]]);
  assert.match(await page.innerText("#main"), /Removed nodes: cw\.start/);
  assert.deepEqual(await page.locator("select[data-botgraph] option").evaluateAll((os) => os.map((o) => o.value)), ["0/0"], "no bot flowchart to edit");
  await page.click('[data-a="bot-eligadd"]'); await frames(page);
  await page.locator('select[data-b="bots/0/eligibility/2/do"]').selectOption("limitedOperation"); await frames(page);
  await page.click('[data-a="bot-eligup"][data-i="2"]'); await frames(page);
  b = (await game()).bots[0];
  assert.deepEqual(b.eligibility.map((r) => r.do), ["event", "limitedOperation", "operationSpecial"]);
  await page.click('[data-a="tab"][data-tab="deck"]'); await frames(page);
  await page.locator("details.card > summary", { hasText: "e03" }).click(); await frames(page);
  await page.locator('details.card[open] input[data-crit="crown"]').check(); await frames(page);
  assert.deepEqual((await game()).deck.cards.find((c) => c.id === "e03").criticalFor, ["crown"]);
  await page.locator('details.card[open] input[data-crit="crown"]').uncheck(); await frames(page);
  assert.equal("criticalFor" in (await game()).deck.cards.find((c) => c.id === "e03"), false, "an empty list goes");
  await page.click('[data-a="tab"][data-tab="bots"]'); await frames(page);
  await page.click('[data-a="confirm-ask"][data-key="noelig-bot.crown"]'); await page.click('[data-a="bot-noelig"]'); await frames(page);
  b = (await game()).bots[0];
  assert.equal("eligibility" in b, false);
  assert.equal(b.nodes.find((n) => n.kind === "event-check").no, "$draw");
  assert.equal(await page.locator("#stepissues li.error", { hasText: "flowchart" }).count(), 0);
}));

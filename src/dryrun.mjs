// Walk a bot decision graph against a board state. An action pays its cost and runs its
// effect steps on the dry-run state (src/effects.mjs) before its linked Special Activity
// and before the next node, so each sees the board the action left.
import { evalExpr } from "./expr.mjs";
import { seededRandom } from "./deck.mjs";
import { tracksResources } from "./state.mjs";
import { applyAction, payCost, refundCost, withoutCost, runPhaseSteps, legalityOf, startOperation } from "./effects.mjs";


// A node's linked Special Activities as a list: none, one object or a list (schema 1.5.0).
export const linkedOf = (node) => (node?.linked == null ? [] : [node.linked].flat());
// The nodes, scoring entries and Event nodes that choose spaces with a table.
export const tableUsers = (bot, id) => [...botNodes(bot).filter((n) => n.table === id || linkedOf(n).some((L) => L.table === id) || (n.parts ?? []).some((pt) => pt.table === id)), ...(bot.scoring ?? []).filter((sc) => sc.table === id), ...bot.eventPolicy.overrides.filter((o) => o.node?.table === id).map((o) => o.node)];
// True when the bot uses the table in any way, also as an enemy (target) table.
export const usesTable = (bot, id) => tableUsers(bot, id).length > 0 || botNodes(bot).some((n) => n.target === id) || bot.eventPolicy.overrides.some((o) => o.node?.target === id);
// A bot's priority tables: its own, then the game's shared tables (schema 1.12.0 part C). Ids are unique over both.
export const tablesOf = (game, bot) => [...bot.priorityTables, ...(game.sharedTables ?? [])];
// The exits of a card bot (schema 1.12.0), in words. A branch may name one in place of a node.
export const EXIT_TEXT = { $draw: "Draw the next bot card", $flip: "Flip this bot card" };
// The actions as a bot run reads them: state.actions (src/state.mjs), where an action of a faction whose
// bot tracks no Resources costs nothing (schema 1.12.0 part D). While such a bot runs, its own resource
// track does not change (state.frozen, src/effects.mjs).
function startRun(game, bot, state) {
  state.frozen = tracksResources(bot) ? null : game.factions.find((f) => f.id === bot.factionId)?.resourceTrack ?? null;
  return state.actions;
}
// Every node of a bot: its own flowchart, then each side of each bot card (schema 1.12.0). Ids are unique over all.
export const botNodes = (bot) => [...bot.nodes, ...(bot.deck?.cards ?? []).flatMap((c) => c.sides.flatMap((sd) => sd.nodes))];

// The Activation Number (schema 1.12.0 part B) of the card side being run, as a gate on an Operation's
// spaces: take() is true for the first space; before each later space it rolls 1d6 from the turn's
// seeded source, and a roll at or under the number ends the Operation. null: no roll.
function activationGate(side, node, ctx, roll, rolls) {
  if (!side || side.activation === undefined || node.noActivation || !side.nodes.includes(node)) return null;
  const n = Number(evalExpr(side.activation, ctx));
  let taken = 0, stopped = false;
  return { take: () => { if (stopped) return false; if (taken++ === 0) return true; const r = roll(); rolls.push(r); if (r <= n) { stopped = true; return false; } return true; }, get stopped() { return stopped; } };
}

// A gate that takes the first new space only: a Limited Operation (schema 1.12.0 part E). It never stops
// the Operation, so later parts still run in the space already taken (runParts asks take() for new spaces only).
function firstOnly() {
  let taken = false;
  return { take: () => (taken ? false : (taken = true)), stopped: false };
}

// The bot deck for one turn (schema 1.12.0): the dry-run patch "botDeck" sets the order (top card first)
// and the flipped cards. Default: the deck as listed, none flipped. A flipped card shows its back.
function deckOf(bot, state) {
  const cards = bot.deck?.cards ?? [], ids = cards.map((c) => c.id), pt = state.botDeck ?? {};
  const order = pt.order ?? ids, flipped = new Set(pt.flipped ?? []);
  if (order.length !== ids.length || new Set(order).size !== ids.length || order.some((id) => !ids.includes(id))) throw new Error(`Patch botDeck.order must list each card of the bot deck once: ${ids.join(", ")}`);
  for (const id of flipped) {
    const c = cards.find((x) => x.id === id);
    if (!c) throw new Error(`Patch botDeck.flipped names unknown bot card: ${id}`);
    if (c.sides.length < 2) throw new Error(`Patch botDeck.flipped names bot card ${id}, which has one side`);
  }
  return { order: order.map((id) => cards.find((c) => c.id === id)), flipped };
}

// card.lasting: the lasting value ("momentum", "capability" or "none") of the side this bot
// plays for the card, which is the override's side, else the Event policy side (schema 1.5.0).
export function cardLasting(game, bot, cardId) {
  const side = bot.eventPolicy.overrides.find((o) => o.cardId === cardId)?.side ?? bot.eventPolicy.side;
  return game.deck.cards.find((c) => c.id === cardId)?.sides?.find((s) => s.id === side)?.lasting ?? "none";
}

// card.position (schema 1.8.0): this faction's place in the card's faction order, 1 for first, 0 if not listed.
export const cardPosition = (game, fid, cardId) => (game.deck.cards.find((c) => c.id === cardId)?.order ?? []).indexOf(fid) + 1;
// Dry-run patches may set card.lasting and card.position; otherwise they come from the deck.
function cardFields(game, bot, state) {
  if (!state.card) return;
  state.card.lasting ??= cardLasting(game, bot, state.card.id);
  state.card.position ??= cardPosition(game, bot.factionId, state.card.id);
}

// Budget of one action node (schema 1.11.0): what its Operation may spend of res Resources.
// share: res x num / den, rounded down, or all when res < allBelow. floor: spend at most res - floor.
// With both, the smaller spend wins.
const shareOf = (budget, res) => (!budget.share ? Infinity : budget.allBelow !== undefined && res < budget.allBelow ? res : Math.floor((res * budget.share[0]) / budget.share[1]));
export const budgetOf = (budget, res) => Math.max(0, Math.min(res, shareOf(budget, res), res - (budget.floor ?? 0)));
// Resources the running Operation may still spend. state.spend (set per action node): left is the share
// fixed at the Operation's start less what the Operation paid (src/effects.mjs payCost); floor is
// checked against the balance now, so gains during the Operation raise only the floor's room.
// A linked Special Activity runs with no spend limit (runLinked).
const have = (state) => {
  const res = state.resources[state.self], sp = state.spend;
  return sp ? Math.max(0, Math.min(res, sp.left, res - sp.floor)) : res;
};

function affordable(state, action) {
  return action.cost.amount === 0 || have(state) >= action.cost.amount;
}

function legalSpaces(game, state, action, extra = {}) {
  if (!affordable(state, action)) return [];
  const ctx = (sp) => ({ state, links: game.board.links, $space: sp, ...extra });
  const legal = legalityOf(action, extra);
  return Object.values(state.spaces).filter((sp) => !!evalExpr(legal, ctx(sp)));
}

function rollDie(state) {
  if (!state.dice.length) throw new Error("A die roll is needed but no explicit die result was supplied");
  return state.dice.shift();
}

// Picks by a priority table: the first step with any match wins (mode "sequence": see below), then the lettered tie-breaks,
// then a die over the rest in name order. items: spaces or factions. env(item, step): the expression context.
// itemsOf(step): the items that step may pick (default: all). The result carries targetOf: item id -> the
// target faction of the step that picked it (schema 1.8.0, steps with a target only).
function pick(state, table, items, env, nameOf, limitOf, itemsOf = () => items) {
  const steps = [...table.steps].sort((a, b) => a.n - b.n);
  const tag = (list, stOf) => { const out = [...list]; out.targetOf = new Map(); out.stepOf = new Map(); for (const it of out) { const st = stOf(it); if (st) out.stepOf.set(it.id, st); if (st?.target) out.targetOf.set(it.id, st.target); } return out; };
  const match = (st) => itemsOf(st).filter((it) => !!evalExpr(st.filter, env(it, st)));
  let pool = [], hit = null;
  for (const st of steps) { pool = match(st); if (pool.length) { hit = st; break; } }
  if (!pool.length) return tag([], () => null);
  const keyOf = (tb, it, st) => evalExpr(tb.key, env(it, st));
  const byN = (x, y) => nameOf(x).localeCompare(nameOf(y));
  // A step's own tie-breaks (1.7.0) replace the table's for that step's matches.
  const tbsOf = (st) => st?.tiebreak ?? table.tiebreak;
  const cmpFor = (st) => (x, y) => { for (const tb of tbsOf(st)) { const d = keyOf(tb, x, st) - keyOf(tb, y, st); if (d !== 0) return tb.order === "max" ? -d : d; } return byN(x, y); };
  // Mode "sequence" (schema 1.7.0, the GMT reading): every row in order, each row's matches in
  // tie-break order, until the limit. Mode "first" (default): only the first row with a match.
  if (table.select === "all" && table.mode === "sequence") {
    const out = [], by = new Map();
    for (const st of steps) for (const it of match(st).filter((x) => !out.includes(x)).sort(cmpFor(st))) { out.push(it); by.set(it, st); }
    return tag(out.slice(0, limitOf(out.length)), (it) => by.get(it));
  }
  if (table.select === "all") {
    const sorted = [...pool].sort(cmpFor(hit));
    return tag(sorted.slice(0, limitOf(sorted.length)), () => hit);
  }
  for (const tb of tbsOf(hit)) {
    if (pool.length === 1) break;
    const keys = pool.map((it) => keyOf(tb, it, hit));
    const best = tb.order === "max" ? Math.max(...keys) : Math.min(...keys);
    pool = pool.filter((it, i) => keys[i] === best);
  }
  if (pool.length === 1) return tag(pool, () => hit);
  pool.sort(byN);
  const die = rollDie(state);
  return tag([pool[Math.floor(((die - 1) * pool.length) / 6)]], () => hit);
}

// Selects spaces. extra: { $target } when the action node picked an enemy first.
// A step with a target (schema 1.8.0) reads that target, and picks only from the spaces where the
// action is legal against it.
// poolFor(step): optional; the caller's own pool for a step with a target (action-node parts).
export function selectByTable(game, state, table, legal, action, extra = {}, poolFor) {
  const env = (sp, st) => ({ state, links: game.board.links, $space: sp, ...extra, ...(st?.target ? { $target: st.target, $targetPiece: undefined } : {}) });
  // The step's pool starts from every space: a space illegal against the node's target (or the
  // first enemy option) may be legal against the step's own target. Affordability still applies.
  const itemsOf = (st) => {
    if (st.target && poolFor) return poolFor(st);
    if (!st.target || !action.steps) return legal;
    if (!affordable(state, action)) return [];
    const lg = legalityOf(action, { ...extra, $target: st.target, $targetPiece: undefined });
    return Object.values(state.spaces).filter((sp) => !!evalExpr(lg, env(sp, st)));
  };
  const limitOf = (n) => {
    let limit = Math.min(table.limit ?? n, action.maxSpaces ?? Infinity);
    if (action.cost.per === "space" && action.cost.amount > 0) limit = Math.min(limit, Math.floor(have(state) / action.cost.amount));
    return limit;
  };
  return pick(state, table, legal, env, (sp) => sp.name, limitOf, itemsOf);
}

// Picks one enemy faction by an opponent table: { faction, piece } or null. A step with a piece (schema
// 1.9.0) considers only that piece's owner and reports the piece.
export function selectOpponentPick(game, state, table) {
  const enemies = game.factions.filter((f) => f.id !== state.self);
  const env = (f) => ({ state, links: game.board.links, $faction: f.id });
  const ownerOf = (pid) => game.factions.find((f) => f.pieces.some((p) => p.id === pid))?.id;
  const itemsOf = (st) => (st.piece ? enemies.filter((f) => f.id === ownerOf(st.piece)) : enemies);
  const got = pick(state, { ...table, select: "one" }, enemies, env, (f) => f.name, () => 1, itemsOf);
  if (!got[0]) return null;
  const piece = got.stepOf.get(got[0].id)?.piece;
  return { faction: got[0].id, ...(piece ? { piece } : {}) };
}
// Picks one enemy faction by an opponent table. Returns its id or null.
export const selectOpponent = (game, state, table) => selectOpponentPick(game, state, table)?.faction ?? null;

function eventDecision(bot, state, game) {
  const ctx = { state, links: game.board.links };
  const card = state.card;
  const ov = bot.eventPolicy.overrides.find((o) => o.cardId === card.id);
  if (ov) {
    if (ov.directive === "ignore") return { play: false };
    if (ov.directive === "force") return { play: !!card.hasEffect, side: ov.side ?? bot.eventPolicy.side, node: ov.node };
    if (ov.directive === "conditional") return { play: !!card.hasEffect && !!evalExpr(ov.when, ctx), side: ov.side ?? bot.eventPolicy.side, node: ov.node };
  }
  return { play: !!evalExpr(bot.eventPolicy.playIf, ctx), side: bot.eventPolicy.side };
}

// choose(filter, n) for effect steps that need a space: the table picks up to n spaces (1 for
// "choose") that meet the step's filter. Each chosen space is added to result.chosen.
const tableChooser = (game, state, table, result, extra = {}) => (filter, n) => {
  const legal = Object.values(state.spaces).filter((sp) => filter === undefined || !!evalExpr(filter, { state, links: game.board.links, $space: sp, ...extra }));
  const sel = selectByTable(game, state, table, legal, { cost: { amount: 0 }, maxSpaces: n }, extra);
  result.chosen.push(...sel.map((sp) => sp.id));
  return sel;
};

// An Event override's node (schema 1.10.0): the bot runs the steps of the side it plays. Its table
// picks every space a step needs; its optional target table picks the enemy first. No enemy
// qualifies: the Event runs with no target.
function runEventNode(game, state, node, side, tables, result) {
  const steps = game.deck.cards.find((c) => c.id === state.card.id)?.sides?.find((s) => s.id === side)?.steps ?? [];
  const picked = node.target ? selectOpponentPick(game, state, tables[node.target]) : null;
  const extra = picked ? { $target: picked.faction, ...(picked.piece ? { $targetPiece: picked.piece } : {}) } : {};
  if (picked) { result.target = picked.faction; if (picked.piece) result.targetPiece = picked.piece; }
  runPhaseSteps(game, state, steps, tableChooser(game, state, tables[node.table], result, extra), extra);
}

// Tries a node's linked Special Activities in order (first trigger that holds and finds a space runs).
// A linked Special Activity pays from the full Resources: the Operation's budget does not apply to it.
function runLinked(game, state, links, actions, tables, ctx, extra) {
  const spend = state.spend;
  state.spend = null;
  try {
    for (const L of links) {
      const sa = actions[L.action];
      if (!evalExpr(L.trigger, { ...ctx, ...extra })) continue;
      const sel = selectByTable(game, state, tables[L.table], legalSpaces(game, state, sa, extra), sa, extra);
      if (sel.length) { applyAction(game, state, sa, sel.map((s) => s.id), extra, { targetOf: sel.targetOf }); return `${sa.id}:${sel.map((s) => s.id).join(",")}`; }
    }
    return "skipped";
  } finally { state.spend = spend; }
}

// Action node parts (docs/SCHEMA.md, "Action node parts", rules 1 to 8). Each part picks spaces with
// its own table from the Operation's legal spaces, on the board the earlier parts left, and runs its
// own steps there. Cost: once per distinct space (per "space"), or once on the first pick (per "use").
// Returns false when the node is empty (no part picked; with timing "before", no part could pick).
// gate (schema 1.12.0 part B): the Activation Number of the card side, over the Operation's new spaces.
function runParts(game, state, node, action, tables, actions, extra, result, gate) {
  const links = linkedOf(node), ctx = { state, links: game.board.links };
  const { amount, per } = action.cost, paid = new Set();
  // Each part runs its own steps, so the legal spaces of its own enemy option apply (schema 1.6.0).
  // ex: the node's extra, or a step's own target (schema 1.8.0).
  const legalNow = (pt, ex = extra) => { const legal = legalityOf({ ...action, steps: pt.steps }, ex); return Object.values(state.spaces).filter((sp) => !!evalExpr(legal, { ...ctx, $space: sp, ...ex })); };
  // New spaces a part may still pay for. Spaces already paid for are free.
  const canNew = () => {
    const left = have(state);
    if (amount === 0) return Infinity;
    if (per === "use") return paid.size || left >= amount ? Infinity : 0;
    return Math.floor(left / amount);
  };
  const pool = (pt, ex = extra) => { const n = canNew(); return legalNow(pt, ex).filter((sp) => n > 0 || paid.has(sp.id)); };
  const exOf = (st) => (st.target ? { ...extra, $target: st.target, $targetPiece: undefined } : extra);
  // The precheck reads each step as the selection does: with its own target and its own legal spaces.
  const anyMatch = (pt) => tables[pt.table].steps.some((st) => { const ex = exOf(st); return pool(pt, ex).some((sp) => !!evalExpr(st.filter, { ...ctx, $space: sp, ...ex })); });
  const before = links[0]?.timing === "before";
  if (before) {
    if (!node.parts.some(anyMatch)) return false;
    result.linked = runLinked(game, state, links, actions, tables, ctx, extra);
  }
  const chosen = [], targets = {};
  for (const pt of node.parts) {
    // A roll that ended the Operation (part B) also ends its later parts.
    if (gate?.stopped) break;
    const t = tables[pt.table], p = pool(pt);
    // The table ranks the pool; then new spaces stop at what is left to pay.
    // A step with a target ranks the spaces legal against that target, under the same payment rules.
    const ranked = selectByTable(game, state, t.select === "all" ? { ...t, limit: Object.values(state.spaces).length } : t, p, { cost: { amount: 0 } }, extra, (st) => pool(pt, exOf(st)));
    let room = canNew();
    const picked = [];
    for (const sp of ranked) {
      if (t.select === "all" && picked.length >= t.limit) break;
      if (gate?.stopped) break;
      if (!paid.has(sp.id)) { if (room <= 0 || (gate && !gate.take())) continue; room--; if (per === "space" || !paid.size) payCost(game, state, action, [sp.id]); paid.add(sp.id); }
      picked.push(sp.id);
    }
    applyAction(game, state, { ...action, steps: pt.steps }, picked, extra, { pay: false, targetOf: ranked.targetOf });
    for (const id of picked) { if (!chosen.includes(id)) chosen.push(id); const t = ranked.targetOf?.get(id); if (t) targets[id] = t; }
  }
  if (!before && !chosen.length) return false;
  result.path.push(node.id);
  result.chosen = chosen;
  // Steps with their own target (schema 1.8.0), as for an action node without parts.
  if (Object.keys(targets).length) result.targets = targets; else delete result.targets;
  if (extra.$target) result.target = extra.$target;
  if (extra.$targetPiece) result.targetPiece = extra.$targetPiece; else delete result.targetPiece;
  if (links.length && !before) result.linked = runLinked(game, state, links, actions, tables, ctx, extra);
  return true;
}

export function runBot(game, bot, startState) {
  const state = structuredClone(startState);
  state.self = bot.factionId;
  cardFields(game, bot, state);
  const nodes = Object.fromEntries(botNodes(bot).map((n) => [n.id, n]));
  const tables = Object.fromEntries(tablesOf(game, bot).map((t) => [t.id, t]));
  const actions = startRun(game, bot, state);
  const ctx = { state, links: game.board.links };
  const result = { path: [], chosen: [], linked: undefined, side: undefined, outcome: undefined, target: undefined };
  // Card bots (schema 1.12.0): $draw draws the next card and runs its face-up side; $flip runs the
  // other side of the current card. A turn that draws every card passes (owner decision 2026-11-27).
  const deck = bot.mode === "cards" ? deckOf(bot, state) : null;
  let drawn = 0, card = null, side = null;
  // Activation Number rolls (part B): one seeded source per turn, seed 1 unless the patch sets one.
  const rnd = seededRandom(state.seed ?? 1), roll = () => 1 + Math.floor(rnd() * 6), rolls = [];
  // The Eligibility rule list (part E): "$rows" tries the next row. An Op row draws from the top of the
  // deck; when every card fails, the next row. limited: a Limited Op row (1 space, no SA, no roll).
  const rows = deck && bot.eligibility ? bot.eligibility : null;
  let row = 0, limited = false;
  const done = (outcome) => { result.outcome = outcome; if (rolls.length) result.rolls = rolls; return result; };
  let cur = rows ? (evalExpr({ var: "eligible" }, ctx) ? "$rows" : "$ineligible") : bot.start;
  for (let i = 0; i <= bot.maxSteps; i++) {
    if (i === bot.maxSteps) throw new Error(`Bot ${bot.id} did not terminate within ${bot.maxSteps} steps`);
    if (cur === "$ineligible") { result.path.push("ineligible"); return done("none"); }
    if (cur === "$rows") {
      // One row per step, so every row read counts toward maxSteps (also one that does not hold).
      if (row === rows.length) { result.path.push("elig:none"); return done("pass"); }
      const r = row++;
      if (!evalExpr(rows[r].when, ctx)) continue;
      result.path.push(`elig:${row}`);
      const act = rows[r].do;
      if (act === "pass") return done("pass");
      if (act === "event") {
        // Critical for this faction (the game card's criticalFor) and Effective (the bot's Event rules).
        const critical = (game.deck.cards.find((c) => c.id === state.card?.id)?.criticalFor ?? []).includes(bot.factionId);
        const d = critical ? eventDecision(bot, state, game) : { play: false };
        if (!d.play) continue;
        result.side = d.side;
        if (d.node) runEventNode(game, state, d.node, d.side, tables, result);
        return done("event");
      }
      limited = act === "limitedOperation";
      drawn = 0;
      cur = "$draw";
      continue;
    }
    if (cur === "$draw") {
      if (!deck) throw new Error(`Bot ${bot.id} draws a card but is not a card bot`);
      if (drawn === deck.order.length) { result.path.push("deck:empty"); if (rows) { cur = "$rows"; continue; } return done("pass"); }
      card = deck.order[drawn++];
      side = card.sides[deck.flipped.has(card.id) ? 1 : 0];
      result.path.push(`draw:${card.id}`);
      cur = side.start;
      continue;
    }
    if (cur === "$flip") {
      if (!card || card.sides.length < 2) throw new Error(`Bot ${bot.id} flips a card with no other side`);
      side = card.sides.find((x) => x !== side);
      result.path.push(`flip:${card.id}`);
      cur = side.start;
      continue;
    }
    // A Limited Operation runs no linked Special Activity (part E).
    const node = limited && nodes[cur]?.linked ? { ...nodes[cur], linked: undefined } : nodes[cur];
    if (!node) throw new Error(`Bot ${bot.id}: missing node ${cur}`);
    // A budget limits only its own action node (schema 1.11.0).
    if (node.kind !== "action") state.spend = null;
    if (node.kind === "condition") {
      result.path.push(node.id);
      cur = evalExpr(node.test, ctx) ? node.yes : node.no;
    } else if (node.kind === "event-check") {
      result.path.push(node.id);
      const d = eventDecision(bot, state, game);
      if (d.play) result.side = d.side;
      if (d.play && d.node) runEventNode(game, state, d.node, d.side, tables, result);
      cur = d.play ? node.yes : node.no;
    } else if (node.kind === "action") {
      const action = actions[node.action];
      // Each action node is a new Operation: no piece has moved yet (schema 1.9.0, "unmoved").
      startOperation(state);
      // A budget (schema 1.11.0) limits what this Operation spends; the share is read at its start.
      state.spend = node.budget ? { left: shareOf(node.budget, state.resources[state.self]), floor: node.budget.floor ?? 0 } : null;
      // An action with a target picks the enemy first. No enemy qualifies: the same as no space.
      const picked = node.target ? selectOpponentPick(game, state, tables[node.target]) : null;
      const target = picked?.faction ?? null;
      if (node.target && !target) { result.path.push(`${node.id}:empty`); cur = node.onEmpty; continue; }
      // A piece target (schema 1.9.0): the action runs only the option made for that piece.
      const extra = target ? { $target: target, ...(picked.piece ? { $targetPiece: picked.piece } : {}) } : {};
      // A Limited Operation takes 1 space and makes no Activation roll (part E).
      const gate = limited ? firstOnly() : activationGate(side, node, ctx, roll, rolls);
      if (node.parts) {
        if (!runParts(game, state, node, action, tables, actions, extra, result, gate)) { result.path.push(`${node.id}:empty`); cur = node.onEmpty; continue; }
        cur = node.then;
        continue;
      }
      const legal = legalSpaces(game, state, action, extra);
      const ranked = selectByTable(game, state, tables[node.table], legal, action, extra);
      // The Activation Number ends the Operation early; the rest of the ranked spaces are not taken.
      // Step targets stay only for the spaces the Operation takes.
      const kept = gate ? ranked.filter(() => gate.take()) : ranked;
      const chosen = gate ? Object.assign(kept, { targetOf: ranked.targetOf && new Map([...ranked.targetOf].filter(([id]) => kept.some((sp) => sp.id === id))) }) : ranked;
      if (!chosen.length) { result.path.push(`${node.id}:empty`); cur = node.onEmpty; continue; }
      result.path.push(node.id);
      result.chosen = chosen.map((s) => s.id);
      if (target) result.target = target;
      if (extra.$targetPiece) result.targetPiece = extra.$targetPiece; else delete result.targetPiece;
      // Steps with their own target (schema 1.8.0): each chosen space with the faction it acts against.
      // A later node replaces the earlier node's spaces, so its targets go too.
      if (chosen.targetOf?.size) result.targets = Object.fromEntries(chosen.targetOf); else delete result.targets;
      const targetOf = chosen.targetOf;
      // A linked Special Activity with timing "before" resolves on the board before the Operation;
      // "after" and "during" resolve after the Operation's steps.
      // A before-timed Special Activity must leave enough for the Operation: the Operation's cost
      // is paid first, so the Special Activity's affordability check sees what is left.
      // A list of linked Special Activities is tried in order (one timing per list): the first
      // entry whose trigger holds and whose table finds a space runs.
      const links = linkedOf(node);
      const before = links[0]?.timing === "before";
      if (before) payCost(game, state, action, result.chosen);
      else applyAction(game, state, action, result.chosen, extra, { targetOf });
      if (links.length) result.linked = runLinked(game, state, links, actions, tables, ctx, extra);
      if (before) {
        // Spaces the Special Activity made illegal are dropped and their cost is refunded. The
        // recheck reads a view without the Operation's own reserved cost.
        const view = withoutCost(game, state, action, result.chosen);
        // Each space is checked against its own step target (schema 1.8.0), else the node's.
        const legalNow = (id) => { const ex = targetOf?.get(id) ? { ...extra, $target: targetOf.get(id), $targetPiece: undefined } : extra; return !!evalExpr(legalityOf(action, ex), { state: view, links: game.board.links, $space: view.spaces[id], ...ex }); };
        const kept = result.chosen.filter(legalNow);
        refundCost(game, state, action, result.chosen, kept);
        result.chosen = kept;
        // Report targets only for the spaces the Operation still runs in.
        if (result.targets) { result.targets = Object.fromEntries(Object.entries(result.targets).filter(([id]) => kept.includes(id))); if (!Object.keys(result.targets).length) delete result.targets; }
        applyAction(game, state, action, kept, extra, { pay: false, targetOf });
      }
      cur = node.then;
    } else if (node.kind === "end") {
      result.path.push(node.id);
      const op = node.outcome === "operation" || node.outcome === "operationSpecial";
      return done(limited && op ? "limitedOperation" : node.outcome === "operation" && result.linked && result.linked !== "skipped" ? "operationSpecial" : node.outcome);
    }
  }
  throw new Error("unreachable");
}

// Dry-run case "scoring": runs each phase that bot.scoring names, in rules order. Every step in it
// that needs a space picks with that entry's table: up to the step's "spaces" (1 for "choose"),
// capped by the table. path: the phase ids. chosen: every chosen space, in order. outcome: none.
export function runScoring(game, bot, startState) {
  const state = structuredClone(startState);
  state.self = bot.factionId;
  const tables = Object.fromEntries(tablesOf(game, bot).map((t) => [t.id, t]));
  cardFields(game, bot, state);
  startRun(game, bot, state);
  const result = { path: [], chosen: [], linked: undefined, side: undefined, outcome: "none", target: undefined };
  for (const ph of game.rules.scoring.phases) {
    const sc = (bot.scoring ?? []).find((x) => x.phaseId === ph.id);
    if (!sc) continue;
    result.path.push(ph.id);
    runPhaseSteps(game, state, ph.steps, tableChooser(game, state, tables[sc.table], result));
  }
  return result;
}

// Runs one dry-run case: "scoring" runs the scoring phases, every other case the decision graph.
export const runCase = (game, bot, state, kase) => (kase === "scoring" ? runScoring : runBot)(game, bot, state);

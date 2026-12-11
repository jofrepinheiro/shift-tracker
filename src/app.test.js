const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");

function createElement(tagName) {
  return {
    tagName,
    children: [],
    dataset: {},
    className: "",
    textContent: "",
    style: { setProperty() {} },
    get firstChild() { return this.children[0] || null; },
    removeChild(child) { this.children.splice(this.children.indexOf(child), 1); },
    append(...children) { this.children.push(...children); }
  };
}

function createApp() {
  const storage = new Map();
  const context = vm.createContext({
    URL,
    URLSearchParams,
    Intl,
    Date,
    AbortController,
    window: { location: { search: "" }, setTimeout, clearTimeout },
    document: { addEventListener() {}, createElement },
    localStorage: {
      getItem: (key) => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value)
    }
  });
  vm.runInContext(source, context);
  vm.runInContext(`
    CONFIG.ROSTER = ["Ana", "Bruno", "Clara"];
    CONFIG.CALENDAR_ID = "test@example.com";
    CONFIG.API_KEY = "test-key";
  `, context);
  return { context, storage };
}

function run(context, expression) {
  return vm.runInContext(expression, context);
}

test("infers days off only for covered dates and distinguishes temporary events", () => {
  const { context } = createApp();
  run(context, `
    const fixtures = [
      parseEvent({ id: "1", summary: "Manhã | ANA | Atendimento",
        start: { dateTime: "2026-12-01T08:00:00-03:00" },
        end: { dateTime: "2026-12-01T14:00:00-03:00" } }),
      parseEvent({ id: "2", summary: "Folga | Bruno",
        start: { date: "2026-12-01" }, end: { date: "2026-12-02" } }),
      parseEvent({ id: "3", summary: "Tarde | Dani",
        start: { dateTime: "2026-12-01T12:00:00-03:00" },
        end: { dateTime: "2026-12-01T20:00:00-03:00" } }),
      parseEvent({ id: "4", summary: "[Aviso] Clara",
        start: { date: "2026-12-01" }, end: { date: "2026-12-02" } })
    ];
  `);
  const unavailable = run(context, 'renderDayColumn("2026-12-02", "2026-12-01", [], "current")');
  assert.equal(unavailable.children[1].children[0].textContent, "Dados indisponíveis");

  run(context, 'coveredRange = { start: "2026-11-30", endExclusive: "2026-12-14" }');
  const column = run(context, 'renderDayColumn("2026-12-01", "2026-12-01", fixtures, "current")');
  const cards = column.children[1].children;
  assert.equal(cards.length, 4);
  const cardNames = cards.map((card) => card.children[0].children[0].textContent);
  assert.deepEqual(cardNames.sort(), ["ANA", "Bruno", "Clara", "Dani"]);
  const temporary = cards.find((card) => card.className.includes("is-temporary"));
  assert.equal(temporary.children[0].children[1].textContent, "Temporário");
  const dayOff = cards.find((card) => card.children[0].children[0].textContent === "Clara");
  assert.equal(dayOff.children[1].children[0].textContent, "Folga");
  assert.equal(dayOff.children[1].children[0].className, "event-day-off");
  assert.equal(cards.filter((card) => card.children[0].children[0].textContent === "Bruno").length, 1);
});

test("shows day-off labels instead of times and hides work shift subtitles", () => {
  const { context } = createApp();
  const dayOff = run(context, 'createDayOffCard("Ana")');
  const explicitDayOff = run(context, 'createEventCard({ funcionario: "Dani", cargo: "", turno: "FOLGA", horarioLabel: "Dia todo" })');
  const work = run(context, 'createEventCard({ funcionario: "Ana", cargo: "Atendimento", turno: "Manhã", horarioLabel: "08:00 – 14:00" })');
  const absence = run(context, 'createEventCard({ funcionario: "Bruno", cargo: "", turno: "Férias", horarioLabel: "Dia todo" })');

  for (const card of [dayOff, explicitDayOff]) {
    assert.ok(card.className.includes("is-day-off"));
    assert.equal(card.children[1].children.length, 1);
    assert.equal(card.children[1].children[0].textContent, "Folga");
  }
  assert.ok(explicitDayOff.className.includes("is-temporary"));
  assert.equal(work.children[2].children.length, 1);
  assert.equal(work.children[2].children[0].textContent, "08:00 – 14:00");
  assert.equal(absence.children[1].children[0].textContent, "Férias");
});

test("counts overnight and multi-day events on each occupied day", () => {
  const { context } = createApp();
  run(context, `
    const overnight = parseEvent({ id: "1", summary: "Noite | Ana",
      start: { dateTime: "2026-12-01T22:00:00-03:00" },
      end: { dateTime: "2026-12-02T06:00:00-03:00" } });
    const endsAtMidnight = parseEvent({ id: "2", summary: "Tarde | Bruno",
      start: { dateTime: "2026-12-01T18:00:00-03:00" },
      end: { dateTime: "2026-12-02T00:00:00-03:00" } });
    const allDay = parseEvent({ id: "3", summary: "Férias | Clara",
      start: { date: "2026-12-01" }, end: { date: "2026-12-03" } });
  `);
  assert.equal(run(context, 'eventOccursOnDate(overnight, "2026-12-02")'), true);
  assert.equal(run(context, 'eventOccursOnDate(endsAtMidnight, "2026-12-02")'), false);
  assert.equal(run(context, 'eventOccursOnDate(allDay, "2026-12-02")'), true);
  assert.equal(run(context, 'eventOccursOnDate(allDay, "2026-12-03")'), false);
  assert.equal(run(context, 'getActiveEvents([overnight], new Date("2026-12-02T05:00:00Z"), "2026-12-02").length'), 1);
});

test("checks day overlap only for active shifts and preserves midnight boundaries", () => {
  const { context } = createApp();
  run(context, `
    const shifts = [
      parseEvent({ id: "1", summary: "Noite | Ana",
        start: { dateTime: "2026-12-01T22:00:00-03:00" },
        end: { dateTime: "2026-12-02T06:00:00-03:00" } }),
      parseEvent({ id: "2", summary: "Tarde | Bruno",
        start: { dateTime: "2026-12-01T18:00:00-03:00" },
        end: { dateTime: "2026-12-02T00:00:00-03:00" } }),
      parseEvent({ id: "3", summary: "Manhã | Clara",
        start: { dateTime: "2026-12-02T08:00:00-03:00" },
        end: { dateTime: "2026-12-02T14:00:00-03:00" } })
    ];
    let overlapChecks = 0;
    const originalOccursOnDate = eventOccursOnDate;
    eventOccursOnDate = (event, day) => {
      overlapChecks += 1;
      return originalOccursOnDate(event, day);
    };
  `);
  const active = run(context, 'getActiveEvents(shifts, new Date("2026-12-02T03:00:00Z"), "2026-12-02")');
  assert.deepEqual(Array.from(active, (event) => event.funcionario), ["Ana"]);
  assert.equal(run(context, "overlapChecks"), 2);
});

test("reuses time-zone formatters across repeated clock updates", () => {
  const { context } = createApp();
  let created = 0;
  context.Intl = {
    DateTimeFormat: function (...args) {
      created += 1;
      return new Intl.DateTimeFormat(...args);
    }
  };
  run(context, `
    for (let i = 0; i < 60; i++) getZonedParts(new Date("2026-12-02T03:00:00Z"));
  `);
  assert.equal(created, 1);
});

test("fits up to four week cards and reserves scroll space for a fifth", () => {
  const { context } = createApp();
  const cards = Array.from({ length: 4 }, () => ({
    style: {},
    getBoundingClientRect: () => ({ height: 30 })
  }));
  const list = {
    clientHeight: 100,
    style: {},
    querySelectorAll: () => cards
  };
  context.document.querySelectorAll = () => [list];
  context.window.innerWidth = 1024;
  context.window.getComputedStyle = (element) => element === list
    ? { paddingTop: "4px", paddingBottom: "4px" }
    : { marginTop: "0px", marginBottom: "2px" };

  run(context, "fitWeekCards()");
  assert.ok(cards.every((card) => card.style.zoom < 1));
  assert.equal(list.style.maxHeight, "");
  cards.push({ style: {}, getBoundingClientRect: () => ({ height: 30 }) });
  run(context, "fitWeekCards()");
  assert.ok(parseFloat(list.style.maxHeight) > 0);

  context.window.innerWidth = 390;
  run(context, "fitWeekCards()");
  assert.equal(list.style.maxHeight, "");
  assert.ok(cards.every((card) => card.style.zoom === ""));
});

test("fits four current cards independently and limits scrolling to extra cards", () => {
  const { context } = createApp();
  const cards = [20, 40, 20, 20].map((height) => ({
    style: {},
    getBoundingClientRect: () => ({ height })
  }));
  const list = {
    style: {},
    classList: { contains: () => false },
    clientHeight: 32,
    querySelectorAll: () => cards
  };
  context.document.querySelectorAll = () => [list];
  context.window.innerWidth = 1024;
  context.window.getComputedStyle = () => ({ paddingTop: "0px", paddingBottom: "0px" });

  run(context, "fitNowCards()");
  assert.equal(cards[0].style.zoom, 1);
  assert.equal(cards[1].style.zoom, 0.75);
  assert.equal(list.style.maxHeight, "");

  cards.push({ style: {}, getBoundingClientRect: () => ({ height: 20 }) });
  run(context, "fitNowCards()");
  assert.ok(parseFloat(list.style.maxHeight) > 0);

  context.window.innerWidth = 390;
  run(context, "fitNowCards()");
  assert.equal(list.style.maxHeight, "");
  assert.ok(cards.every((card) => card.style.zoom === ""));
});

test("fits four notices vertically and reserves scrolling for further notices", () => {
  const { context } = createApp();
  const createCard = () => {
    const card = { style: {} };
    card.getBoundingClientRect = () => ({ height: 12 * (Number(card.style.zoom) || 1) });
    return card;
  };
  const cards = Array.from({ length: 4 }, createCard);
  const list = {
    style: {},
    classList: { contains: (name) => name === "notice-list" },
    clientHeight: 40,
    querySelectorAll: () => cards
  };
  context.document.querySelectorAll = () => [list];
  context.window.innerWidth = 1024;
  context.window.getComputedStyle = () => ({ paddingTop: "0px", paddingBottom: "0px", rowGap: "1px" });

  run(context, "fitNowCards()");
  const total = cards.reduce((sum, card) => sum + card.getBoundingClientRect().height, 3);
  assert.ok(total <= list.clientHeight);
  assert.equal(list.style.maxHeight, "");

  cards.push(createCard());
  run(context, "fitNowCards()");
  assert.ok(parseFloat(list.style.maxHeight) <= list.clientHeight);
});

test("fits the upper panels before sizing the weekly cards", () => {
  const { context } = createApp();
  context.calls = [];
  context.window.innerWidth = 1024;
  context.document.querySelectorAll = () => [];
  run(context, `
    fitNowCards = () => calls.push("now");
    fitWeekCards = () => calls.push("week");
    setupAutoScroll();
  `);
  assert.deepEqual(context.calls, ["now", "week"]);
});

test("fullscreen toggle follows fullscreen changes and reports failures", async () => {
  const { context } = createApp();
  const listeners = {};
  const documentListeners = {};
  const button = {
    attributes: {},
    addEventListener: (name, callback) => { listeners[name] = callback; },
    setAttribute(name, value) { this.attributes[name] = value; }
  };
  const errorMessage = {};
  const root = {
    requestFullscreen() {
      context.document.fullscreenElement = root;
      documentListeners.fullscreenchange();
      return Promise.resolve();
    }
  };
  context.document.documentElement = root;
  context.document.getElementById = (id) => id === "fullscreen-toggle" ? button : errorMessage;
  context.document.addEventListener = (name, callback) => { documentListeners[name] = callback; };
  context.document.exitFullscreen = () => {
    context.document.fullscreenElement = null;
    documentListeners.fullscreenchange();
    return Promise.resolve();
  };
  context.console = { error() {} };
  run(context, "setupFullscreen()");
  listeners.click();
  assert.equal(button.textContent, "Sair da tela cheia");
  assert.equal(button.attributes["aria-pressed"], "true");
  listeners.click();
  assert.equal(button.textContent, "Tela cheia");
  assert.equal(button.attributes["aria-pressed"], "false");

  root.requestFullscreen = () => Promise.reject(new Error("negado"));
  run(context, "setupFullscreen()");
  listeners.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(errorMessage.hidden, false);
  assert.match(errorMessage.textContent, /Não foi possível/);
});

test("disables fullscreen when the browser does not support it", () => {
  const { context } = createApp();
  const button = {};
  context.document.documentElement = {};
  context.document.getElementById = (id) => id === "fullscreen-toggle" ? button : {};
  run(context, "setupFullscreen()");
  assert.equal(button.disabled, true);
  assert.match(button.title, /não disponível/);
});

test("weeks run chronologically from Sunday to Saturday across calendar boundaries", () => {
  const { context } = createApp();
  for (const date of ["2026-11-29", "2026-12-03", "2026-12-05"]) {
    assert.equal(run(context, `sundayForDateKey("${date}")`), "2026-11-29");
  }
  assert.equal(run(context, 'sundayForDateKey("2026-12-06")'), "2026-12-06");
  assert.deepEqual(
    Array.from(run(context, 'getWeekKeys(sundayForDateKey("2026-12-03"))')),
    ["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]
  );
  assert.deepEqual(
    Array.from(run(context, 'getWeekKeys(sundayForDateKey("2027-01-01"))')),
    ["2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]
  );
});

test("fetches both weeks and every page before storing covered cache", async () => {
  const { context, storage } = createApp();
  const requests = [];
  context.fetch = async (url) => {
    requests.push(new URL(url));
    const secondPage = requests.length === 2;
    return {
      ok: true,
      json: async () => secondPage
        ? { items: [{ id: "2", summary: "Tarde | Ana", start: { dateTime: "2026-12-09T12:00:00-03:00" }, end: { dateTime: "2026-12-09T20:00:00-03:00" } }] }
        : { items: [{ id: "1", summary: "[Aviso] Reunião", start: { date: "2026-12-03" }, end: { date: "2026-12-04" } }], nextPageToken: "page-two" }
    };
  };
  run(context, `
    getReferenceNow = () => new Date("2026-12-03T12:00:00Z");
    renderBoard = () => {};
    updateSyncState = () => {};
  `);
  await run(context, "fetchEvents()");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].searchParams.get("timeMin"), "2026-11-29T03:00:00.000Z");
  assert.equal(requests[0].searchParams.get("timeMax"), "2026-12-13T03:00:00.000Z");
  assert.equal(requests[1].searchParams.get("pageToken"), "page-two");
  const cache = JSON.parse([...storage.values()][0]);
  assert.equal(cache.events.length, 2);
  assert.equal(cache.events[1].id, "2");
  assert.equal(cache.rangeStart, "2026-11-29");
  assert.equal(cache.rangeEndExclusive, "2026-12-13");
  assert.equal(run(context, 'isDateCovered("2026-12-12")'), true);
  assert.equal(run(context, 'isDateCovered("2026-12-13")'), false);
});

test("does not infer coverage from an older cache without a recorded range", () => {
  const { context, storage } = createApp();
  storage.set("escala_painel_cache_v1", JSON.stringify({ timestamp: Date.now(), events: [] }));
  assert.equal(run(context, "readCache().range"), null);
});

test("does not mark a partially fetched period as covered", async () => {
  const { context, storage } = createApp();
  let requests = 0;
  context.fetch = async () => {
    requests += 1;
    if (requests === 1) return { ok: true, json: async () => ({ items: [], nextPageToken: "page-two" }) };
    throw new Error("Falha de rede");
  };
  run(context, `
    getReferenceNow = () => new Date("2026-12-03T12:00:00Z");
    renderBoard = () => {};
    updateSyncState = () => {};
  `);
  await run(context, "fetchEvents()");
  assert.equal(requests, 2);
  assert.equal(storage.size, 0);
  assert.equal(run(context, 'isDateCovered("2026-12-03")'), false);
});

test("lists only today's [Aviso] events, stripped of the tag", () => {
  const { context } = createApp();
  const notices = run(context, `
    getTodayNotices([
      parseEvent({ id: "1", summary: "[aviso] : Reunião às 15h", start: { date: "2026-12-03" }, end: { date: "2026-12-04" } }),
      parseEvent({ id: "2", summary: "[Aviso] Ontem", start: { date: "2026-12-02" }, end: { date: "2026-12-03" } }),
      parseEvent({ id: "3", summary: "AVISO | Ana", start: { date: "2026-12-03" }, end: { date: "2026-12-04" } })
    ], "2026-12-03")
  `);
  assert.deepEqual([...notices], ["Reunião às 15h"]);
});

test("holiday replaces every card of the day and clears active shifts", () => {
  const { context } = createApp();
  run(context, `
    CONFIG.ROSTER = ["Ana"];
    coveredRange = { start: "2026-11-29", endExclusive: "2026-12-13" };
    var fx = [
      parseEvent({ id: "1", summary: "[Feriado] Natal", start: { date: "2026-12-03" }, end: { date: "2026-12-04" } }),
      parseEvent({ id: "2", summary: "Tarde | Dani", start: { dateTime: "2026-12-03T12:00:00-03:00" }, end: { dateTime: "2026-12-03T20:00:00-03:00" } })
    ];
  `);
  const column = run(context, 'renderDayColumn("2026-12-03", "2026-12-01", fx, "current")');
  const cards = column.children[1].children;
  assert.equal(cards.length, 1);
  assert.equal(cards[0].className, "holiday-card");
  assert.equal(cards[0].textContent, "Natal");
  assert.equal(run(context, 'getActiveEvents(fx, new Date("2026-12-03T18:00:00Z"), "2026-12-03").length'), 0);
});

test("[Férias] and [Atestado] create colored absence cards instead of day-off cards", () => {
  const { context } = createApp();
  run(context, `
    CONFIG.ROSTER = ["Ana", "Bruno", "Clara"];
    coveredRange = { start: "2026-11-29", endExclusive: "2026-12-13" };
    var fx = [
      parseEvent({ id: "1", summary: "[Férias] Ana", start: { date: "2026-12-03" }, end: { date: "2026-12-04" } }),
      parseEvent({ id: "2", summary: "[atestado] : Bruno | Caixa", start: { date: "2026-12-03" }, end: { date: "2026-12-04" } })
    ];
  `);
  const cards = run(context, 'renderDayColumn("2026-12-03", "2026-12-01", fx, "current")').children[1].children;
  const byName = (name) => cards.find((card) => card.children[0].children[0].textContent === name);
  assert.equal(cards.length, 3);
  assert.ok(byName("Ana").className.includes("is-ferias"));
  assert.ok(byName("Bruno").className.includes("is-atestado"));
  assert.ok(byName("Clara").className.includes("is-day-off"));
  assert.equal(byName("Ana").children[1].children[0].textContent, "Férias");
});

test("mobile date navigation preserves selection and follows today across day and week changes", () => {
  const { context } = createApp();
  const elements = {};
  for (const id of ["mobile-date", "mobile-previous", "mobile-next", "mobile-today", "mobile-day"]) {
    elements[id] = createElement("div");
  }
  context.document.getElementById = (id) => elements[id];

  run(context, 'renderMobileSchedule("2026-12-04"); lastDateKey = "2026-12-04"');
  assert.equal(elements["mobile-date"].children.length, 14);
  assert.equal(elements["mobile-date"].value, "2026-12-04");
  assert.equal(elements["mobile-today"].disabled, true);

  run(context, 'selectedMobileDate = "2026-12-09"; renderMobileSchedule("2026-12-04")');
  assert.equal(elements["mobile-date"].value, "2026-12-09");
  assert.equal(elements["mobile-today"].disabled, false);
  run(context, 'renderMobileSchedule("2026-12-05"); lastDateKey = "2026-12-05"');
  assert.equal(elements["mobile-date"].value, "2026-12-09");

  run(context, 'selectedMobileDate = "2026-12-05"; renderMobileSchedule("2026-12-06"); lastDateKey = "2026-12-06"');
  assert.equal(elements["mobile-date"].value, "2026-12-06");
  assert.equal(elements["mobile-previous"].disabled, true);
  run(context, 'selectedMobileDate = "2026-12-19"; renderMobileSchedule("2026-12-06")');
  assert.equal(elements["mobile-next"].disabled, true);
  run(context, 'selectedMobileDate = "2026-12-01"; renderMobileSchedule("2026-12-06")');
  assert.equal(elements["mobile-date"].value, "2026-12-06");
});

test("replaces existing children without the newer DOM replaceChildren API", () => {
  const { context } = createApp();
  const parent = createElement("div");
  const previous = createElement("p");
  const next = createElement("p");
  parent.append(previous);
  context.parent = parent;
  context.next = next;
  run(context, "replaceChildren(parent, next)");
  assert.deepEqual(parent.children, [next]);
  run(context, "replaceChildren(parent)");
  assert.deepEqual(parent.children, []);
});

test("uses the visible viewport height for the desktop dashboard", () => {
  const { context } = createApp();
  const values = {};
  const classes = new Set();
  context.document.documentElement = {
    style: { setProperty: (name, value) => { values[name] = value; } },
    classList: { toggle: (name, enabled) => enabled ? classes.add(name) : classes.delete(name) }
  };
  context.window.innerHeight = 900;
  context.window.visualViewport = { height: 760 };
  run(context, "updateViewportHeight()");
  assert.equal(values["--dashboard-height"], "760px");
  assert.equal(classes.has("is-short-viewport"), false);
  context.window.visualViewport.height = 500;
  run(context, "updateViewportHeight()");
  assert.equal(values["--dashboard-height"], "500px");
  assert.equal(classes.has("is-short-viewport"), true);
  delete context.window.visualViewport;
  run(context, "updateViewportHeight()");
  assert.equal(values["--dashboard-height"], "900px");
  assert.equal(classes.has("is-short-viewport"), false);
});

// Calendário e chave de API vêm de config.js (window.APP_CONFIG), que não é versionado.
const CONFIG = {
  CALENDAR_ID: "SEU_CALENDAR_ID@group.calendar.google.com",
  API_KEY: "SUA_GOOGLE_CALENDAR_API_KEY",
  COMPANY_NAME: "Unibom",
  ROSTER: ["Iurick", "Raquel", "Erick", "Natalice"],
  TIMEZONE: "America/Bahia",
  LOCALE: "pt-BR",
  POLL_INTERVAL_MS: 5 * 60 * 1000,
  SCROLL_SPEED_PX_PER_SEC: 24,
  SCROLL_PAUSE_END_MS: 2000,
  SCROLL_PAUSE_START_MS: 1500,
  STORAGE_KEY_CACHE: "escala_painel_cache_v1",
  FETCH_TIMEOUT_MS: 15000,
  SHIFT_COLORS: {
    manha: "var(--shift-morning)",
    tarde: "var(--shift-afternoon)",
    noite: "var(--shift-night)",
    folga: "var(--shift-day-off)"
  }
};
Object.assign(CONFIG, window.APP_CONFIG || {});

const DAY_NAMES = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"];
const queryParams = new URLSearchParams(window.location.search);
const AUTO_SCROLL_ENABLED = queryParams.get("autoscroll") !== "false";
const SCROLL_SPEED = getPositiveNumber(queryParams.get("speed"), CONFIG.SCROLL_SPEED_PX_PER_SEC);
const nowOverride = queryParams.get("date");
let normalizedEvents = [];
let coveredRange = null;
let lastRenderSignature = "";
let lastDateKey = "";
let scrollControllers = [];
let selectedMobileDate = null;
const dateTimeFormatters = new Map();

function getDateTimeFormatter(locale, options) {
  const key = JSON.stringify([locale, options]);
  if (!dateTimeFormatters.has(key)) {
    dateTimeFormatters.set(key, new Intl.DateTimeFormat(locale, options));
  }
  return dateTimeFormatters.get(key);
}

function getPositiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function getZonedParts(date, timeZone = CONFIG.TIMEZONE) {
  const parts = getDateTimeFormatter("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);

  return Object.fromEntries(parts.map(({ type, value }) => [type, value]));
}

function formatDateKey(date) {
  const parts = getZonedParts(date);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function addDaysToKey(dateKey, days) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0")
  ].join("-");
}

function sundayForDateKey(dateKey) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return addDaysToKey(dateKey, -date.getUTCDay());
}

function zonedDateTimeToDate(dateKey, hour, minute, second, millisecond = 0) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const desiredUtc = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  let timestamp = desiredUtc;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = getZonedParts(new Date(timestamp));
    const observedUtc = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second),
      millisecond
    );
    const correction = desiredUtc - observedUtc;
    timestamp += correction;
    if (correction === 0) break;
  }

  return new Date(timestamp);
}

function getReferenceNow() {
  if (!nowOverride || !/^\d{4}-\d{2}-\d{2}$/.test(nowOverride)) return new Date();
  const [year, month, day] = nowOverride.split("-").map(Number);
  const validatedDate = new Date(Date.UTC(year, month - 1, day));
  if (
    validatedDate.getUTCFullYear() !== year
    || validatedDate.getUTCMonth() + 1 !== month
    || validatedDate.getUTCDate() !== day
  ) return new Date();

  const actualParts = getZonedParts(new Date());
  return zonedDateTimeToDate(
    nowOverride,
    Number(actualParts.hour),
    Number(actualParts.minute),
    Number(actualParts.second)
  );
}

function getWeekKeys(sundayKey) {
  return Array.from({ length: 7 }, (_, offset) => addDaysToKey(sundayKey, offset));
}

function getTimeLabel(start, end, isAllDay) {
  if (isAllDay) return "Dia todo";
  const formatter = getDateTimeFormatter(CONFIG.LOCALE, {
    timeZone: CONFIG.TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  });
  return `${formatter.format(start)} – ${formatter.format(end)}`;
}

const ABSENCE_TAG = /^\s*\[(f[ée]rias|atestado)\]\s*[:\-–|]?\s*/i;

function parseAbsenceTag(rawSummary) {
  const match = ABSENCE_TAG.exec(rawSummary);
  if (!match) return null;
  const [name, role] = rawSummary.slice(match[0].length).split("|").map((part) => part.trim());
  return {
    turno: match[1].toLocaleLowerCase(CONFIG.LOCALE).startsWith("f") ? "Férias" : "Atestado",
    funcionario: name || "Sem nome",
    cargo: role || ""
  };
}

function parseEvent(event) {
  const rawSummary = typeof event.summary === "string" ? event.summary : "";
  if (!event.start || !event.end) {
    throw new Error(`Evento sem intervalo de data válido: ${rawSummary || event.id || "sem título"}`);
  }

  const [turnoPart, funcionarioPart, cargoPart] = rawSummary.split("|").map((part) => part.trim());
  const isAllDay = Boolean(event.start.date);
  if (isAllDay && !event.end.date) {
    throw new Error(`Evento de dia todo sem data final: ${rawSummary || event.id || "sem título"}`);
  }
  if (!isAllDay && (!event.start.dateTime || !event.end.dateTime)) {
    throw new Error(`Evento sem horário válido: ${rawSummary || event.id || "sem título"}`);
  }

  const startDate = isAllDay
    ? zonedDateTimeToDate(event.start.date, 0, 0, 0)
    : new Date(event.start.dateTime);
  const endDate = isAllDay
    ? zonedDateTimeToDate(addDaysToKey(event.end.date, -1), 23, 59, 59, 999)
    : new Date(event.end.dateTime);

  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    throw new Error(`Data inválida no evento: ${rawSummary || event.id || "sem título"}`);
  }

  const absence = parseAbsenceTag(rawSummary);
  return {
    id: String(event.id || `${rawSummary}-${startDate.toISOString()}`),
    turno: absence ? absence.turno : turnoPart || (isAllDay ? "Dia Todo" : "Turno"),
    funcionario: absence ? absence.funcionario : funcionarioPart || rawSummary || "Evento sem título",
    cargo: absence ? absence.cargo : cargoPart || "",
    isAllDay,
    startDate: startDate.toISOString(),
    endDate: endDate.toISOString(),
    horarioLabel: getTimeLabel(startDate, endDate, isAllDay),
    dataChave: formatDateKey(startDate),
    rawSummary
  };
}

function deserializeEvent(event) {
  const startDate = new Date(event.startDate);
  const endDate = new Date(event.endDate);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    throw new Error(`Cache contém data inválida para o evento ${event.id || "sem identificador"}`);
  }
  return {
    ...event,
    startDate: startDate.toISOString(),
    endDate: endDate.toISOString(),
    dataChave: event.dataChave || formatDateKey(startDate),
    horarioLabel: event.horarioLabel || getTimeLabel(startDate, endDate, Boolean(event.isAllDay))
  };
}

function getWeekBounds(sundayKey) {
  return {
    timeMin: zonedDateTimeToDate(sundayKey, 0, 0, 0).toISOString(),
    timeMax: zonedDateTimeToDate(addDaysToKey(sundayKey, 14), 0, 0, 0).toISOString()
  };
}

function normalizeEmployeeName(name) {
  return name.trim().replace(/\s+/g, " ").toLocaleLowerCase(CONFIG.LOCALE);
}

function isRosterEmployee(name) {
  const key = normalizeEmployeeName(name);
  return CONFIG.ROSTER.some((employee) => normalizeEmployeeName(employee) === key);
}

const NOTICE_TAG = /^\s*\[aviso\]\s*[:\-–|]?\s*/i;

function isNotice(event) {
  return NOTICE_TAG.test(event.rawSummary);
}

const HOLIDAY_TAG = /^\s*\[feriado\]\s*[:\-–|]?\s*/i;

function isHoliday(event) {
  return HOLIDAY_TAG.test(event.rawSummary);
}

function getHolidayName(events, dateKey) {
  const holiday = events.find((event) => isHoliday(event) && eventOccursOnDate(event, dateKey));
  return holiday ? holiday.rawSummary.replace(HOLIDAY_TAG, "").trim() || "Feriado" : null;
}

function getTodayNotices(events, todayKey) {
  return events
    .filter((event) => isNotice(event) && eventOccursOnDate(event, todayKey))
    .sort((a, b) => new Date(a.startDate) - new Date(b.startDate))
    .map((event) => event.rawSummary.replace(NOTICE_TAG, "").trim())
    .filter(Boolean);
}

function normalizeShift(turno) {
  return turno.trim().toLocaleLowerCase(CONFIG.LOCALE)
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function isAbsenceShift(turno) {
  const normalized = normalizeShift(turno);
  return ["folga", "ferias", "atestado", "ausente"]
    .some((term) => normalized.includes(term));
}

function eventOccursOnDate(event, dateKey) {
  const dayStart = zonedDateTimeToDate(dateKey, 0, 0, 0).getTime();
  const nextDayStart = zonedDateTimeToDate(addDaysToKey(dateKey, 1), 0, 0, 0).getTime();
  const end = new Date(event.endDate).getTime();
  return new Date(event.startDate).getTime() < nextDayStart
    && (event.isAllDay ? end >= dayStart : end > dayStart);
}

function isDateCovered(dateKey) {
  return coveredRange !== null
    && dateKey >= coveredRange.start
    && dateKey < coveredRange.endExclusive;
}

function getEmployeesOff(dayEvents) {
  const scheduledNames = new Set(dayEvents.map((event) => normalizeEmployeeName(event.funcionario)));
  return CONFIG.ROSTER.filter((name) => !scheduledNames.has(normalizeEmployeeName(name)));
}

function getEventsSignature(events) {
  return JSON.stringify(events.map((event) => [
    event.id,
    event.turno,
    event.funcionario,
    event.cargo,
    event.startDate,
    event.endDate,
    event.isAllDay,
    event.rawSummary
  ]));
}

function getActiveEvents(events, now, todayKey) {
  if (getHolidayName(events, todayKey) !== null) return [];
  return events
    .filter((event) => {
      return !isNotice(event)
        && !isHoliday(event)
        && !event.isAllDay
        && !isAbsenceShift(event.turno)
        && now >= new Date(event.startDate)
        && now <= new Date(event.endDate)
        && eventOccursOnDate(event, todayKey);
    })
    .sort((a, b) => new Date(a.startDate) - new Date(b.startDate)
      || a.funcionario.localeCompare(b.funcionario, CONFIG.LOCALE));
}

function createTextElement(tagName, className, text) {
  const element = document.createElement(tagName);
  element.className = className;
  element.textContent = text;
  return element;
}

function getShiftColor(turno) {
  const normalized = normalizeShift(turno);
  if (normalized.includes("manha")) return CONFIG.SHIFT_COLORS.manha;
  if (normalized.includes("tarde")) return CONFIG.SHIFT_COLORS.tarde;
  if (normalized.includes("noite")) return CONFIG.SHIFT_COLORS.noite;
  if (normalized.includes("folga")) return CONFIG.SHIFT_COLORS.folga;
  return CONFIG.SHIFT_COLORS[normalized] || "var(--shift-default)";
}

function createEventCard(event) {
  const card = document.createElement("article");
  const isTemporary = !isRosterEmployee(event.funcionario);
  const isDayOff = normalizeShift(event.turno).includes("folga");
  const absenceKind = ["ferias", "atestado"].find((kind) => normalizeShift(event.turno).includes(kind));
  card.className = `event-card${isTemporary ? " is-temporary" : ""}${isDayOff ? " is-day-off" : ""}${absenceKind ? ` is-${absenceKind}` : ""}`;
  card.style.setProperty("--shift-color", getShiftColor(event.turno));
  const name = document.createElement("div");
  name.className = "event-name";
  name.append(createTextElement("span", "event-name-text", event.funcionario));
  if (isTemporary) name.append(createTextElement("span", "temporary-badge", "Temporário"));
  card.append(name);
  if (event.cargo) card.append(createTextElement("div", "event-role", event.cargo));

  const meta = document.createElement("div");
  meta.className = "event-meta";
  if (isDayOff) {
    meta.append(createTextElement("span", "event-day-off", "Folga"));
  } else if (absenceKind) {
    meta.append(createTextElement("span", "event-absence", event.turno));
  } else {
    if (isAbsenceShift(event.turno)) {
      meta.append(createTextElement("span", "event-shift", event.turno));
    }
    meta.append(createTextElement("span", "event-time", event.horarioLabel));
  }
  card.append(meta);
  return card;
}

function createDayOffCard(name) {
  return createEventCard({
    funcionario: name,
    cargo: "",
    turno: "Folga",
    horarioLabel: ""
  });
}

function replaceChildren(element, ...children) {
  while (element.firstChild) element.removeChild(element.firstChild);
  element.append(...children);
}

function renderDayColumn(dateKey, todayKey, events, weekType) {
  const column = document.createElement("section");
  column.className = `day-column${dateKey === todayKey ? " is-today" : ""}`;
  const date = new Date(`${dateKey}T12:00:00Z`);
  const weekdayIndex = (date.getUTCDay() + 6) % 7;
  const [year, month, day] = dateKey.split("-");
  const heading = document.createElement("header");
  heading.className = "day-heading";
  heading.append(
    createTextElement("span", "day-name", DAY_NAMES[weekdayIndex]),
    createTextElement("time", "day-date", `${day}/${month}`)
  );
  column.append(heading);

  const list = document.createElement("div");
  list.className = "day-events";
  list.dataset.week = weekType;
  list.dataset.date = dateKey;
  const holidayName = getHolidayName(events, dateKey);
  if (holidayName !== null) {
    column.className += " is-holiday";
    list.className += " is-holiday";
    list.append(createTextElement("div", "holiday-card", holidayName));
    column.append(list);
    return column;
  }
  const dayEvents = events
    .filter((event) => !isNotice(event) && eventOccursOnDate(event, dateKey))
    .sort((a, b) => new Date(a.startDate) - new Date(b.startDate)
      || a.funcionario.localeCompare(b.funcionario, CONFIG.LOCALE));
  const employeesOff = isDateCovered(dateKey) ? getEmployeesOff(dayEvents) : [];

  if (dayEvents.length || employeesOff.length) {
    dayEvents.forEach((event) => list.append(createEventCard(event)));
    employeesOff.forEach((employee) => list.append(createDayOffCard(employee)));
  } else {
    list.append(createTextElement("p", "day-empty", isDateCovered(dateKey) ? "Sem turnos" : "Dados indisponíveis"));
  }
  column.append(list);
  return column;
}

function renderWeek(containerId, sundayKey, todayKey, events, weekType) {
  const container = document.getElementById(containerId);
  const fragment = document.createDocumentFragment();
  getWeekKeys(sundayKey).forEach((dateKey) => {
    fragment.append(renderDayColumn(dateKey, todayKey, events, weekType));
  });
  replaceChildren(container, fragment);
}

function getMobileDateKeys(todayKey) {
  const sunday = sundayForDateKey(todayKey);
  return Array.from({ length: 14 }, (_, index) => addDaysToKey(sunday, index));
}

function renderMobileSchedule(todayKey) {
  const dates = getMobileDateKeys(todayKey);
  if (!selectedMobileDate || (lastDateKey && selectedMobileDate === lastDateKey)
      || !dates.includes(selectedMobileDate)) {
    selectedMobileDate = todayKey;
  }

  const select = document.getElementById("mobile-date");
  const formatter = getDateTimeFormatter(CONFIG.LOCALE, {
    timeZone: CONFIG.TIMEZONE, weekday: "short", day: "2-digit", month: "2-digit"
  });
  replaceChildren(select, ...dates.map((dateKey) => {
    const option = document.createElement("option");
    option.value = dateKey;
    option.textContent = `${formatter.format(zonedDateTimeToDate(dateKey, 12, 0, 0))}${dateKey === todayKey ? " · Hoje" : ""}`;
    return option;
  }));
  select.value = selectedMobileDate;
  const selectedIndex = dates.indexOf(selectedMobileDate);
  document.getElementById("mobile-previous").disabled = selectedIndex === 0;
  document.getElementById("mobile-next").disabled = selectedIndex === dates.length - 1;
  document.getElementById("mobile-today").disabled = selectedMobileDate === todayKey;
  replaceChildren(document.getElementById("mobile-day"),
    renderDayColumn(selectedMobileDate, todayKey, normalizedEvents, "mobile")
  );
}

function setupMobileNavigation() {
  const todayKey = () => formatDateKey(getReferenceNow());
  document.getElementById("mobile-date").addEventListener("change", (event) => {
    selectedMobileDate = event.target.value;
    renderMobileSchedule(todayKey());
  });
  for (const [id, direction] of [["mobile-previous", -1], ["mobile-next", 1]]) {
    document.getElementById(id).addEventListener("click", () => {
      const today = todayKey();
      const dates = getMobileDateKeys(today);
      const index = dates.indexOf(selectedMobileDate);
      if (index >= 0 && dates[index + direction]) {
        selectedMobileDate = dates[index + direction];
      }
      renderMobileSchedule(today);
    });
  }
  document.getElementById("mobile-today").addEventListener("click", () => {
    selectedMobileDate = todayKey();
    renderMobileSchedule(selectedMobileDate);
  });
}

function renderActiveEvents(activeEvents) {
  const container = document.getElementById("active-shifts");
  if (!activeEvents.length) {
    replaceChildren(container, createTextElement("p", "empty-state", "Nenhum turno em andamento neste horário"));
    return;
  }

  const fragment = document.createDocumentFragment();
  activeEvents.forEach((event) => {
    const card = document.createElement("article");
    card.className = "active-card";
    if (!isRosterEmployee(event.funcionario)) card.classList.add("is-temporary");
    const name = createTextElement("strong", "active-name", event.funcionario);
    if (!isRosterEmployee(event.funcionario)) {
      name.append(createTextElement("span", "temporary-badge", "Temporário"));
    }
    card.append(name);
    const shift = document.createElement("div");
    shift.className = "active-shift";
    if (normalizeEmployeeName(event.turno) !== normalizeEmployeeName(event.funcionario)) {
      shift.append(createTextElement("strong", "", event.turno));
    }
    shift.append(createTextElement("span", "", event.horarioLabel));
    card.append(shift);
    fragment.append(card);
  });
  replaceChildren(container, fragment);
}

function updateClock(now) {
  const timeFormatter = getDateTimeFormatter(CONFIG.LOCALE, {
    timeZone: CONFIG.TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  });
  const weekdayFormatter = getDateTimeFormatter(CONFIG.LOCALE, {
    timeZone: CONFIG.TIMEZONE,
    weekday: "long"
  });
  const dateFormatter = getDateTimeFormatter(CONFIG.LOCALE, {
    timeZone: CONFIG.TIMEZONE,
    day: "numeric",
    month: "long",
    year: "numeric"
  });
  document.getElementById("clock").textContent = timeFormatter.format(now);
  document.getElementById("today-weekday").textContent = weekdayFormatter.format(now);
  document.getElementById("today-date").textContent = dateFormatter.format(now);
}

function updateBranding() {
  const companyName = String(CONFIG.COMPANY_NAME || "").trim() || "Nome da Empresa";
  const title = `Escala - ${companyName}`;
  document.title = title;
  document.getElementById("app-title").textContent = title;
}

function renderNotices(notices) {
  const list = document.getElementById("notice-list");
  const isEmpty = notices.length === 0;
  replaceChildren(list, ...(isEmpty ? ["Nenhum aviso no momento"] : notices).map((notice) => {
    const item = document.createElement("li");
    if (isEmpty) item.className = "notice-empty";
    item.textContent = notice;
    return item;
  }));
}

function updateSyncState(message, state = "online") {
  const element = document.getElementById("sync-state");
  element.classList.remove("is-offline", "is-warning", "is-error");
  if (state !== "online") element.classList.add(`is-${state}`);
  document.getElementById("sync-message").textContent = message;
}

function renderBoard(now, force = false) {
  const todayKey = formatDateKey(now);
  const currentSunday = sundayForDateKey(todayKey);
  const nextSunday = addDaysToKey(currentSunday, 7);
  const activeEvents = getActiveEvents(normalizedEvents, now, todayKey);
  const signature = getRenderSignature(todayKey, activeEvents);

  updateClock(now);
  if (force || signature !== lastRenderSignature || todayKey !== lastDateKey) {
    renderWeek("current-week-grid", currentSunday, todayKey, normalizedEvents, "current");
    renderWeek("next-week-grid", nextSunday, todayKey, normalizedEvents, "next");
    renderMobileSchedule(todayKey);
    renderActiveEvents(activeEvents);
    renderNotices(getTodayNotices(normalizedEvents, todayKey));
    lastRenderSignature = signature;
    lastDateKey = todayKey;
    setupAutoScroll();
  }
}

function getRenderSignature(todayKey, activeEvents) {
  return JSON.stringify([getEventsSignature(normalizedEvents), coveredRange, todayKey, activeEvents.map((event) => event.id)]);
}

function setupAutoScroll() {
  scrollControllers.forEach((controller) => controller.stop());
  scrollControllers = [];
  fitNowCards();
  fitWeekCards();
  if (!AUTO_SCROLL_ENABLED) return;

  const selector = window.innerWidth > 900
    ? ".day-events, .active-shifts, .notice-list"
    : ".day-events";
  document.querySelectorAll(selector).forEach((element) => {
    if (element.scrollHeight <= element.clientHeight + 2) return;
    const controller = createAutoScrollController(element);
    scrollControllers.push(controller);
    controller.start();
  });
}

function fitNowCards() {
  const lists = Array.from(document.querySelectorAll(".now-panel .active-shifts, .now-panel .notice-list"));
  const cardsByList = lists.map((list) => Array.from(list.querySelectorAll(".active-card, li:not(.notice-empty)")));
  lists.forEach((list) => { list.style.maxHeight = ""; });
  cardsByList.forEach((cards) => cards.forEach((card) => { card.style.zoom = ""; }));
  if (window.innerWidth <= 900) return;

  const adjustments = lists.map((list, index) => {
    const cards = cardsByList[index];
    if (!cards.length || !list.clientHeight) return null;
    const style = window.getComputedStyle(list);
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const available = list.clientHeight - padding;
    const heights = cards.map((card) => card.getBoundingClientRect().height);
    const vertical = list.classList.contains("notice-list");
    const gap = vertical ? parseFloat(style.rowGap) : 0;
    const visibleHeights = heights.slice().sort((a, b) => b - a).slice(0, 4);
    const visibleGap = gap * (visibleHeights.length - 1);
    const total = visibleHeights.reduce((sum, height) => sum + height, 0);
    const scale = total > 0 ? Math.min(1, Math.max(0, available - visibleGap - 2) / total) : 1;
    return { cards, padding, available, heights, vertical, gap, scale };
  });

  adjustments.forEach((adjustment) => {
    if (!adjustment || adjustment.available <= 2) return;
    adjustment.cards.forEach((card, index) => {
      const height = adjustment.heights[index];
      const scale = adjustment.vertical ? adjustment.scale
        : height > 0 ? Math.min(1, (adjustment.available - 2) / height) : 1;
      if (scale > 0) card.style.zoom = scale;
    });
  });

  const limits = adjustments.map((adjustment) => {
    if (!adjustment || adjustment.cards.length <= 4) return null;
    const heights = adjustment.cards.map((card) => card.getBoundingClientRect().height).sort((a, b) => b - a);
    const content = adjustment.vertical
      ? heights.slice(0, 4).reduce((sum, height) => sum + height, 0) + adjustment.gap * 3
      : heights[0];
    return adjustment.padding + content + 1;
  });
  limits.forEach((limit, index) => {
    if (limit !== null) lists[index].style.maxHeight = `${limit}px`;
  });
}

function fitWeekCards() {
  const lists = Array.from(document.querySelectorAll(".week-grid .day-events"));
  const cardsByList = lists.map((list) => Array.from(list.querySelectorAll(".event-card")));
  lists.forEach((list) => { list.style.maxHeight = ""; });
  cardsByList.forEach((cards) => cards.forEach((card) => {
    card.style.zoom = "";
  }));
  if (window.innerWidth <= 900) return;

  const adjustments = lists.map((list, index) => {
    const cards = cardsByList[index];
    if (!cards.length || !list.clientHeight) return null;
    const listStyle = window.getComputedStyle(list);
    const padding = parseFloat(listStyle.paddingTop) + parseFloat(listStyle.paddingBottom);
    const available = list.clientHeight - padding;
    const sizes = cards.map((card) => {
      const style = window.getComputedStyle(card);
      return {
        height: card.getBoundingClientRect().height,
        margin: parseFloat(style.marginTop) + parseFloat(style.marginBottom)
      };
    });
    const total = sizes.map((size) => size.height + size.margin)
      .sort((a, b) => b - a)
      .slice(0, 4)
      .reduce((sum, height) => sum + height, 0);
    const scale = total > 0 ? Math.min(1, Math.max(0, available - 8) / total) : 1;
    return { cards, sizes, padding, scale };
  });

  adjustments.forEach((adjustment) => {
    if (!adjustment || adjustment.scale <= 0) return;
    adjustment.cards.forEach((card) => {
      card.style.zoom = adjustment.scale;
    });
  });

  const limits = adjustments.map((adjustment) => {
    if (!adjustment || adjustment.cards.length <= 4) return null;
    const heights = adjustment.cards.map((card, index) =>
      card.getBoundingClientRect().height + adjustment.sizes[index].margin * Number(card.style.zoom)
    ).sort((a, b) => b - a);
    return adjustment.padding + heights.slice(0, 4).reduce((sum, height) => sum + height, 0);
  });
  limits.forEach((limit, index) => {
    if (limit !== null) lists[index].style.maxHeight = `${limit}px`;
  });
}

function updateViewportHeight() {
  const height = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  if (height > 0) {
    document.documentElement.style.setProperty("--dashboard-height", `${height}px`);
    document.documentElement.classList.toggle("is-short-viewport", height <= 650);
  }
}

function handleViewportResize() {
  updateViewportHeight();
  setupAutoScroll();
}

function setupFullscreen() {
  const button = document.getElementById("fullscreen-toggle");
  const errorMessage = document.getElementById("fullscreen-error");
  const root = document.documentElement;
  const request = root.requestFullscreen || root.webkitRequestFullscreen;
  const exit = document.exitFullscreen || document.webkitExitFullscreen;
  if (!request || !exit) {
    button.disabled = true;
    button.title = "Tela cheia não disponível neste navegador";
    return;
  }

  const isFullscreen = () => Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  const updateButton = () => {
    const active = isFullscreen();
    button.textContent = active ? "Sair da tela cheia" : "Tela cheia";
    button.setAttribute("aria-pressed", String(active));
  };
  const showError = (error) => {
    console.error("Não foi possível alterar a tela cheia", error);
    errorMessage.textContent = "Não foi possível alterar a tela cheia.";
    errorMessage.hidden = false;
  };
  button.addEventListener("click", () => {
    errorMessage.hidden = true;
    try {
      const result = isFullscreen() ? exit.call(document) : request.call(root);
      if (result && typeof result.catch === "function") result.catch(showError);
    } catch (error) {
      showError(error);
    }
  });
  document.addEventListener("fullscreenchange", updateButton);
  document.addEventListener("webkitfullscreenchange", updateButton);
  document.addEventListener("fullscreenerror", showError);
  document.addEventListener("webkitfullscreenerror", showError);
  updateButton();
}

function createAutoScrollController(element) {
  let frameId = 0;
  let lastFrameTime = 0;
  let pauseUntil = 0;
  let scrollRemainder = 0;
  let stopped = false;

  function tick(timestamp) {
    if (stopped) return;
    if (element.scrollHeight > element.clientHeight + 2) {
      if (timestamp < pauseUntil) {
        lastFrameTime = timestamp;
        frameId = requestAnimationFrame(tick);
        return;
      }

      const dt = lastFrameTime ? (timestamp - lastFrameTime) / 1000 : 0;
      const atEnd = element.scrollTop + element.clientHeight >= element.scrollHeight - 1;
      if (atEnd) {
        element.scrollTop = 0;
        scrollRemainder = 0;
        pauseUntil = timestamp + CONFIG.SCROLL_PAUSE_START_MS;
        lastFrameTime = timestamp;
      } else {
        const previousScrollTop = element.scrollTop;
        const movement = SCROLL_SPEED * dt + scrollRemainder;
        element.scrollTop = Math.min(
          previousScrollTop + movement,
          element.scrollHeight - element.clientHeight
        );
        scrollRemainder = movement - (element.scrollTop - previousScrollTop);
        if (element.scrollTop + element.clientHeight >= element.scrollHeight - 1) {
          pauseUntil = timestamp + CONFIG.SCROLL_PAUSE_END_MS;
        }
        lastFrameTime = timestamp;
      }
    } else {
      scrollRemainder = 0;
      lastFrameTime = timestamp;
    }
    frameId = requestAnimationFrame(tick);
  }

  return {
    start() {
      if (!stopped) frameId = requestAnimationFrame(tick);
    },
    stop() {
      stopped = true;
      cancelAnimationFrame(frameId);
    }
  };
}

function getApiUrl(sundayKey) {
  const { timeMin, timeMax } = getWeekBounds(sundayKey);
  const url = new URL(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(CONFIG.CALENDAR_ID)}/events`
  );
  url.search = new URLSearchParams({
    key: CONFIG.API_KEY,
    singleEvents: "true",
    orderBy: "startTime",
    timeMin,
    timeMax
  }).toString();
  return url;
}

function hasApiConfiguration() {
  return CONFIG.CALENDAR_ID
    && CONFIG.API_KEY
    && !CONFIG.CALENDAR_ID.startsWith("SEU_")
    && !CONFIG.API_KEY.startsWith("SUA_");
}

function readCache() {
  const rawCache = localStorage.getItem(CONFIG.STORAGE_KEY_CACHE);
  if (!rawCache) return null;
  const cache = JSON.parse(rawCache);
  if (!cache || !Array.isArray(cache.events) || !Number.isFinite(cache.timestamp)) {
    throw new Error("O cache local da escala está em formato inválido.");
  }
  return {
    timestamp: cache.timestamp,
    events: cache.events.map(deserializeEvent),
    range: typeof cache.rangeStart === "string" && typeof cache.rangeEndExclusive === "string"
      ? { start: cache.rangeStart, endExclusive: cache.rangeEndExclusive }
      : null
  };
}

function formatSyncTime(timestamp) {
  return getDateTimeFormatter(CONFIG.LOCALE, {
    timeZone: CONFIG.TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).format(new Date(timestamp));
}

async function fetchEvents() {
  if (!hasApiConfiguration()) {
    try {
      const cache = readCache();
      if (cache) {
        normalizedEvents = cache.events;
        coveredRange = cache.range;
        updateSyncState(`Configuração pendente · Calendar ID ou API Key ausentes em config.js · exibindo cache de ${formatSyncTime(cache.timestamp)}`, "warning");
        renderBoard(getReferenceNow());
      } else {
        updateSyncState("Configure o Calendar ID e a chave da API em config.js", "warning");
      }
    } catch (error) {
      updateSyncState(`Configuração pendente · ${error.message}`, "error");
    }
    return;
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), CONFIG.FETCH_TIMEOUT_MS);
  try {
    const sundayKey = sundayForDateKey(formatDateKey(getReferenceNow()));
    const url = getApiUrl(sundayKey);
    const nextEvents = [];
    let pageToken;
    do {
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) {
        let detail = `${response.status} ${response.statusText}`;
        try {
          const body = await response.json();
          detail = body.error && body.error.message ? body.error.message : detail;
        } catch {
          // A resposta HTTP pode não conter JSON; o status original continua disponível.
        }
        throw new Error(`Google Calendar: ${detail}`);
      }
      const payload = await response.json();
      if (!payload || !Array.isArray(payload.items)) {
        throw new Error("A resposta do Google Calendar não contém uma lista de eventos válida.");
      }
      nextEvents.push(...payload.items.map(parseEvent));
      pageToken = payload.nextPageToken;
    } while (pageToken);
    const timestamp = Date.now();
    normalizedEvents = nextEvents;
    coveredRange = { start: sundayKey, endExclusive: addDaysToKey(sundayKey, 14) };

    let cacheWarning = "";
    try {
      localStorage.setItem(CONFIG.STORAGE_KEY_CACHE, JSON.stringify({
        timestamp,
        events: nextEvents,
        rangeStart: coveredRange.start,
        rangeEndExclusive: coveredRange.endExclusive
      }));
    } catch (error) {
      cacheWarning = ` · cache local indisponível: ${error.message}`;
    }

    updateSyncState(`Sincronizado às ${formatSyncTime(timestamp)}${cacheWarning}`, cacheWarning ? "warning" : "online");
    renderBoard(getReferenceNow());
  } catch (error) {
    try {
      const cache = readCache();
      if (cache) {
        normalizedEvents = cache.events;
        coveredRange = cache.range;
        updateSyncState(
          `Offline · cache de ${formatSyncTime(cache.timestamp)} · ${error.message}`,
          "offline"
        );
        renderBoard(getReferenceNow());
      } else {
        updateSyncState(`Falha na sincronização · ${error.message}`, "error");
        renderBoard(getReferenceNow());
      }
    } catch (cacheError) {
      updateSyncState(`Falha na sincronização · ${error.message} · ${cacheError.message}`, "error");
      renderBoard(getReferenceNow());
    }
  } finally {
    window.clearTimeout(timeoutId);
  }
}

function startClock() {
  const update = () => {
    const now = getReferenceNow();
    updateClock(now);
    const todayKey = formatDateKey(now);
    const activeEvents = getActiveEvents(normalizedEvents, now, todayKey);
    const signature = getRenderSignature(todayKey, activeEvents);
    if (signature !== lastRenderSignature || todayKey !== lastDateKey) renderBoard(now);
  };
  update();
  window.setInterval(update, 1000);
}

document.addEventListener("DOMContentLoaded", () => {
  updateBranding();
  setupMobileNavigation();
  setupFullscreen();
  updateViewportHeight();
  renderBoard(getReferenceNow(), true);
  startClock();
  window.addEventListener("resize", handleViewportResize);
  if (window.visualViewport) window.visualViewport.addEventListener("resize", handleViewportResize);
  fetchEvents();
  window.setInterval(fetchEvents, CONFIG.POLL_INTERVAL_MS);
});

/*
  Astrofest page: connects scrolling, the clock, the sky, the event cards and the schedule.

  How it works
  - The page is one very tall element (.af-track) with a full-height stage pinned inside it.
  - Scroll position -> festival time is worked out by timeline.js from _data/astrofest.yml.
  - Every frame, draw() asks "where are we?" and sets everything from that one number.
    Nothing is accumulated, so scrolling back always undoes scrolling forward.
  - Scrolling itself is left to the browser. We only listen; we never block wheel or touch.
*/
(function () {
  'use strict';

  // ---------- Settings ----------

  // Time constant of the smoothing between a scroll step and the displayed time.
  const SMOOTHING_MS = 110;
  // Upper limit on how fast the sky may run, so that pressing End does not make it flash.
  const MAX_VH_PER_SECOND = 1700;
  // Length of an animated jump (day buttons, rail dots, schedule).
  const TRAVEL_MIN_MS = 900;
  const TRAVEL_MAX_MS = 2600;
  // While nothing moves, the sky only needs enough frames for the stars to twinkle.
  const IDLE_FRAME_MS = 33;
  // Cards stay hidden during a jump until this close to the destination.
  const TRAVEL_REVEAL_VH = 45;

  const CATEGORY_LABELS = {
    talk: 'Talk',
    competition: 'Competition',
    observation: 'Observation',
    other: 'Fun and more'
  };

  const root = document.documentElement;
  const byId = (id) => document.getElementById(id);
  const clamp01 = (x) => Math.min(1, Math.max(0, x));
  const smooth = (x) => { const t = clamp01(x); return t * t * (3 - 2 * t); };

  // The scripts took so long that the page already turned into the plain schedule. Leave it like that.
  if (!root.classList.contains('af-js')) return;

  let started = false;
  try {
    start();
    started = true;
  } finally {
    // Something is missing or broke: fall back to the plain schedule instead of a blank page.
    if (!started) {
      root.classList.remove('af-js');
      const list = byId('schedule');
      list.hidden = false;
      list.removeAttribute('role');
      list.removeAttribute('aria-modal');
    }
  }

  function start() {
    const Timeline = window.AstrofestTimeline;
    const Sky = window.AstrofestSky;
    if (!Timeline || !Sky || !window.Astronomy) throw new Error('Astrofest: a script did not load');

    const data = JSON.parse(byId('af-data').textContent);
    const timeline = Timeline.build(data);
    const openingMs = new Date(data.settings.opening).getTime();
    const endMs = new Date(data.settings.timeline_end).getTime();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    const track = byId('af-track');
    const canvas = byId('af-sky');
    const ui = byId('af-ui');
    const topBar = document.querySelector('.af-bar');
    const hero = byId('af-hero');
    const end = byId('af-end');
    const schedule = byId('schedule');

    // ---------- Sky ----------

    let view = createView();
    let skyData = null;
    const skyReady = fetch(document.body.dataset.afSky)
      .then((response) => { if (!response.ok) throw new Error('HTTP ' + response.status); return response.json(); })
      .then((json) => { skyData = json; view.setData(json); needsDraw = true; })
      .catch((error) => console.warn('Astrofest: star data did not load, showing the sky without stars.', error));

    function createView() {
      return Sky.create(canvas, { data: null, reducedMotion: reducedMotion.matches });
    }

    // ---------- Layout ----------

    // One "vh" in pixels, frozen until the width changes. On phones the height changes every time
    // the address bar hides, and following it would make the page jump.
    let vhPx = 1;
    let layoutWidth = 0;
    let canvasHeight = 0;
    let shownVh = null; // the smoothed position everything is drawn from
    let needsDraw = true;

    const maxVh = () => timeline.page.totalVh;
    const scrollVh = () => Math.min(maxVh(), Math.max(0, window.scrollY / vhPx));

    function layout() {
      const keepVh = shownVh;
      layoutWidth = window.innerWidth;
      vhPx = window.innerHeight / 100;
      resizeCanvas();
      if (keepVh !== null) window.scrollTo({ top: keepVh * vhPx, behavior: 'instant' });
      needsDraw = true;
    }

    window.addEventListener('resize', () => {
      if (window.innerWidth !== layoutWidth) {
        cancelTravel();
        layout();
      } else if (canvas.clientHeight !== canvasHeight) {
        resizeCanvas();
      }
    });

    // Desktop windows can change height alone. That only needs a new canvas, not a new layout.
    function resizeCanvas() {
      canvasHeight = canvas.clientHeight;
      track.style.height = Math.ceil(maxVh() * vhPx + canvasHeight) + 'px';
      view.resize(canvas.clientWidth, canvasHeight);
      needsDraw = true;
    }

    // ---------- Clock ----------

    // Every character sits in its own fixed-width cell, because Orbitron's digits differ in width.
    const timeCells = [];
    const timeBox = byId('af-clock-time');
    'dd:dd'.split('').forEach((kind) => {
      const cell = document.createElement('span');
      cell.className = kind === ':' ? 'af-cell af-cell--colon' : 'af-cell';
      cell.textContent = kind === ':' ? ':' : '0';
      timeBox.appendChild(cell);
      timeCells.push(cell);
    });
    timeBox.appendChild(document.createTextNode(' '));
    const halfDay = document.createElement('span');
    halfDay.className = 'af-clock__ampm';
    timeBox.appendChild(halfDay);

    const dateBox = byId('af-clock-date');
    const clockBelow = dateBox.parentNode;
    const skyBox = byId('af-clock-sky');
    const liveBox = byId('af-clock-live');
    let shownMinute = null;

    function setText(node, text) {
      if (node.textContent !== text) node.textContent = text;
    }

    function drawClock(ms) {
      const minute = Math.floor(ms / 60000);
      if (minute === shownMinute) return;
      shownMinute = minute;
      const text = Timeline.formatClock(ms); // "06:45 PM"
      for (let i = 0; i < timeCells.length; i++) setText(timeCells[i], text[i]);
      setText(halfDay, text.slice(6));
      setText(dateBox, Timeline.formatDate(ms));
      setText(skyBox, Sky.describe(ms));
    }

    // ---------- Opening screen ----------

    const countBox = byId('af-countdown');
    const countParts = {};
    let countMode = '';

    function buildCountdown() {
      countBox.textContent = '';
      ['days', 'hours', 'minutes', 'seconds'].forEach((unit) => {
        const part = document.createElement('span');
        part.className = 'af-count';
        const number = document.createElement('b');
        const label = document.createElement('small');
        label.textContent = unit;
        part.append(number, ' ', label);
        countBox.append(part, ' ');
        countParts[unit] = { number, label };
      });
      const note = document.createElement('span');
      note.className = 'af-hero__until';
      note.textContent = 'until the opening ceremony';
      countBox.append(note);
    }

    function drawCountdown(nowMs) {
      const left = Timeline.countdown(nowMs, openingMs);
      const mode = left ? 'count' : (nowMs < endMs ? 'on' : 'over');
      if (mode !== countMode) {
        countMode = mode;
        if (mode === 'count') buildCountdown();
        if (mode === 'on') countBox.replaceChildren(element('span', 'af-hero__until', 'Astrofest is on now'));
        if (mode === 'over') countBox.replaceChildren(element('span', 'af-hero__until', 'Astrofest 2027 is over. Thank you for coming.'));
      }
      if (!left) return;
      Object.keys(countParts).forEach((unit) => {
        const value = left[unit];
        setText(countParts[unit].number, unit === 'days' ? String(value) : String(value).padStart(2, '0'));
        setText(countParts[unit].label, value === 1 ? unit.slice(0, -1) : unit);
      });
    }

    // ---------- Event cards ----------

    const cardsBox = byId('af-cards');
    const cards = new Map();

    function element(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text) node.textContent = text;
      return node;
    }

    function sitePath(path) {
      if (/^(https?:)?\/\//.test(path)) return path;
      return document.body.dataset.afBase.replace(/\/$/, '') + '/' + path.replace(/^\//, '');
    }

    function buildCard(event) {
      const card = element('article', 'af-card');
      card.dataset.afCard = event.id;
      card.dataset.lane = event.lane;
      card.dataset.lanes = event.lanes;
      card.tabIndex = -1;
      card.setAttribute('aria-labelledby', 'af-card-' + event.id);

      if (event.poster) {
        const poster = element('img', 'af-card__poster');
        poster.src = sitePath(event.poster);
        poster.alt = 'Poster for ' + event.title;
        poster.loading = 'lazy';
        card.classList.add('af-card--poster');
        card.append(poster);
      }

      const body = element('div', 'af-card__body');
      const top = element('p', 'af-card__top');
      top.append(element('span', 'af-card__time', event.timeLabel));
      const kinds = element('span', 'af-card__cats');
      event.categories.forEach((name) => {
        kinds.append(element('span', 'af-cat af-cat--' + name, CATEGORY_LABELS[name] || CATEGORY_LABELS.other));
      });
      top.append(kinds);

      const title = element('h2', 'af-card__title', event.title);
      title.id = 'af-card-' + event.id;

      const facts = element('dl', 'af-card__facts');
      const fact = (name, value) => {
        const row = element('div');
        row.append(element('dt', '', name), element('dd', '', value));
        facts.append(row);
      };
      if (event.eligibility) fact('Who', event.eligibility);
      fact('Where', event.venue || 'Venue to be announced');

      body.append(top, title, element('p', 'af-card__text', event.description), facts);

      if (event.register) {
        if (event.register_url) {
          const link = element('a', 'af-button af-card__register', 'Register');
          link.href = event.register_url;
          link.target = '_blank';
          link.rel = 'noopener';
          link.append(element('span', 'af-sr', ' for ' + event.title + ' (opens in a new tab)'));
          body.append(link);
        } else {
          const soon = element('button', 'af-button af-card__register', 'Registration opens soon');
          soon.type = 'button';
          soon.disabled = true;
          body.append(soon);
        }
      }
      card.append(body);
      return card;
    }

    // Events that overlap form a group. On phones the whole group reserves its space (see .is-near),
    // so a card that stays does not move when the one above it changes.
    let group = 0;
    let groupEndMs = -Infinity;
    timeline.events.forEach((event) => {
      if (event.startMs >= groupEndMs) group++;
      groupEndMs = Math.max(groupEndMs, event.endMs);
      const card = buildCard(event);
      cards.set(event.id, { node: card, on: false, near: false, group });
      cardsBox.append(card);
    });

    function drawCards(active, alpha) {
      const visible = new Map(active.map((item) => [item.event.id, item]));
      const activeGroup = active.length ? cards.get(active[0].event.id).group : 0;
      cards.forEach((card, id) => {
        const item = visible.get(id);
        const near = card.group === activeGroup;
        if (near !== card.near) {
          card.near = near;
          card.node.classList.toggle('is-near', near);
        }
        const on = Boolean(item) && alpha > 0;
        if (on !== card.on) {
          card.on = on;
          card.node.classList.toggle('is-on', on);
        }
        if (!on) return;
        const enter = smooth(item.enter);
        const exit = smooth(item.exit);
        const style = card.node.style;
        style.opacity = (enter * (1 - exit) * alpha).toFixed(3);
        if (reducedMotion.matches) {
          style.transform = 'none';
          style.filter = 'none';
          return;
        }
        // Arrives like a telescope coming into focus, leaves by drifting up. The drift is shorter than
        // the gap under the clock, so the card never touches the clock's text.
        const blur = (1 - enter) * 16;
        style.transform = 'translate3d(0,' + (-8 * exit).toFixed(1) + 'px,0) scale(' + (1 + (1 - enter) * 0.14).toFixed(4) + ')';
        style.filter = blur > 0.15 ? 'blur(' + blur.toFixed(1) + 'px)' : 'none';
      });
    }

    // ---------- Time rail ----------

    const rail = byId('af-rail');
    const railList = element('ol', 'af-rail__list');
    const railNow = element('span', 'af-rail__now');
    const railPlace = (vh) => (100 * vh / timeline.totalVh).toFixed(3) + '%';

    timeline.days.forEach((day) => {
      const mark = element('span', 'af-rail__day', String(day.number));
      mark.setAttribute('aria-hidden', 'true');
      mark.style.top = railPlace(day.vh);
      rail.append(mark);
    });
    timeline.events.forEach((event) => {
      const item = element('li', 'af-rail__item');
      item.style.top = railPlace(event.startVh);
      item.dataset.lane = event.lanes > 1 ? event.lane : 0;
      const dot = element('button', 'af-rail__dot af-rail__dot--' + event.categories[0]);
      dot.type = 'button';
      const day = timeline.days[event.day - 1];
      const name = event.title + ', ' + (day ? day.label + ', ' : '') + event.timeLabel;
      dot.setAttribute('aria-label', name);
      dot.tabIndex = -1;
      dot.append(element('span', 'af-rail__tip', name));
      dot.addEventListener('click', () => travelToEvent(event.id));
      item.append(dot);
      railList.append(item);
      cards.get(event.id).dot = dot;
    });
    railNow.setAttribute('aria-hidden', 'true');
    rail.append(railNow, railList);

    // The rail is one stop for the Tab key, at the event nearest to the current time. The arrow keys
    // move from there to the other events.
    const railDots = timeline.events.map((event) => cards.get(event.id).dot);
    let railStop = null;
    function setRailStop(dot) {
      if (dot === railStop) return;
      if (railStop) railStop.tabIndex = -1;
      dot.tabIndex = 0;
      railStop = dot;
    }
    function followRail(festVh) {
      if (rail.contains(document.activeElement)) return;
      let nearest = 0;
      timeline.events.forEach((event, i) => {
        if (Math.abs(event.focusVh - festVh) < Math.abs(timeline.events[nearest].focusVh - festVh)) nearest = i;
      });
      setRailStop(railDots[nearest]);
    }
    rail.addEventListener('keydown', (event) => {
      const at = railDots.indexOf(document.activeElement);
      const to = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: railDots.length - 1 }[event.key];
      if (at < 0 || to === undefined) return;
      event.preventDefault();
      const dot = railDots[Math.min(railDots.length - 1, Math.max(0, to))];
      setRailStop(dot);
      dot.focus({ preventScroll: true });
    });

    // ---------- Travelling to a moment ----------

    let travel = null; // {from, to, startMs, lengthMs, done}

    let justClosed = false; // the schedule closed a moment ago, see ignoreSecondClick

    function cancelTravel() {
      travel = null;
    }

    function travelTo(vh, done) {
      const to = Math.min(maxVh(), Math.max(0, vh));
      const from = scrollVh();
      if (reducedMotion.matches || Math.abs(to - from) < 1) {
        cancelTravel();
        jumpTo(to);
        if (done) done();
        return;
      }
      const lengthMs = Math.min(TRAVEL_MAX_MS, TRAVEL_MIN_MS + Math.abs(to - from) * 0.75);
      travel = { from, to, startMs: performance.now(), lengthMs, done };
      wake();
    }

    function jumpTo(vh) {
      window.scrollTo({ top: vh * vhPx, behavior: 'instant' });
      shownVh = vh;
      needsDraw = true;
      wake();
    }

    function stepTravel(now) {
      const t = clamp01((now - travel.startMs) / travel.lengthMs);
      const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const vh = travel.from + (travel.to - travel.from) * eased;
      window.scrollTo({ top: vh * vhPx, behavior: 'instant' });
      shownVh = vh;
      if (t === 1) {
        const done = travel.done;
        travel = null;
        if (done) done();
      }
    }

    // The visitor always wins: any scroll input of their own ends the animated jump.
    ['wheel', 'touchstart', 'pointerdown'].forEach((name) => {
      window.addEventListener(name, () => { if (name === 'wheel' || !justClosed) cancelTravel(); }, { passive: true });
    });
    window.addEventListener('keydown', (event) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) cancelTravel();
    });

    const eventVh = (id) => {
      const event = timeline.events.find((item) => item.id === id);
      return event ? timeline.page.festVh + event.focusVh : null;
    };

    function travelToEvent(id) {
      const vh = eventVh(id);
      if (vh === null) return;
      travelTo(vh, () => {
        // Hand keyboard and screen reader users the card they asked for.
        const card = cards.get(id).node;
        requestAnimationFrame(() => requestAnimationFrame(() => card.focus({ preventScroll: true })));
      });
    }

    function travelToDay(number) {
      const day = timeline.days[number - 1];
      if (day) travelTo(timeline.page.festVh + day.vh);
    }

    const dayLinks = Array.from(document.querySelectorAll('[data-af-day]'));
    dayLinks.forEach((link) => {
      link.addEventListener('click', (event) => {
        event.preventDefault();
        travelToDay(Number(link.dataset.afDay));
      });
    });

    // Links such as /astrofest/#general-quiz
    function followHash(animate) {
      let name = '';
      try { name = decodeURIComponent(location.hash.slice(1)); } catch (error) { /* a mangled link: ignore it */ }
      if (!name) return;
      if (name === 'schedule') {
        openSchedule(null, false);
        return;
      }
      const dayMatch = /^day-(\d+)$/.exec(name);
      const day = dayMatch && timeline.days[Number(dayMatch[1]) - 1];
      const vh = day ? timeline.page.festVh + day.vh : eventVh(name);
      if (vh === null) return;
      if (animate) travelTo(vh); else jumpTo(vh);
    }
    window.addEventListener('hashchange', () => {
      if (!schedule.hidden) closeSchedule(false);
      followHash(true);
    });

    // ---------- Full schedule ----------

    const behind = Array.from(document.querySelectorAll('[data-af-behind], .af-skip'));
    const rows = Array.from(schedule.querySelectorAll('[data-af-event]'));
    const dayGroups = Array.from(schedule.querySelectorAll('[data-af-day-group]'));
    const chips = Array.from(schedule.querySelectorAll('.af-chip'));
    const filter = { category: 'all', day: null };
    let scheduleOpener = null;
    const pictures = window.AstrofestSchedule ? window.AstrofestSchedule.create(schedule, timeline) : null;

    schedule.setAttribute('role', 'dialog');
    schedule.setAttribute('aria-modal', 'true');
    schedule.hidden = true;

    // Opening adds a step to the browser's history, so that Back on a phone closes the list instead
    // of leaving the page. While it is open the browser must not restore scroll positions by itself.
    const inHistory = () => Boolean(history.state && history.state.afSchedule);

    function openSchedule(opener, addToHistory) {
      if (!schedule.hidden) return;
      cancelTravel();
      if (addToHistory) {
        history.scrollRestoration = 'manual';
        history.pushState({ afSchedule: true, y: window.scrollY }, '');
      }
      scheduleOpener = opener;
      schedule.hidden = false;
      root.classList.add('af-schedule-open');
      if (pictures) pictures.paint(skyReady, () => skyData);
      // "inert" keeps focus and screen readers inside the schedule.
      behind.forEach((node) => { node.inert = true; });
      byId('af-schedule-title').focus({ preventScroll: true });
    }

    // `then` runs when the browser has finished stepping back in its history. Only then is it safe to
    // scroll somewhere else, because that step can restore the old scroll position.
    function closeSchedule(restoreFocus, then) {
      if (inHistory()) {
        let waiting = then;
        const finish = () => { if (waiting) { waiting(); waiting = null; } };
        window.addEventListener('popstate', () => setTimeout(finish, 40), { once: true });
        setTimeout(finish, 500);
        history.back(); // the list itself closes at once, not when this arrives
      } else {
        // Opened by a link to #schedule. Without that ending, a reload does not open it again.
        if (location.hash === '#schedule') history.replaceState(null, '', location.pathname + location.search);
        if (then) setTimeout(then, 0);
      }
      schedule.hidden = true;
      root.classList.remove('af-schedule-open');
      behind.forEach((node) => { node.inert = false; });
      if (restoreFocus && scheduleOpener) scheduleOpener.focus({ preventScroll: true });
      scheduleOpener = null;
      lastFrameMs = null;
      needsDraw = true;
      wake();
    }

    // The second half of a double click must not press what is behind the list, or stop the journey.
    function ignoreSecondClick() {
      justClosed = true;
      root.classList.add('af-just-closed');
      setTimeout(() => {
        justClosed = false;
        root.classList.remove('af-just-closed');
      }, 500);
    }

    window.addEventListener('popstate', () => {
      if (inHistory()) {
        openSchedule(null, false); // the Forward button
        return;
      }
      history.scrollRestoration = 'auto';
      if (!schedule.hidden) closeSchedule(true);
    });

    document.querySelectorAll('[data-af-open]').forEach((link) => {
      link.addEventListener('click', (event) => {
        event.preventDefault();
        openSchedule(link, true);
      });
    });
    schedule.querySelector('[data-af-close]').addEventListener('click', () => {
      ignoreSecondClick();
      closeSchedule(true);
    });
    document.addEventListener('keydown', (event) => {
      if (schedule.hidden) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeSchedule(true);
      } else if (event.key === 'Tab') {
        keepFocusInside(event);
      }
    });

    function keepFocusInside(event) {
      const stops = Array.from(schedule.querySelectorAll('a[href], button:not([disabled])'))
        .filter((node) => node.getClientRects().length > 0);
      if (!stops.length) return;
      const first = stops[0];
      const last = stops[stops.length - 1];
      const inside = schedule.contains(document.activeElement);
      if (event.shiftKey && (!inside || document.activeElement === first || document.activeElement.id === 'af-schedule-title')) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
        event.preventDefault();
        first.focus();
      }
    }

    schedule.querySelectorAll('[data-af-go]').forEach((link) => {
      link.addEventListener('click', (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        ignoreSecondClick();
        closeSchedule(false, () => travelToEvent(link.dataset.afGo));
      });
    });

    // The filters stay at the top while the list scrolls. This line marks where they start, to tell
    // whether they are stuck and to bring the start of the list back after filtering.
    const filters = byId('af-filters');
    const filtersTop = element('div', 'af-filters__top');
    filters.before(filtersTop);
    if (window.IntersectionObserver) {
      new IntersectionObserver(([entry]) => {
        filters.classList.toggle('is-stuck', !entry.isIntersecting && entry.boundingClientRect.top < 0);
      }, { root: schedule }).observe(filtersTop);
    }

    function applyFilter() {
      let count = 0;
      const listTop = filtersTop.offsetTop + filtersTop.offsetHeight;
      if (schedule.scrollTop > listTop) schedule.scrollTop = listTop;
      rows.forEach((row) => {
        const categoryOk = filter.category === 'all' || row.dataset.afCategories.split(' ').includes(filter.category);
        const dayOk = filter.day === null || row.dataset.afDayNumber === filter.day;
        row.hidden = !(categoryOk && dayOk);
        if (!row.hidden) count++;
      });
      dayGroups.forEach((group) => {
        group.hidden = !group.querySelector('[data-af-event]:not([hidden])');
      });
      chips.forEach((chip) => {
        const on = chip.dataset.afCategory ? chip.dataset.afCategory === filter.category : chip.dataset.afFilterDay === filter.day;
        chip.setAttribute('aria-pressed', String(on));
      });
      if (pictures) pictures.showOnly(new Set(rows.filter((row) => !row.hidden).map((row) => row.dataset.afEvent)));
      byId('af-empty').hidden = count > 0;
      byId('af-count').textContent = count === rows.length ? 'All ' + count + ' events' : count + ' of ' + rows.length + ' events';
    }

    chips.forEach((chip) => {
      chip.addEventListener('click', () => {
        if (chip.dataset.afCategory) {
          filter.category = chip.dataset.afCategory;
        } else {
          // Pressing the selected day again shows all days.
          filter.day = filter.day === chip.dataset.afFilterDay ? null : chip.dataset.afFilterDay;
        }
        applyFilter();
      });
    });
    byId('af-clear').addEventListener('click', () => {
      filter.category = 'all';
      filter.day = null;
      applyFilter();
      chips[0].focus();
    });
    applyFilter();

    // ---------- Drawing ----------

    let frame = 0;
    let lastFrameMs = null;
    let lastDrawMs = 0;
    let shownDay = null;
    let revealCards = 1;

    function wake() {
      if (!frame && !document.hidden && schedule.hidden) frame = requestAnimationFrame(tick);
    }

    function tick(now) {
      frame = 0;
      if (document.hidden || !schedule.hidden) { lastFrameMs = null; return; }
      const dt = lastFrameMs === null ? 16 : Math.min(100, now - lastFrameMs);
      lastFrameMs = now;

      const before = shownVh;
      if (travel) {
        stepTravel(now);
      } else {
        followScroll(dt);
      }

      const hideCards = travel !== null && Math.abs(travel.to - shownVh) > TRAVEL_REVEAL_VH;
      const revealBefore = revealCards;
      revealCards = clamp01(revealCards + (hideCards ? -dt / 160 : dt / 260));

      const moving = needsDraw || shownVh !== before || revealCards !== revealBefore;
      // With reduced motion a still sky stays still, apart from the live clock.
      const idleMs = reducedMotion.matches ? 1000 : IDLE_FRAME_MS;
      if (moving || now - lastDrawMs >= idleMs - 2) {
        needsDraw = false;
        lastDrawMs = now;
        draw(now, moving);
      }
      wake();
    }

    function followScroll(dt) {
      const target = scrollVh();
      if (shownVh === null || reducedMotion.matches) {
        shownVh = target;
        return;
      }
      const gap = target - shownVh;
      if (Math.abs(gap) < 0.02) {
        shownVh = target;
        return;
      }
      const step = gap * (1 - Math.exp(-dt / SMOOTHING_MS));
      const limit = MAX_VH_PER_SECOND * dt / 1000;
      shownVh += Math.min(limit, Math.max(-limit, step));
    }

    const alphaOf = (node) => (node.style.visibility === 'hidden' ? 0 : Number(node.style.opacity || 0));

    function show(node, alpha) {
      node.style.opacity = alpha.toFixed(3);
      node.style.visibility = alpha > 0.01 ? 'visible' : 'hidden';
    }

    function draw(now, moving) {
      const nowMs = Date.now();
      const place = timeline.pageAt(shownVh, nowMs);
      const k = place.k;

      // Read sizes before writing styles, so the browser lays the page out only once per frame.
      const box = canvas.getBoundingClientRect();
      // What the names in the sky and the Moon keep clear of, and how solid it is at the moment.
      const avoid = [];
      const keepClear = (nodes, weight) => {
        if (weight <= 0) return;
        Array.from(nodes).forEach((node) => {
          const rect = node.getBoundingClientRect();
          avoid.push({ x: rect.left - box.left, y: rect.top - box.top, w: rect.width, h: rect.height, weight });
        });
      };
      keepClear([topBar, rail, timeBox, ...clockBelow.children], 1);
      keepClear(hero.children, alphaOf(hero));
      keepClear(end.children, alphaOf(end));
      cards.forEach((card) => { if (card.on) keepClear([card.node], alphaOf(card.node)); });

      let heroAlpha = 0;
      let endAlpha = 0;
      let dock = 0;
      let active = [];
      let trails = 0;
      if (place.phase === 'live') {
        heroAlpha = 1;
        dock = 1;
      } else if (place.phase === 'spin-in') {
        heroAlpha = 1 - smooth(k / 0.2);
        dock = 1 - smooth((k - 0.06) / 0.3);
      } else if (place.phase === 'fest') {
        dock = timeline.dockAt(place.festVh);
        active = timeline.cardsAt(place.festVh);
        trails = timeline.trailsAt(place.festVh);
      } else if (place.phase === 'spin-out') {
        endAlpha = smooth((k - 0.8) / 0.2);
        dock = smooth((k - 0.62) / 0.3);
      } else {
        endAlpha = 1;
        dock = 1;
      }

      drawClock(place.time);
      drawCountdown(nowMs);
      ui.style.setProperty('--dock', dock.toFixed(4));
      show(hero, heroAlpha);
      hero.style.setProperty('--lift', (reducedMotion.matches ? 0 : 1 - heroAlpha).toFixed(3));
      show(end, endAlpha);
      liveBox.hidden = !(place.phase === 'live' || place.phase === 'outro');
      drawCards(active, revealCards);

      railNow.style.top = railPlace(place.festVh);
      followRail(place.festVh);
      const activeIds = new Set(active.map((item) => item.event.id));
      cards.forEach((card, id) => card.dot.classList.toggle('is-on', activeIds.has(id)));

      const day = place.phase === 'fest' ? currentDay(place.time) : null;
      if (day !== shownDay) {
        shownDay = day;
        dayLinks.forEach((link) => {
          if (Number(link.dataset.afDay) === day) link.setAttribute('aria-current', 'true');
          else link.removeAttribute('aria-current');
        });
      }

      view.render({ time: place.time, now, moving, trails: reducedMotion.matches ? 0 : trails, avoid });
    }

    function currentDay(ms) {
      let number = 1;
      timeline.days.forEach((day) => { if (ms >= day.startMs) number = day.number; });
      return number;
    }

    // ---------- Start ----------

    window.addEventListener('scroll', wake, { passive: true });
    document.addEventListener('visibilitychange', () => { lastFrameMs = null; wake(); });
    reducedMotion.addEventListener('change', () => {
      view = createView();
      if (skyData) view.setData(skyData);
      layout();
      wake();
    });

    layout();
    root.classList.add('af-ready'); // the stylesheet shows the page from here on

    // On reload and Back, the browser restores the scroll position itself. Take it over without animating.
    const navigation = performance.getEntriesByType('navigation')[0];
    const restored = navigation && navigation.type !== 'navigate';
    if (inHistory()) {
      // Reloaded with the schedule open: keep it open, above the same moment.
      jumpTo((history.state.y || 0) / vhPx);
      openSchedule(null, false);
    } else if (!restored || location.hash === '#schedule') {
      followHash(false);
    }
    window.addEventListener('load', () => {
      if (!travel) shownVh = scrollVh();
      needsDraw = true;
      wake();
    });

    wake();
  }
})();

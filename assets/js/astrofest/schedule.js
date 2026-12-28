/*
  The pictures in the full schedule:
  - next to every event, the real sky over IISc at the moment it starts
  - above every day, the colour of the sky from 6 AM to 2 AM, with a bar for each event

  This is only decoration on top of the plain list in astrofest.html, which also works without it.
  Everything is painted once, the first time the schedule opens, and never changes after that. The
  painting is spread over several frames, so that the list opens at once on slow phones too.
*/
(function () {
  'use strict';

  const HOUR_MS = 3600e3;
  const IST_MS = 5.5 * HOUR_MS;
  const PICTURE_WIDTH = 440;
  const PICTURE_HEIGHT = 240;
  const STRIP_FROM_HOUR = 6;
  const STRIP_HOURS = 20;
  const STRIP_COLUMNS = 240;
  const STRIP_SUN_POINTS = 40;     // the Sun's height is worked out this often, and in between by interpolation
  const STRIP_LABELS = [[6, '6 AM'], [12, '12 PM'], [18, '6 PM'], [24, '12 AM']];

  function create(schedule, timeline) {
    const Sky = window.AstrofestSky;
    const events = new Map(timeline.events.map((event) => [event.id, event]));
    const rows = Array.from(schedule.querySelectorAll('[data-af-event]'));
    const bars = new Map();
    let started = false;

    function element(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text) node.textContent = text;
      return node;
    }

    // Runs the jobs one after the other, one per frame, starting after the list has been shown.
    function oneByOne(jobs) {
      const next = () => {
        const job = jobs.shift();
        if (job) requestAnimationFrame(() => { job(); next(); });
      };
      requestAnimationFrame(next);
    }

    const clock = (ms) => window.AstrofestTimeline.formatClock(ms).replace(/^0/, '');

    // ----- One strip per day -----

    // Adds the bars and the hours right away, and returns the job that paints the rest.
    function addStrip(group) {
      const dayRows = Array.from(group.querySelectorAll('[data-af-event]'));
      const firstMs = events.get(dayRows[0].dataset.afEvent).startMs;
      const midnight = Math.floor((firstMs + IST_MS) / (24 * HOUR_MS)) * 24 * HOUR_MS - IST_MS;
      const startMs = midnight + STRIP_FROM_HOUR * HOUR_MS;
      const place = (ms) => Math.min(100, Math.max(0, 100 * (ms - startMs) / (STRIP_HOURS * HOUR_MS)));

      const head = group.querySelector('.af-day__head');
      const factsLine = element('p', 'af-day__facts', '\u00a0'); // keeps its line free until the facts are in
      head.append(factsLine);

      const strip = element('div', 'af-strip');
      strip.setAttribute('aria-hidden', 'true'); // the list below says the same in words
      const canvas = element('canvas', 'af-strip__sky');
      canvas.width = STRIP_COLUMNS;
      canvas.height = 32;

      const lanes = element('div', 'af-strip__bars');
      dayRows.forEach((row) => {
        const event = events.get(row.dataset.afEvent);
        const bar = element('span', 'af-strip__bar');
        bar.style.left = place(event.startMs) + '%';
        bar.style.width = 'calc(' + (place(event.endMs) - place(event.startMs)) + '% - 3px)';
        bar.style.setProperty('--lane', event.lanes > 1 ? event.lane : 0);
        event.categories.forEach((name) => bar.append(element('i', 'af-cat--' + name)));
        bars.set(event.id, bar);
        lanes.append(bar);
        row.addEventListener('pointerenter', () => bar.classList.add('is-on'));
        row.addEventListener('pointerleave', () => bar.classList.remove('is-on'));
      });

      const hours = element('div', 'af-strip__hours');
      STRIP_LABELS.forEach(([hour, text]) => {
        const label = element('span', '', text);
        label.style.left = 100 * (hour - STRIP_FROM_HOUR) / STRIP_HOURS + '%';
        hours.append(label);
      });
      strip.append(canvas, lanes, hours);
      head.after(strip);

      return () => {
        const facts = Sky.dayFacts(firstMs);
        factsLine.textContent = 'Sunrise ' + clock(facts.sunrise) + ', sunset ' + clock(facts.sunset) +
          ', Moon ' + Math.round(facts.moonLit * 100) + '% lit';
        const altitudes = Array.from({ length: STRIP_SUN_POINTS + 1 }, (_, i) =>
          Sky.sunAltitude(startMs + i / STRIP_SUN_POINTS * STRIP_HOURS * HOUR_MS));
        const ctx = canvas.getContext('2d');
        for (let x = 0; x < STRIP_COLUMNS; x++) {
          const at = (x + 0.5) / STRIP_COLUMNS * STRIP_SUN_POINTS;
          const i = Math.floor(at);
          const sky = Sky.skyColors(altitudes[i] + (altitudes[i + 1] - altitudes[i]) * (at - i));
          const column = ctx.createLinearGradient(0, 0, 0, canvas.height);
          column.addColorStop(0, sky.top);
          column.addColorStop(0.55, sky.middle);
          column.addColorStop(1, sky.horizon);
          ctx.fillStyle = column;
          ctx.fillRect(x, 0, 1, canvas.height);
        }
        strip.classList.add('is-painted');
      };
    }

    // ----- One picture per event -----

    // Where the Sun, or the Moon at night, is across the picture: 0% left, 100% right. Narrow cards
    // cut the picture's sides off, and then keep that part.
    function focusOf(ms) {
      const sky = Sky.ephemeris(ms);
      const light = sky.sun.alt > -1 ? sky.sun : sky.moon;
      if (light.alt < 0) return 50;
      const x = 0.5 + Sky.project(light.alt, light.az, 180).x * Sky.frameFor(PICTURE_WIDTH, PICTURE_HEIGHT).scale / PICTURE_WIDTH;
      return Math.round(Math.min(100, Math.max(0, 50 + (x - 0.5) * 200)));
    }

    function addPictures(starData) {
      const work = document.createElement('canvas');
      let view = null;
      const jobs = rows.map((row) => () => {
        const ms = events.get(row.dataset.afEvent).startMs;
        view.render({ time: ms, now: 0, trails: 0, avoid: [] });
        const picture = element('canvas', 'af-row__sky');
        picture.setAttribute('aria-hidden', 'true');
        picture.width = work.width;
        picture.height = work.height;
        picture.getContext('2d').drawImage(work, 0, 0);
        picture.style.setProperty('--focus', focusOf(ms) + '%');
        row.prepend(picture);
      });
      oneByOne([() => {
        view = Sky.create(work, { data: starData, reducedMotion: true, small: true });
        view.resize(PICTURE_WIDTH, PICTURE_HEIGHT);
      }].concat(jobs));
    }

    const stripJobs = Array.from(schedule.querySelectorAll('[data-af-day-group]')).map(addStrip);

    return {
      // `skyReady` settles when the star data has loaded or failed; getStars() then returns it or null.
      paint(skyReady, getStars) {
        if (started) return;
        started = true;
        oneByOne(stripJobs.concat(() => { skyReady.then(() => addPictures(getStars())); }));
      },
      // Dims the bars of events that the filters hide.
      showOnly(ids) {
        bars.forEach((bar, id) => bar.classList.toggle('is-off', !ids.has(id)));
      }
    };
  }

  window.AstrofestSchedule = { create };
})();

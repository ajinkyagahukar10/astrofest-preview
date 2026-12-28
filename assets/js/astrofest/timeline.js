// Astrofest timeline: the map between scroll position and festival time, built from the event list.
//
// Pure logic, no page access, so it can be tested with: node _tools/test-timeline.js
// Scroll positions are in vh (1 = 1% of the screen height). Times are epoch milliseconds.
// Everything is a function of position alone, so scrolling back always reverses exactly.
(function () {
  "use strict";

  // How much scrolling each stretch of time takes, in vh.
  const EVENT_VH = 90;          // each interval while an event is on
  const SUN_VH = 50;            // sunrise and sunset, which deserve a slower look
  const GAP_VH_PER_HOUR = 25;   // hours with nothing on
  const GAP_MIN_VH = 30;
  const OVERNIGHT_VH = 120;     // the whole night, however long it is

  // How cards, the clock and the star trails come and go, in vh.
  const CARD_ENTER_VH = 14;
  const CARD_EXIT_VH = 12;
  const CARD_MAX_MOVING_SHARE = 0.7; // a short event still keeps its card sharp for the other 30%
  const FOCUS_MARGIN_VH = 4;    // jumps land this far past the point where the card is sharp
  const DOCK_VH = 18;           // the clock moving between the centre and the top
  const TRAIL_RAMP_VH = 24;

  // The rest of the page, before and after the festival, in vh.
  const LIVE_HOLD_VH = 60;
  const SPIN_VH = 140;
  const OUTRO_HOLD_VH = 60;

  // Times of day, IST.
  const SUNRISE = ["06:15", "07:15"];
  const SUNSET = ["17:30", "18:45"];
  const NIGHT_ENDS = "05:45";
  const NIGHT_STARTS_IF_NO_EVENT = "21:00"; // otherwise the night starts when the last event ends
  const LATE_EVENT_UNTIL = "03:00"; // an event starting before this belongs to the evening before
  const NIGHT_MIN_HOURS = 2;    // a shorter night is an ordinary gap, or time would crawl

  const MINUTE_MS = 60 * 1000;
  const HOUR_MS = 60 * MINUTE_MS;
  const DAY_MS = 24 * HOUR_MS;
  const IST_OFFSET_MS = 5.5 * HOUR_MS; // India has no daylight saving, so this is always right

  // ---------- Small helpers ----------

  const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

  // 0 to 1 with a gentle start and stop.
  function smooth(x) {
    const t = clamp(x, 0, 1);
    return t * t * (3 - 2 * t);
  }

  // Midnight IST at the start of the day that contains this moment.
  function istMidnight(ms) {
    return Math.floor((ms + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS;
  }

  function atTime(midnightMs, hhmm) {
    const [hours, minutes] = hhmm.split(":").map(Number);
    return midnightMs + hours * HOUR_MS + minutes * MINUTE_MS;
  }

  // Without an offset the browser would assume the visitor's own time zone, so we add India's.
  function parseIst(text) {
    const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?)(Z|[+-]\d{2}:\d{2})?$/.exec(text);
    return match ? Date.parse(match[1] + (match[2] || "+05:30")) : NaN;
  }

  // ---------- Formatting ----------

  // Browsers disagree on commas and on the kind of space before "PM", so we take
  // the parts from Intl and put them together ourselves.
  function partsFormatter(options) {
    const formatter = new Intl.DateTimeFormat("en-US", { ...options, timeZone: "Asia/Kolkata" });
    return (ms) => {
      const parts = {};
      for (const part of formatter.formatToParts(ms)) parts[part.type] = part.value;
      return parts;
    };
  }

  const clockParts = partsFormatter({ hour: "2-digit", minute: "2-digit", hour12: true });
  const dateParts = partsFormatter({ weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const shortDateParts = partsFormatter({ weekday: "short", day: "numeric", month: "short" });

  // "06:45 PM"
  function formatClock(ms) {
    const { hour, minute, dayPeriod } = clockParts(ms);
    return `${hour}:${minute} ${dayPeriod}`;
  }

  // "Friday, 15 January 2027"
  function formatDate(ms) {
    const { weekday, day, month, year } = dateParts(ms);
    return `${weekday}, ${day} ${month} ${year}`;
  }

  // "Fri 15 Jan"
  function formatShortDate(ms) {
    const { weekday, day, month } = shortDateParts(ms);
    return `${weekday} ${day} ${month}`;
  }

  // "2:00 PM to 3:00 PM", or "11:30 PM onwards" when the end is only there for the animation
  function formatTimeLabel(startMs, endMs, endLabel) {
    const start = formatClock(startMs).replace(/^0/, "");
    return endLabel ? `${start} ${endLabel}` : `${start} to ${formatClock(endMs).replace(/^0/, "")}`;
  }

  // Time left until targetMs, or null once it has been reached.
  function countdown(ms, targetMs) {
    if (!(ms < targetMs)) return null;
    const seconds = Math.floor((targetMs - ms) / 1000);
    return {
      days: Math.floor(seconds / 86400),
      hours: Math.floor(seconds / 3600) % 24,
      minutes: Math.floor(seconds / 60) % 60,
      seconds: seconds % 60,
    };
  }

  // ---------- Reading the events ----------

  // Copies the events with their times, in time order. One broken event must not take the whole
  // page down, so it is left out and named in `problems`.
  function readEvents(events, problems) {
    const readable = [];
    for (const event of events) {
      const startMs = parseIst(event.start);
      const endMs = parseIst(event.end);
      if (endMs > startMs) {
        readable.push({ ...event, startMs, endMs, timeLabel: formatTimeLabel(startMs, endMs, event.end_label) });
      } else {
        problems.push(`Event "${event.id}" is left out: it needs a start and a later end, `
          + 'in quotes, like "2027-01-15T14:00:00+05:30"');
      }
    }
    // Events with the same start keep their order from the data file.
    return readable.sort((a, b) => a.startMs - b.startMs);
  }

  // Gives overlapping events a lane each, so that no card moves sideways while it is showing.
  function assignLanes(events) {
    let cluster = []; // events joined by a chain of overlaps
    let laneEnds = [];
    const closeCluster = () => {
      for (const event of cluster) event.lanes = laneEnds.length;
      cluster = [];
      laneEnds = [];
    };
    for (const event of events) {
      if (laneEnds.every((endMs) => endMs <= event.startMs)) closeCluster();
      const freeLane = laneEnds.findIndex((endMs) => endMs <= event.startMs);
      event.lane = freeLane === -1 ? laneEnds.length : freeLane;
      laneEnds[event.lane] = event.endMs;
      cluster.push(event);
    }
    closeCluster();
  }

  // ---------- Building the segments ----------

  function daysBetween(startMs, endMs) {
    const midnights = [];
    for (let midnight = istMidnight(startMs); midnight < endMs; midnight += DAY_MS) midnights.push(midnight);
    return midnights;
  }

  function sunWindows(midnights) {
    return midnights.flatMap((midnight) => [
      { kind: "sunrise", startMs: atTime(midnight, SUNRISE[0]), endMs: atTime(midnight, SUNRISE[1]) },
      { kind: "sunset", startMs: atTime(midnight, SUNSET[0]), endMs: atTime(midnight, SUNSET[1]) },
    ]);
  }

  // The night before the given day, as event-free stretches. Normally that is a single one, but
  // an event in the small hours cuts it in two, and an event that runs until morning leaves none.
  function nightBefore(midnight, timelineStartMs, events) {
    const eveningMs = atTime(midnight - DAY_MS, SUNSET[1]);
    const lateMs = atTime(midnight, LATE_EVENT_UNTIL);
    const nightEndMs = atTime(midnight, NIGHT_ENDS);
    const eveningEnds = events
      .filter((event) => event.endMs > eveningMs && event.startMs < lateMs)
      .map((event) => event.endMs);
    const nightStartMs = eveningEnds.length
      ? Math.max(...eveningEnds)
      : atTime(midnight - DAY_MS, NIGHT_STARTS_IF_NO_EVENT);

    const stretches = [];
    let freeFromMs = Math.max(nightStartMs, timelineStartMs);
    for (const event of events) {
      if (event.endMs <= freeFromMs || event.startMs >= nightEndMs) continue;
      if (event.startMs > freeFromMs) stretches.push({ startMs: freeFromMs, endMs: event.startMs });
      freeFromMs = event.endMs;
    }
    if (freeFromMs < nightEndMs) stretches.push({ startMs: freeFromMs, endMs: nightEndMs });

    const freeMs = stretches.reduce((sum, stretch) => sum + stretch.endMs - stretch.startMs, 0);
    if (freeMs < NIGHT_MIN_HOURS * HOUR_MS) return [];
    return stretches.map((stretch) => ({
      ...stretch,
      vh: Math.max(GAP_MIN_VH, (OVERNIGHT_VH * (stretch.endMs - stretch.startMs)) / freeMs),
    }));
  }

  function makeSegments(startMs, endMs, events) {
    const midnights = daysBetween(startMs, endMs);
    const windows = sunWindows(midnights);
    // The last evening has no "next morning" on the timeline, so it is an ordinary gap.
    const nights = midnights
      .filter((midnight) => atTime(midnight, NIGHT_ENDS) <= endMs)
      .flatMap((midnight) => nightBefore(midnight, startMs, events));

    // Cut wherever anything starts or ends. Between two cuts, nothing changes.
    const cuts = [startMs, endMs];
    for (const stretch of [...events, ...windows, ...nights]) cuts.push(stretch.startMs, stretch.endMs);
    const edges = [...new Set(cuts)].filter((ms) => ms >= startMs && ms <= endMs).sort((a, b) => a - b);

    const segments = [];
    let vh = 0;
    for (let i = 0; i + 1 < edges.length; i++) {
      const [fromMs, toMs] = [edges[i], edges[i + 1]];
      const covers = (stretch) => stretch.startMs <= fromMs && stretch.endMs >= toMs;
      const sun = windows.find(covers);
      const night = nights.find(covers);
      let kind;
      let lengthVh;
      if (events.some(covers)) {
        kind = "event";
        lengthVh = sun ? Math.max(EVENT_VH, SUN_VH) : EVENT_VH;
      } else if (sun) {
        kind = sun.kind;
        lengthVh = SUN_VH;
      } else if (night) {
        kind = "overnight";
        lengthVh = night.vh;
      } else {
        kind = "gap";
        lengthVh = Math.max(GAP_MIN_VH, ((toMs - fromMs) / HOUR_MS) * GAP_VH_PER_HOUR);
      }
      segments.push({ kind, startMs: fromMs, endMs: toMs, startVh: vh, endVh: vh + lengthVh });
      vh += lengthVh;
    }
    return segments;
  }

  // ---------- Cards and clock ----------

  // How much of a card's stretch it spends arriving and leaving, and where a jump should land.
  function cardBands(lengthVh) {
    const shrink = Math.min(1, (lengthVh * CARD_MAX_MOVING_SHARE) / (CARD_ENTER_VH + CARD_EXIT_VH));
    const enterVh = CARD_ENTER_VH * shrink;
    const exitVh = CARD_EXIT_VH * shrink;
    const sharpVh = lengthVh - enterVh - exitVh;
    return { enterVh, exitVh, focusVh: enterVh + Math.min(FOCUS_MARGIN_VH, sharpVh / 2) };
  }

  // Stretches where at least one card is showing, with room on each side for the clock to move.
  // In a short gap the clock has half of it to grow and half to shrink again.
  function makeDockBlocks(events, totalVh) {
    const blocks = [];
    for (const event of events) {
      const last = blocks[blocks.length - 1];
      if (last && event.startVh <= last.endVh) last.endVh = Math.max(last.endVh, event.endVh);
      else blocks.push({ startVh: event.startVh, endVh: event.endVh });
    }
    blocks.forEach((block, i) => {
      const before = i === 0 ? block.startVh : (block.startVh - blocks[i - 1].endVh) / 2;
      const after = i === blocks.length - 1 ? totalVh - block.endVh : (blocks[i + 1].startVh - block.endVh) / 2;
      block.rampInVh = Math.min(DOCK_VH, before);
      block.rampOutVh = Math.min(DOCK_VH, after);
    });
    return blocks;
  }

  // ---------- Travelling between now and the festival ----------

  // The clock's reading at k (0 to 1) on the way from one moment to another, in either direction.
  // Running through weeks of days and nights would make the screen flash, which can trigger
  // seizures. So the sky sweeps through 12 to 36 hours at most, and the remaining whole days
  // are skipped one at a time. Skipping 24 hours changes the date but hardly moves the Sun.
  function spinTime(fromMs, toMs, k) {
    if (k <= 0) return fromMs;
    if (k >= 1) return toMs;
    const direction = toMs < fromMs ? -1 : 1;
    const distanceMs = Math.abs(toMs - fromMs);
    let skippedDays = Math.floor(distanceMs / DAY_MS);
    let sweepMs = distanceMs - skippedDays * DAY_MS;
    if (sweepMs < DAY_MS / 2 && skippedDays > 0) {
      sweepMs += DAY_MS;
      skippedDays -= 1;
    }
    const eased = smooth(k);
    const skippedSoFar = Math.min(skippedDays, Math.floor(eased * (skippedDays + 1)));
    return fromMs + direction * (sweepMs * eased + skippedSoFar * DAY_MS);
  }

  // ---------- The timeline ----------

  function build({ settings, events: inputEvents }) {
    const problems = [];
    const events = readEvents(inputEvents || [], problems);
    for (const problem of problems) console.warn(`Astrofest: ${problem}`);

    let startMs = parseIst(settings.timeline_start);
    let endMs = parseIst(settings.timeline_end);
    if (!(endMs > startMs)) {
      throw new Error("Astrofest: timeline_start and timeline_end must be dates, the start first");
    }
    // An event outside these settings stretches the timeline, so its card can still be reached.
    for (const event of events) {
      startMs = Math.min(startMs, event.startMs);
      endMs = Math.max(endMs, event.endMs);
    }

    const segments = makeSegments(startMs, endMs, events);
    const totalVh = segments[segments.length - 1].endVh;

    function timeAt(vh) {
      if (vh >= totalVh) return endMs;
      const at = Math.max(vh, 0);
      const segment = segments.find((s) => at < s.endVh);
      const share = (at - segment.startVh) / (segment.endVh - segment.startVh);
      return segment.startMs + share * (segment.endMs - segment.startMs);
    }

    function vhAt(ms) {
      if (ms >= endMs) return totalVh;
      const at = Math.max(ms, startMs);
      const segment = segments.find((s) => at < s.endMs);
      const share = (at - segment.startMs) / (segment.endMs - segment.startMs);
      return segment.startVh + share * (segment.endVh - segment.startVh);
    }

    // A day that the timeline only touches after midnight does not get a button of its own.
    const days = daysBetween(startMs, endMs)
      .filter((midnight, i) => i === 0 || atTime(midnight, SUNRISE[0]) < endMs)
      .map((midnight, i) => ({
        number: i + 1,
        startMs: midnight,
        vh: vhAt(atTime(midnight, SUNRISE[0])),
        label: formatShortDate(midnight),
      }));

    assignLanes(events);
    for (const event of events) {
      event.startVh = vhAt(event.startMs);
      event.endVh = vhAt(event.endMs);
      event.focusVh = event.startVh + cardBands(event.endVh - event.startVh).focusVh;
      const dayNumber = (istMidnight(event.startMs) - days[0].startMs) / DAY_MS + 1;
      event.day = Math.min(dayNumber, days.length);
    }

    // The cards to show here. enter: 0 = just arriving, 1 = sharp. exit: 0 = sharp, 1 = gone.
    function cardsAt(vh) {
      const ms = timeAt(vh);
      return events
        .filter((event) => event.startMs <= ms && ms < event.endMs)
        .map((event) => {
          const { enterVh, exitVh } = cardBands(event.endVh - event.startVh);
          return {
            event,
            enter: clamp((vh - event.startVh) / enterVh, 0, 1),
            exit: clamp((vh - (event.endVh - exitVh)) / exitVh, 0, 1),
          };
        });
    }

    const dockBlocks = makeDockBlocks(events, totalVh);

    // 0 = clock large in the centre, 1 = clock small at the top, out of the way of the cards.
    function dockAt(vh) {
      const at = clamp(vh, 0, totalVh);
      let dock = 0;
      for (const block of dockBlocks) {
        if (at < block.startVh) {
          dock = Math.max(dock, 1 - smooth((block.startVh - at) / block.rampInVh));
        } else if (at > block.endVh) {
          dock = Math.max(dock, 1 - smooth((at - block.endVh) / block.rampOutVh));
        } else {
          return 1;
        }
      }
      return dock;
    }

    // Strength of the star trails. Only at night, when the hours fly past.
    function trailsAt(vh) {
      const night = segments.find((s) => s.kind === "overnight" && s.startVh < vh && vh < s.endVh);
      if (!night) return 0;
      const rampVh = Math.min(TRAIL_RAMP_VH, (night.endVh - night.startVh) / 2);
      return smooth(Math.min(vh - night.startVh, night.endVh - vh) / rampVh);
    }

    // The whole page: live sky, spin to the festival, festival, spin back, live sky.
    // Each value is where that part starts. The live sky at the top runs from 0 to spinInVh.
    const page = {};
    page.spinInVh = LIVE_HOLD_VH;
    page.festVh = page.spinInVh + SPIN_VH;
    page.spinOutVh = page.festVh + totalVh;
    page.outroVh = page.spinOutVh + SPIN_VH;
    page.totalVh = page.outroVh + OUTRO_HOLD_VH;

    function pageAt(vh, liveMs) {
      const at = clamp(vh, 0, page.totalVh);
      if (at < page.spinInVh) {
        return { phase: "live", k: at / LIVE_HOLD_VH, time: liveMs, festVh: 0 };
      }
      if (at < page.festVh) {
        const k = (at - page.spinInVh) / SPIN_VH;
        return { phase: "spin-in", k, time: spinTime(liveMs, startMs, k), festVh: 0 };
      }
      if (at < page.spinOutVh) {
        const festVh = Math.min(at - page.festVh, totalVh);
        return { phase: "fest", k: festVh / totalVh, time: timeAt(festVh), festVh };
      }
      if (at < page.outroVh) {
        const k = (at - page.spinOutVh) / SPIN_VH;
        return { phase: "spin-out", k, time: spinTime(endMs, liveMs, k), festVh: totalVh };
      }
      return { phase: "outro", k: (at - page.outroVh) / OUTRO_HOLD_VH, time: liveMs, festVh: totalVh };
    }

    return {
      segments, totalVh, startMs, endMs, events, days, problems,
      timeAt, vhAt, cardsAt, dockAt, trailsAt, page, pageAt,
    };
  }

  const AstrofestTimeline = {
    build, spinTime, cardBands, parseIst, formatClock, formatDate, countdown,
  };

  if (typeof module === "object" && module.exports) module.exports = AstrofestTimeline;
  else globalThis.AstrofestTimeline = AstrofestTimeline;
})();

/*
  Astrofest sky: draws the real sky over IISc Bengaluru on a canvas, for any moment.

  - Positions come from astronomy-engine (assets/js/vendor) and are computed live, every frame.
  - Everything except twinkling and meteors depends only on the time and the canvas size,
    so scrolling backwards shows exactly the same pictures as scrolling forwards.
  - Star data: assets/data/astrofest-sky.json, made by _tools/build-sky-data.js.
  - Test the astronomy with: node _tools/test-sky.js

  Parts: 1 astronomy, 2 colours, 3 projection, 4 the line under the clock,
         5 scenery and sprites, 6 the view that main.js uses.
*/
(function () {
  'use strict';

  const OBSERVER = { lat: 13.0219, lon: 77.5671, elev: 920 };

  // ---------- Settings ----------

  const CENTRE_ALT = 35;            // altitude in the middle of the picture, degrees
  const LANDSCAPE_UNITS = 4.4;      // projection units across a wide screen: the whole sky, east to west
  const PORTRAIT_UNITS = 2.2;       // projection units down a tall screen
  const MIN_UNITS_DOWN = 1.5;       // very wide, short windows: keep the horizon on screen
  const STARS_FROM = -4;            // Sun altitude at which the first stars show...
  const STARS_ALL = -16;            // ...and at which the faintest do
  const TRAIL_MINUTES = 38;
  const MAX_PIXELS = 3.4e6;         // enough to look sharp, few enough for a laptop without a graphics card
  const TRAIL_STEPS = 4;
  const TRAIL_FAINTEST = 4.4;
  const METEOR_EVERY_MS = 7000;
  const STARS_IN_SMALL = 420;       // stars in a small picture, brightest first

  // The brief's sky colours by Sun altitude.
  const SKY_STOPS = [
    [-18, '#0A1322', '#12213A', '#1B2F4A'],
    [-12, '#0F1C31', '#1B2F4A', '#2B4A63'],
    [-6, '#1B2F4A', '#5B4461', '#C85878'],
    [0, '#2B4F62', '#C85878', '#EDB268'],
    [6, '#2B6D70', '#C18F6B', '#EDB268'],
    [15, '#2B6D70', '#5D9B83', '#E3C9A0'],
    [35, '#2B6D70', '#3F8179', '#5D9B83']
  ];

  const DEG = Math.PI / 180;
  const HOUR_MS = 3600e3;
  const IST_MS = 5.5 * HOUR_MS;

  const clamp = (x, low, high) => Math.min(high, Math.max(low, x));
  const mix = (a, b, t) => a + (b - a) * t;
  // 0 below `from`, 1 above `to`, smooth in between. Also works with from > to.
  function ramp(from, to, x) {
    const t = clamp((x - from) / (to - from), 0, 1);
    return t * t * (3 - 2 * t);
  }

  // ---------- 1. Astronomy ----------

  let engine = null;
  let observer = null;
  function astronomy() {
    if (!engine) {
      engine = globalThis.Astronomy ||
        (typeof require === 'function' ? require('../vendor/astronomy.browser.min.js') : null);
      if (!engine || !engine.Observer) engine = globalThis.Astronomy;
      observer = new engine.Observer(OBSERVER.lat, OBSERVER.lon, OBSERVER.elev);
    }
    return engine;
  }

  function bodyAltAz(body, time) {
    const A = astronomy();
    const equator = A.Equator(body, time, observer, true, true);
    const horizon = A.Horizon(time, observer, equator.ra, equator.dec, 'normal');
    return { alt: horizon.altitude, az: horizon.azimuth };
  }

  const PLANETS = ['Mercury', 'Venus', 'Mars', 'Jupiter', 'Saturn'];

  function ephemeris(ms) {
    const A = astronomy();
    const time = A.MakeTime(new Date(ms));
    const result = { sun: bodyAltAz('Sun', time), moon: bodyAltAz('Moon', time) };
    result.moon.lit = A.Illumination('Moon', time).phase_fraction;
    PLANETS.forEach((name) => { result[name.toLowerCase()] = bodyAltAz(name, time); });
    return result;
  }

  function sunAltitude(ms) {
    return bodyAltAz('Sun', astronomy().MakeTime(new Date(ms))).alt;
  }

  // Sunrise, sunset and how much of the Moon is lit at 9 PM, for the day in India that contains `ms`.
  function dayFacts(ms) {
    const A = astronomy();
    const midnight = Math.floor((ms + IST_MS) / (24 * HOUR_MS)) * 24 * HOUR_MS - IST_MS;
    const find = (direction) => A.SearchRiseSet('Sun', observer, direction, A.MakeTime(new Date(midnight)), 1).date.getTime();
    return { midnight, sunrise: find(1), sunset: find(-1), moonLit: ephemeris(midnight + 21 * HOUR_MS).moon.lit };
  }

  // Turns J2000 star directions into local ones: x = north, y = west, z = up.
  function starRotation(ms) {
    const A = astronomy();
    return A.Rotation_EQJ_HOR(A.MakeTime(new Date(ms)), observer).rot;
  }

  function unitVector(raDeg, decDeg) {
    const cosDec = Math.cos(decDeg * DEG);
    return [cosDec * Math.cos(raDeg * DEG), cosDec * Math.sin(raDeg * DEG), Math.sin(decDeg * DEG)];
  }

  // How much the air lifts an object near the horizon, in degrees (Saemundsson's formula).
  function refraction(trueAlt) {
    const alt = Math.max(trueAlt, -1);
    return 1.02 / 60 / Math.tan((alt + 10.3 / (alt + 5.11)) * DEG);
  }

  function starAltAz(raDeg, decDeg, ms) {
    const v = unitVector(raDeg, decDeg);
    const r = starRotation(ms);
    const north = r[0][0] * v[0] + r[1][0] * v[1] + r[2][0] * v[2];
    const west = r[0][1] * v[0] + r[1][1] * v[1] + r[2][1] * v[2];
    const up = r[0][2] * v[0] + r[1][2] * v[1] + r[2][2] * v[2];
    const alt = Math.asin(clamp(up, -1, 1)) / DEG;
    return {
      alt: alt > -1 ? alt + refraction(alt) : alt,
      az: (Math.atan2(-west, north) / DEG + 360) % 360
    };
  }

  // ---------- 2. Colours ----------

  // Blending happens in OKLab, where halfway between two colours looks like halfway. Plain RGB turns grey.
  function hexToLab(hex) {
    const channel = (i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const r = channel(1);
    const g = channel(3);
    const b = channel(5);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    ];
  }

  function labToRgb(lab) {
    const l = Math.pow(lab[0] + 0.3963377774 * lab[1] + 0.2158037573 * lab[2], 3);
    const m = Math.pow(lab[0] - 0.1055613458 * lab[1] - 0.0638541728 * lab[2], 3);
    const s = Math.pow(lab[0] - 0.0894841775 * lab[1] - 1.2914855480 * lab[2], 3);
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    ].map((c) => {
      const x = clamp(c, 0, 1);
      return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055));
    });
  }

  const mixLab = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
  const rgb = (parts) => 'rgb(' + parts.join(',') + ')';
  const rgba = (rgb, alpha) => 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',' + (+alpha.toFixed(4)) + ')';
  const labHex = (lab) => '#' + labToRgb(lab).map((c) => c.toString(16).padStart(2, '0')).join('');
  const labRgba = (lab, alpha) => rgba(labToRgb(lab), alpha);

  const SKY_LAB = SKY_STOPS.map(([alt, ...colours]) => ({ alt, colours: colours.map(hexToLab) }));

  // Picks from a list of {alt, colours} by Sun altitude.
  function coloursAt(stops, sunAlt) {
    if (sunAlt <= stops[0].alt) return stops[0].colours;
    for (let i = 1; i < stops.length; i++) {
      if (sunAlt <= stops[i].alt) {
        const t = (sunAlt - stops[i - 1].alt) / (stops[i].alt - stops[i - 1].alt);
        return stops[i].colours.map((lab, n) => mixLab(stops[i - 1].colours[n], lab, t));
      }
    }
    return stops[stops.length - 1].colours;
  }

  function skyColors(sunAlt) {
    const [top, middle, horizon] = coloursAt(SKY_LAB, sunAlt).map(labHex);
    return { top, middle, horizon };
  }

  // ---------- 3. Projection ----------

  // Stereographic, like a wide photograph: r = 2 tan(angle / 2). Looking south, east is on the left.
  const SIN_CENTRE = Math.sin(CENTRE_ALT * DEG);
  const COS_CENTRE = Math.cos(CENTRE_ALT * DEG);

  // Direction (north, west, up) to projection units, for a camera facing azimuth camAz.
  function projectVector(north, west, up, sinCam, cosCam, out) {
    const ahead = north * cosCam - west * sinCam;
    const right = -north * sinCam - west * cosCam;
    const depth = ahead * COS_CENTRE + up * SIN_CENTRE;
    const scale = 2 / Math.max(0.05, 1 + depth);
    out[0] = right * scale;
    out[1] = (up * COS_CENTRE - ahead * SIN_CENTRE) * scale;
    out[2] = depth;
    return out;
  }

  function project(alt, az, camAz) {
    const cosAlt = Math.cos(alt * DEG);
    const point = projectVector(
      cosAlt * Math.cos(az * DEG), -cosAlt * Math.sin(az * DEG), Math.sin(alt * DEG),
      Math.sin(camAz * DEG), Math.cos(camAz * DEG), [0, 0, 0]);
    return { x: point[0], y: point[1], depth: point[2] };
  }

  const BETELGEUSE = [88.793, 7.407];
  const ALNILAM = [84.053, -1.202];

  // Tall screens show about 55 degrees of sky, so the camera turns: after the Sun by day, towards
  // Orion or else the Moon at night. Directions are added as arrows, with a constant pull to the
  // south, so the result always changes smoothly and never flips.
  function followAzimuth(ms, sky) {
    const orion = starAltAz(ALNILAM[0], ALNILAM[1], ms);
    const day = ramp(-36, 0, sky.sun.alt); // slow, so that dusk does not become a swing
    const orionPull = (1 - day) * ramp(0, 25, orion.alt);
    const moonPull = (1 - day) * ramp(0, 25, sky.moon.alt) * (1 - 0.75 * ramp(0, 25, orion.alt));
    let east = 0;
    let north = -0.28;
    [[sky.sun, day], [orion, orionPull], [sky.moon, moonPull]].forEach(([target, pull]) => {
      const flat = Math.cos(target.alt * DEG) * pull;
      east += flat * Math.sin(target.az * DEG);
      north += flat * Math.cos(target.az * DEG);
    });
    return clamp((Math.atan2(east, north) / DEG + 360) % 360, 80, 280);
  }

  // Size and camera for a canvas. Between tall and wide screens, both rules blend.
  function frameFor(width, height) {
    const wide = ramp(0.8, 1.5, width / height);
    const scale = mix(height / PORTRAIT_UNITS, width / LANDSCAPE_UNITS, wide);
    return { wide, scale: Math.min(scale, height / MIN_UNITS_DOWN) };
  }

  // ---------- 4. The line under the clock ----------

  function compass(az) {
    return ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(az / 45) % 8];
  }

  function place(object) {
    if (object.alt > 70) return 'almost overhead';
    if (object.alt > 45) return 'high in the ' + compass(object.az);
    if (object.alt > 20) return 'in the ' + compass(object.az);
    return 'low in the ' + compass(object.az);
  }

  function describe(ms) {
    const A = astronomy();
    const sun = bodyAltAz('Sun', A.MakeTime(new Date(ms)));
    const hour = ((ms + IST_MS) / HOUR_MS) % 24;
    const morning = hour < 12;

    // The disc touches the horizon at about 0, with refraction included.
    if (Math.abs(sun.alt) < 1.1) return morning ? 'Sunrise' : 'Sunset';
    if (sun.alt > 0) {
      if (sun.alt < 9) return 'Golden hour';
      if (hour > 11.5 && hour < 13.25) return 'Midday. The Sun is ' + Math.round(sun.alt) + '° up';
      return (morning ? 'Morning' : 'Afternoon') + '. The Sun is ' + place(sun);
    }
    if (sun.alt > -6) return morning ? 'Dawn' : 'Dusk';

    const sky = ephemeris(ms);
    if (sun.alt > -14) {
      const first = [['Venus', sky.venus], ['Jupiter', sky.jupiter], ['Saturn', sky.saturn]].find(([, planet]) => planet.alt > 8);
      const intro = morning ? 'First light' : 'Twilight';
      return first ? intro + '. ' + first[0] + ' is ' + place(first[1]) : intro;
    }
    const sights = [
      ['Orion', starAltAz(ALNILAM[0], ALNILAM[1], ms)],
      ['Leo', starAltAz(152.093, 11.967, ms)],
      ['Scorpius', starAltAz(247.352, -26.432, ms)],
      ['The Moon', sky.moon],
      ['Jupiter', sky.jupiter]
    ];
    const best = sights.find(([, object]) => object.alt > 30) || sights.find(([, object]) => object.alt > 8);
    return best ? 'Night. ' + best[0] + ' is ' + place(best[1]) : 'Night';
  }

  // ---------- 5. Scenery and sprites ----------

  // Repeatable "random" numbers, so the trees and clouds are the same on every visit.
  function seeded(seed) {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6D2B79F5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function newCanvas(width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    return canvas;
  }

  // All scenery is measured in degrees on the sky: x along the horizon, y up from it.
  const BUILDING_AZ = 211;
  const PERSON_AZ = 150;
  const CLEARINGS = [112, 248]; // where the Sun rises and sets in mid January: no tall trees here

  // On wide screens the horizon curves up at the sides. Things that stand on it lean with it,
  // but only by this share, because a truly upright building looks as if it is falling over.
  const LEAN = { tree: 0.6, building: 0.1, person: 0.3 };

  // Land in front of the horizon, nearer and darker. Altitudes are below the horizon.
  const RIDGES = [
    { alt: -4.6, wave: 1, shade: 0.24, seed: 3 },
    { alt: -12, wave: 2.1, shade: 0.5, seed: 8 }
  ];
  // Lamps along the campus paths: [azimuth, altitude].
  const LAMPS = [[128, -2.4], [139, -2.7], [163, -2.5], [172, -1.9], [181, -2.3], [192, -1.8], [199, -2.5], [224, -2.4], [233, -2], [243, -2.6]];

  // Gentle rises in the ground, in degrees above the true horizon. Kept low, because the Sun and
  // Moon must be seen to rise and set where they really do.
  function groundRise(az) {
    return 0.35 + 0.3 * Math.sin(az * 0.07 + 1) + 0.22 * Math.sin(az * 0.19 + 2.1);
  }

  // The silhouettes are painted once on a sheet and then stamped wherever they are needed. That is
  // many times faster than drawing every leaf again for every frame. Boxes are in degrees: the
  // place on the sheet, the size, and where in the box the foot stands.
  const CELL = { w: 8.8, h: 5.4, footX: 4.4, footY: 4.9 };
  const SHAPE_HEIGHT = 4;
  const TREE_SHAPES = [
    ['rain', 3], ['rain', 14], ['rain', 15], ['rain', 92], ['rain', 65], ['rain', 35],
    ['oak', 8], ['oak', 97], ['oak', 93], ['palm', 23], ['palm', 84], ['palm', 62]
  ].map(([kind, seed], i) => ({ ...CELL, x: (i % 6) * CELL.w, y: Math.floor(i / 6) * CELL.h, kind, seed, height: SHAPE_HEIGHT }));
  const BUILDING_BOX = { x: 0, y: 2 * CELL.h, w: 26, h: 19, footX: 13, footY: 14.6 };
  const PERSON_BOX = { x: 28, y: 2 * CELL.h, w: 8, h: 8, footX: 4, footY: 7 };
  const PERSON_SIZE = 1.5;
  const SHEET = { w: 6 * CELL.w, h: 2 * CELL.h + BUILDING_BOX.h };

  const TREES = (() => {
    const random = seeded(2027);
    const trees = [];
    const plant = (az, kind, height, far) => {
      const shapes = TREE_SHAPES.filter((shape) => shape.kind === kind);
      trees.push({ az, height, far, shape: shapes[Math.floor(random() * shapes.length)], flip: random() < 0.5 });
    };
    for (let az = 0; az < 360; az += 1.5 + random() * 2.6) {
      if (Math.abs(az - BUILDING_AZ) < 15.5 || Math.abs(az - PERSON_AZ) < 6.5) continue;
      const pick = random();
      const kind = pick < 0.62 ? 'rain' : pick < 0.86 ? 'oak' : 'palm';
      let height = kind === 'rain' ? 1.9 + random() * 1.7 : kind === 'oak' ? 2.4 + random() * 1.6 : 2.9 + random() * 1.3;
      if (CLEARINGS.some((clearing) => Math.abs(az - clearing) < 8)) height *= 0.3;
      plant(az, kind, height, false);
    }
    for (let az = 0; az < 360; az += 0.9 + random() * 0.8) {
      const open = CLEARINGS.some((clearing) => Math.abs(az - clearing) < 8);
      plant(az, 'rain', (1.2 + random() * 0.9) * (open ? 0.45 : 1), true);
    }
    // Two rain trees in front of the building's wings tie it to the ground.
    plant(BUILDING_AZ - 12.6, 'rain', 3.1, false);
    plant(BUILDING_AZ + 13.4, 'rain', 3.5, false);
    return trees;
  })();

  function blob(ctx, x, y, rx, ry) {
    ctx.moveTo(x + rx, y);
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  }

  // Draws one tree of the given height with its foot at 0,0 and y pointing down (canvas style).
  function drawTree(ctx, tree) {
    const random = seeded(tree.seed);
    const h = tree.height;
    ctx.beginPath();
    if (tree.kind === 'palm') {
      const lean = (random() - 0.5) * 0.5;
      ctx.moveTo(-0.07, 0.3);
      ctx.quadraticCurveTo(lean * 0.2 - 0.05, -h * 0.5, lean - 0.03, -h * 0.84);
      ctx.lineTo(lean + 0.03, -h * 0.84);
      ctx.quadraticCurveTo(lean * 0.2 + 0.07, -h * 0.5, 0.09, 0.3);
      for (let i = 0; i < 10; i++) {
        const angle = -Math.PI * (0.02 + 0.96 * (i + random() * 0.6) / 10);
        const reach = h * (0.26 + random() * 0.09);
        const tipX = lean + Math.cos(angle) * reach;
        const tipY = -h * 0.84 + Math.sin(angle) * reach * 0.62 + reach * 0.34;
        const bendX = lean + Math.cos(angle) * reach * 0.6;
        const bendY = -h * 0.84 + Math.sin(angle) * reach * 0.85;
        ctx.moveTo(lean, -h * 0.84);
        ctx.quadraticCurveTo(bendX, bendY - 0.09, tipX, tipY);
        ctx.quadraticCurveTo(bendX, bendY + 0.1, lean, -h * 0.82);
      }
    } else if (tree.kind === 'oak') { // silver oak: tall, narrow, ragged
      ctx.rect(-0.06, -h * 0.4, 0.12, h * 0.4 + 0.3);
      for (let i = 0; i < 15; i++) {
        const t = i / 14;
        const wide = h * 0.17 * Math.sin(Math.PI * (0.16 + 0.8 * t)) + 0.06;
        blob(ctx, (random() - 0.5) * wide * 1.3, -h * (0.24 + 0.7 * t), wide * (0.6 + random() * 0.5), h * 0.065 * (0.8 + random() * 0.6));
      }
    } else { // rain tree: a wide umbrella
      const wide = h * (0.62 + random() * 0.22);
      ctx.moveTo(-0.13, 0.3);
      ctx.quadraticCurveTo(-0.04, -h * 0.3, -wide * 0.36, -h * 0.6);
      ctx.lineTo(wide * 0.36, -h * 0.6);
      ctx.quadraticCurveTo(0.05, -h * 0.3, 0.13, 0.3);
      for (let i = 0; i < 19; i++) {
        const t = (i + 0.5) / 19 * 2 - 1;
        const dome = Math.sqrt(1 - t * t);
        blob(ctx, t * wide * 0.9, -h * (0.52 + 0.34 * dome * (0.75 + random() * 0.35)),
          wide * (0.13 + random() * 0.09), h * (0.09 + random() * 0.055));
      }
      blob(ctx, 0, -h * 0.63, wide * 0.8, h * 0.14);
    }
    ctx.fill();
  }

  // IISc's main building, simplified: long arcaded wings and a tall square tower with a stepped top.
  // Parts are [x, y, width, height] in degrees, measured up from the ground.
  const WINGS = [
    [-12, 0, 24, 3.1], [-12.25, 3.1, 24.5, 0.22],
    [-12.3, 0, 3, 3.9], [-12.5, 3.9, 3.4, 0.22], [9.3, 0, 3, 3.9], [9.1, 3.9, 3.4, 0.22],
    [-4, 0, 8, 4.3], [-4.25, 4.3, 8.5, 0.24], [-3.2, 4.5, 6.4, 0.45]
  ];
  const TOWER = [
    [-1.55, 4, 3.1, 6.3], [-1.85, 10.1, 3.7, 0.32], [-1.3, 10.4, 2.6, 1.5], [-1.5, 11.8, 3, 0.24],
    [-0.95, 12, 1.9, 0.75], [-0.55, 12.7, 1.1, 0.5], [-0.07, 13.1, 0.14, 1.1]
  ];
  // Windows: [x, y, width, height, hour when it goes dark (24 = midnight)].
  const WINDOWS = (() => {
    const random = seeded(1909);
    const list = [];
    const row = (from, to, step, y, w, h) => {
      for (let x = from; x <= to; x += step) {
        if (random() < 0.8) list.push([x - w / 2, y, w, h, random() < 0.35 ? 21.5 + random() * 5 : 32]);
      }
    };
    [-1, 1].forEach((side) => {
      const at = (a, b, y, w, h) => (side < 0 ? row(-b, -a, 0.86, y, w, h) : row(a, b, 0.86, y, w, h));
      at(4.7, 9, 0.45, 0.42, 0.85);
      at(4.7, 9, 1.95, 0.3, 0.5);
    });
    row(-3, 3, 1, 0.5, 0.5, 1.1);
    row(-3, 3, 1, 2.5, 0.36, 0.7);
    row(-0.7, 0.7, 0.7, 5.6, 0.26, 0.7);
    row(-0.7, 0.7, 0.7, 7.7, 0.26, 0.7);
    row(-0.45, 0.45, 0.9, 10.7, 0.34, 0.8);
    return list;
  })();

  function drawBuilding(ctx) {
    ctx.beginPath();
    // Ground-floor walls reach below the ground line, because the ground slopes a little here.
    WINGS.concat(TOWER).forEach(([x, y, w, h]) => ctx.rect(x, -y - h, w, h + (y === 0 ? 4 : 0)));
    ctx.fill();
  }

  // A person looking up beside a telescope on its tripod.
  function drawObserver(ctx) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const line = (width, points) => {
      ctx.lineWidth = width;
      ctx.beginPath();
      points.forEach(([x, y], i) => (i ? ctx.lineTo(x, -y) : ctx.moveTo(x, -y)));
      ctx.stroke();
    };
    // Person
    line(0.36, [[-1.75, -0.4], [-1.68, 1.05], [-1.5, 2]]);
    line(0.36, [[-1.15, -0.4], [-1.28, 1.05], [-1.42, 2]]);
    line(0.66, [[-1.45, 2.05], [-1.5, 3.05]]);
    line(0.23, [[-1.3, 3.1], [-0.85, 2.55], [-0.42, 2.72]]);
    line(0.23, [[-1.72, 3.05], [-1.9, 2.4], [-1.72, 1.85]]);
    ctx.beginPath();
    blob(ctx, -1.46, -3.86, 0.33, 0.37);
    ctx.fill();
    // Telescope, pointing up to the left, eyepiece towards the person
    line(0.15, [[0.7, 2.1], [0.05, -0.4]]);
    line(0.15, [[0.7, 2.1], [1.5, -0.4]]);
    line(0.15, [[0.7, 2.1], [0.78, -0.4]]);
    line(0.5, [[-0.02, 2.35], [1.5, 3.68]]);
    line(0.62, [[1.62, 3.79], [1.86, 4]]);
    line(0.2, [[-0.05, 2.32], [-0.36, 2.5]]);
    line(0.17, [[0.6, 3.28], [1.12, 3.72]]);
  }

  function silhouetteSheet(density) {
    const canvas = newCanvas(SHEET.w * density, SHEET.h * density);
    const ctx = canvas.getContext('2d');
    const standIn = (box, size) => ctx.setTransform(size * density, 0, 0, size * density,
      (box.x + box.footX) * density, (box.y + box.footY) * density);
    TREE_SHAPES.forEach((shape) => { standIn(shape, 1); drawTree(ctx, shape); });
    standIn(BUILDING_BOX, 1);
    drawBuilding(ctx);
    standIn(PERSON_BOX, PERSON_SIZE);
    drawObserver(ctx);
    return canvas;
  }

  // A soft round sprite. `core` is the share of the radius that is solid.
  function glowSprite(rgb, core, size) {
    const canvas = newCanvas(size, size);
    const ctx = canvas.getContext('2d');
    const half = size / 2;
    const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
    gradient.addColorStop(0, rgba(rgb, 1));
    if (core > 0) gradient.addColorStop(core, rgba(rgb, 1));
    for (let i = 1; i <= 8; i++) {
      const t = i / 8;
      gradient.addColorStop(core + (1 - core) * t, rgba(rgb, Math.pow(1 - t, core > 0.3 ? 1.2 : 2.6)));
    }
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
    return canvas;
  }

  // Star colours from blue-white to orange, by colour index (B-V).
  const STAR_TINTS = [
    [-0.4, [176, 200, 255]], [0, [206, 220, 255]], [0.3, [238, 242, 255]],
    [0.6, [255, 248, 236]], [1, [255, 228, 194]], [1.4, [255, 204, 158]]
  ];
  function tintIndex(bv) {
    let best = 0;
    STAR_TINTS.forEach(([value], i) => { if (Math.abs(value - bv) < Math.abs(STAR_TINTS[best][0] - bv)) best = i; });
    return best;
  }

  // Wispy clouds from layered noise, as white shapes with soft alpha. Coloured later.
  function cloudSprite(seed, width, height) {
    const random = seeded(seed);
    const GRID = 64;
    const lattice = Float32Array.from({ length: GRID * GRID }, random);
    const noise = (x, y) => {
      const xi = Math.floor(x);
      const yi = Math.floor(y);
      const fx = x - xi;
      const fy = y - yi;
      const sx = fx * fx * (3 - 2 * fx);
      const sy = fy * fy * (3 - 2 * fy);
      const at = (i, j) => lattice[((j % GRID) + GRID) % GRID * GRID + ((i % GRID) + GRID) % GRID];
      return mix(mix(at(xi, yi), at(xi + 1, yi), sx), mix(at(xi, yi + 1), at(xi + 1, yi + 1), sx), sy);
    };
    const canvas = newCanvas(width, height);
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(canvas.width, canvas.height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const u = x / width;
        const v = y / height;
        // Stretched sideways and slightly slanted, like cirrus.
        const nx = u * 5 + v * 1.4;
        const ny = v * 4.4 - u * 0.7;
        let value = 0;
        let strength = 0.5;
        let detail = 1;
        for (let octave = 0; octave < 5; octave++) {
          value += strength * noise(nx * detail + octave * 9, ny * detail * 1.7 + octave * 5);
          strength *= 0.52;
          detail *= 2.05;
        }
        const edge = Math.pow(Math.sin(Math.PI * u), 0.9) * Math.pow(Math.sin(Math.PI * v), 1.3);
        const alpha = ramp(0.36, 0.95, value * (0.55 + 0.62 * edge)) * ramp(0, 0.35, edge);
        const p = 4 * (y * canvas.width + x);
        image.data[p] = image.data[p + 1] = image.data[p + 2] = 255;
        image.data[p + 3] = 255 * alpha;
      }
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  }

  // Slow to make, so every view shares the same three.
  let madeClouds = null;
  function cloudShapes() {
    if (!madeClouds) madeClouds = [71, 5, 23].map((seed) => cloudSprite(seed, 420, 140));
    return madeClouds;
  }

  // x, y: position as a share of the picture; size: width as a share of it; speed: widths per hour.
  const CLOUDS = [
    { sprite: 0, x: 0.08, y: 0.36, size: 0.62, speed: 0.021, alpha: 1 },
    { sprite: 1, x: 0.56, y: 0.5, size: 0.5, speed: 0.027, alpha: 0.9 },
    { sprite: 2, x: 0.9, y: 0.24, size: 0.7, speed: 0.016, alpha: 0.75 },
    { sprite: 0, x: 1.3, y: 0.56, size: 0.42, speed: 0.031, alpha: 0.8 },
    { sprite: 1, x: 1.55, y: 0.14, size: 0.56, speed: 0.013, alpha: 0.6 }
  ];
  const CLOUD_SPAN = 1.9; // clouds re-enter after this many picture widths, well off screen

  // [Sun altitude, lit underside, upper side]. Pink and amber when the Sun is low.
  const CLOUD_LAB = [
    [-18, '#22344F', '#182741'], [-8, '#5B4461', '#2B3B57'], [-4, '#C85878', '#5B4461'],
    [0, '#F0A070', '#C85878'], [5, '#F7CC96', '#D9967F'], [14, '#FBEBD3', '#D8DCD2'], [30, '#F4F8F4', '#D5E4DF']
  ].map(([alt, ...colours]) => ({ alt, colours: colours.map(hexToLab) }));

  // The Moon's face: pale, with its dark seas roughly where they are.
  function moonSprite(size) {
    const canvas = newCanvas(size, size);
    const ctx = canvas.getContext('2d');
    const r = size / 2;
    ctx.translate(r, r);
    ctx.scale(r, r);
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.clip();
    const base = ctx.createRadialGradient(0, 0, 0.2, 0, 0, 1);
    base.addColorStop(0, '#FBF7EC');
    base.addColorStop(1, '#E4DFD0');
    ctx.fillStyle = base;
    ctx.fillRect(-1, -1, 2, 2);
    [[-0.35, -0.42, 0.34, 0.26], [0.22, -0.38, 0.24, 0.2], [0.42, -0.08, 0.27, 0.22], [0.68, -0.28, 0.12, 0.15],
      [-0.55, 0.02, 0.3, 0.4], [-0.2, 0.42, 0.26, 0.18], [0.55, 0.2, 0.2, 0.18], [-0.45, 0.48, 0.14, 0.14]]
      .forEach(([x, y, rx, ry]) => {
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(rx, ry);
        const sea = ctx.createRadialGradient(0, 0, 0.2, 0, 0, 1.15);
        sea.addColorStop(0, 'rgba(124,126,134,.5)');
        sea.addColorStop(1, 'rgba(124,126,134,0)');
        ctx.fillStyle = sea;
        ctx.beginPath();
        ctx.arc(0, 0, 1.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });
    return canvas;
  }

  // ---------- 6. The view ----------

  const PLANET_LOOK = {
    Mercury: { size: 2, rgb: [226, 216, 204], from: -5 },
    Venus: { size: 3.5, rgb: [255, 251, 236], from: 1 },
    Mars: { size: 2.5, rgb: [255, 176, 128], from: -5 },
    Jupiter: { size: 3.2, rgb: [255, 240, 214], from: -2 },
    Saturn: { size: 2.5, rgb: [246, 224, 172], from: -5 }
  };
  const LABEL_FONT = '13px "Hanken Grotesk", system-ui, sans-serif';
  const TRAIL_WIDTHS = [2, 1.4, 0.9];

  // In this projection the horizon is a circle and the zenith a point inside it (projection units).
  const ZENITH_Y = 2 * Math.tan((90 - CENTRE_ALT) / 2 * DEG);
  const HORIZON_LOW = -2 * Math.tan(CENTRE_ALT / 2 * DEG);
  const HORIZON_HIGH = 2 * Math.tan((180 - CENTRE_ALT) / 2 * DEG);
  const HORIZON_Y = (HORIZON_LOW + HORIZON_HIGH) / 2;
  const HORIZON_R = (HORIZON_HIGH - HORIZON_LOW) / 2;
  const TOP_R = 2.2; // radius of the area around and above the zenith that has the plain top colour

  function create(canvas, options) {
    const ctx = canvas.getContext('2d', { alpha: false });
    const calm = Boolean(options && options.reducedMotion);
    // The schedule's small pictures: no names or lines, and only the brighter stars, drawn finer.
    const small = Boolean(options && options.small);

    let width = 1;
    let height = 1;
    let dpr = 1;
    let frame = frameFor(1, 1);
    let stars = null;

    const point = [0, 0, 0];
    // One column per star colour: a halo of 64 by 64 pixels on top, a dot of 32 by 32 below it.
    const starSheet = newCanvas(STAR_TINTS.length * 64, 96);
    STAR_TINTS.forEach(([, rgb], i) => {
      const sheet = starSheet.getContext('2d');
      sheet.drawImage(glowSprite(rgb, 0, 64), i * 64, 0);
      sheet.drawImage(glowSprite(rgb, 0.42, 32), i * 64, 64);
    });
    const whiteGlow = glowSprite([236, 240, 250], 0, 128);
    const lampGlow = glowSprite([255, 200, 124], 0.08, 64);
    const planetDots = {};
    Object.keys(PLANET_LOOK).forEach((name) => { planetDots[name] = glowSprite(PLANET_LOOK[name].rgb, 0.5, 48); });
    const moonFace = moonSprite(128);
    const clouds = cloudShapes().map((shape) => {
      return { shape, tinted: newCanvas(420, 140), key: null };
    });
    // The landscape in three tones. Far trees are small, so they get a smaller sheet.
    const land = { far: { detail: 0.45 }, wall: { detail: 1 }, near: { detail: 1 } };
    let landKey = '';     // which light the sheets are coloured for
    let scenery = null;   // where everything stands, for one direction of the camera

    let quality = 1;      // share of the full resolution. Lowered on devices that cannot keep up.
    let slowness = 0;
    let lastRender = null;

    if (options && options.data) setData(options.data);

    // ----- Star data -----

    function setData(data) {
      if (!data || !data.stars) { stars = null; return; }
      const count = data.stars.length;
      const random = seeded(88);
      stars = {
        count,
        vectors: new Float32Array(count * 3),
        size: new Float32Array(count),
        from: new Float32Array(count),
        tint: new Uint8Array(count),
        phase: new Float32Array(count),
        rate: new Float32Array(count),
        bright: 0,       // stars[0 .. bright-1] get a halo
        trails: [],
        names: [],
        lines: (data.lines || []).map((line) => Float32Array.from(line.flatMap(([ra, dec]) => unitVector(ra, dec)))),
        constellations: (data.constellations || []).map(({ name, ra, dec }) => ({ text: name, vector: unitVector(ra, dec) }))
      };
      const groups = new Map();
      data.stars.forEach(([ra, dec, mag, bv], i) => {
        stars.vectors.set(unitVector(ra, dec), i * 3);
        stars.size[i] = 0.62 + 0.2 * Math.pow(5 - mag, 1.38);
        // Bright stars come out first: magnitude -1.5 at the start of dusk, magnitude 5 at the end.
        stars.from[i] = mix(STARS_FROM, STARS_ALL + 3, clamp((mag + 1.5) / 6.5, 0, 1));
        stars.tint[i] = tintIndex(bv);
        stars.phase[i] = random() * 6.283;
        stars.rate[i] = 0.0014 + random() * 0.0032;
        if (mag < 1.9) stars.bright = i + 1;
        if (mag <= TRAIL_FAINTEST) {
          const width = mag < 1.6 ? 0 : mag < 3.2 ? 1 : 2;
          const key = stars.tint[i] + '-' + width;
          if (!groups.has(key)) groups.set(key, { tint: stars.tint[i], width, list: [] });
          groups.get(key).list.push(i);
        }
      });
      stars.trails = Array.from(groups.values());
      Object.keys(data.names || {}).forEach((index) => {
        const i = Number(index);
        if (i < count) stars.names.push({ text: data.names[index], index: i });
      });
    }

    // ----- Size and camera -----

    function resize(cssWidth, cssHeight) {
      width = Math.max(1, cssWidth);
      height = Math.max(1, cssHeight);
      const screenDpr = (typeof devicePixelRatio === 'number' && devicePixelRatio) || 1;
      dpr = Math.min(2, screenDpr, Math.sqrt(MAX_PIXELS / (width * height))) * quality;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      frame = frameFor(width, height);
      Object.values(land).forEach((layer) => {
        layer.density = frame.scale * DEG * 1.5 * dpr * layer.detail; // pixels per degree
        layer.mask = silhouetteSheet(layer.density);
        layer.sheet = newCanvas(layer.mask.width, layer.mask.height);
      });
      landKey = '';
      scenery = null;
    }

    // Draws with fewer pixels when frames keep taking too long. It never goes back up, so the
    // picture does not flip between two resolutions. Only frames in the middle of a movement count:
    // while nothing moves, the page draws fewer frames on purpose.
    function keepUp(now, moving) {
      if (!moving) { lastRender = null; return; }
      const took = lastRender === null ? 0 : now - lastRender;
      lastRender = now;
      if (took <= 0 || took > 250) return; // paused, or a hidden tab
      slowness = Math.max(0, slowness + (took > 24 ? took / 16.7 - 1 : -0.6));
      if (slowness < 45 || dpr <= 1) return;
      slowness = 0;
      quality *= Math.max(0.75, 1 / dpr);
      resize(width, height);
    }

    const toX = (x) => width / 2 + x * frame.scale;
    const toY = (y) => height / 2 - y * frame.scale;

    function onScreen(alt, az, cam) {
      const p = project(alt, az, cam.az);
      return { x: toX(p.x), y: toY(p.y), depth: p.depth };
    }

    // ----- One frame -----

    function render(state) {
      keepUp(state.now, state.moving);
      const time = state.time;
      const now = calm ? 0 : (state.now || 0);
      const sky = ephemeris(time);
      const sunAlt = sky.sun.alt;
      const az = frame.wide >= 1 ? 180 : mix(followAzimuth(time, sky), 180, frame.wide);
      const cam = { az, sin: Math.sin(az * DEG), cos: Math.cos(az * DEG) };
      const colours = coloursAt(SKY_LAB, sunAlt);
      const labels = [];

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      const avoid = state.avoid || [];
      const trails = state.trails * ramp(-10, STARS_ALL, sunAlt) || 0;
      drawBackground(colours);
      drawTwilightGlow(sky, cam);
      if (stars && sunAlt < STARS_FROM) {
        const rotation = starRotation(time);
        if (!small) drawConstellations(rotation, cam, sunAlt, trails, labels);
        if (trails > 0) drawTrails(time, cam, trails);
        drawStars(rotation, cam, sunAlt, now, labels);
      }
      drawMoon(sky, cam, colours, avoid);
      drawPlanets(sky, cam, sunAlt, labels);
      drawSun(sky, cam);
      drawClouds(time, sunAlt, cam);
      if (!calm && sunAlt < -12) drawMeteor(now, ramp(-12, -18, sunAlt));
      drawGround(time, sunAlt, cam, colours);
      if (!small) drawLabels(labels, avoid, 1 - ramp(0.05, 0.6, trails)); // names would only clutter the star trails
    }

    function drawBackground(colours) {
      const gradient = ctx.createRadialGradient(
        toX(0), toY(ZENITH_Y + TOP_R), TOP_R * frame.scale, toX(0), toY(HORIZON_Y), HORIZON_R * frame.scale);
      const MIDDLE = 0.6;
      for (let i = 0; i <= 6; i++) {
        gradient.addColorStop(MIDDLE * i / 6, labHex(mixLab(colours[0], colours[1], i / 6)));
      }
      for (let i = 1; i <= 6; i++) {
        gradient.addColorStop(MIDDLE + (1 - MIDDLE) * i / 6, labHex(mixLab(colours[1], colours[2], i / 6)));
      }
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, width, height);
    }

    function drawTwilightGlow(sky, cam) {
      const strength = ramp(-15, -1, sky.sun.alt) * ramp(20, 2, sky.sun.alt);
      if (strength < 0.01) return;
      const at = onScreen(Math.max(-3, sky.sun.alt), sky.sun.az, cam);
      const reach = frame.scale * 1.5;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.translate(at.x, at.y);
      ctx.scale(1.35, 0.8);
      const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, reach);
      glow.addColorStop(0, rgba([255, 206, 130], 0.8 * strength));
      glow.addColorStop(0.25, rgba([246, 156, 96], 0.42 * strength));
      glow.addColorStop(0.6, rgba([200, 88, 120], 0.13 * strength));
      glow.addColorStop(1, rgba([200, 88, 120], 0));
      ctx.fillStyle = glow;
      ctx.fillRect(-reach, -reach, reach * 2, reach * 2);
      ctx.restore();
    }

    // Moves star i to the screen. Returns its height above the horizon (-1 to 1); x and y are in `point`.
    function placeStar(r, i, cam) {
      const v = stars.vectors;
      const a = v[i * 3];
      const b = v[i * 3 + 1];
      const c = v[i * 3 + 2];
      let up = r[0][2] * a + r[1][2] * b + r[2][2] * c;
      if (up < -0.03) return up;
      if (up < 0.3) up += refraction(Math.asin(up) / DEG) * DEG;
      projectVector(r[0][0] * a + r[1][0] * b + r[2][0] * c, r[0][1] * a + r[1][1] * b + r[2][1] * c, up, cam.sin, cam.cos, point);
      point[0] = toX(point[0]);
      point[1] = toY(point[1]);
      return up;
    }

    const isVisible = (margin) =>
      point[0] > -margin && point[0] < width + margin && point[1] > -margin && point[1] < height + margin;

    function drawStars(rotation, cam, sunAlt, now, labels) {
      const boost = small ? 0.62 : clamp(frame.scale / 340, 0.85, 1.35);
      const faintest = small ? STARS_IN_SMALL : stars.count;
      for (let i = 0; i < Math.min(faintest, stars.count); i++) {
        const shown = clamp((stars.from[i] - sunAlt) / 3, 0, 1);
        if (shown === 0) break; // sorted by brightness, so the rest are not out yet either
        const up = placeStar(rotation, i, cam);
        if (up < -0.02 || !isVisible(20)) continue;
        const low = 1 - clamp(up / 0.35, 0, 1);
        let alpha = shown * (1 - 0.55 * low * low);
        if (!calm) alpha *= 1 - (0.1 + 0.3 * low) * (0.5 + 0.5 * Math.sin(now * stars.rate[i] + stars.phase[i]));
        const size = stars.size[i] * boost;
        const x = point[0];
        const y = point[1];
        if (i < stars.bright) {
          ctx.globalAlpha = alpha * 0.42;
          const halo = size * 9;
          ctx.drawImage(starSheet, stars.tint[i] * 64, 0, 64, 64, x - halo / 2, y - halo / 2, halo, halo);
        }
        ctx.globalAlpha = Math.min(1, alpha * (0.55 + size * 0.36));
        const dot = Math.max(1.5, size * 2.9);
        ctx.drawImage(starSheet, stars.tint[i] * 64, 64, 32, 32, x - dot / 2, y - dot / 2, dot, dot);
      }
      ctx.globalAlpha = 1;

      const labelAlpha = ramp(-9, -15, sunAlt) * 0.72;
      if (labelAlpha <= 0) return;
      stars.names.forEach(({ text, index }) => {
        const up = placeStar(rotation, index, cam);
        if (up < 0.05 || !isVisible(0)) return;
        labels.push({ text, x: point[0], y: point[1], gap: 9, alpha: labelAlpha * ramp(0.05, 0.12, up), rgb: [222, 230, 244] });
      });
    }

    // Long-exposure arcs: where each star was over the last half hour or so.
    function drawTrails(time, cam, strength) {
      if (strength < 0.01) return;
      const steps = [];
      for (let k = 0; k <= TRAIL_STEPS; k++) {
        steps.push(starRotation(time - k / TRAIL_STEPS * TRAIL_MINUTES * strength * 60000));
      }
      stars.trails.forEach((group) => {
        const alpha = strength * [0.95, 0.68, 0.42][group.width];
        ctx.fillStyle = rgb(STAR_TINTS[group.tint][1]);
        group.list.forEach((i) => {
          let drawing = false;
          let lastX = 0;
          let lastY = 0;
          for (let k = 0; k <= TRAIL_STEPS; k++) {
            const up = placeStar(steps[k], i, cam);
            if (up < -0.02 || point[2] < -0.6 || !isVisible(80)) { drawing = false; continue; }
            if (drawing) {
              ctx.globalAlpha = alpha * (1 - 0.8 * (k - 1) / (TRAIL_STEPS - 1)); // fades towards the tail
              drawSegment(lastX, lastY, point[0], point[1], TRAIL_WIDTHS[group.width]);
            }
            lastX = point[0];
            lastY = point[1];
            drawing = true;
          }
        });
      });
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = 1;
    }

    // A thin line as a narrow rectangle. Graphics chips draw thousands of these at once, while
    // long canvas paths are slow. Leaves the transform changed, so callers set it back.
    function drawSegment(x0, y0, x1, y1, thickness) {
      const length = Math.hypot(x1 - x0, y1 - y0);
      if (length < 0.2 || Math.max(x0, x1) < 0 || Math.min(x0, x1) > width || Math.max(y0, y1) < 0 || Math.min(y0, y1) > height) return;
      const ux = (x1 - x0) / length * dpr;
      const uy = (y1 - y0) / length * dpr;
      ctx.setTransform(ux, uy, -uy, ux, x0 * dpr, y0 * dpr);
      ctx.fillRect(0, -thickness / 2, length, thickness);
    }

    function drawConstellations(r, cam, sunAlt, trails, labels) {
      const night = ramp(-10, -17, sunAlt);
      if (night <= 0) return;
      ctx.fillStyle = rgb([170, 196, 226]);
      ctx.globalAlpha = 0.13 * night * (1 - 0.7 * trails);
      stars.lines.forEach((line) => {
        let drawing = false;
        let lastX = 0;
        let lastY = 0;
        for (let i = 0; i < line.length; i += 3) {
          const up = r[0][2] * line[i] + r[1][2] * line[i + 1] + r[2][2] * line[i + 2];
          projectVector(
            r[0][0] * line[i] + r[1][0] * line[i + 1] + r[2][0] * line[i + 2],
            r[0][1] * line[i] + r[1][1] * line[i + 1] + r[2][1] * line[i + 2], up, cam.sin, cam.cos, point);
          if (up < -0.15 || point[2] < -0.6) { drawing = false; continue; }
          const x = toX(point[0]);
          const y = toY(point[1]);
          if (drawing) drawSegment(lastX, lastY, x, y, 1);
          lastX = x;
          lastY = y;
          drawing = true;
        }
      });
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalAlpha = 1;
      stars.constellations.forEach(({ text, vector: v }) => {
        const up = r[0][2] * v[0] + r[1][2] * v[1] + r[2][2] * v[2];
        if (up < 0.08) return;
        projectVector(r[0][0] * v[0] + r[1][0] * v[1] + r[2][0] * v[2],
          r[0][1] * v[0] + r[1][1] * v[1] + r[2][1] * v[2], up, cam.sin, cam.cos, point);
        labels.push({ text, x: toX(point[0]), y: toY(point[1]), centred: true, alpha: 0.6 * night * ramp(0.08, 0.2, up), rgb: [237, 200, 150] });
      });
    }

    function drawPlanets(sky, cam, sunAlt, labels) {
      PLANETS.forEach((name) => {
        const look = PLANET_LOOK[name];
        const body = sky[name.toLowerCase()];
        const alpha = ramp(look.from, look.from - 5, sunAlt);
        if (alpha <= 0 || body.alt < -1) return;
        const at = onScreen(body.alt, body.az, cam);
        const clear = 1 - 0.4 * ramp(12, 0, body.alt);
        const halo = look.size * 11;
        ctx.globalAlpha = alpha * clear * 0.4;
        ctx.drawImage(whiteGlow, at.x - halo / 2, at.y - halo / 2, halo, halo);
        ctx.globalAlpha = alpha * clear;
        const dot = look.size * 3.2;
        ctx.drawImage(planetDots[name], at.x - dot / 2, at.y - dot / 2, dot, dot);
        labels.unshift({ text: name, x: at.x, y: at.y, gap: 11, alpha: alpha * 0.92 * ramp(2, 5, body.alt), rgb: [255, 236, 208] });
      });
      ctx.globalAlpha = 1;
    }

    function drawMoon(sky, cam, colours, avoid) {
      const moon = sky.moon;
      if (moon.alt < -3) return;
      const at = onScreen(moon.alt, moon.az, cam);
      const r = clamp(frame.scale * 0.053, 14, 20);
      const night = ramp(3, -9, sky.sun.alt);
      // Right behind the clock or the date the Moon would make them hard to read, so it steps back.
      const disc = { x: at.x - r, y: at.y - r, w: 2 * r, h: 2 * r };
      const clear = avoid.reduce((least, rect) => Math.min(least, clearOf(disc, rect, 0, 16)), 1);

      if (night > 0 && moon.lit > 0.02) {
        const halo = r * (9 + 7 * moon.lit);
        ctx.globalAlpha = night * (0.16 + 0.3 * moon.lit) * mix(0.4, 1, clear);
        ctx.drawImage(whiteGlow, at.x - halo / 2, at.y - halo / 2, halo, halo);
      }

      ctx.save();
      ctx.translate(at.x, at.y);
      // The dark side: a breath of earthshine at night, nothing at all by day.
      if (night > 0) {
        ctx.globalAlpha = night;
        ctx.fillStyle = labRgba(mixLab(colours[1], hexToLab('#8FA3BF'), 0.3), 0.6);
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();
      }
      // The lit side: half a disc towards the Sun, closed by the curved edge of the shadow.
      const angle = angleTowards(moon, sky.sun, cam);
      const bulge = r * Math.abs(1 - 2 * moon.lit);
      ctx.rotate(angle);
      ctx.beginPath();
      ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
      ctx.ellipse(0, 0, bulge, r, 0, Math.PI / 2, -Math.PI / 2, moon.lit < 0.5);
      ctx.closePath();
      ctx.clip();
      ctx.rotate(-angle);
      ctx.globalAlpha = mix(mix(0.12, 0.62, clear), mix(0.35, 1, clear), night);
      ctx.drawImage(moonFace, -r, -r, r * 2, r * 2);
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    // Screen direction from one object towards another, along the great circle between them.
    // It is right even when the Sun is far below the horizon.
    function angleTowards(from, to, cam) {
      const vector = ({ alt, az }) => [
        Math.cos(alt * DEG) * Math.cos(az * DEG), -Math.cos(alt * DEG) * Math.sin(az * DEG), Math.sin(alt * DEG)];
      const a = vector(from);
      const b = vector(to);
      const along = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const step = b.map((value, i) => a[i] + 0.01 * (value - along * a[i]));
      const p0 = projectVector(a[0], a[1], a[2], cam.sin, cam.cos, [0, 0, 0]);
      const length = Math.hypot(step[0], step[1], step[2]);
      const p1 = projectVector(step[0] / length, step[1] / length, step[2] / length, cam.sin, cam.cos, [0, 0, 0]);
      return Math.atan2(-(p1[1] - p0[1]), p1[0] - p0[0]);
    }

    function drawSun(sky, cam) {
      const sun = sky.sun;
      if (sun.alt < -4) return;
      const at = onScreen(sun.alt, sun.az, cam);
      const low = ramp(16, 0, sun.alt);
      const r = clamp(frame.scale * 0.06, 16, 26) * (1 + 0.42 * low);
      const core = labToRgb(mixLab(hexToLab('#FFFBEF'), hexToLab('#FFF3CF'), low));
      const edge = labToRgb(mixLab(hexToLab('#FFF3D0'), hexToLab('#FFC765'), low));
      const reach = r * mix(6.5, 8, low);
      const glow = ctx.createRadialGradient(at.x, at.y, r * 0.8, at.x, at.y, reach);
      const haze = labToRgb(mixLab(hexToLab('#FFF1CC'), hexToLab('#FF9148'), low));
      glow.addColorStop(0, rgba(haze, mix(0.6, 0.85, low)));
      glow.addColorStop(0.16, rgba(haze, mix(0.3, 0.46, low)));
      glow.addColorStop(0.5, rgba(haze, mix(0.09, 0.14, low)));
      glow.addColorStop(1, rgba(haze, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(at.x - reach, at.y - reach, reach * 2, reach * 2);
      const disc = ctx.createRadialGradient(at.x, at.y, r * 0.3, at.x, at.y, r);
      disc.addColorStop(0, rgba(core, 1));
      disc.addColorStop(1, rgba(edge, 1));
      ctx.fillStyle = disc;
      ctx.beginPath();
      ctx.arc(at.x, at.y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    function drawClouds(time, sunAlt, cam) {
      const key = Math.round(clamp(sunAlt, -19, 31) * 4);
      const [lit, shade] = coloursAt(CLOUD_LAB, sunAlt);
      clouds.forEach((cloud) => {
        if (cloud.key === key) return;
        cloud.key = key;
        const paint = cloud.tinted.getContext('2d');
        const { width: w, height: h } = cloud.tinted;
        paint.globalCompositeOperation = 'copy';
        paint.drawImage(cloud.shape, 0, 0);
        paint.globalCompositeOperation = 'source-in';
        const gradient = paint.createLinearGradient(0, h * 0.2, 0, h * 0.85);
        gradient.addColorStop(0, labHex(shade));
        gradient.addColorStop(1, labHex(lit));
        paint.fillStyle = gradient;
        paint.fillRect(0, 0, w, h);
      });
      const strength = mix(0.3, 0.8, ramp(-14, -1, sunAlt));
      const span = Math.max(width, height * 0.95);
      const horizonY = toY(HORIZON_LOW);
      const pan = (cam.az - 180) * DEG * frame.scale / span;
      const hours = time / HOUR_MS;
      CLOUDS.forEach((cloud) => {
        const travelled = (cloud.x + hours * cloud.speed - pan) % CLOUD_SPAN;
        const w = cloud.size * span;
        const h = w * 0.3;
        const x = ((travelled + CLOUD_SPAN) % CLOUD_SPAN) * span - w;
        if (x > width) return;
        ctx.globalAlpha = strength * cloud.alpha;
        ctx.drawImage(clouds[cloud.sprite].tinted, x, cloud.y * horizonY - h / 2, w, h);
      });
      ctx.globalAlpha = 1;
    }

    // One possible meteor every few seconds of real time, always different, always brief.
    function drawMeteor(now, night) {
      const slot = Math.floor(now / METEOR_EVERY_MS);
      const random = seeded(slot * 7919 + 13);
      if (slot < 1 || random() > 0.55) return;
      const start = random() * (METEOR_EVERY_MS - 1400);
      const t = (now - slot * METEOR_EVERY_MS - start) / (520 + random() * 380);
      if (t < 0 || t > 1) return;
      const angle = Math.PI * (0.12 + random() * 0.2) * (random() < 0.5 ? 1 : -1) + (random() < 0.5 ? 0 : Math.PI);
      const length = height * (0.16 + random() * 0.14);
      const x = width * (0.12 + random() * 0.76) + Math.cos(angle) * length * 1.5 * t;
      const y = height * (0.08 + random() * 0.3) + Math.abs(Math.sin(angle)) * length * 1.5 * t;
      const tail = length * Math.sin(Math.PI * Math.min(1, t * 1.2 + 0.05)) * 0.8;
      const tailX = x - Math.cos(angle) * tail;
      const tailY = y - Math.abs(Math.sin(angle)) * tail;
      const streak = ctx.createLinearGradient(x, y, tailX, tailY);
      streak.addColorStop(0, rgba([255, 250, 238], 0.9 * night * (1 - t * t)));
      streak.addColorStop(1, rgba([200, 216, 255], 0));
      ctx.strokeStyle = streak;
      ctx.lineWidth = 1.7;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
      ctx.lineTo(x, y);
      ctx.stroke();
    }

    // The transform for drawing in degrees, standing on the horizon at this azimuth.
    // Returns null when the spot is outside the picture.
    function standAt(az, rise, cam, lean) {
      const turn = Math.abs((az - cam.az + 540) % 360 - 180);
      if (turn > 125) return null;
      const foot = onScreen(rise, az, cam);
      if (foot.x < -160 || foot.x > width + 160) return null;
      const head = onScreen(rise + 1, az, cam);
      const length = Math.hypot(head.x - foot.x, head.y - foot.y) * dpr;
      const angle = Math.atan2(head.x - foot.x, foot.y - head.y) * lean;
      return [Math.cos(angle) * length, Math.sin(angle) * length, foot.x * dpr, foot.y * dpr];
    }

    function useSpot([cos, sin, x, y], size, flip) {
      const s = flip ? -size : size;
      ctx.setTransform(cos * s, sin * s, -sin * size, cos * size, x, y);
    }

    function stamp(layer, box, spot, size, flip) {
      useSpot(spot, size, flip);
      const d = layer.density;
      ctx.drawImage(layer.sheet, box.x * d, box.y * d, box.w * d, box.h * d, -box.footX, -box.footY, box.w, box.h);
    }

    // The outline of a stretch of land, from edge to edge of the picture and down past the bottom.
    function landShape(cam, rise) {
      const shape = new Path2D();
      const side = (step) => {
        const points = [];
        for (let turn = step > 0 ? 0 : step; Math.abs(turn) <= 126; turn += step) {
          const az = cam.az + turn;
          const at = onScreen(rise(((az % 360) + 360) % 360), az, cam);
          points.push(at);
          if (at.x < -40 || at.x > width + 40) break;
        }
        return points;
      };
      const outline = side(-1.5).reverse().concat(side(1.5));
      const left = outline[0];
      const right = outline[outline.length - 1];
      shape.moveTo(Math.min(left.x, -40), height + 40);
      shape.lineTo(Math.min(left.x, -40), left.y);
      outline.forEach((at) => shape.lineTo(at.x, at.y));
      shape.lineTo(Math.max(right.x, width + 40), right.y);
      shape.lineTo(Math.max(right.x, width + 40), height + 40);
      shape.closePath();
      return shape;
    }

    // Where everything stands. On wide screens the camera never turns, so this is done once.
    function placeScenery(cam) {
      const trees = TREES.map((tree) => ({
        ...tree,
        size: tree.height / SHAPE_HEIGHT,
        spot: standAt(tree.az, tree.far ? 0 : groundRise(tree.az) - 0.15, cam, LEAN.tree)
      })).filter((tree) => tree.spot);
      return {
        az: cam.az,
        farTrees: trees.filter((tree) => tree.far),
        nearTrees: trees.filter((tree) => !tree.far),
        building: standAt(BUILDING_AZ, groundRise(BUILDING_AZ) + 0.6, cam, LEAN.building),
        person: standAt(PERSON_AZ, groundRise(PERSON_AZ), cam, LEAN.person),
        lamps: LAMPS.map(([az, alt]) => onScreen(alt, az, cam)).filter((at) => at.x > -30 && at.x < width + 30),
        farLand: landShape(cam, () => 0.8),
        nearLand: landShape(cam, groundRise),
        ridges: RIDGES.map(({ alt, wave, seed }) =>
          landShape(cam, (az) => alt + wave * (Math.sin(az * 0.055 + seed) + 0.35 * Math.sin(az * 0.17 + seed * 2))))
      };
    }

    function colourLand(light, colours) {
      const near = mixLab(hexToLab('#050B16'), hexToLab('#102B31'), ramp(-10, 14, light));
      land.near.colour = labHex(near);
      land.far.colour = labHex(mixLab(near, colours[2], mix(0.13, 0.3, ramp(-8, 6, light))));
      land.wall.colour = labHex(mixLab(near, colours[2], mix(0.05, 0.1, ramp(-8, 6, light))));
      land.ridges = RIDGES.map(({ shade }) => labHex(mixLab(near, hexToLab('#02050B'), shade)));
      [land.far, land.wall, land.near].forEach(({ sheet, mask, colour }) => {
        const paint = sheet.getContext('2d');
        paint.globalCompositeOperation = 'copy';
        paint.drawImage(mask, 0, 0);
        paint.globalCompositeOperation = 'source-in';
        paint.fillStyle = colour;
        paint.fillRect(0, 0, sheet.width, sheet.height);
      });
    }

    function drawGround(time, sunAlt, cam, colours) {
      const light = Math.round(clamp(sunAlt, -20, 40) * 2) / 2;
      if (landKey !== light) {
        landKey = light;
        colourLand(light, colours);
      }
      if (!scenery || Math.abs(scenery.az - cam.az) > 0.01) scenery = placeScenery(cam);
      const lights = ramp(2, -5, sunAlt);
      const fill = (shape, colour) => {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = colour;
        ctx.fill(shape);
      };

      ctx.globalAlpha = 1;
      scenery.farTrees.forEach((tree) => stamp(land.far, tree.shape, tree.spot, tree.size, tree.flip));
      fill(scenery.farLand, land.far.colour);
      if (scenery.building) {
        stamp(land.wall, BUILDING_BOX, scenery.building, 1, false);
        if (lights > 0) drawWindows(lights, time);
      }
      scenery.nearTrees.forEach((tree) => stamp(land.near, tree.shape, tree.spot, tree.size, tree.flip));
      fill(scenery.nearLand, land.near.colour);
      if (scenery.person) stamp(land.near, PERSON_BOX, scenery.person, 1, false);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      scenery.ridges.forEach((shape, i) => fill(shape, land.ridges[i]));
      if (lights > 0) drawLamps(lights);
    }

    // Warm windows after sunset. Some go dark late in the evening.
    function drawWindows(lights, time) {
      const clockHour = ((time + IST_MS) / HOUR_MS) % 24;
      const hour = clockHour < 12 ? clockHour + 24 : clockHour;
      useSpot(scenery.building, 1, false);
      ctx.globalAlpha = 0.2 * lights;
      ctx.drawImage(lampGlow, -13, -14.4, 26, 26);
      ctx.fillStyle = rgb([255, 204, 130]);
      WINDOWS.forEach(([x, y, w, h, dark]) => {
        const alpha = lights * 0.88 * ramp(dark + 0.1, dark, hour);
        if (alpha <= 0) return;
        ctx.globalAlpha = alpha;
        ctx.fillRect(x, -y - h, w, h);
      });
      ctx.globalAlpha = 1;
    }

    function drawLamps(lights) {
      const halo = clamp(frame.scale * 0.1, 26, 44);
      scenery.lamps.forEach(({ x, y }) => {
        ctx.globalAlpha = 0.5 * lights;
        ctx.drawImage(lampGlow, x - halo / 2, y - halo / 2, halo, halo);
        ctx.globalAlpha = lights;
        ctx.drawImage(lampGlow, x - 3.5, y - 3.5, 7, 7);
      });
      ctx.globalAlpha = 1;
    }

    // Labels never overlap each other and step aside for the clock and the cards.
    function drawLabels(labels, avoid, strength) {
      if (!labels.length || strength <= 0) return;
      ctx.font = LABEL_FONT;
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'transparent';
      const taken = [];
      labels.forEach((label) => {
        if (label.alpha < 0.03) return;
        const w = ctx.measureText(label.text).width;
        let x = label.centred ? label.x - w / 2 : label.x + label.gap;
        if (!label.centred && x + w > width - 48) x = label.x - label.gap - w;
        const box = { x, y: label.y - 8, w, h: 16 };
        if (box.x < 4 || box.x + w > width - 4 || box.y < 4) return;
        if (taken.some((other) => gapBetween(box, other) < 3)) return;
        let alpha = label.alpha * strength;
        avoid.forEach((rect) => { alpha *= clearOf(box, rect, 2, 28); });
        if (alpha < 0.03) return;
        taken.push(box);
        ctx.fillStyle = rgba(label.rgb, alpha);
        ctx.fillText(label.text, x, label.y);
      });
    }

    // 0 when `box` is within `near` pixels of `rect`, 1 from `far` pixels on. A half faded-in card
    // (weight 0.5) only counts for half, so nothing in the sky pops in or out.
    function clearOf(box, rect, near, far) {
      const weight = rect.weight === undefined ? 1 : rect.weight;
      return 1 - weight * (1 - clamp((gapBetween(box, rect) - near) / (far - near), 0, 1));
    }

    function gapBetween(a, b) {
      const dx = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w), 0);
      const dy = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h), 0);
      return Math.hypot(dx, dy);
    }

    return { setData, resize, render };
  }

  const AstrofestSky = {
    OBSERVER, SKY_STOPS, ephemeris, sunAltitude, dayFacts, starAltAz, describe, skyColors, project, followAzimuth, frameFor, create
  };
  if (typeof module === 'object' && module.exports) module.exports = AstrofestSky;
  else globalThis.AstrofestSky = AstrofestSky;
})();

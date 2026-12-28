/*
 * The full-screen Astrofest opening on the home page: the moving photo, the countdown and the warp jump.
 * Markup: _includes/astrofest-banner.html. Styles: .af-banner and .af-warp in astrofest.css.
 *
 * What moves, from back to front:
 * - the sky of the photo drifts slowly, like a time-lapse
 * - a canvas on top of it, moving with it: the photo's own brightest stars twinkle (photo-stars.js
 *   says where they are), and shooting stars and now and then a satellite cross the sky
 * - mist, which is only CSS
 * - the mountains, cut out of the same photo, stand still
 * The layers also shift a little with the mouse and while scrolling, which gives depth.
 *
 * The button is a plain link. Everything here is an extra on top of it, so whatever
 * goes wrong in this file, the link must still open.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AstrofestBanner = factory();
    root.AstrofestBanner.start(document.querySelector("[data-af-banner]"));
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const MAX_PIXEL_RATIO = 2;
  const MAX_LIVE_PIXELS = 2.4e6;  // for the canvas over the sky: twinkles are soft, so fewer pixels will do
  const STAR_COLOURS = ["#CFE0FF", "#FFFFFF", "#FFE2B8"];  // blue-white, white, warm

  // Slow drift of the sky. [share of the width, height, or degrees; seconds for a full swing]
  const DRIFT_X = [0.02, 110];
  const DRIFT_Y = [0.008, 83];
  const DRIFT_TURN = [0.55, 137];
  // How far the layers follow the mouse, in px. Nearer things move more.
  const FOLLOW_SKY = 9;
  const FOLLOW_RIDGE = 20;
  const FOLLOW_WORDS = -5;
  const FOLLOW_MS = 420;
  const SCROLL_SKY = 0.24;      // the sky scrolls away more slowly than the page
  const HOVER_ZOOM = 0.045;     // the sky leans in while the button is pointed at
  const LIVE_FRAME_MS = 30;     // about 30 fps for the canvas is plenty
  // A computer without a graphics chip cannot keep up with this. After so many slow frames the photo
  // stands still, so that at least the page scrolls well.
  const SLOW_FRAME_MS = 45;
  const SLOW_FRAMES = 20;
  const JUDGE_AFTER_S = 3;      // not while the page is still loading

  const FLARES = 14;            // the brightest stars also get fine rays
  const RADIANT = [0.7, -0.25]; // shooting stars all fly away from this point, like in a real shower
  const METEOR_GAP_MS = [2200, 6200];
  const FIRST_METEOR_MS = 1300;
  const SATELLITE_GAP_MS = 34000;
  const SATELLITE_MS = 17000;

  // Warp jump, always from the centre of the screen.
  const WARP_MS = 900;
  const WARP_FAILSAFE_MS = 1200;  // open the page by now, whatever the animation is doing
  const WARP_GIVE_UP_MS = 8000;   // still here after this long (stopped or offline): show the page again
  const WARP_STARS = 460;
  const WARP_END_COLOUR = "#0A1322";  // the Astrofest page fades in from the same colour

  /* ---------- Small pure helpers ---------- */

  // Whole days, hours, minutes and seconds left, or null once the opening time has come.
  function countdownParts(nowMs, openingMs) {
    const left = openingMs - nowMs;
    if (!(left > 0)) return null;
    const seconds = Math.floor(left / 1000);
    return {
      days: Math.floor(seconds / 86400),
      hours: Math.floor(seconds / 3600) % 24,
      minutes: Math.floor(seconds / 60) % 60,
      seconds: seconds % 60
    };
  }

  // True for a plain mouse click or tap that would open the link in this tab. Everything else is left
  // to the browser, the Enter key included: it also sends a click, but with detail 0.
  function isPlainClick(event, link) {
    return !event.defaultPrevented && event.button === 0 && event.detail > 0 &&
      !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey &&
      (!link.target || link.target === "_self") && !link.hasAttribute("download");
  }

  function clamp01(value) {
    return Math.min(1, Math.max(0, value));
  }

  const between = function (range) { return range[0] + Math.random() * (range[1] - range[0]); };
  const swing = function (wave, seconds) { return wave[0] * Math.sin(seconds * 2 * Math.PI / wave[1]); };

  // Sizes a canvas for the screen and returns a context that draws in CSS pixels.
  function prepareCanvas(canvas, width, height, maxPixels) {
    let ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
    if (maxPixels) ratio = Math.min(ratio, Math.sqrt(maxPixels / (width * height)));
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    return ctx;
  }

  /* ---------- The living photo ---------- */

  function makeSprite(size, paint) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    paint(canvas.getContext("2d"), size / 2);
    return canvas;
  }

  // A soft light, and the same with four fine rays.
  function glowSprite(colour) {
    return makeSprite(64, function (ctx, half) {
      const light = ctx.createRadialGradient(half, half, 0, half, half, half);
      light.addColorStop(0, "#FFFFFF");
      light.addColorStop(0.12, colour);
      light.addColorStop(0.3, colour + "55");
      light.addColorStop(1, colour + "00");
      ctx.fillStyle = light;
      ctx.fillRect(0, 0, 64, 64);
    });
  }

  function flareSprite(colour) {
    return makeSprite(192, function (ctx, half) {
      [0, Math.PI / 2].forEach(function (angle) {
        ctx.setTransform(Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), half, half);
        const ray = ctx.createLinearGradient(-half, 0, half, 0);
        ray.addColorStop(0, colour + "00");
        ray.addColorStop(0.5, colour);
        ray.addColorStop(1, colour + "00");
        ctx.fillStyle = ray;
        ctx.beginPath();
        ctx.ellipse(0, 0, half, 1.6, 0, 0, 6.2832);
        ctx.fill();
      });
    });
  }

  function createScene(banner, reducedMotion) {
    const photo = window.AstrofestPhoto || { width: 2924, height: 905, stars: [] };
    const sky = banner.querySelector(".af-banner-sky");
    const picture = sky.querySelector("img");
    const live = sky.querySelector("canvas");
    const ridge = banner.querySelector(".af-banner-ridge");
    const words = banner.querySelector(".af-banner-words");
    const button = banner.querySelector(".af-banner-button");
    const glows = STAR_COLOURS.map(glowSprite);
    const flares = STAR_COLOURS.map(flareSprite);
    const stars = photo.stars.map(function (star, i) {
      return {
        x: star[0], y: star[1], size: star[2], tint: star[3],
        flare: i < FLARES,
        speed: 0.9 + Math.random() * 2.1, phase: Math.random() * 6.28,
        speed2: 0.23 + Math.random() * 0.5, phase2: Math.random() * 6.28
      };
    });

    let ctx = null;
    let width = 0;          // of the sky layer, which is a little larger than the banner
    let height = 0;
    let scale = 1;          // photo pixels to screen pixels
    let bannerHeight = 1;
    let bannerTop = 0;
    let onScreen = true;
    let frame = 0;
    let lastFrame = 0;
    let lastLive = 0;
    let seconds = 0;        // time that the scene has been running
    let pointer = { x: 0, y: 0 };
    let follow = { x: 0, y: 0 };
    let zoom = 0;
    let hovered = false;
    let meteors = [];
    let nextMeteor = FIRST_METEOR_MS;
    let satelliteAt = 9000;
    let warp = null;        // {p} while the jump runs
    let slowFrames = 0;
    let tooSlow = false;

    // The photo covers its layer from the centre, as object-fit: cover does.
    const placeX = function (x) { return width / 2 + (x - photo.width / 2) * scale; };
    const placeY = function (y) { return height / 2 + (y - photo.height / 2) * scale; };

    function resize() {
      width = sky.clientWidth;
      height = sky.clientHeight;
      const shownWidth = picture.naturalWidth && picture.naturalWidth < photo.width ? picture.naturalWidth : photo.width;
      scale = Math.max(height / photo.height, width / shownWidth);
      const box = banner.getBoundingClientRect();
      bannerHeight = box.height;
      bannerTop = box.top + window.scrollY;
      ctx = prepareCanvas(live, width, height, MAX_LIVE_PIXELS);
      move();
      drawLive(0);
    }

    // Puts every layer in its place for this moment.
    function move() {
      const scrolled = clamp01((window.scrollY - bannerTop) / bannerHeight);
      let x = swing(DRIFT_X, seconds) * width + follow.x * FOLLOW_SKY;
      let y = swing(DRIFT_Y, seconds) * height + follow.y * FOLLOW_SKY + scrolled * bannerHeight * SCROLL_SKY;
      let size = 1 + HOVER_ZOOM * zoom;
      let ridgeX = follow.x * FOLLOW_RIDGE;
      let ridgeY = follow.y * FOLLOW_RIDGE * 0.5;
      let ridgeSize = 1;
      let wordsSize = 1;
      let wordsAlpha = 1 - 1.15 * scrolled;
      if (warp) {
        // Flying into the photo: everything grows away from the centre of the screen, near things faster.
        const flown = warpTravel(warp.p);
        const skyGrows = 1 + 2.6 * flown;
        const ridgeGrows = 1 + 5 * flown + 0.5 * warp.p;
        const middle = bannerTop - window.scrollY + bannerHeight / 2;  // of the layers, in the window
        const off = window.innerHeight / 2 - middle;
        x *= skyGrows;
        y = (y - off) * skyGrows + off;
        size *= skyGrows;
        ridgeX *= ridgeGrows;
        ridgeY = (ridgeY - off) * ridgeGrows + off;
        ridgeSize = ridgeGrows;
        wordsSize = 1 + 0.5 * warp.p;
        wordsAlpha *= 1 - clamp01(warp.p / 0.3);
      }
      sky.style.transform = "translate3d(" + x.toFixed(2) + "px," + y.toFixed(2) + "px,0) rotate(" +
        swing(DRIFT_TURN, seconds).toFixed(4) + "deg) scale(" + size.toFixed(4) + ")";
      ridge.style.transform = "translate3d(" + ridgeX.toFixed(2) + "px," + ridgeY.toFixed(2) + "px,0) scale(" + ridgeSize.toFixed(4) + ")";
      words.style.transform = "translate3d(" + (follow.x * FOLLOW_WORDS).toFixed(2) + "px," + (follow.y * FOLLOW_WORDS).toFixed(2) + "px,0) scale(" + wordsSize.toFixed(4) + ")";
      words.style.opacity = clamp01(wordsAlpha).toFixed(3);
    }

    /* The canvas over the sky */

    function stamp(sprite, x, y, size, alpha) {
      ctx.globalAlpha = clamp01(alpha);
      ctx.drawImage(sprite, x - size / 2, y - size / 2, size, size);
    }

    function drawStars() {
      const grow = Math.max(0.8, scale);
      for (const star of stars) {
        const x = placeX(star.x);
        const y = placeY(star.y);
        if (x < -20 || x > width + 20) continue;
        // Quieter behind the words in the middle.
        const away = Math.hypot((x - width / 2) / (width * 0.4), (y - height / 2) / (height * 0.36));
        const quiet = 0.2 + 0.8 * clamp01((away - 0.55) / 0.45);
        const fast = 0.5 + 0.5 * Math.sin(seconds * star.speed * 2 + star.phase);
        const slow = 0.5 + 0.5 * Math.sin(seconds * star.speed2 * 2 + star.phase2);
        const glint = quiet * (0.1 + 0.9 * fast * fast * slow);
        stamp(glows[star.tint], x, y, (5 + 4.6 * star.size) * grow * (0.8 + 0.5 * glint), 0.95 * glint);
        if (star.flare) stamp(flares[star.tint], x, y, (30 + 13 * star.size) * grow * (0.5 + 0.7 * glint), 0.8 * glint);
      }
    }

    function addMeteor() {
      const big = Math.random() < 0.2;
      const x = width * (0.08 + 0.84 * Math.random());
      const y = height * (0.08 + 0.36 * Math.random());
      const fromX = x - width * RADIANT[0];
      const fromY = y - height * RADIANT[1];
      const far = Math.hypot(fromX, fromY);
      const reach = Math.min(width, height * 1.2);
      meteors.push({
        x: x, y: y, dx: fromX / far, dy: fromY / far, big: big, age: 0,
        length: reach * (big ? 0.42 : 0.16 + 0.18 * Math.random()),
        lasts: big ? 1050 : 480 + 380 * Math.random(),
        glows: big ? 1500 : 260   // the trail lingers this long
      });
    }

    function drawMeteor(meteor) {
      const t = meteor.age / meteor.lasts;
      const head = Math.min(1, t) * meteor.length;
      const fade = t <= 1 ? 1 : 1 - (meteor.age - meteor.lasts) / meteor.glows;
      const tail = Math.max(0, head - meteor.length * (meteor.big ? 0.95 : 0.6));
      const headX = meteor.x + meteor.dx * head;
      const headY = meteor.y + meteor.dy * head;
      const light = Math.min(1, t * 6) * fade * fade;
      const trail = ctx.createLinearGradient(headX, headY, meteor.x + meteor.dx * tail, meteor.y + meteor.dy * tail);
      trail.addColorStop(0, "rgba(255,250,236," + (t <= 1 ? 0.95 : 0.4) + ")");
      trail.addColorStop(0.25, "rgba(255,226,178,0.5)");
      trail.addColorStop(1, "rgba(190,212,255,0)");
      ctx.globalAlpha = light;
      ctx.strokeStyle = trail;
      ctx.lineWidth = meteor.big ? 2.8 : 1.6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(meteor.x + meteor.dx * tail, meteor.y + meteor.dy * tail);
      ctx.lineTo(headX, headY);
      ctx.stroke();
      if (t <= 1) stamp(glows[2], headX, headY, meteor.big ? 46 : 20, light);
    }

    function drawSatellite() {
      const t = (seconds * 1000 - satelliteAt) / SATELLITE_MS;
      if (t < 0) return;
      if (t > 1) { satelliteAt = seconds * 1000 + SATELLITE_GAP_MS; return; }
      // Rises on the left, fades as it enters the Earth's shadow.
      const light = clamp01(t * 8) * clamp01((0.86 - t) * 7);
      stamp(glows[1], width * (0.05 + 0.85 * t), height * (0.42 - 0.3 * Math.sin(t * 2)), 9, 0.9 * light);
    }

    function drawLive(elapsed) {
      ctx.clearRect(0, 0, width, height);
      drawStars();
      if (!reducedMotion.matches) {
        if (seconds * 1000 > nextMeteor && !tooSlow) {
          addMeteor();
          nextMeteor = seconds * 1000 + between(METEOR_GAP_MS);
        }
        meteors.forEach(function (meteor) { meteor.age += elapsed; });
        meteors = meteors.filter(function (meteor) { return meteor.age < meteor.lasts + meteor.glows; });
        meteors.forEach(drawMeteor);
        drawSatellite();
      }
      ctx.globalAlpha = 1;
    }

    function step(now) {
      frame = requestAnimationFrame(step);
      const dt = Math.min(now - lastFrame, 100);  // no jump after a pause
      lastFrame = now;
      seconds += dt / 1000;
      const ease = 1 - Math.exp(-dt / FOLLOW_MS);
      follow.x += (pointer.x - follow.x) * ease;
      follow.y += (pointer.y - follow.y) * ease;
      zoom += ((hovered ? 1 : 0) - zoom) * ease;
      try {
        move();
        if (now - lastLive >= LIVE_FRAME_MS) {
          drawLive(Math.min(now - lastLive, 100));
          lastLive = now;
        }
      } catch (error) {
        pause();  // a still photo is fine, an error 60 times a second is not
      }
      if (seconds > JUDGE_AFTER_S) slowFrames = dt > SLOW_FRAME_MS ? slowFrames + 1 : Math.max(0, slowFrames - 1);
      if (slowFrames > SLOW_FRAMES) {
        tooSlow = true;
        meteors = [];
        drawLive(0);
        update();
      }
    }

    function pause() {
      cancelAnimationFrame(frame);
      frame = 0;
    }

    // Runs only while someone can see it.
    function update() {
      const run = onScreen && !document.hidden && !reducedMotion.matches && !tooSlow;
      banner.classList.toggle("is-running", run);
      if (run && !frame) {
        lastFrame = lastLive = performance.now();
        frame = requestAnimationFrame(step);
      }
      if (!run) pause();
    }

    if (window.matchMedia("(hover: hover)").matches) {
      banner.addEventListener("pointermove", function (event) {
        pointer = { x: 1 - 2 * event.clientX / window.innerWidth, y: 1 - 2 * event.clientY / window.innerHeight };
        // The link covers the whole photo, so "hovered" means near the button itself.
        const box = button.getBoundingClientRect();
        hovered = event.clientX > box.left - 20 && event.clientX < box.right + 20 && event.clientY > box.top - 20 && event.clientY < box.bottom + 20;
        banner.classList.toggle("is-near", hovered);
      });
      banner.addEventListener("pointerleave", function () {
        pointer = { x: 0, y: 0 };
        hovered = false;
        banner.classList.remove("is-near");
      });
    }
    document.addEventListener("visibilitychange", update);
    reducedMotion.addEventListener("change", update);
    new IntersectionObserver(function (entries) {
      onScreen = entries[entries.length - 1].isIntersecting;
      update();
    }).observe(banner);
    new ResizeObserver(resize).observe(sky);
    picture.addEventListener("load", resize);  // also when the browser switches to the phone version

    resize();
    update();

    return {
      update: update,
      // One moment of the jump. The scene's own clock stands still meanwhile.
      fly: function (p) {
        pause();
        warp = { p: p };
        move();
      },
      land: function () {
        warp = null;
        hovered = false;
        banner.classList.remove("is-near");
        move();
      },
      // Where the photo's stars are in the window right now: the warp starts from them.
      starsInWindow: function () {
        const box = live.getBoundingClientRect();
        return stars.map(function (star) {
          return {
            x: box.left + placeX(star.x) / width * box.width,
            y: box.top + placeY(star.y) / height * box.height,
            radius: 0.6 + 0.22 * star.size, alpha: 0.95, colour: STAR_COLOURS[star.tint]
          };
        }).filter(function (star) { return star.x > 0 && star.x < window.innerWidth && star.y > 0 && star.y < window.innerHeight; });
      }
    };
  }

  /* ---------- Menu bar ---------- */

  // While the photo is behind it, the site's menu bar is see-through (see .af-banner.is-under-menu).
  function watchMenu(banner) {
    const menu = document.querySelector("nav");
    if (!menu) return;
    function update() {
      banner.classList.toggle("is-under-menu", banner.getBoundingClientRect().bottom > menu.offsetHeight);
    }
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    update();
  }

  /* ---------- Countdown ---------- */

  function createCountdown(banner) {
    const box = banner.querySelector(".af-banner-countdown");
    const openingMs = Date.parse(banner.dataset.opening);  // has an explicit +05:30, so the visitor's time zone is irrelevant
    const shown = {};
    let timer = 0;

    function show(unit, value) {
      if (shown[unit] === value) return;
      shown[unit] = value;
      const digits = box.querySelector('[data-unit="' + unit + '"]');
      digits.textContent = "";
      for (const character of String(value).padStart(2, "0")) {
        const cell = document.createElement("span");
        cell.className = "af-banner-digit";
        cell.textContent = character;
        digits.appendChild(cell);
      }
      digits.nextElementSibling.textContent = value === 1 ? unit.slice(0, -1) : unit;
    }

    function update() {
      clearTimeout(timer);
      const now = Date.now();
      const parts = countdownParts(now, openingMs);
      box.hidden = !parts;
      if (!parts) return;
      Object.keys(parts).forEach(function (unit) { show(unit, parts[unit]); });
      timer = setTimeout(update, (openingMs - now) % 1000 + 20);  // just after the second changes
    }

    // Timers are unreliable in background tabs, so catch up when the tab is shown again.
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) update();
    });
    update();
    return { update: update };
  }

  /* ---------- Warp jump ---------- */

  // How far we have flown at progress p (0 to 1). Starts slowly, then rushes.
  function warpTravel(p) {
    return 0.1 * p + 0.9 * p * p * p;
  }

  function makeWarpStars(photoStars, centre, width, height) {
    const stars = [];
    function add(x, y, depth, radius, alpha, colour, fadeIn) {
      stars.push({ dx: x - centre.x, dy: y - centre.y, depth: depth, radius: radius, alpha: alpha, colour: colour, fadeIn: fadeIn });
    }
    // The photo's own stars are the first to go.
    for (const star of photoStars) {
      add(star.x, star.y, 0.3 + 0.8 * Math.random(), star.radius, star.alpha, star.colour, false);
    }
    // The rest cover the window. Half of them start close to the centre, so it never runs empty.
    const reach = Math.hypot(width, height) / 2;
    for (let i = 0; i < WARP_STARS; i++) {
      const colour = STAR_COLOURS[i % STAR_COLOURS.length];
      const depth = 0.3 + 0.9 * Math.random();
      const radius = 0.5 + 0.6 * Math.random();
      if (i % 2) {
        add(Math.random() * width, Math.random() * height, depth, radius, 0.9, colour, true);
      } else {
        const angle = Math.random() * 6.2832;
        const distance = 6 + reach * 0.5 * Math.random() * Math.random();
        add(centre.x + Math.cos(angle) * distance, centre.y + Math.sin(angle) * distance, depth, radius, 0.9, colour, true);
      }
    }
    return stars;
  }

  // Draws the jump at progress p. A pure function of p, so dropped frames do no harm.
  function drawWarp(ctx, width, height, centre, stars, p) {
    ctx.clearRect(0, 0, width, height);
    // First we fly into the photo, then it sinks into the dark, then the streaks do.
    const dark = clamp01((p - 0.18) / 0.5);
    ctx.globalAlpha = dark * dark * (3 - 2 * dark);
    ctx.fillStyle = WARP_END_COLOUR;
    ctx.fillRect(0, 0, width, height);

    const head = warpTravel(p);
    const tail = warpTravel(Math.max(0, p - 0.03 - 0.11 * p));
    for (const star of stars) {
      if (head >= star.depth - 0.02) continue;  // already behind us
      const headScale = star.depth / (star.depth - head);
      const tailScale = star.depth / (star.depth - tail);
      const x = centre.x + star.dx * headScale;
      const y = centre.y + star.dy * headScale;
      const tailX = centre.x + star.dx * tailScale;
      const tailY = centre.y + star.dy * tailScale;
      const length = Math.hypot(x - tailX, y - tailY);
      const radius = Math.min(star.radius, 1.4) * Math.min(1.8, Math.sqrt(headScale));  // streaks stay thin
      ctx.globalAlpha = star.alpha * (star.fadeIn ? clamp01(p * 4) : 1);
      ctx.fillStyle = star.colour;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 6.2832);
      if (length > 0.5) {
        // A long thin triangle: full width at the head, a point at the tail.
        const sideX = -(y - tailY) / length * radius;
        const sideY = (x - tailX) / length * radius;
        ctx.moveTo(x + sideX, y + sideY);
        ctx.lineTo(tailX, tailY);
        ctx.lineTo(x - sideX, y - sideY);
      }
      ctx.fill();
    }

    // Always ends on one solid colour.
    ctx.globalAlpha = clamp01((p - 0.72) / 0.24);
    ctx.fillStyle = WARP_END_COLOUR;
    ctx.fillRect(0, 0, width, height);
    ctx.globalAlpha = 1;
  }

  function createWarp(link, scene) {
    let running = false;
    let opened = false;
    let canvas = null;
    let frame = 0;
    let failsafe = 0;
    let giveUp = 0;

    function openPage() {
      if (!running || opened) return;
      opened = true;
      cancelAnimationFrame(frame);
      clearTimeout(failsafe);
      giveUp = setTimeout(reset, WARP_GIVE_UP_MS);
      window.location.assign(link.href);
    }

    function stop() {
      cancelAnimationFrame(frame);
      clearTimeout(failsafe);
      clearTimeout(giveUp);
    }

    function reset() {
      stop();
      if (canvas) canvas.remove();
      canvas = null;
      running = false;
      opened = false;
      scene.land();
      scene.update();
    }

    function animate() {
      const width = window.innerWidth;
      const height = window.innerHeight;
      const centre = { x: width / 2, y: height / 2 };

      const stars = makeWarpStars(scene.starsInWindow(), centre, width, height);
      canvas = document.createElement("canvas");
      canvas.className = "af-warp";
      canvas.setAttribute("aria-hidden", "true");
      const ctx = prepareCanvas(canvas, width, height);
      document.body.appendChild(canvas);

      const startedAt = performance.now();
      function step() {
        try {
          const p = clamp01((performance.now() - startedAt) / WARP_MS);
          scene.fly(p);
          drawWarp(ctx, width, height, centre, stars, p);
          if (p < 1) frame = requestAnimationFrame(step);
          else openPage();
        } catch (error) {
          openPage();
        }
      }
      step();
    }

    function start() {
      if (running) return;  // second half of a double click
      running = true;
      failsafe = setTimeout(openPage, WARP_FAILSAFE_MS);  // set first, in case anything below fails or stalls
      try {
        animate();
      } catch (error) {
        openPage();
      }
    }

    return { start: start, stop: stop, reset: reset };
  }

  /* ---------- Start ---------- */

  function start(banner) {
    if (!banner) return;
    const link = banner.querySelector(".af-banner-button");
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const countdown = createCountdown(banner);
    watchMenu(banner);
    const scene = createScene(banner, reducedMotion);
    const warp = createWarp(link, scene);

    link.addEventListener("click", function (event) {
      if (reducedMotion.matches || !isPlainClick(event, link)) return;
      event.preventDefault();
      warp.start();
    });

    // While leaving, keep the dark screen up: the browser goes on showing this page until the next one
    // has something to show, so cleaning up here would make the photo flash.
    window.addEventListener("pagehide", function () { warp.stop(); });
    // The Back button may bring this page back exactly as it was left, so clean up on return. Only
    // then: pageshow also fires when the page first finishes loading, and by that time someone may
    // already have clicked.
    window.addEventListener("pageshow", function (event) {
      if (!event.persisted) return;
      warp.reset();
      countdown.update();
    });
  }

  return {
    start: start,
    countdownParts: countdownParts,
    isPlainClick: isPlainClick,
    warpTravel: warpTravel,
    drawWarp: drawWarp
  };
});

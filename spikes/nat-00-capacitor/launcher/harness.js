/*
 * NAT-00 measurement harness. Injected by the shell into EVERY page at
 * document start (remote, LAN, bundled SPA, launcher), so it is plain ES5:
 * it must run on the old WebViews it is meant to judge (D-N13).
 *
 * Records, through window.SpikeNative (SpikeJsBridge.kt):
 *  - start:  process start -> navigation -> FCP / DOMContentLoaded / load /
 *            app ready (SvelteKit router started), cold or warm;
 *  - boot:   did the web build start at all, with any SyntaxError etc.;
 *  - fps:    rAF frame stats during a scripted (native touch) or manual scroll;
 *  - soak:   window.__nat00.jsSample() for the native soak sampler.
 * And shows a small overlay ("NAT" pill) on app pages to drive it.
 */
(function () {
  if (window.__nat00) return;
  var N = window.SpikeNative || null;
  var isTop = window.top === window;
  var errors = [];
  var api = (window.__nat00 = { version: 1, errors: errors });

  function now() {
    return window.performance && performance.now ? performance.now() : Date.now();
  }
  function parse(s) {
    try {
      return JSON.parse(s);
    } catch (e) {
      return null;
    }
  }
  function log(kind, data) {
    data.url = location.href;
    if (N && N.log) return parse(N.log(kind, JSON.stringify(data)));
    try {
      console.log('[nat00]', kind, JSON.stringify(data));
    } catch (e) {}
    return data;
  }
  function round(n) {
    return Math.round(n * 10) / 10;
  }

  // ---- errors (syntax errors in the app bundle surface here) ----
  window.addEventListener(
    'error',
    function (e) {
      if (errors.length >= 20) return;
      if (e && e.target && e.target !== window && (e.target.src || e.target.href)) {
        errors.push({ type: 'resource', msg: 'failed to load', src: String(e.target.src || e.target.href) });
        return;
      }
      errors.push({
        type: 'error',
        msg: String((e && e.message) || e),
        src: e && e.filename ? String(e.filename) : '',
        line: e ? e.lineno : 0,
        col: e ? e.colno : 0,
        t: round(now())
      });
    },
    true
  );
  window.addEventListener('unhandledrejection', function (e) {
    if (errors.length >= 20) return;
    var r = e && e.reason;
    errors.push({ type: 'rejection', msg: String((r && (r.message || r.stack)) || r) });
  });

  if (!isTop) return;

  var path = location.pathname || '';
  var isLauncher = location.hostname === 'localhost' && path.indexOf('/__spike/') === 0;
  var state = N ? parse(N.state()) || {} : {};
  api.state = state;

  function chromeMajor() {
    var m = /Chrome\/(\d+)/.exec(navigator.userAgent);
    return m ? Number(m[1]) : 0;
  }

  // ---- startup timing ----
  var marks = { fcp: null, dcl: null, load: null, ready: null };
  function navEpoch() {
    if (performance.timeOrigin) return performance.timeOrigin;
    if (performance.timing && performance.timing.navigationStart) return performance.timing.navigationStart;
    return Date.now() - now();
  }
  function appReady() {
    try {
      if (history.state && history.state['sveltekit:history'] !== undefined) return true;
    } catch (e) {}
    return false;
  }
  try {
    if (window.PerformanceObserver) {
      var po = new PerformanceObserver(function (list) {
        var es = list.getEntries();
        for (var i = 0; i < es.length; i++) if (es[i].name === 'first-contentful-paint') marks.fcp = es[i].startTime;
      });
      po.observe({ type: 'paint', buffered: true });
    }
  } catch (e) {}
  document.addEventListener('DOMContentLoaded', function () {
    marks.dcl = now();
  });
  window.addEventListener('load', function () {
    marks.load = now();
    if (marks.fcp === null && performance.getEntriesByType) {
      var p = performance.getEntriesByType('paint');
      for (var i = 0; i < p.length; i++) if (p[i].name === 'first-contentful-paint') marks.fcp = p[i].startTime;
    }
  });

  var startLogged = false;
  function finishStart(timedOut) {
    if (startLogged || isLauncher) return;
    startLogged = true;
    var cold = N && N.takeColdStart ? N.takeColdStart() : false;
    var nav = navEpoch();
    var ps = state.processStartEpochMs || 0;
    var fromProc = function (t) {
      return t === null || !ps ? null : Math.round(nav + t - ps);
    };
    var rec = {
      cold: !!cold,
      navFromProcessMs: ps ? Math.round(nav - ps) : null,
      fcpFromProcessMs: fromProc(marks.fcp),
      loadFromProcessMs: fromProc(marks.load),
      readyFromProcessMs: fromProc(marks.ready),
      fcpMs: marks.fcp === null ? null : Math.round(marks.fcp),
      dclMs: marks.dcl === null ? null : Math.round(marks.dcl),
      loadMs: marks.load === null ? null : Math.round(marks.load),
      readyMs: marks.ready === null ? null : Math.round(marks.ready),
      timedOut: !!timedOut,
      nativeMarks: state.marks || []
    };
    api.start = rec;
    log('start', rec);
    var booted = appReady();
    var boot = {
      booted: booted,
      sveltekit: booted,
      errors: errors.slice(0, 8),
      chromeMajor: chromeMajor(),
      moduleScripts: 'noModule' in document.createElement('script'),
      ua: navigator.userAgent
    };
    api.boot = boot;
    log('boot', boot);
    render();
  }
  var startT = now();
  (function poll() {
    if (marks.ready === null && appReady()) marks.ready = now();
    var haveAll = marks.load !== null && marks.fcp !== null && marks.ready !== null;
    if (haveAll) return setTimeout(function () { finishStart(false); }, 50);
    if (now() - startT > 20000) return finishStart(true);
    setTimeout(poll, 50);
  })();

  // ---- fps ----
  var fps = { live: 0, rec: null, last: null, raf: false, frames: [], lastT: 0, window: [] };
  function frame(t) {
    if (fps.lastT) {
      var dt = t - fps.lastT;
      fps.window.push(dt);
      if (fps.window.length > 30) fps.window.shift();
      if (fps.rec) fps.rec.push(dt);
    }
    fps.lastT = t;
    var sum = 0;
    for (var i = 0; i < fps.window.length; i++) sum += fps.window[i];
    fps.live = fps.window.length ? Math.round((1000 * fps.window.length) / sum) : 0;
    if (fps.raf) requestAnimationFrame(frame);
  }
  function rafOn() {
    if (fps.raf) return;
    fps.raf = true;
    fps.lastT = 0;
    requestAnimationFrame(frame);
  }
  function rafOff() {
    fps.raf = false;
  }
  function stats(intervals, label, extra) {
    var n = intervals.length;
    if (!n) return null;
    var total = 0;
    var sorted = intervals.slice().sort(function (a, b) { return a - b; });
    for (var i = 0; i < n; i++) total += intervals[i];
    // per-second windows -> min fps
    var minWin = 1e9;
    var acc = 0;
    var cnt = 0;
    for (var j = 0; j < n; j++) {
      acc += intervals[j];
      cnt++;
      if (acc >= 1000) {
        minWin = Math.min(minWin, (cnt * 1000) / acc);
        acc = 0;
        cnt = 0;
      }
    }
    var p95 = sorted[Math.min(n - 1, Math.floor(n * 0.95))];
    var jank = 0;
    for (var k = 0; k < n; k++) if (intervals[k] > 50) jank++;
    var r = {
      label: label,
      frames: n,
      durationMs: Math.round(total),
      avgFps: round((n * 1000) / total),
      minFps1s: minWin === 1e9 ? null : round(minWin),
      p5Fps: round(1000 / p95),
      worstFrameMs: round(sorted[n - 1]),
      jankFrames50ms: jank,
      refreshHz: (state && api.info && api.info.screen && api.info.screen.refreshHz) || null
    };
    if (extra) for (var key in extra) r[key] = extra[key];
    return r;
  }
  api.fpsStart = function () {
    rafOn();
    fps.rec = [];
  };
  api.fpsStop = function (label, extra) {
    var r = stats(fps.rec || [], label || 'manual', extra);
    fps.rec = null;
    if (!panelOpen) rafOff();
    fps.last = r;
    if (r) log('fps', r);
    render();
    return r;
  };

  function scrollTarget(selector) {
    if (selector) {
      var s = document.querySelector(selector);
      if (s) return s;
    }
    var best = null;
    var bestArea = 0;
    var all = document.body ? document.body.getElementsByTagName('*') : [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.scrollHeight - el.clientHeight < 200) continue;
      var oy = window.getComputedStyle(el).overflowY;
      if (oy !== 'auto' && oy !== 'scroll') continue;
      var r = el.getBoundingClientRect();
      var area = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) * Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
      if (area > bestArea) {
        best = el;
        bestArea = area;
      }
    }
    return best || document.scrollingElement || document.documentElement;
  }

  /** Scripted scroll: native touch swipes over the biggest scroll container. */
  api.scrollTest = function (opts) {
    opts = opts || {};
    var el = scrollTarget(opts.selector);
    var r = el.getBoundingClientRect();
    var top = Math.max(r.top, 0);
    var bottom = Math.min(r.bottom, innerHeight);
    var cx = Math.round((Math.max(r.left, 0) + Math.min(r.right, innerWidth)) / 2);
    var cy = Math.round((top + bottom) / 2);
    var dist = Math.round((bottom - top) * 0.6);
    var count = opts.count || 6;
    var desc = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ').slice(0, 2).join('.') : '');
    var extra = { target: desc, scrollRange: el.scrollHeight - el.clientHeight, swipes: count * 2, scripted: !!(N && N.swipe) };
    panelOpen = false; // keep the overlay out of the measured frames
    api.fpsStart();
    setStatus('scroll test running…');
    var total;
    if (N && N.swipe) {
      total = N.swipe(cx, cy, dist, opts.durationMs || 300, count, opts.pauseMs || 500);
    } else {
      // fallback: JS scroll (not representative of touch flings)
      total = 8000;
      var t0 = now();
      (function step() {
        var p = (now() - t0) / total;
        if (p >= 1) return;
        var phase = (p * 2) % 1;
        el.scrollTop = (p < 0.5 ? phase : 1 - phase) * (el.scrollHeight - el.clientHeight);
        requestAnimationFrame(step);
      })();
    }
    setTimeout(function () {
      var res = api.fpsStop('scripted-scroll', extra);
      setStatus(res ? 'avg ' + res.avgFps + ' / min ' + res.minFps1s + ' / p5 ' + res.p5Fps + ' fps' : 'no frames');
    }, total + 1500);
  };

  // ---- soak ----
  api.jsSample = function () {
    var m = performance.memory;
    return {
      url: location.pathname + location.search,
      heapUsedMb: m ? round(m.usedJSHeapSize / 1048576) : null,
      heapTotalMb: m ? round(m.totalJSHeapSize / 1048576) : null,
      heapLimitMb: m ? round(m.jsHeapSizeLimit / 1048576) : null,
      domNodes: document.getElementsByTagName('*').length
    };
  };

  // ---- overlay ----
  var host = null;
  var root = null;
  var panelOpen = false;
  var statusText = '';
  var corner = 0;
  try {
    corner = Number(localStorage.getItem('nat00:corner') || 0);
  } catch (e) {}

  function setStatus(t) {
    statusText = t;
    render();
  }

  function btn(label, fn) {
    var b = document.createElement('button');
    b.textContent = label;
    b.onclick = function (e) {
      e.stopPropagation();
      fn();
    };
    return b;
  }

  var CSS =
    '.pill{position:fixed;z-index:2147483646;min-width:56px;height:44px;border-radius:22px;border:0;background:rgba(17,17,17,.82);color:#fff;font:600 13px/44px system-ui,sans-serif;padding:0 14px;box-shadow:0 2px 8px rgba(0,0,0,.3)}' +
    '.panel{position:fixed;z-index:2147483647;left:8px;right:8px;max-width:420px;background:#111;color:#eee;font:13px/1.4 system-ui,sans-serif;border-radius:12px;padding:12px;box-shadow:0 4px 24px rgba(0,0,0,.5);max-height:70vh;overflow:auto}' +
    '.panel h4{margin:8px 0 4px;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:#9aa}' +
    '.panel button{min-height:44px;margin:3px 4px 3px 0;padding:0 12px;border-radius:8px;border:1px solid #444;background:#222;color:#fff;font:600 13px system-ui,sans-serif}' +
    '.panel .row{word-break:break-all;color:#cfd}.panel .st{color:#fd8;margin-top:6px}';

  function position(el, isPanel) {
    var s = el.style;
    var c = corner % 4;
    s.top = s.bottom = s.left = s.right = '';
    if (c === 0 || c === 1) s.bottom = isPanel ? '64px' : '12px';
    else s.top = isPanel ? '64px' : '12px';
    if (c === 0 || c === 3) s.left = '8px';
    else {
      s.right = '8px';
      if (isPanel) s.left = 'auto';
    }
  }

  function render() {
    if (!root || isLauncher) return;
    while (root.firstChild) root.removeChild(root.firstChild);
    var style = document.createElement('style');
    style.textContent = CSS;
    root.appendChild(style);
    var pill = btn(fps.raf ? 'NAT ' + fps.live : 'NAT', function () {
      panelOpen = !panelOpen;
      if (panelOpen) rafOn();
      else if (!fps.rec) rafOff();
      render();
    });
    pill.className = 'pill';
    position(pill, false);
    root.appendChild(pill);
    if (!panelOpen) return;
    var p = document.createElement('div');
    p.className = 'panel';
    position(p, true);
    function line(t) {
      var d = document.createElement('div');
      d.className = 'row';
      d.textContent = t;
      p.appendChild(d);
    }
    function h(t) {
      var e = document.createElement('h4');
      e.textContent = t;
      p.appendChild(e);
    }
    h('Loaded');
    line((state.mode || '?') + ' · ' + location.href);
    var s = api.start;
    h('Start');
    if (s && s.cold) {
      line(
        'COLD: process→FCP ' + (s.fcpFromProcessMs === null ? '–' : s.fcpFromProcessMs + ' ms') +
          ', →load ' + (s.loadFromProcessMs === null ? '–' : s.loadFromProcessMs + ' ms') +
          ', →app ready ' + (s.readyFromProcessMs === null ? '–' : s.readyFromProcessMs + ' ms')
      );
      line('nav→FCP ' + s.fcpMs + ' ms, nav→ready ' + s.readyMs + ' ms');
    } else if (s) {
      line('warm (process already running): nav→FCP ' + s.fcpMs + ' ms, nav→ready ' + s.readyMs + ' ms');
    } else line('measuring…');
    var b = api.boot;
    if (b) line('boot: ' + (b.booted ? 'OK' : 'NOT STARTED') + ' · Chrome ' + b.chromeMajor + ' · errors ' + b.errors.length + (b.errors.length ? ' (' + b.errors[0].msg + ')' : ''));
    h('Scroll fps (live ' + fps.live + ')');
    if (fps.last) line(fps.last.label + ': avg ' + fps.last.avgFps + ', min/1s ' + fps.last.minFps1s + ', p5 ' + fps.last.p5Fps + ', jank ' + fps.last.jankFrames50ms + ' (' + fps.last.frames + ' frames)');
    p.appendChild(btn('Scripted scroll', function () { api.scrollTest(); }));
    p.appendChild(
      btn(fps.rec ? 'Stop manual' : 'Record manual', function () {
        if (fps.rec) api.fpsStop('manual-scroll');
        else {
          api.fpsStart();
          setStatus('recording: scroll the menu now, then Stop');
        }
        render();
      })
    );
    h('KDS soak');
    var soak = N ? parse(N.soakStatus()) : null;
    if (soak) line((soak.running ? 'RUNNING' : 'stopped') + ' · ' + soak.samples + ' samples · ' + round(soak.elapsedMin) + ' min · heap Δ ' + soak.jsHeapGrowthPct + '% · PSS Δ ' + soak.appPssGrowthPct + '%');
    p.appendChild(btn('Start (5 min)', function () { N && N.soakStart(5); setStatus('soak started, every 5 min'); }));
    p.appendChild(btn('Start (1 min)', function () { N && N.soakStart(1); setStatus('soak started, every 1 min'); }));
    p.appendChild(btn('Stop', function () { N && N.soakStop(); setStatus('soak stopped'); }));
    h('Go');
    p.appendChild(btn('Spike screen', function () { N && N.openLauncher('spike.html'); }));
    p.appendChild(btn('Launcher', function () { N && N.openLauncher('index.html'); }));
    p.appendChild(btn('Reload', function () { location.reload(); }));
    p.appendChild(btn('Move pill', function () {
      corner = (corner + 1) % 4;
      try { localStorage.setItem('nat00:corner', String(corner)); } catch (e) {}
      render();
    }));
    p.appendChild(btn('Close app', function () { N && N.exitApp(); }));
    if (statusText) {
      var st = document.createElement('div');
      st.className = 'st';
      st.textContent = statusText;
      p.appendChild(st);
    }
    root.appendChild(p);
  }

  function mount() {
    if (isLauncher || !document.body || host) return;
    host = document.createElement('div');
    host.id = 'nat00-overlay';
    document.documentElement.appendChild(host);
    root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    render();
    setInterval(function () {
      if (fps.raf || panelOpen) render();
    }, 1000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();

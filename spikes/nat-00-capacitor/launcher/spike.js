/* NAT-00 Spike screen: device facts, results, print and push tests. */
(function () {
  var Spike = capacitorExports.registerPlugin('Spike');
  var Print = capacitorExports.registerPlugin('SpikePrint');
  var Push = capacitorExports.registerPlugin('PushNotifications');
  var $ = function (id) { return document.getElementById(id); };
  var KEY = 'nat00:spike';
  var saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
  function remember(k, v) { saved[k] = v; localStorage.setItem(KEY, JSON.stringify(saved)); }

  function esc(s) { return String(s === undefined || s === null ? '–' : s).replace(/[&<>]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]; }); }
  function rows(el, list) {
    $(el).innerHTML = list.map(function (r) { return '<tr><th>' + esc(r[0]) + '</th><td>' + (r[2] ? r[1] : esc(r[1])) + '</td></tr>'; }).join('');
  }
  function cls(ok) { return ok ? 'ok' : 'bad'; }

  // ---- device ----
  Spike.info().then(function (i) {
    var w = i.webview || {};
    var gms = i.gms ? i.gms.versionName : 'absent';
    rows('device', [
      ['Model', i.manufacturer + ' ' + i.model + ' (' + i.device + ')'],
      ['Android', i.android + ' (SDK ' + i.sdkInt + '), firmware ' + i.firmware],
      ['WebView', '<span class="' + cls(w.meetsFloor111) + '">' + esc(w.package + ' ' + w.versionName) + (w.meetsFloor111 ? ' (≥ 111)' : ' (BELOW 111)') + '</span>', true],
      ['Chrome in UA', (/Chrome\/([\d.]+)/.exec(navigator.userAgent) || [])[1]],
      ['RAM', i.ramTotalMb + ' MB total, ' + i.ramAvailMb + ' MB free, memoryClass ' + i.memoryClassMb + ' MB' + (i.lowRamDevice ? ', LOW-RAM device' : '')],
      ['CPU', i.cpuCores + ' cores, ' + (i.abis || []).join(' ')],
      ['Screen', i.screen.widthPx + '×' + i.screen.heightPx + ' px, ' + i.screen.widthDp + '×' + i.screen.heightDp + ' dp, ' + Math.round(i.screen.refreshHz) + ' Hz'],
      ['Google Play services', '<span class="' + cls(i.gmsPresent) + '">' + esc(gms) + '</span>', true],
      ['Sunmi print service', i.sunmiPrinterService ? i.sunmiPrinterService.versionName : 'absent'],
      ['iMin print service', i.iminPrinterService ? i.iminPrinterService.versionName : 'absent'],
      ['FCM config', i.fcmConfigured ? 'google-services.json built in' : 'not configured'],
      ['Harness injection', i.harnessDocumentStart ? 'document-start script' : 'fallback (page start/finish)'],
      ['App', i.app.id + ' ' + i.app.versionName + ' (' + i.app.buildType + ', vendor SDKs ' + (i.app.vendorSdks ? 'on' : 'off') + ')']
    ]);
    $('pSunmi').disabled = !i.sunmiPrinterService;
    $('pImin').disabled = !i.iminPrinterService;
  });

  // ---- results ----
  function parseResults(text) {
    return text.split('\n').filter(Boolean).map(function (l) { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
  }
  function median(a) {
    if (!a.length) return null;
    var s = a.slice().sort(function (x, y) { return x - y; });
    var m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
  }
  function host(u) { try { return new URL(u).host + new URL(u).pathname; } catch (e) { return u; } }

  function refresh() {
    Spike.results().then(function (r) {
      var all = parseResults(r.jsonl);
      $('raw').textContent = r.jsonl.split('\n').filter(Boolean).slice(-60).join('\n') || '(empty)';
      // start-up: group cold starts by mode + target
      var starts = all.filter(function (x) { return x.kind === 'start'; });
      var groups = {};
      starts.forEach(function (s) {
        var k = (s.cold ? 'cold' : 'warm') + ' · ' + s.mode + ' · ' + host(s.url);
        (groups[k] = groups[k] || []).push(s);
      });
      var startRows = Object.keys(groups).map(function (k) {
        var g = groups[k];
        // cold: from process start; warm (process already up): from navigation
        var cold = k.indexOf('cold') === 0;
        var fcp = g.map(function (s) { return cold ? s.fcpFromProcessMs : s.fcpMs; }).filter(function (v) { return v !== null; });
        var ready = g.map(function (s) { return cold ? s.readyFromProcessMs : s.readyMs; }).filter(function (v) { return v !== null; });
        var med = median(fcp);
        var good = med !== null && med < 3000;
        return [k, '<span class="' + (k.indexOf('cold') === 0 ? cls(good) : '') + '">' + (k.indexOf('cold') === 0 ? 'process→FCP' : 'nav→FCP') + ' median ' + esc(med) + ' ms</span>, app ready median ' + esc(median(ready)) + ' ms (n=' + g.length + ')', true];
      });
      rows('starts', startRows.length ? startRows : [['–', 'no start-up records yet']]);
      // boot
      var boots = all.filter(function (x) { return x.kind === 'boot'; });
      if (boots.length) {
        var b = boots[boots.length - 1];
        startRows.push(['Last boot check', '<span class="' + cls(b.booted) + '">' + (b.booted ? 'web build started' : 'DID NOT START') + '</span> · Chrome ' + b.chromeMajor + ' · ' + b.errors.length + ' errors' + (b.errors.length ? ': ' + esc(b.errors[0].msg) : ''), true]);
        rows('starts', startRows);
      }
      // fps
      var fps = all.filter(function (x) { return x.kind === 'fps'; }).slice(-8);
      rows('fps', fps.length ? fps.map(function (f) {
        return [f.label + ' · ' + host(f.url), '<span class="' + cls(f.avgFps >= 50) + '">avg ' + f.avgFps + '</span>, min/1s ' + f.minFps1s + ', p5 ' + f.p5Fps + ', worst ' + f.worstFrameMs + ' ms, jank ' + f.jankFrames50ms + ' / ' + f.frames + ' frames', true];
      }) : [['–', 'no fps records yet']]);
      // prints
      var prints = all.filter(function (x) { return x.kind === 'print'; }).slice(-10);
      rows('prints', prints.map(function (p) {
        return [p.transport + (p.target ? ' · ' + p.target : ''), '<span class="' + cls(p.ok) + '">' + (p.ok ? 'OK' : 'FAILED') + '</span> ' + esc(p.ms) + ' ms' + (p.printMs ? ' (print ' + p.printMs + ' ms)' : '') + (p.error ? ' · ' + esc(p.error) : '') + (p.method ? ' · ' + p.method : ''), true];
      }));
    });
    Spike.soakStatus().then(function (s) {
      $('soak').innerHTML = '<table>' +
        '<tr><th>State</th><td>' + (s.running ? '<span class="warn">RUNNING</span>' : 'stopped') + ', ' + s.samples + ' samples, ' + Math.round(s.elapsedMin) + ' min, every ' + s.intervalMin + ' min</td></tr>' +
        '<tr><th>JS heap growth</th><td class="' + (s.jsHeapGrowthPct === null ? '' : cls(s.jsHeapGrowthPct <= 30)) + '">' + esc(s.jsHeapGrowthPct) + ' %</td></tr>' +
        '<tr><th>DOM nodes growth</th><td>' + esc(s.domNodesGrowthPct) + ' %</td></tr>' +
        '<tr><th>App PSS growth</th><td class="' + (s.appPssGrowthPct === null ? '' : cls(s.appPssGrowthPct <= 30)) + '">' + esc(s.appPssGrowthPct) + ' %</td></tr>' +
        '<tr><th>Renderer crashes / page loads</th><td>' + s.rendererGone + ' / ' + s.pageLoads + '</td></tr>' +
        '<tr><th>CSV</th><td class="mono">' + esc(s.file) + '</td></tr></table>';
    });
  }
  refresh();
  $('refresh').onclick = refresh;
  $('clear').onclick = function () { if (confirm('Delete results.jsonl?')) Spike.clearResults().then(refresh); };
  $('share').onclick = function () { Spike.share(); };
  $('back').onclick = function () { Spike.openPage({ page: 'index.html' }); };
  $('gate').onclick = function () { Spike.openPage({ page: 'gate.html' }); };
  $('exit').onclick = function () { Spike.exitApp(); };
  $('soakStop').onclick = function () { Spike.soakStop().then(refresh); };

  // ---- printing ----
  Print.goldenInfo().then(function (g) { $('golden').textContent = g.bytes + ' B · sha256 ' + g.sha256.slice(0, 12) + '…'; });
  $('lanHost').value = saved.lanHost || '';
  $('lanPort').value = saved.lanPort || 9100;
  function busy(btn, p) {
    btn.disabled = true;
    return p.then(function (r) { btn.disabled = false; refresh(); return r; }, function (e) { btn.disabled = false; alert(e.message || e); refresh(); });
  }
  $('pLan').onclick = function () {
    var h = $('lanHost').value.trim();
    var port = Number($('lanPort').value) || 9100;
    remember('lanHost', h);
    remember('lanPort', port);
    busy(this, Print.printLan({ host: h, port: port }));
  };
  $('btList').onclick = function () {
    busy(this, Print.bondedDevices()).then(function (r) {
      if (!r) return;
      var sel = $('btDevice');
      sel.innerHTML = r.devices.length ? '' : '<option value="">' + (r.enabled ? 'No paired devices' : 'Bluetooth is off') + '</option>';
      r.devices.forEach(function (d) {
        var o = document.createElement('option');
        o.value = d.address;
        o.textContent = d.name + ' (' + d.address + ')' + (d.looksLikePrinter ? ' · printer' : '');
        if (d.address === saved.btAddress) o.selected = true;
        sel.appendChild(o);
      });
    });
  };
  $('pBt').onclick = function () {
    var a = $('btDevice').value;
    if (!a) return alert('List paired devices and pick the printer first.');
    remember('btAddress', a);
    busy(this, Print.printBluetooth({ address: a }));
  };
  $('pSunmi').onclick = function () { busy(this, Print.printSunmi()); };
  $('pImin').onclick = function () { busy(this, Print.printImin()); };

  // ---- push ----
  function plog(t) { $('pushLog').textContent = new Date().toISOString().slice(11, 19) + ' ' + t + '\n' + $('pushLog').textContent; }
  if (saved.pushToken) $('pushToken').value = saved.pushToken;
  Spike.pushStatus().then(function (s) {
    var msg = s.configured
      ? '<span class="ok">FCM configured</span>'
      : '<span class="bad">FCM not configured</span>: build with google-services.json (README §Push). Register is disabled so the app does not crash.';
    $('push').innerHTML = msg + ' · Google Play services ' + (s.gmsPresent ? '<span class="ok">present</span>' : '<span class="bad">absent (no FCM on this device)</span>');
    $('pushReg').disabled = !s.configured;
    if (!s.configured) return;
    Push.addListener('registration', function (t) {
      $('pushToken').value = t.value;
      remember('pushToken', t.value);
      plog('token received');
      Spike.log({ kind: 'push-token', data: { token: t.value } });
    });
    Push.addListener('registrationError', function (e) {
      plog('registration error: ' + JSON.stringify(e));
      Spike.log({ kind: 'push-error', data: { error: JSON.stringify(e) } });
    });
    Push.addListener('pushNotificationReceived', function (n) {
      var sent = n.data && Number(n.data.sentAt);
      var lat = sent ? Date.now() - sent : null;
      plog('received in foreground: ' + (n.title || '') + (lat !== null ? ' (' + lat + ' ms after send)' : ''));
      Spike.log({ kind: 'push-received', data: { foreground: true, title: n.title || '', latencyMs: lat, data: n.data || {} } });
    });
    Push.addListener('pushNotificationActionPerformed', function (a) {
      plog('opened from notification');
      Spike.log({ kind: 'push-opened-js', data: { data: (a.notification && a.notification.data) || {} } });
    });
  });
  $('pushReg').onclick = function () {
    Push.createChannel({ id: 'nat00', name: 'NAT-00 test', description: 'Spike test pushes', importance: 5, visibility: 1 }).catch(function () {});
    Push.requestPermissions().then(function (p) {
      plog('permission: ' + p.receive);
      if (p.receive !== 'granted') return;
      return Push.register();
    }).catch(function (e) { plog('error: ' + (e.message || e)); });
  };
  $('pushCopy').onclick = function () {
    var t = $('pushToken');
    t.select();
    try { navigator.clipboard.writeText(t.value); } catch (e) { document.execCommand('copy'); }
    plog('token copied');
  };
})();

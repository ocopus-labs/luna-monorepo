/* NAT-00 launcher: picks the start target and hands it to the native shell. */
(function () {
  var Spike = capacitorExports.registerPlugin('Spike');
  var $ = function (id) { return document.getElementById(id); };
  var KEY = 'nat00:launcher';
  var defaults = {
    preset: 'hosted',
    hostedUrl: 'https://frontend.rohitk06.in/login',
    lanUrl: 'http://192.168.1.50:5173/login',
    apiBase: 'https://backend.rohitk06.in',
    customUrl: '',
    variant: 'default',
    auto: true
  };

  function load() {
    try { return Object.assign({}, defaults, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { return Object.assign({}, defaults); }
  }
  function save(s) { localStorage.setItem(KEY, JSON.stringify(s)); }

  function fill(s) {
    var r = document.querySelectorAll('input[name=preset]');
    for (var i = 0; i < r.length; i++) r[i].checked = r[i].value === s.preset;
    $('hostedUrl').value = s.hostedUrl;
    $('lanUrl').value = s.lanUrl;
    $('apiBase').value = s.apiBase;
    $('customUrl').value = s.customUrl;
    $('variant').value = s.variant;
    $('auto').checked = !!s.auto;
  }
  function read() {
    var preset = (document.querySelector('input[name=preset]:checked') || {}).value || 'hosted';
    return {
      preset: preset,
      hostedUrl: $('hostedUrl').value.trim(),
      lanUrl: $('lanUrl').value.trim(),
      apiBase: $('apiBase').value.trim(),
      customUrl: $('customUrl').value.trim(),
      variant: $('variant').value,
      auto: $('auto').checked
    };
  }

  fetch('build-info.json').then(function (r) { return r.json(); }).then(function (b) {
    if (b.defaults) {
      defaults = Object.assign(defaults, b.defaults);
      if (!localStorage.getItem(KEY)) fill(load());
    }
    $('spaInfo').textContent = b.spa && b.spa.included
      ? 'Bundled build: ' + b.spa.files + ' files, ' + b.spa.mb + ' MB (git ' + b.gitSha + ').'
      : 'Not included in this APK (built without the SPA).';
    var legacyOpt = $('variant').querySelector('option[value=legacy]');
    if (!(b.legacy && b.legacy.included)) { legacyOpt.disabled = true; legacyOpt.textContent += ' (not in this APK)'; }
    else legacyOpt.textContent += ' · ' + b.legacy.mb + ' MB';
  }).catch(function () {});

  fill(load());

  Spike.info().then(function (i) {
    var w = i.webview || {};
    var floor = w.major >= 111;
    $('webview').innerHTML = (i.manufacturer + ' ' + i.model + ' · Android ' + i.android + ' · WebView ' + (w.versionName || '?') +
      ' · <span class="' + (floor ? 'ok' : 'bad') + '">' + (floor ? 'meets' : 'BELOW') + ' the Chromium 111 floor</span>');
  });

  $('f').addEventListener('submit', function (e) {
    e.preventDefault();
    var s = read();
    save(s);
    var t;
    if (s.preset === 'bundled') t = { mode: 'bundled', url: '', apiBase: s.apiBase, variant: s.variant, auto: s.auto };
    else t = { mode: 'remote', url: s.preset === 'hosted' ? s.hostedUrl : s.preset === 'lan' ? s.lanUrl : s.customUrl, auto: s.auto };
    $('err').textContent = '';
    Spike.launch(t).catch(function (err) { $('err').textContent = err.message || String(err); });
  });
  $('toSpike').onclick = function () { save(read()); Spike.openPage({ page: 'spike.html' }); };
  $('toGate').onclick = function () { save(read()); Spike.openPage({ page: 'gate.html' }); };
})();

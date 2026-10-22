/*
 * Luna guest notifications worker (CX10, consumer-pages-plan v2 §10).
 *
 * Registered only after a guest taps "Get updates" (the tracker) or turns
 * notifications on in their account: never on a page load, never a cold
 * prompt. It does two things and nothing else: show the update the server
 * pushed (the Declarative Web Push JSON `push-render.ts` builds: a title,
 * a body, a link, a tag) and open that link when tapped. No fetch handler,
 * no cache: guest pages always come from the network. Plain JS on purpose
 * (a static file the guest host serves as is); `guest-sw.test.ts` runs it.
 */
/* global clients */
'use strict';

var MAX_TITLE = 120;
var MAX_BODY = 200;
var FALLBACK_TITLE = 'Order update';

function text(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** The link a tap opens: the payload's https/http URL, else this worker's scope. */
function target(value) {
  var fallback = self.registration.scope;
  if (typeof value !== 'string' || !value || value.length > 1024) return fallback;
  try {
    var url = new URL(value, fallback);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return fallback;
    // Another origin only over https (the guest host from an app-host tracker).
    if (url.origin !== self.location.origin && url.protocol !== 'https:') return fallback;
    return url.href;
  } catch {
    return fallback;
  }
}

/** The notification for a push message; a payload we can't read still shows one. */
function notificationOf(raw) {
  var n = raw && typeof raw === 'object' ? raw.notification : null;
  n = n && typeof n === 'object' ? n : {};
  var title = text(n.title, MAX_TITLE) || FALLBACK_TITLE;
  var tag = text(n.tag, 100);
  var options = {
    body: text(n.body, MAX_BODY),
    lang: text(n.lang, 10) || 'en',
    icon: '/icons/icon-192.png',
    badge: '/icons/monochrome-96.png',
    data: { url: target(n.navigate) },
  };
  if (tag) {
    options.tag = tag;
    // A newer update to the same order replaces the last one and still alerts.
    options.renotify = true;
  }
  return { title: title, options: options };
}

self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', function (event) {
  var raw;
  try {
    raw = event.data ? event.data.json() : null;
  } catch {
    raw = null;
  }
  var shown = notificationOf(raw);
  event.waitUntil(self.registration.showNotification(shown.title, shown.options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var url = target(event.notification.data && event.notification.data.url);
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) {
        var client = list[i];
        if (client.url === url && 'focus' in client) return client.focus();
      }
      return clients.openWindow(url);
    }),
  );
});

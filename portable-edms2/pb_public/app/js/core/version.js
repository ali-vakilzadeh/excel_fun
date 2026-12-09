// The app's version: the only place it is set. Major 1, code name Zoha; each planned change
// raises the minor number by one (1.0 = PortableEDMS2 up to WP8, 1.1 = MDR migration).
(function (g) {
  "use strict";
  var EDMS = g.EDMS = g.EDMS || {};
  var major = 1, minor = 1;
  EDMS.appVersion = { major: major, minor: minor, codename: "Zoha", text: major + "." + minor };
})(typeof window !== "undefined" ? window : globalThis);

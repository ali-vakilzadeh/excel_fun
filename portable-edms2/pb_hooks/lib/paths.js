// Data root for dcc-files/ and snapshots/: EDMS_ROOT if set (tests), else the folder the server runs from.
module.exports = {
  root: function () { return $os.getenv("EDMS_ROOT") || $os.getwd(); },
  dccFiles: function () { return module.exports.root() + "/dcc-files"; },
  snapshots: function () { return module.exports.root() + "/snapshots"; }
};

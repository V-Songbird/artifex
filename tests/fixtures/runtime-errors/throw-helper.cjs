// A helper that throws on line 6, column 21, when given a kind.
'use strict';

module.exports = {
  boom(kind) {
    if (kind) throw new Error('helper ' + kind);
  },
};

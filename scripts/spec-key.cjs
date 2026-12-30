// The one key of a spec file in server/spec-times.json. The reporter writes it and the sequencer reads it, so both load
// this file: CommonJS, so that the sequencer can require it and the ESM reporter can import it.
const { relative, sep } = require('node:path');

/** A spec file's key: its path relative to the package folder, with forward slashes. */
function specKey(root, path) {
  return relative(root, path).split(sep).join('/');
}

module.exports = { specKey };

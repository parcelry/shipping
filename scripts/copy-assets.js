// tsc does not emit the plain-JS helpers, copy them next to the compiled output.
const fs = require('fs');
const path = require('path');

const files = ['legacy/zpl.js'];

for (const file of files) {
  const from = path.join(__dirname, '..', 'src', file);
  const to = path.join(__dirname, '..', 'dist', file);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

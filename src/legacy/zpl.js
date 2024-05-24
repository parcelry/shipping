'use strict';

/*
 * ZPL II label rendering for 4x6" (203 dpi) thermal printers.
 *
 * Ported from the warehouse print station scripts; kept as plain JS because
 * the print station still vendors this file as-is.
 */

var LABEL_WIDTH_DOTS = 812;
var LABEL_HEIGHT_DOTS = 1218;

// ^ and ~ are ZPL control prefixes, backslash is the ^FH escape lead-in
function sanitize(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[\^~\\]/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[^\x20-\x7e]/g, '?')
    .trim();
}

function field(x, y, height, text) {
  return '^FO' + x + ',' + y + '^A0N,' + height + ',' + height + '^FD' + sanitize(text) + '^FS';
}

function formatWeight(grams) {
  var g = Number(grams) || 0;
  if (g < 1000) return g + ' g';
  return (Math.round(g / 10) / 100).toFixed(2) + ' kg';
}

function addressLines(shipTo) {
  var a = shipTo || {};
  var lines = [];
  if (a.name) lines.push(a.name);
  if (a.company) lines.push(a.company);
  if (a.line1) lines.push(a.line1);
  if (a.line2) lines.push(a.line2);
  var cityLine = [a.postal_code, a.city].filter(Boolean).join(' ');
  if (a.region) cityLine = cityLine ? cityLine + ', ' + a.region : a.region;
  if (cityLine) lines.push(cityLine);
  if (a.country) lines.push(String(a.country).toUpperCase());
  return lines;
}

/**
 * opts: { carrier, service, trackingNumber, reference, shipTo, weightGrams, shipFrom }
 */
function renderLabel(opts) {
  var o = opts || {};
  var out = [];
  out.push('^XA');
  out.push('^CI28');
  out.push('^PW' + LABEL_WIDTH_DOTS);
  out.push('^LL' + LABEL_HEIGHT_DOTS);

  out.push(field(40, 40, 60, String(o.carrier || '').toUpperCase()));
  out.push(field(40, 110, 36, o.service || ''));
  out.push('^FO40,160^GB732,4,4^FS');

  if (o.shipFrom) {
    out.push(field(40, 180, 24, 'FROM: ' + o.shipFrom));
  }

  out.push(field(40, 230, 28, 'SHIP TO'));
  var y = 270;
  var lines = addressLines(o.shipTo);
  for (var i = 0; i < lines.length; i++) {
    out.push(field(40, y, 44, lines[i]));
    y += 54;
  }

  out.push('^FO40,' + (y + 20) + '^GB732,4,4^FS');
  out.push(field(40, y + 50, 30, 'REF: ' + (o.reference || '-')));
  out.push(field(420, y + 50, 30, 'WEIGHT: ' + formatWeight(o.weightGrams)));

  var tracking = sanitize(o.trackingNumber);
  out.push('^FO80,' + (y + 130) + '^BY3^BCN,200,Y,N,N^FD' + tracking + '^FS');
  out.push('^XZ');
  return out.join('\n') + '\n';
}

function isZpl(text) {
  if (typeof text !== 'string') return false;
  var t = text.trim();
  return t.indexOf('^XA') === 0 && t.lastIndexOf('^XZ') === t.length - 3;
}

module.exports = {
  renderLabel: renderLabel,
  isZpl: isZpl,
  sanitize: sanitize,
  formatWeight: formatWeight,
};

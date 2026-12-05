/* Aurora 内核 · 字符实体解码 */
(function (global) {
  'use strict';

  const NAMED = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
    copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–',
    laquo: '«', raquo: '»', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
    times: '×', divide: '÷', deg: '°', plusmn: '±', sup2: '²', sup3: '³',
    middot: '·', bull: '•', euro: '€', pound: '£', yen: '¥', cent: '¢',
    sect: '§', para: '¶', dagger: '†', Dagger: '‡', permil: '‰',
    larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', crarr: '↵',
    hearts: '♥', spades: '♠', clubs: '♣', diams: '♦', check: '✓', cross: '✗',
    star: '☆', starf: '★', infin: '∞', ne: '≠', le: '≤', ge: '≥', asymp: '≈',
    sum: '∑', prod: '∏', radic: '√', part: '∂', nabla: '∇', isin: '∈',
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ',
    eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ',
    nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', rho: 'ρ', sigma: 'σ',
    tau: 'τ', upsilon: 'υ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Alpha: 'Α', Beta: 'Β', Gamma: 'Γ', Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω',
    frac12: '½', frac14: '¼', frac34: '¾', iexcl: '¡', iquest: '¿',
    shy: '\u00ad', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009',
    zwnj: '\u200c', zwj: '\u200d', lrm: '\u200e', rlm: '\u200f'
  };

  const PATTERN = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,31}));?/g;

  function codePointToString(cp) {
    if (!cp || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '\ufffd';
    try { return String.fromCodePoint(cp); } catch (e) { return '\ufffd'; }
  }

  function decode(input) {
    if (input.indexOf('&') === -1) return input;
    return input.replace(PATTERN, function (match, dec, hex, name) {
      if (dec) return codePointToString(parseInt(dec, 10));
      if (hex) return codePointToString(parseInt(hex, 16));
      if (name && Object.prototype.hasOwnProperty.call(NAMED, name)) return NAMED[name];
      return match;
    });
  }

  global.Aurora = global.Aurora || {};
  global.Aurora.Entities = { decode: decode, named: NAMED };
})(window);

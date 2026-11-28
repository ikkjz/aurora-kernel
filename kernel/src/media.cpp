#include "aurora_media.h"

// P1b：媒体查询求值的 C++ 实现。
// 与 js/css-parser.js 的 matchesMedia / mediaFeature 逐条对齐，
// 包括范围语法、min/max 前缀、设备像素比与桌面端常见特性的默认取值。

namespace {

const uint32_t CAP = 2048;
const uint32_t BAD = 0xFFFFFFFFu;

inline bool isSpace(char c) {
  return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f';
}

inline bool isDigit(char c) { return c >= '0' && c <= '9'; }

inline char lower(char c) { return (c >= 'A' && c <= 'Z') ? (char)(c + 32) : c; }

// 小写字符串比较（调用方传入的 s 通常已归一化为小写）
bool eqLit(const char* s, uint32_t n, const char* lit) {
  uint32_t i = 0;
  for (; i < n && lit[i]; i++) {
    if (lower(s[i]) != lit[i]) return false;
  }
  return i == n && lit[i] == '\0';
}

bool startsWith(const char* s, uint32_t n, const char* lit) {
  uint32_t i = 0;
  for (; i < n && lit[i]; i++) {
    if (lower(s[i]) != lit[i]) return false;
  }
  return lit[i] == '\0';
}

// 去首尾空白、转小写、连续空白折叠为单空格；超长返回 BAD
uint32_t normalize(const uint8_t* src, uint32_t n, char* dst) {
  uint32_t a = 0, b = n;
  while (a < b && isSpace((char)src[a])) a++;
  while (b > a && isSpace((char)src[b - 1])) b--;
  uint32_t w = 0;
  bool prevSpace = false;
  for (uint32_t i = a; i < b; i++) {
    char c = (char)src[i];
    if (isSpace(c)) {
      if (prevSpace) continue;
      if (w + 1 > CAP) return BAD;
      dst[w++] = ' ';
      prevSpace = true;
    } else {
      if (w + 1 > CAP) return BAD;
      dst[w++] = lower(c);
      prevSpace = false;
    }
  }
  return w;
}

double pow10i(int e) {
  double r = 1.0;
  if (e > 400) return __builtin_huge_val();
  if (e < -400) return 0.0;
  if (e >= 0) {
    for (int i = 0; i < e; i++) r *= 10.0;
  } else {
    for (int i = 0; i < -e; i++) r /= 10.0;
  }
  return r;
}

inline bool finite(double v) { return v - v == 0.0; }

inline double absd(double v) { return v < 0 ? -v : v; }

// 复刻 parseFloat 的前缀解析：返回 NaN 表示没有任何数字
double parseNumberPrefix(const char* s, uint32_t n, uint32_t* used) {
  uint32_t i = 0;
  bool neg = false;
  if (i < n && (s[i] == '+' || s[i] == '-')) { neg = s[i] == '-'; i++; }

  double ip = 0;
  uint32_t d0 = i;
  while (i < n && isDigit(s[i])) { ip = ip * 10.0 + (s[i] - '0'); i++; }
  bool has = i > d0;

  double frac = 0;
  if (i < n && s[i] == '.') {
    uint32_t j = i + 1;
    double f = 0;
    uint32_t fd = 0;
    while (j < n && isDigit(s[j])) { f = f * 10.0 + (s[j] - '0'); fd++; j++; }
    if (fd > 0 || has) {
      i = j;
      frac = fd ? f / pow10i((int)fd) : 0.0;
      has = true;
    }
  }
  if (!has) { if (used) *used = 0; return __builtin_nan(""); }

  double v = ip + frac;
  if (i < n && (s[i] == 'e' || s[i] == 'E')) {
    uint32_t j = i + 1;
    bool eneg = false;
    if (j < n && (s[j] == '+' || s[j] == '-')) { eneg = s[j] == '-'; j++; }
    uint32_t e0 = j;
    int e = 0;
    while (j < n && isDigit(s[j])) {
      if (e < 400) e = e * 10 + (s[j] - '0');
      j++;
    }
    if (j > e0) {
      i = j;
      v *= pow10i(eneg ? -e : e);
    }
  }
  if (used) *used = i;
  return neg ? -v : v;
}

// 复刻 mediaFeature 内部 toPx：严格匹配（不接受符号），失败返回 false
bool lengthToPx(const char* s, uint32_t n, double vw, double* out) {
  uint32_t a = 0, b = n;
  while (a < b && isSpace(s[a])) a++;
  while (b > a && isSpace(s[b - 1])) b--;
  if (a >= b) return false;

  uint32_t i = a;
  uint32_t d0 = i;
  while (i < b && isDigit(s[i])) i++;
  if (i == d0) return false;

  double ip = 0;
  for (uint32_t k = a; k < i; k++) ip = ip * 10.0 + (s[k] - '0');

  double frac = 0;
  if (i < b && s[i] == '.') {
    uint32_t j = i + 1;
    double f = 0;
    uint32_t fd = 0;
    while (j < b && isDigit(s[j])) { f = f * 10.0 + (s[j] - '0'); fd++; j++; }
    i = j;
    frac = fd ? f / pow10i((int)fd) : 0.0;
  }

  double v = ip + frac;
  const char* u = s + i;
  uint32_t un = b - i;
  if (un == 0 || eqLit(u, un, "px")) { *out = v; return true; }
  if (eqLit(u, un, "em") || eqLit(u, un, "rem")) { *out = v * 16.0; return true; }
  if (eqLit(u, un, "%")) { *out = v * vw / 100.0; return true; }
  if (eqLit(u, un, "dppx")) { *out = v * 96.0; return true; }
  if (eqLit(u, un, "dpi")) { *out = v; return true; }
  if (eqLit(u, un, "dpcm")) { *out = v * 2.54; return true; }
  return false;
}

// 范围语法中的单个操作数：width / height / resolution / 长度
bool operandValue(const char* s, uint32_t n, double vw, double vh, double* out) {
  if (eqLit(s, n, "width")) { *out = vw; return true; }
  if (eqLit(s, n, "height")) { *out = vh; return true; }
  if (eqLit(s, n, "resolution")) { *out = 192.0; return true; }
  return lengthToPx(s, n, vw, out);
}

// 范围语法：width >= 600px、600px < width、400px < width <= 1000px
bool evalRange(const char* s, uint32_t n, double vw, double vh) {
  uint32_t i = 0;
  bool first = true;
  bool ok = true;
  double left = 0;
  int op = 0;  // 1:< 2:<= 3:> 4:>=

  while (true) {
    uint32_t a = i;
    while (i < n && s[i] != '<' && s[i] != '>') i++;
    uint32_t b = i;
    while (a < b && isSpace(s[a])) a++;
    while (b > a && isSpace(s[b - 1])) b--;

    double val;
    if (!operandValue(s + a, b - a, vw, vh, &val)) return false;

    if (first) {
      left = val;
      first = false;
    } else {
      bool r;
      switch (op) {
        case 1: r = left < val; break;
        case 2: r = left <= val; break;
        case 3: r = left > val; break;
        default: r = left >= val; break;
      }
      ok = ok && r;
      left = val;
    }

    if (i >= n) break;
    uint32_t os = i;
    i++;
    if (i < n && s[i] == '=') i++;
    if (i - os == 1) op = s[os] == '<' ? 1 : 3;
    else op = s[os] == '<' ? 2 : 4;
  }
  return ok;
}

struct DefaultFeature {
  const char* name;
  const char* value;
};

// 桌面 Safari 的常态媒体特性取值；命中则表示条件成立
const DefaultFeature DEFAULTS[] = {
  { "hover", "hover" },
  { "any-hover", "hover" },
  { "pointer", "fine" },
  { "any-pointer", "fine" },
  { "prefers-color-scheme", "light" },
  { "prefers-reduced-motion", "no-preference" },
  { "prefers-reduced-transparency", "no-preference" },
  { "prefers-contrast", "no-preference" },
  { "forced-colors", "none" },
  { "inverted-colors", "none" },
  { "display-mode", "browser" },
  { "update", "fast" },
  { "scan", "progressive" },
  { "scripting", "enabled" },
  { "color-gamut", "srgb" },
  { "monochrome", "0" },
  { "grid", "0" }
};

// name : value 形式
bool evalColon(const char* name, uint32_t nn, const char* value, uint32_t vn,
               double vw, double vh) {
  if (startsWith(name, nn, "-webkit-") && nn >= 8) { name += 8; nn -= 8; }

  int bound = 0;  // 1: min  2: max
  if (startsWith(name, nn, "min-") && nn >= 4) { bound = 1; name += 4; nn -= 4; }
  else if (startsWith(name, nn, "max-") && nn >= 4) { bound = 2; name += 4; nn -= 4; }

  bool isDpr = eqLit(name, nn, "device-pixel-ratio");
  bool isDar = eqLit(name, nn, "device-aspect-ratio");
  if (isDpr || isDar) {
    uint32_t used = 0;
    double target = parseNumberPrefix(value, vn, &used);
    if (!finite(target)) return false;
    double actual = isDpr ? 2.0 : vw / vh;
    if (bound == 1) return actual >= target;
    if (bound == 2) return actual <= target;
    return absd(actual - target) < 0.01;
  }

  bool isW = eqLit(name, nn, "width");
  if (isW || eqLit(name, nn, "height")) {
    double target;
    if (!lengthToPx(value, vn, vw, &target)) return false;
    double actual = isW ? vw : vh;
    if (bound == 1) return actual >= target;
    if (bound == 2) return actual <= target;
    return absd(actual - target) < 0.5;
  }

  if (eqLit(name, nn, "resolution")) {
    double target;
    if (!lengthToPx(value, vn, vw, &target)) return false;
    if (bound == 1) return 192.0 >= target;
    if (bound == 2) return 192.0 <= target;
    return absd(192.0 - target) < 1.0;
  }

  if (eqLit(name, nn, "aspect-ratio")) {
    uint32_t slash = vn;
    for (uint32_t i = 0; i < vn; i++) {
      if (value[i] == '/') { slash = i; break; }
    }
    double num = parseNumberPrefix(value, slash, nullptr);
    double den = 1.0;
    if (slash < vn) {
      den = parseNumberPrefix(value + slash + 1, vn - slash - 1, nullptr);
      if (!finite(den) || den == 0.0) den = 1.0;
    }
    double ratio = num / den;
    double actual = vw / vh;
    if (bound == 1) return actual >= ratio;
    if (bound == 2) return actual <= ratio;
    return absd(actual - ratio) < 0.01;
  }

  if (eqLit(name, nn, "orientation")) {
    return eqLit(value, vn, vw >= vh ? "landscape" : "portrait");
  }

  for (uint32_t i = 0; i < sizeof(DEFAULTS) / sizeof(DEFAULTS[0]); i++) {
    if (eqLit(name, nn, DEFAULTS[i].name)) {
      return eqLit(value, vn, DEFAULTS[i].value);
    }
  }
  return false;
}

bool isBoolFeature(const char* s, uint32_t n) {
  return eqLit(s, n, "color") || eqLit(s, n, "hover") || eqLit(s, n, "any-hover") ||
         eqLit(s, n, "pointer") || eqLit(s, n, "any-pointer") || eqLit(s, n, "update");
}

// 解析单个媒体特性表达式（已去掉外层括号）
bool mediaFeature(const uint8_t* src, uint32_t n, double vw, double vh) {
  char buf[CAP];
  uint32_t len = normalize(src, n, buf);
  if (len == BAD) return false;
  if (len == 0) return true;

  bool hasAngle = false;
  for (uint32_t i = 0; i < len; i++) {
    if (buf[i] == '<' || buf[i] == '>') { hasAngle = true; break; }
  }
  if (hasAngle) return evalRange(buf, len, vw, vh);

  int colon = -1;
  for (uint32_t i = 0; i < len; i++) {
    if (buf[i] == ':') { colon = (int)i; break; }
  }
  if (colon > 0) {
    uint32_t a = 0, b = (uint32_t)colon;
    while (b > a && isSpace(buf[b - 1])) b--;
    bool nameOk = b > a;
    for (uint32_t i = a; i < b && nameOk; i++) {
      char c = buf[i];
      if (!((c >= 'a' && c <= 'z') || c == '-')) nameOk = false;
    }
    uint32_t vs = (uint32_t)colon + 1, ve = len;
    while (vs < ve && isSpace(buf[vs])) vs++;
    while (ve > vs && isSpace(buf[ve - 1])) ve--;
    if (nameOk && ve > vs) {
      return evalColon(buf + a, b - a, buf + vs, ve - vs, vw, vh);
    }
  }

  if (isBoolFeature(buf, len)) return true;
  if (eqLit(buf, len, "orientation")) return vw >= vh;
  return false;
}

// 整词匹配：前后必须是串首尾或空白
bool containsWord(const char* s, uint32_t n, const char* w, uint32_t wn) {
  for (uint32_t i = 0; i + wn <= n; i++) {
    if (i > 0 && !isSpace(s[i - 1])) continue;
    bool same = true;
    for (uint32_t k = 0; k < wn; k++) {
      if (s[i + k] != w[k]) { same = false; break; }
    }
    if (!same) continue;
    if (i + wn < n && !isSpace(s[i + wn])) continue;
    return true;
  }
  return false;
}

// 单个查询（逗号分隔后的一段）
bool evalPart(const uint8_t* src, uint32_t n, double vw, double vh) {
  char buf[CAP];
  uint32_t len = normalize(src, n, buf);
  if (len == BAD) return false;
  if (len == 0) return true;

  const char* q = buf;
  uint32_t qn = len;
  bool negate = false;
  if (qn >= 4 && q[0] == 'n' && q[1] == 'o' && q[2] == 't' && q[3] == ' ') {
    negate = true;
    q += 4;
    qn -= 4;
  }

  if (containsWord(q, qn, "print", 5) || containsWord(q, qn, "speech", 6)) return negate;

  // 媒体类型：去掉括号组与 only/not/and 后取第一个词
  char clean[CAP];
  uint32_t cn = 0;
  int depth = 0;
  for (uint32_t i = 0; i < qn; i++) {
    char c = q[i];
    if (c == '(') {
      depth++;
      if (cn + 1 <= CAP) clean[cn++] = ' ';
      continue;
    }
    if (c == ')') {
      if (depth > 0) depth--;
      if (cn + 1 <= CAP) clean[cn++] = ' ';
      continue;
    }
    if (depth > 0) continue;
    if (cn + 1 <= CAP) clean[cn++] = c;
  }

  bool hasType = false;
  uint32_t tw = 0;
  char typeWord[16];
  uint32_t i = 0;
  while (i < cn) {
    while (i < cn && isSpace(clean[i])) i++;
    uint32_t a = i;
    while (i < cn && !isSpace(clean[i])) i++;
    uint32_t tn = i - a;
    if (tn == 0) break;
    if (eqLit(clean + a, tn, "only") || eqLit(clean + a, tn, "not") ||
        eqLit(clean + a, tn, "and")) {
      continue;
    }
    if (!hasType) {
      hasType = true;
      tw = tn > 15 ? 15 : tn;
      for (uint32_t k = 0; k < tw; k++) typeWord[k] = clean[a + k];
    }
  }
  if (hasType) {
    bool okType = eqLit(typeWord, tw, "all") || eqLit(typeWord, tw, "screen");
    if (!okType) return negate;
  }

  // 括号内的特性条件（仅取最内层，与 JS 的 /\(([^()]+)\)/g 一致）
  bool ok = true;
  i = 0;
  while (i < qn) {
    if (q[i] != '(') { i++; continue; }
    uint32_t j = i + 1;
    while (j < qn && q[j] != '(' && q[j] != ')') j++;
    if (j < qn && q[j] == ')' && j > i + 1) {
      if (!mediaFeature((const uint8_t*)q + i + 1, j - i - 1, vw, vh)) { ok = false; break; }
      i = j + 1;
    } else if (j < qn && q[j] == '(') {
      i = j;
    } else {
      break;
    }
  }
  return negate ? !ok : ok;
}

}  // namespace

extern "C" {

int aurora_media_ready(void) {
  return 1;
}

uint32_t aurora_media_matches(uint32_t qPtr, uint32_t qLen, double vw, double vh) {
  if (qLen == 0) return 1;
  if (qLen > CAP * 8) return BAD;
  const uint8_t* s = (const uint8_t*)(uintptr_t)qPtr;

  // 与 splitTopLevel(query, ',') 一致：跳过字符串 / 括号 / 方括号内的逗号
  uint32_t start = 0;
  int paren = 0;
  int bracket = 0;
  char quote = 0;
  for (uint32_t i = 0; i <= qLen; i++) {
    if (i == qLen) {
      if (evalPart(s + start, qLen - start, vw, vh)) return 1;
      break;
    }
    char c = (char)s[i];
    if (quote) {
      if (c == '\\') { i++; continue; }
      if (c == quote) quote = 0;
      continue;
    }
    if (c == '"' || c == '\'') { quote = c; continue; }
    if (c == '(') { paren++; continue; }
    if (c == ')') { if (paren > 0) paren--; continue; }
    if (c == '[') { bracket++; continue; }
    if (c == ']') { if (bracket > 0) bracket--; continue; }
    if (paren == 0 && bracket == 0 && c == ',') {
      if (evalPart(s + start, i - start, vw, vh)) return 1;
      start = i + 1;
    }
  }
  return 0;
}

}  // extern "C"

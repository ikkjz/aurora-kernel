#include "aurora_selector.h"

// P1c-1：CSS 选择器解析的 C++ 实现。
// 与 js/selectors.js 的 parseList / parseSelector / parseCompound / parseAttr /
// parseNth 逐条对齐：非法选择器丢弃、伪元素只允许出现在末尾、特异性按 :not /
// :has 参数累加（:has 取最具体的一个）。

namespace {

// wasm 栈约 64KB，嵌套解析需控制深度；真实选择器远低于该上限
const uint32_t MAX_DEPTH = 8;
const uint32_t MAX_ITEMS = 32;
const uint32_t MAX_NTH = 64;

struct Span {
  uint32_t a;
  uint32_t b;
};

/* ---------------- 输出缓冲 ---------------- */

struct Out {
  uint8_t* p;
  uint32_t cap;
  uint32_t pos;
  bool ovf;

  // p 为空时只累计长度（用于「仅算特异性」的递归解析）
  bool room(uint32_t n) {
    if (!p) return true;
    if (pos + n > cap) { ovf = true; return false; }
    return true;
  }
  void u8(uint8_t v) {
    if (!p) { pos += 1; return; }
    if (!room(1)) return;
    p[pos++] = v;
  }
  void u32(uint32_t v) {
    if (!p) { pos += 4; return; }
    if (!room(4)) return;
    p[pos] = (uint8_t)(v & 0xFF);
    p[pos + 1] = (uint8_t)((v >> 8) & 0xFF);
    p[pos + 2] = (uint8_t)((v >> 16) & 0xFF);
    p[pos + 3] = (uint8_t)((v >> 24) & 0xFF);
    pos += 4;
  }
  void bytes(const char* s, uint32_t n, bool lower) {
    if (!p) { pos += n; return; }
    if (!room(n)) return;
    if (lower) {
      for (uint32_t i = 0; i < n; i++) p[pos + i] = (uint8_t)toLowerAscii(s[i]);
    } else {
      for (uint32_t i = 0; i < n; i++) p[pos + i] = (uint8_t)s[i];
    }
    pos += n;
  }
  void patchU32(uint32_t at, uint32_t v) {
    if (!p || at + 4 > cap) return;
    p[at] = (uint8_t)(v & 0xFF);
    p[at + 1] = (uint8_t)((v >> 8) & 0xFF);
    p[at + 2] = (uint8_t)((v >> 16) & 0xFF);
    p[at + 3] = (uint8_t)((v >> 24) & 0xFF);
  }

  static char toLowerAscii(char c) {
    return (c >= 'A' && c <= 'Z') ? (char)(c + 32) : c;
  }
};

/* ---------------- 基础工具 ---------------- */

inline bool isSpace(char c) {
  return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f';
}

inline bool isDigit(char c) { return c >= '0' && c <= '9'; }

inline char lower(char c) { return (c >= 'A' && c <= 'Z') ? (char)(c + 32) : c; }

inline bool isAlpha(char c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'); }

// 与 JS 的 IDENT_RE 对齐：字母数字、下划线、连字符，以及 >= 0xA0 的字节
inline bool identChar(uint8_t c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
         c == '_' || c == '-' || c >= 0xA0;
}

bool eqIgnoreCase(const char* s, uint32_t n, const char* lit) {
  uint32_t i = 0;
  for (; i < n && lit[i]; i++) {
    if (lower(s[i]) != lit[i]) return false;
  }
  return i == n && lit[i] == '\0';
}

void trim(const char* t, Span* s) {
  while (s->a < s->b && isSpace(t[s->a])) s->a++;
  while (s->b > s->a && isSpace(t[s->b - 1])) s->b--;
}

// 等价 readIdentifier：从 i 开始读取标识符
bool readIdentifier(const char* t, uint32_t n, uint32_t i, Span* out, uint32_t* end) {
  uint32_t start = i;
  while (i < n && identChar((uint8_t)t[i])) i++;
  out->a = start;
  out->b = i;
  *end = i;
  return i > start;
}

// 等价 findMatching：返回匹配的闭合字符下标，-1 表示未找到
int findMatching(const char* t, uint32_t n, uint32_t i, char open, char close) {
  int depth = 0;
  char quote = 0;
  for (; i < n; i++) {
    char ch = t[i];
    if (quote) {
      if (ch == '\\') { i++; continue; }
      if (ch == quote) quote = 0;
      continue;
    }
    if (ch == '"' || ch == '\'') { quote = ch; continue; }
    if (ch == open) { depth++; }
    else if (ch == close) {
      depth--;
      if (depth == 0) return (int)i;
    }
  }
  return -1;
}

/* ---------------- 伪类 / 伪元素编码 ---------------- */

enum PseudoCode {
  PS_NONE = 0,
  PS_HOVER = 1, PS_FOCUS, PS_ACTIVE, PS_LINK, PS_VISITED,
  PS_FIRST_CHILD, PS_LAST_CHILD, PS_ONLY_CHILD,
  PS_FIRST_OF_TYPE, PS_LAST_OF_TYPE, PS_NTH_CHILD, PS_NTH_OF_TYPE,
  PS_NOT, PS_IS, PS_WHERE, PS_HAS, PS_ROOT, PS_EMPTY,
  PS_CHECKED, PS_DISABLED, PS_ENABLED, PS_REQUIRED, PS_OPTIONAL,
  PS_ANY_LINK, PS_FOCUS_VISIBLE, PS_FOCUS_WITHIN
};

uint8_t pseudoCode(const char* s, uint32_t n) {
  if (eqIgnoreCase(s, n, "hover")) return PS_HOVER;
  if (eqIgnoreCase(s, n, "focus")) return PS_FOCUS;
  if (eqIgnoreCase(s, n, "active")) return PS_ACTIVE;
  if (eqIgnoreCase(s, n, "link")) return PS_LINK;
  if (eqIgnoreCase(s, n, "visited")) return PS_VISITED;
  if (eqIgnoreCase(s, n, "first-child")) return PS_FIRST_CHILD;
  if (eqIgnoreCase(s, n, "last-child")) return PS_LAST_CHILD;
  if (eqIgnoreCase(s, n, "only-child")) return PS_ONLY_CHILD;
  if (eqIgnoreCase(s, n, "first-of-type")) return PS_FIRST_OF_TYPE;
  if (eqIgnoreCase(s, n, "last-of-type")) return PS_LAST_OF_TYPE;
  if (eqIgnoreCase(s, n, "nth-child")) return PS_NTH_CHILD;
  if (eqIgnoreCase(s, n, "nth-of-type")) return PS_NTH_OF_TYPE;
  if (eqIgnoreCase(s, n, "not")) return PS_NOT;
  if (eqIgnoreCase(s, n, "is")) return PS_IS;
  if (eqIgnoreCase(s, n, "where")) return PS_WHERE;
  if (eqIgnoreCase(s, n, "has")) return PS_HAS;
  if (eqIgnoreCase(s, n, "root")) return PS_ROOT;
  if (eqIgnoreCase(s, n, "empty")) return PS_EMPTY;
  if (eqIgnoreCase(s, n, "checked")) return PS_CHECKED;
  if (eqIgnoreCase(s, n, "disabled")) return PS_DISABLED;
  if (eqIgnoreCase(s, n, "enabled")) return PS_ENABLED;
  if (eqIgnoreCase(s, n, "required")) return PS_REQUIRED;
  if (eqIgnoreCase(s, n, "optional")) return PS_OPTIONAL;
  if (eqIgnoreCase(s, n, "any-link")) return PS_ANY_LINK;
  if (eqIgnoreCase(s, n, "focus-visible")) return PS_FOCUS_VISIBLE;
  if (eqIgnoreCase(s, n, "focus-within")) return PS_FOCUS_WITHIN;
  return PS_NONE;
}

// 已支持的伪元素名（仅 before / after 允许保留，其余选择器丢弃）
bool isPseudoElementName(const char* s, uint32_t n) {
  static const char* names[] = {
    "before", "after", "first-line", "first-letter", "marker", "placeholder",
    "selection", "backdrop", "file-selector-button", "part", "slotted"
  };
  for (uint32_t i = 0; i < sizeof(names) / sizeof(names[0]); i++) {
    if (eqIgnoreCase(s, n, names[i])) return true;
  }
  return false;
}

uint8_t pseudoElementCode(const char* s, uint32_t n) {
  if (eqIgnoreCase(s, n, "before")) return 1;
  if (eqIgnoreCase(s, n, "after")) return 2;
  return 0;
}

/* ---------------- 属性 / nth 解析 ---------------- */

struct Attr {
  Span name;
  Span value;
  uint8_t op;  // 0 无 1 = 2 ~= 3 |= 4 ^= 5 $= 6 *=
  uint8_t ci;  // 1 表示 [attr=value i]
};

uint8_t attrOpCode(char c) {
  switch (c) {
    case '=': return 1;
    case '~': return 2;
    case '|': return 3;
    case '^': return 4;
    case '$': return 5;
    case '*': return 6;
    default: return 0;
  }
}

// 等价 /^([^\s~|^$*=\]]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))\s*([is])?)?$/
bool parseAttr(const char* t, uint32_t n, Attr* out) {
  uint32_t i = 0;

  uint32_t s0 = i;
  while (i < n) {
    char c = t[i];
    if (isSpace(c) || c == '~' || c == '|' || c == '^' || c == '$' || c == '*' ||
        c == '=' || c == ']') {
      break;
    }
    i++;
  }
  if (i == s0) return false;
  out->name.a = s0;
  out->name.b = i;
  out->op = 0;
  out->ci = 0;
  out->value.a = n;
  out->value.b = n;

  while (i < n && isSpace(t[i])) i++;
  if (i >= n) return true;

  // 运算符
  if (t[i] == '=') {
    out->op = 1;
    i++;
  } else {
    uint8_t code = attrOpCode(t[i]);
    if (!code) return false;
    if (i + 1 >= n || t[i + 1] != '=') return false;
    out->op = code;
    i += 2;
  }
  while (i < n && isSpace(t[i])) i++;

  // 取值
  if (i < n && (t[i] == '"' || t[i] == '\'')) {
    char q = t[i++];
    uint32_t vs = i;
    while (i < n && t[i] != q) i++;
    if (i >= n) return false;
    out->value.a = vs;
    out->value.b = i;
    i++;
  } else {
    uint32_t vs = i;
    while (i < n && !isSpace(t[i]) && t[i] != ']') i++;
    if (i == vs) return false;
    out->value.a = vs;
    out->value.b = i;
  }

  while (i < n && isSpace(t[i])) i++;
  if (i < n && (t[i] == 'i' || t[i] == 'I' || t[i] == 's' || t[i] == 'S')) {
    out->ci = (lower(t[i]) == 'i') ? 1 : 0;
    i++;
  }
  return i == n;
}

// 等价 parseNth：支持 odd / even / 整数 / An+B
bool parseNth(const char* t, Span arg, int32_t* a, int32_t* b) {
  char buf[MAX_NTH];
  uint32_t w = 0;
  for (uint32_t i = arg.a; i < arg.b; i++) {
    char c = t[i];
    if (isSpace(c)) continue;
    if (w >= MAX_NTH) return false;
    buf[w++] = lower(c);
  }
  if (w == 0) return false;

  if (w == 3 && buf[0] == 'o' && buf[1] == 'd' && buf[2] == 'd') { *a = 2; *b = 1; return true; }
  if (w == 4 && buf[0] == 'e' && buf[1] == 'v' && buf[2] == 'e' && buf[3] == 'n') {
    *a = 2; *b = 0; return true;
  }

  // 纯整数
  {
    uint32_t i = 0;
    bool neg = false;
    if (i < w && (buf[i] == '+' || buf[i] == '-')) { neg = buf[i] == '-'; i++; }
    uint32_t d0 = i;
    int32_t v = 0;
    while (i < w && isDigit(buf[i])) { v = v * 10 + (buf[i] - '0'); i++; }
    if (i == w && i > d0) { *a = 0; *b = neg ? -v : v; return true; }
  }

  // An+B
  uint32_t j = 0;
  bool nega = false;
  if (j < w && (buf[j] == '+' || buf[j] == '-')) { nega = buf[j] == '-'; j++; }
  uint32_t k0 = j;
  int32_t num = 0;
  while (j < w && isDigit(buf[j])) { num = num * 10 + (buf[j] - '0'); j++; }
  int32_t av;
  if (j > k0) av = nega ? -num : num;
  else av = nega ? -1 : 1;

  if (j >= w || buf[j] != 'n') return false;
  j++;

  int32_t bv = 0;
  if (j < w) {
    bool negb = false;
    if (buf[j] != '+' && buf[j] != '-') return false;
    negb = buf[j] == '-';
    j++;
    uint32_t k1 = j;
    int32_t n2 = 0;
    while (j < w && isDigit(buf[j])) { n2 = n2 * 10 + (buf[j] - '0'); j++; }
    if (j == k1) return false;
    bv = negb ? -n2 : n2;
  }
  if (j != w) return false;
  *a = av;
  *b = bv;
  return true;
}

/* ---------------- 选择器解析 ---------------- */

struct Pseudo {
  uint8_t code;
  uint8_t hasNth;
  int32_t na;
  int32_t nb;
  uint8_t hasArg;
  Span arg;
};

bool parseSelectorCore(const char* t, uint32_t n, Out* o, int spec[3], uint8_t* peOut,
                       uint32_t depth);

// 仅计算特异性的递归解析（:not / :has 参数）
bool parseSelectorSpecOnly(const char* t, uint32_t n, int spec[3], uint32_t depth) {
  if (depth > MAX_DEPTH) return false;
  Out nullOut;
  nullOut.p = nullptr;
  nullOut.cap = 0;
  nullOut.pos = 0;
  nullOut.ovf = false;
  uint8_t pe = 0;
  return parseSelectorCore(t, n, &nullOut, spec, &pe, depth);
}

// 比较两个特异性：返回 true 表示 a 比 b 更具体
bool specGreater(const int* a, const int* b) {
  if (a[0] != b[0]) return a[0] > b[0];
  if (a[1] != b[1]) return a[1] > b[1];
  return a[2] > b[2];
}

// :has() 参数的最具体特异性（无效相对选择器跳过）
void hasBestSpec(const char* t, Span arg, int best[3], uint32_t depth) {
  best[0] = best[1] = best[2] = 0;
  int d = 0;
  uint32_t start = arg.a;
  for (uint32_t i = arg.a; i <= arg.b; i++) {
    bool atEnd = (i == arg.b);
    if (!atEnd) {
      char c = t[i];
      if (c == '(' || c == '[') { d++; continue; }
      if (c == ')' || c == ']') { if (d > 0) d--; continue; }
      if (c != ',' || d != 0) continue;
    }
    Span raw = { start, i };
    trim(t, &raw);
    start = i + 1;
    if (raw.a >= raw.b) { if (atEnd) break; continue; }

    Span rest = raw;
    if (t[rest.a] == '>' || t[rest.a] == '+' || t[rest.a] == '~') {
      rest.a++;
      while (rest.a < rest.b && isSpace(t[rest.a])) rest.a++;
    }
    if (rest.a >= rest.b) { if (atEnd) break; continue; }

    int inner[3];
    if (parseSelectorSpecOnly(t + rest.a, rest.b - rest.a, inner, depth + 1)) {
      if (specGreater(inner, best)) {
        best[0] = inner[0];
        best[1] = inner[1];
        best[2] = inner[2];
      }
    }
    if (atEnd) break;
  }
}

// 解析单个复合选择器；o 可为空（仅算特异性）
bool parseCompound(const char* t, uint32_t n, Out* o, int spec[3], uint8_t* peOut,
                   uint32_t depth) {
  if (n == 0) return false;
  if (depth > MAX_DEPTH) return false;

  Span tag = { n, n };
  Span id = { n, n };
  Span classes[MAX_ITEMS];
  uint32_t classCount = 0;
  Attr attrs[MAX_ITEMS];
  uint32_t attrCount = 0;
  Pseudo pseudos[MAX_ITEMS];
  uint32_t pseudoCount = 0;
  uint8_t pseudoElement = 0;

  uint32_t i = 0;
  if (t[0] == '*') {
    i = 1;
  } else if (isAlpha(t[0])) {
    uint32_t end = 0;
    if (!readIdentifier(t, n, 0, &tag, &end)) return false;
    i = end;
  }

  while (i < n) {
    char ch = t[i];
    if (ch == '#') {
      Span value;
      uint32_t end = 0;
      if (!readIdentifier(t, n, i + 1, &value, &end)) return false;
      id = value;
      i = end;
      continue;
    }
    if (ch == '.') {
      Span value;
      uint32_t end = 0;
      if (!readIdentifier(t, n, i + 1, &value, &end)) return false;
      if (classCount >= MAX_ITEMS) return false;
      classes[classCount++] = value;
      i = end;
      continue;
    }
    if (ch == '[') {
      int end = findMatching(t, n, i, '[', ']');
      if (end < 0) return false;
      Span inner = { (uint32_t)i + 1, (uint32_t)end };
      trim(t, &inner);
      if (attrCount >= MAX_ITEMS) return false;
      Attr attr;
      if (!parseAttr(t + inner.a, inner.b - inner.a, &attr)) return false;
      // parseAttr 内部偏移以切片起点计，这里换算回复合选择器起点
      attr.name.a += inner.a;
      attr.name.b += inner.a;
      attr.value.a += inner.a;
      attr.value.b += inner.a;
      attrs[attrCount++] = attr;
      i = (uint32_t)end + 1;
      continue;
    }
    if (ch == ':') {
      uint32_t j = i + 1;
      bool doubleColon = false;
      if (j < n && t[j] == ':') { doubleColon = true; j++; }
      Span name;
      uint32_t end = 0;
      if (!readIdentifier(t, n, j, &name, &end)) return false;
      const char* ns = t + name.a;
      uint32_t nl = name.b - name.a;

      // 伪元素：仅 before / after 保留，且必须位于复合选择器末尾
      if (doubleColon || isPseudoElementName(ns, nl)) {
        if (!eqIgnoreCase(ns, nl, "before") && !eqIgnoreCase(ns, nl, "after")) return false;
        if (pseudoElement) return false;
        pseudoElement = pseudoElementCode(ns, nl);
        if (end < n) return false;
        i = end;
        continue;
      }

      uint8_t code = pseudoCode(ns, nl);
      if (!code) return false;
      if (pseudoCount >= MAX_ITEMS) return false;

      Pseudo ps;
      ps.code = code;
      ps.hasNth = 0;
      ps.na = 0;
      ps.nb = 0;
      ps.hasArg = 0;
      ps.arg.a = 0;
      ps.arg.b = 0;

      j = end;
      if (j < n && t[j] == '(') {
        int close = findMatching(t, n, j, '(', ')');
        if (close < 0) return false;
        Span arg = { j + 1, (uint32_t)close };
        trim(t, &arg);
        ps.hasArg = 1;
        ps.arg = arg;
        j = (uint32_t)close + 1;
      }

      if (code == PS_NTH_CHILD || code == PS_NTH_OF_TYPE) {
        if (!parseNth(t, ps.arg, &ps.na, &ps.nb)) return false;
        ps.hasNth = 1;
      }
      pseudos[pseudoCount++] = ps;
      i = j;
      continue;
    }
    if (ch == '*' && i == 0) { i++; continue; }
    return false;
  }

  // 特异性
  int a = 0, b = 0, c = 0;
  if (id.a < id.b) a++;
  b += (int)classCount + (int)attrCount;
  if (tag.a < tag.b) c++;
  if (pseudoElement) c++;

  for (uint32_t k = 0; k < pseudoCount; k++) {
    Pseudo& ps = pseudos[k];
    if (ps.code == PS_NOT) {
      int inner[3];
      if (!parseSelectorSpecOnly(t + ps.arg.a, ps.arg.b - ps.arg.a, inner, depth + 1)) {
        return false;
      }
      a += inner[0];
      b += inner[1];
      c += inner[2];
    } else if (ps.code == PS_HAS) {
      int best[3];
      hasBestSpec(t, ps.arg, best, depth + 1);
      a += best[0];
      b += best[1];
      c += best[2];
    } else {
      b++;
    }
  }

  // 输出
  if (o) {
    o->u32(tag.b - tag.a);
    if (tag.a < tag.b) o->bytes(t + tag.a, tag.b - tag.a, true);

    o->u32(id.b - id.a);
    if (id.a < id.b) o->bytes(t + id.a, id.b - id.a, false);

    o->u32(classCount);
    for (uint32_t k = 0; k < classCount; k++) {
      o->u32(classes[k].b - classes[k].a);
      o->bytes(t + classes[k].a, classes[k].b - classes[k].a, false);
    }

    o->u32(attrCount);
    for (uint32_t k = 0; k < attrCount; k++) {
      Attr& at = attrs[k];
      o->u32(at.name.b - at.name.a);
      o->bytes(t + at.name.a, at.name.b - at.name.a, true);
      o->u8(at.op);
      o->u8(at.ci);
      o->u32(at.value.b - at.value.a);
      if (at.value.a < at.value.b) o->bytes(t + at.value.a, at.value.b - at.value.a, false);
    }

    o->u32(pseudoCount);
    for (uint32_t k = 0; k < pseudoCount; k++) {
      Pseudo& ps = pseudos[k];
      o->u8(ps.code);
      o->u8(ps.hasNth);
      o->u32((uint32_t)ps.na);
      o->u32((uint32_t)ps.nb);
      o->u8(ps.hasArg);
      o->u32(ps.arg.b - ps.arg.a);
      if (ps.arg.a < ps.arg.b) o->bytes(t + ps.arg.a, ps.arg.b - ps.arg.a, false);
    }

    o->u8(pseudoElement);
  }

  spec[0] = a;
  spec[1] = b;
  spec[2] = c;
  *peOut = pseudoElement;
  return true;
}

uint8_t combinatorCode(char c) {
  if (c == '>') return 2;
  if (c == '+') return 3;
  if (c == '~') return 4;
  return 1;  // 后代
}

bool parseSelectorCore(const char* t, uint32_t n, Out* o, int spec[3], uint8_t* peOut,
                       uint32_t depth) {
  if (depth > MAX_DEPTH) return false;
  Span all = { 0, n };
  trim(t, &all);
  if (all.a >= all.b) return false;

  int total[3] = { 0, 0, 0 };
  uint8_t selectorPE = 0;
  int pePart = -1;
  int partCount = 0;
  uint32_t posPartCount = 0;
  if (o) {
    posPartCount = o->pos;
    o->u32(0);
  }

  uint32_t i = all.a;
  char combinator = 0;

  while (i < all.b) {
    while (i < all.b && isSpace(t[i])) i++;
    if (i >= all.b) break;

    if (t[i] == '>' || t[i] == '+' || t[i] == '~') {
      if (partCount == 0) return false;
      combinator = t[i];
      i++;
      continue;
    }

    uint32_t start = i;
    int d = 0;
    char quote = 0;
    while (i < all.b) {
      char ch = t[i];
      if (quote) {
        if (ch == '\\') { i += 2; continue; }
        if (ch == quote) quote = 0;
        i++;
        continue;
      }
      if (ch == '"' || ch == '\'') { quote = ch; i++; continue; }
      if (ch == '[' || ch == '(') { d++; i++; continue; }
      if (ch == ']' || ch == ')') { if (d > 0) d--; i++; continue; }
      if (d == 0 && (isSpace(ch) || ch == '>' || ch == '+' || ch == '~')) break;
      i++;
    }

    if (i == start) return false;

    uint8_t comb = (partCount == 0) ? 0 : (combinator ? combinatorCode(combinator) : 1);
    if (o) o->u8(comb);

    int cspec[3] = { 0, 0, 0 };
    uint8_t pe = 0;
    if (!parseCompound(t + start, i - start, o, cspec, &pe, depth)) return false;

    total[0] += cspec[0];
    total[1] += cspec[1];
    total[2] += cspec[2];
    if (pe) {
      if (pePart >= 0) return false;
      pePart = partCount;
      selectorPE = pe;
    }
    partCount++;
    combinator = 0;
  }

  if (partCount == 0) return false;
  if (pePart >= 0 && pePart != partCount - 1) return false;

  if (o) {
    o->patchU32(posPartCount, (uint32_t)partCount);
    o->u8(selectorPE);
    o->u32((uint32_t)total[0]);
    o->u32((uint32_t)total[1]);
    o->u32((uint32_t)total[2]);
  }

  spec[0] = total[0];
  spec[1] = total[1];
  spec[2] = total[2];
  *peOut = selectorPE;
  return true;
}

// 解析并写出一条选择器；失败时回滚输出
void emitSelector(const char* t, uint32_t n, Out& o, uint32_t* count) {
  Span all = { 0, n };
  trim(t, &all);
  if (all.a >= all.b) return;

  uint32_t mark = o.pos;
  bool ovf = o.ovf;

  uint32_t textLen = all.b - all.a;
  o.u32(textLen);
  o.bytes(t + all.a, textLen, false);

  int spec[3] = { 0, 0, 0 };
  uint8_t pe = 0;
  if (!parseSelectorCore(t + all.a, textLen, &o, spec, &pe, 0)) {
    o.pos = mark;
    o.ovf = ovf;
    return;
  }
  (*count)++;
}

}  // namespace

extern "C" {

int aurora_selector_ready(void) {
  return 1;
}

uint32_t aurora_selector_parse(uint32_t textPtr, uint32_t textLen,
                               uint32_t outPtr, uint32_t outCap) {
  const char* t = (const char*)(uintptr_t)textPtr;

  Out o;
  o.p = (uint8_t*)(uintptr_t)outPtr;
  o.cap = outCap;
  o.pos = 0;
  o.ovf = false;

  uint32_t posCount = o.pos;
  o.u32(0);
  uint32_t count = 0;

  // 与 splitList 一致：只在括号层数为 0 时按逗号切分
  uint32_t start = 0;
  int depth = 0;
  for (uint32_t i = 0; i <= textLen; i++) {
    if (i == textLen) {
      emitSelector(t + start, textLen - start, o, &count);
      break;
    }
    char ch = t[i];
    if (ch == '(' || ch == '[') { depth++; continue; }
    if (ch == ')' || ch == ']') { if (depth > 0) depth--; continue; }
    if (ch == ',' && depth == 0) {
      emitSelector(t + start, i - start, o, &count);
      start = i + 1;
    }
  }

  o.patchU32(posCount, count);
  if (o.ovf) return 0;
  return o.pos;
}

}  // extern "C"
